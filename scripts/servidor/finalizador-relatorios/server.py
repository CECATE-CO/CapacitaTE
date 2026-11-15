"""API autenticada de paginação; os documentos existem apenas durante a requisição."""
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from document import DOCX_TYPE, MAX_BYTES, inspect_docx

SUPABASE_URL = os.environ.get('SUPABASE_URL', '').rstrip('/')
ANON_KEY = os.environ.get('SUPABASE_ANON_KEY', '')
ORIGINS = {v.strip().rstrip('/') for v in os.environ.get('ALLOWED_ORIGINS', '').split(',') if v.strip()}
JOBS = threading.BoundedSemaphore(1)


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


class Handler(BaseHTTPRequestHandler):
    # Não registrar tokens, nomes, conteúdo, IPs ou parâmetros das requisições.
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(30)

    def reply(self, status, data, content_type='application/json; charset=utf-8', finalized=False):
        if isinstance(data, dict):
            data = json.dumps(data).encode('utf-8')
        self.send_response(status)
        origin = self.headers.get('Origin', '')
        if origin in ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Expose-Headers', 'X-Capacitate-Finalized')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        if finalized:
            self.send_header('X-Capacitate-Finalized', '1')
        if self.command == 'OPTIONS' and status == 204:
            self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        if self.path != '/finalize':
            return self.reply(404, {})
        if self.headers.get('Origin') not in ORIGINS:
            return self.reply(403, {})
        self.reply(204, b'')

    def do_GET(self):
        self.reply(200 if self.path == '/health' else 404, {'service': 'capacitate-report-finalizer'})

    def do_POST(self):
        if self.path != '/finalize':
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
        if self.headers.get('Content-Type', '').split(';')[0] != DOCX_TYPE:
            return self.reply(415, {'error': 'Envie um DOCX.'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BYTES:
            return self.reply(413, {'error': 'Tamanho não permitido.'})
        if not JOBS.acquire(blocking=False):
            return self.reply(429, {'error': 'Finalizador ocupado.'})
        try:
            data = self.rfile.read(length)
            if len(data) != length:
                return self.reply(400, {'error': 'Envio incompleto.'})
            inspect_docx(data)
            with tempfile.TemporaryDirectory(prefix='report-') as folder:
                source, target = Path(folder) / 'source.docx', Path(folder) / 'final.docx'
                source.write_bytes(data)
                worker = subprocess.Popen(
                    [sys.executable, str(Path(__file__).with_name('worker.py')), str(source), str(target)],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
                try:
                    code = worker.wait(timeout=120)
                except subprocess.TimeoutExpired:
                    os.killpg(worker.pid, signal.SIGKILL)
                    worker.wait()
                    return self.reply(504, {'error': 'Tempo limite de paginação.'})
                if code != 0 or not target.is_file():
                    return self.reply(503, {'error': 'O motor não confirmou a paginação.'})
                result = target.read_bytes()
                inspect_docx(result)
                self.reply(200, result, DOCX_TYPE, finalized=True)
        except ValueError:
            self.reply(400, {'error': 'DOCX inválido ou estrutura de relatório não suportada.'})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except Exception:
            self.reply(503, {'error': 'Não foi possível finalizar o relatório.'})
        finally:
            JOBS.release()


if __name__ == '__main__':
    if not SUPABASE_URL.startswith('https://') or not ANON_KEY or not ORIGINS or '*' in ORIGINS:
        raise SystemExit('Configure SUPABASE_URL HTTPS, SUPABASE_ANON_KEY e ALLOWED_ORIGINS explícitas.')
    ThreadingHTTPServer(('0.0.0.0', 8080), Handler).serve_forever()
