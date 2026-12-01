"""CapacitaTE - compilador LaTeX dos relatórios (PDF com sumário e índices paginados pelo próprio LaTeX).

Recebe o projeto .zip montado no navegador (js/reportLatexGenerator.js), compila com XeLaTeX (latexmk) numa pasta
temporária e devolve o PDF. Os arquivos existem apenas durante a requisição.
Segurança: sessão do Supabase com perfil ativo, origens explícitas, um trabalho por vez, limites de tamanho e de
tempo, só arquivos esperados no .zip (main.tex, latexmkrc, LEIA-ME.txt, img/*.png|jpg), sem shell-escape e com
leitura/escrita do TeX restritas à pasta do trabalho (openin_any/openout_any = p).
"""
import io
import json
import os
import re
import signal
import subprocess
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SUPABASE_URL = os.environ.get('SUPABASE_URL', '').rstrip('/')
ANON_KEY = os.environ.get('SUPABASE_ANON_KEY', '')
ORIGINS = {v.strip().rstrip('/') for v in os.environ.get('ALLOWED_ORIGINS', '').split(',') if v.strip()}
MAX_BYTES = 96 * 1024 * 1024
MAX_FILES = 400
MAX_UNCOMPRESSED = 256 * 1024 * 1024
TIMEOUT = 90  # a Cloudflare encerra respostas que passam de 100 s
JOBS = threading.BoundedSemaphore(1)
ALLOWED = re.compile(r'^(main\.tex|latexmkrc|LEIA-ME\.txt|img/[A-Za-z0-9_-]{1,64}\.(png|jpe?g))$')


def identity(token):
    headers = {'apikey': ANON_KEY, 'Authorization': token}

    def get(path):
        request = urllib.request.Request(SUPABASE_URL + path, headers=headers)
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.load(response)

    user = get('/auth/v1/user')
    user_id = urllib.parse.quote(user.get('id', ''), safe='')
    if not user_id:
        return False
    profiles = get('/rest/v1/profiles?select=is_active&user_id=eq.' + user_id + '&limit=1')
    return bool(profiles and profiles[0].get('is_active') is True)


def extract(data, folder):
    """Extrai só os arquivos esperados; recusa caminhos estranhos, excesso de arquivos ou de tamanho."""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        if len(infos) > MAX_FILES or sum(i.file_size for i in infos) > MAX_UNCOMPRESSED:
            raise ValueError('projeto grande demais')
        names = set()
        for info in infos:
            if info.is_dir():
                continue
            if not ALLOWED.match(info.filename):
                raise ValueError('arquivo não permitido: ' + info.filename[:80])
            target = (folder / info.filename).resolve()
            if folder.resolve() not in target.parents:
                raise ValueError('caminho inválido')
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(info))
            names.add(info.filename)
        if 'main.tex' not in names:
            raise ValueError('main.tex ausente')
    tex = (folder / 'main.tex').read_text(encoding='utf-8', errors='strict')
    # Nada de entrada/saída de arquivos externos nem execução de comandos no documento
    if re.search(r'\\(write18|immediate\s*\\write|openout|openin|input\s*\{?\s*/|include\s*\{?\s*/|directlua|ShellEscape)', tex):
        raise ValueError('comando não permitido no main.tex')
    (folder / 'latexmkrc').write_text('$pdf_mode = 5;\n$postscript_mode = $dvi_mode = 0;\n', encoding='utf-8')


def compile_pdf(folder):
    env = dict(os.environ, openin_any='p', openout_any='p', shell_escape='f', TEXMFVAR=str(folder / '.texmf-var'),
               HOME=str(folder))
    cmd = ['latexmk', '-xelatex', '-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', '-f-', 'main.tex']
    proc = subprocess.Popen(cmd, cwd=folder, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        code = proc.wait(timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait()
        raise TimeoutError
    pdf = folder / 'main.pdf'
    if code != 0 or not pdf.is_file():
        log = folder / 'main.log'
        detail = ''
        if log.is_file():
            lines = [l for l in log.read_text(encoding='utf-8', errors='replace').splitlines() if l.startswith('!')]
            detail = ' | '.join(lines[:3])[:400]
        raise RuntimeError(detail or 'falha na compilação')
    return pdf.read_bytes()


class Handler(BaseHTTPRequestHandler):
    # Não registrar tokens, nomes, conteúdo, IPs ou parâmetros das requisições.
    def log_message(self, *args):
        pass

    def parse_request(self):
        # Aceita /compile e /health com ou sem o prefixo /latex (túnel/proxy que não remove o prefixo)
        ok = super().parse_request()
        if ok:
            path = self.path.split('?', 1)[0]
            self.path = path[len('/latex'):] if path.startswith('/latex/') else path
        return ok

    def setup(self):
        super().setup()
        self.connection.settimeout(60)

    def reply(self, status, data, content_type='application/json; charset=utf-8'):
        if isinstance(data, dict):
            data = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        origin = self.headers.get('Origin', '')
        if origin in ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        if self.command == 'OPTIONS' and status == 204:
            self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        if self.path != '/compile':
            return self.reply(404, {})
        if self.headers.get('Origin') not in ORIGINS:
            return self.reply(403, {})
        self.reply(204, b'')

    def do_GET(self):
        self.reply(200 if self.path == '/health' else 404, {'service': 'capacitate-latex-relatorios'})

    def do_POST(self):
        if self.path != '/compile':
            return self.reply(404, {})
        origin = self.headers.get('Origin')
        if origin and origin not in ORIGINS:
            return self.reply(403, {'error': 'Origem não autorizada.'})
        token = self.headers.get('Authorization', '')
        if not token.startswith('Bearer '):
            return self.reply(401, {'error': 'Sessão ausente.'})
        try:
            if not identity(token):
                return self.reply(403, {'error': 'Perfil inativo ou ausente.'})
        except urllib.error.HTTPError as error:
            return self.reply(401 if error.code in (401, 403) else 503, {'error': 'Falha ao validar a sessão.'})
        except Exception:
            return self.reply(503, {'error': 'Autenticação indisponível.'})
        if self.headers.get('Content-Type', '').split(';')[0] != 'application/zip':
            return self.reply(415, {'error': 'Envie o projeto .zip.'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BYTES:
            return self.reply(413, {'error': 'Tamanho não permitido.'})
        if not JOBS.acquire(blocking=False):
            return self.reply(429, {'error': 'Compilador ocupado.'})
        try:
            data = self.rfile.read(length)
            if len(data) != length:
                return self.reply(400, {'error': 'Envio incompleto.'})
            with tempfile.TemporaryDirectory(prefix='latex-') as tmp:
                folder = Path(tmp)
                extract(data, folder)
                pdf = compile_pdf(folder)
                self.reply(200, pdf, 'application/pdf')
        except (ValueError, zipfile.BadZipFile, UnicodeDecodeError):
            self.reply(400, {'error': 'Projeto LaTeX inválido.'})
        except TimeoutError:
            self.reply(504, {'error': 'Tempo limite de compilação.'})
        except RuntimeError as error:
            self.reply(422, {'error': 'O LaTeX não conseguiu compilar o relatório.', 'detalhe': str(error)})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self.reply(503, {'error': 'Não foi possível gerar o PDF.'})
        finally:
            JOBS.release()


if __name__ == '__main__':
    if not SUPABASE_URL.startswith('https://') or not ANON_KEY or not ORIGINS or '*' in ORIGINS:
        raise SystemExit('Configure SUPABASE_URL HTTPS, SUPABASE_ANON_KEY e ALLOWED_ORIGINS explícitas.')
    ThreadingHTTPServer(('0.0.0.0', 8080), Handler).serve_forever()
