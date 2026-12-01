// CapacitaTE - testes do certificado gerado no servidor (supabase/functions/_shared/certificatePdf.ts)
// Versão: v.4.5.8
// Uso (Node 22.6+ com suporte a TypeScript): node scripts/testes-certificado-servidor.mjs [pasta-de-saída]
//  1. Paridade: sem imagens de assinatura, o PDF do servidor tem de ser idêntico, byte a byte, ao do navegador
//     (js/core/certificatePdf.js), para vários nomes, datas e modelos.
//  2. Assinaturas: os PNG do modelo padrão (assets/certificado/assinaturas.js) são decodificados e entram no PDF.
//  3. Se uma pasta for informada, grava exemplo-servidor.pdf para conferência visual.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await import(path.join(root, 'supabase/functions/_shared/certificatePdf.ts').replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:'));

let pass = 0; let fail = 0;
const check = (ok, msg) => { if (ok) pass++; else { fail++; console.error('FALHOU:', msg); } };

// Navegador simulado: carrega qrcode, fundo, assinaturas e certificatePdf.js num contexto com window/document mínimos
const ctx = { console, atob, btoa, Blob, Response, CompressionStream, URL, setTimeout };
ctx.window = ctx; ctx.document = { currentScript: null };
vm.createContext(ctx);
for (const f of ['js/vendor/qrcode.min.js', 'assets/certificado/fundo.js', 'assets/certificado/assinaturas.js', 'js/core/certificatePdf.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
}
const browser = ctx.CapacitaTE.certificatePdf;
const bgBytes = server.base64ToBytes(ctx.CapacitaTE.certificateBackground);
const sigs = ctx.CapacitaTE.certificateDefaultSignatures;

const noImages = (tpl) => Object.assign({}, tpl, { signers: (tpl.signers || []).map(s => Object.assign({}, s, { image: '' })) });
const cases = [
  { code: '0123456789abcdef0123456789abcdef', full_name: 'Matheus Henrique Morato de Moraes', issued_at: '2026-12-01T11:00:00Z', training: { number: 20, polo: 'Acorizal', uf: 'MT', startDate: '2026-11-24', endDate: '2026-11-25', workload: '16' }, template: browser.DEFAULT_TEMPLATE, base_url: 'https://capacitate.vercel.app' },
  { code: 'ffffffffffffffffffffffffffffffff', full_name: 'Ângela Conceição D’Ávila (teste) \\ “aspas” – travessão', training: { number: 1, polo: 'São João d’Aliança', uf: 'GO', startDate: '2026-06-01', endDate: '2026-06-01' }, template: { body: '**{numero}** {nome} {data} {municipio} {carga_horaria} {inexistente}', city: '', signers: [{ name: 'UMA PESSOA', lines: 'Linha 1\nLinha 2' }] }, base_url: 'https://exemplo.org/' },
  { code: 'abcdefabcdefabcdefabcdefabcdefab', full_name: 'Nome Muito Comprido '.repeat(6), training: { number: null, polo: '', uf: '', datesFormatted: '3 a 5 de março', workload: '1h' }, template: { signers: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }, base_url: 'https://um-endereco-bem-comprido-para-forcar-a-quebra-da-url.exemplo.gov.br/caminho/mais/longo' },
  { code: '11111111111111111111111111111111', full_name: 'Maria', issued_at: '2026-01-15T12:00:00Z', training: { startDate: '2026-02-27', endDate: '2026-03-02', workload: '8,5 horas' }, template: {}, base_url: 'https://capacitate.vercel.app' },
  // Posições ajustadas na pré-visualização (arrastar) — inclusive valores fora do limite, que são cortados
  { code: '22222222222222222222222222222222', full_name: 'Pessoa com Posições', training: { number: 5, polo: 'Goiás', uf: 'GO', startDate: '2026-05-05' }, template: { positions: { body: { x: 12.5, y: -30 }, city: { x: -40, y: 18 }, qr: { x: 700, y: -400 }, url: { x: -100, y: 5 } }, signers: [{ name: 'A', offsetX: 15, offsetY: -8, position: { x: 10, y: -20 } }, { name: 'B', lines: ['x', 'y', 'z'], position: null }, { name: 'C', position: { x: 9999, y: -9999 } }] }, base_url: 'https://capacitate.vercel.app' }
];

for (const [i, data] of cases.entries()) {
  const tpl = noImages(Object.assign({}, browser.DEFAULT_TEMPLATE, data.template));
  const d = Object.assign({}, data, { template: tpl });
  const boxesA = []; const boxesB = [];
  const a = new Uint8Array(await (await browser.generate(d, { boxes: boxesA })).arrayBuffer());
  const b = await server.generateCertificatePdf(d, bgBytes, { boxes: boxesB });
  const same = a.length === b.length && a.every((v, k) => v === b[k]);
  check(same, `caso ${i + 1}: PDF do servidor diferente do navegador (${a.length} × ${b.length} bytes)`);
  check(JSON.stringify(boxesA) === JSON.stringify(boxesB), `caso ${i + 1}: caixas da pré-visualização diferentes`);
  const keys = boxesA.map(x => x.key);
  check(['body', 'city', 'qr', 'url'].every(k => keys.includes(k)) && boxesA.every(x => [x.x, x.y, x.w, x.h].every(Number.isFinite) && x.w >= 0 && x.h > 0), `caso ${i + 1}: caixas válidas (${keys.join(',')})`);
  check(browser.fileName(d) === server.certificateFileName(d.full_name, d.training.number), `caso ${i + 1}: nome do arquivo`);
}

// Assinaturas do modelo padrão
check(Array.isArray(sigs) && sigs.length === 2, 'assinaturas padrão carregadas');
for (const [i, s] of sigs.entries()) {
  const png = server.base64ToBytes(s.split(',')[1]);
  const img = await server.decodePng(png);
  check(img.w > 0 && img.h > 0 && img.rgb.length === img.w * img.h * 3 && img.alpha.length === img.w * img.h, `assinatura ${i + 1}: dimensões`);
  const opaque = img.alpha.reduce((n, a) => n + (a > 128 ? 1 : 0), 0);
  check(opaque > 500 && opaque < img.w * img.h * 0.5, `assinatura ${i + 1}: transparência (${opaque} px opacos)`);
}
const tplFull = Object.assign({}, browser.DEFAULT_TEMPLATE, { signers: browser.DEFAULT_TEMPLATE.signers.map((s, i) => Object.assign({}, s, { image: sigs[i] })) });
const full = await server.generateCertificatePdf(Object.assign({}, cases[0], { template: tplFull }), bgBytes);
const txt = Buffer.from(full).toString('latin1');
check((txt.match(/\/SMask \d+ 0 R/g) || []).length === 2, 'PDF com as duas assinaturas (SMask)');
check(txt.startsWith('%PDF-1.4') && txt.trimEnd().endsWith('%%EOF'), 'estrutura do PDF');
const xref = Number(/startxref\n(\d+)/.exec(txt)[1]);
check(txt.slice(xref, xref + 4) === 'xref', 'startxref aponta para a tabela xref');

// PNG RGBA com filtros variados (gerado aqui): ida e volta
{
  const zlib = await import('node:zlib');
  const w = 5, h = 4, rows = [];
  const pix = (x, y) => [x * 40, y * 60, (x + y) * 20, (x * y * 30) % 256];
  for (let y = 0; y < h; y++) {
    const f = y % 5; const line = [f];
    const raw = []; for (let x = 0; x < w; x++) raw.push(...pix(x, y));
    const prev = []; if (y) for (let x = 0; x < w; x++) prev.push(...pix(x, y - 1));
    raw.forEach((v, k) => {
      const a = k >= 4 ? raw[k - 4] : 0; const b = y ? prev[k] : 0; const c = y && k >= 4 ? prev[k - 4] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c; const pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line.push((v - p) & 255);
    });
    rows.push(...line);
  }
  const chunk = (name, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(name, 4, 'latin1'); data.copy(b, 8); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
  const img = await server.decodePng(new Uint8Array(png));
  let ok = true;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b, a] = pix(x, y); const i = y * w + x;
    if (img.rgb[i * 3] !== r || img.rgb[i * 3 + 1] !== g || img.rgb[i * 3 + 2] !== b || img.alpha[i] !== a) ok = false;
  }
  check(ok, 'PNG RGBA com filtros 0–4 decodificado corretamente');
}

const out = process.argv[2];
if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'exemplo-servidor.pdf'), full); console.log('PDF de exemplo:', path.join(out, 'exemplo-servidor.pdf')); }
console.log(`${pass}/${pass + fail} testes passaram`);
process.exit(fail ? 1 : 0);
