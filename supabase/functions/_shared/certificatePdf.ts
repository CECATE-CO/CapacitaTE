// CapacitaTE - Certificado em PDF gerado no servidor (Edge Functions), sem biblioteca
// Versão: v.4.6.2
//
// Porte de js/core/certificatePdf.js (navegador) com o MESMO layout: página A4 paisagem, fundo do modelo do CECATE-CO
// (JPEG de assets/certificado/fundo.js), texto em Times (WinAnsi, com acentos), assinaturas (PNG com transparência),
// cidade e data de emissão, URL de validação e QR Code. Ao mudar o layout de um, mude o outro
// (scripts/testes-certificado-servidor.mjs compara os dois).
// Diferenças só de ambiente: o PNG das assinaturas é lido aqui por um decodificador próprio (no navegador, pelo canvas)
// e o fundo é recebido pronto (bytes do JPEG) por quem chama.
import qrcode from './qrcode.js';

const PAGE_W = 842;
const PAGE_H = 595;
const CENTER_X = 480;

const WIDTHS: Record<string, number[]> = {
  TR: [250,333,408,500,500,833,778,180,333,333,500,564,250,333,250,278,500,500,500,500,500,500,500,500,500,500,278,278,564,564,564,444,921,722,667,667,722,611,556,722,722,333,389,722,611,889,722,722,556,722,667,556,611,722,722,944,722,722,611,333,278,333,469,500,333,444,500,444,500,444,333,500,500,278,278,500,278,778,500,500,500,500,333,389,278,500,500,722,500,500,444,480,200,480,541,0,500,0,333,500,444,1000,500,500,333,1000,556,333,889,0,611,0,0,333,333,444,444,350,500,1000,333,980,389,333,722,0,444,722,250,333,500,500,500,500,200,500,333,760,276,500,564,333,760,333,400,564,300,300,333,500,453,250,333,300,310,500,750,750,750,444,722,722,722,722,722,722,889,667,611,611,611,611,333,333,333,333,722,722,722,722,722,722,722,564,722,722,722,722,722,722,556,500,444,444,444,444,444,444,667,444,444,444,444,444,278,278,278,278,500,500,500,500,500,500,500,564,500,500,500,500,500,500,500,500],
  TB: [250,333,555,500,500,1000,833,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,930,722,667,722,722,667,611,778,778,389,500,778,667,944,722,778,611,778,722,556,667,722,722,1000,722,722,667,333,278,333,581,500,333,500,556,444,556,444,333,500,556,278,333,556,278,833,556,500,556,556,444,389,333,556,500,722,500,500,444,394,220,394,520,0,500,0,333,500,500,1000,500,500,333,1000,556,333,1000,0,667,0,0,333,333,500,500,350,500,1000,333,1000,389,333,722,0,444,722,250,333,500,500,500,500,220,500,333,747,300,500,570,333,747,333,400,570,300,300,333,556,540,250,333,300,330,500,750,750,750,500,722,722,722,722,722,722,1000,722,667,667,667,667,389,389,389,389,722,722,778,778,778,778,778,570,778,722,722,722,722,722,611,556,500,500,500,500,500,500,722,444,444,444,444,444,278,278,278,278,500,556,500,500,500,500,500,570,500,556,556,556,556,500,556,500],
  H: [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500],
  HB: [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,0,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,333,400,584,333,333,333,611,556,278,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,584,611,611,611,611,611,556,611,556]
};
const FONTS: Record<string, [string, string]> = { TR: ['F1', 'Times-Roman'], TB: ['F2', 'Times-Bold'], H: ['F3', 'Helvetica'], HB: ['F4', 'Helvetica-Bold'] };
const WIN: Record<number, number> = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F };
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export type Signer = { name?: string; image?: string; scale?: number; offsetX?: number; offsetY?: number; position?: { x?: number; y?: number } | null; lines?: string[] | string };
type Offset = { x?: number; y?: number };
export type Positions = { body?: Offset; city?: Offset; qr?: Offset; url?: Offset };
export type Template = { body?: string; city?: string; defaultWorkload?: string; signers?: Signer[]; positions?: Positions };
export type TrainingInfo = { number?: number | null; polo?: string | null; uf?: string | null; startDate?: string | null; endDate?: string | null; datesFormatted?: string | null; workload?: string | null; kind?: string | null; title?: string | null };
export type CertificateData = { code: string; full_name: string; issued_at?: string; training: TrainingInfo; template?: Template; base_url: string };

export const DEFAULT_TEMPLATE: Template = {
  body: 'Certificamos que {nome} participou da **Capacitação em Transporte Escolar,** que aconteceu {data}, em {municipio}, oferecida pelo Centro Colaborador de Apoio ao Transporte Escolar do Centro-Oeste (CECATE-CO), com carga horária total de {carga_horaria}',
  city: 'Aparecida de Goiânia',
  defaultWorkload: '8 horas',
  signers: [
    { name: 'DANIELA OSHIRO YANAZE', image: '', scale: 1, offsetY: 0, lines: ['Coordenadora de Monitoramento, Avaliação e Apoio', 'à Gestão do Transporte Escolar – CMATE', 'Fundo Nacional de Desenvolvimento da Educação – FNDE'] },
    { name: 'WILLER LUCIANO CARVALHO', image: '', scale: 1, offsetY: 0, lines: ['Professor do Curso de Engenharia de Transportes', 'Universidade Federal de Goiás – UFG', 'Coordenador do CECATE/Centro-Oeste'] }
  ]
};

// ---------- texto ----------
function codes(str: unknown) {
  const out: number[] = [];
  for (const ch of String(str == null ? '' : str).normalize('NFC')) {
    const u = ch.codePointAt(0)!;
    if ((u >= 32 && u <= 126) || (u >= 160 && u <= 255)) out.push(u);
    else if (WIN[u]) out.push(WIN[u]);
    else if (u === 9 || u === 10 || u === 13) out.push(32);
    else out.push(63);
  }
  return out;
}
const textWidth = (str: string, font: string, size: number) => codes(str).reduce((s, c) => s + (WIDTHS[font][c - 32] || 0), 0) * size / 1000;
const pdfString = (str: string) => `(${codes(str).map(c => (c === 40 || c === 41 || c === 92 ? `\\${String.fromCharCode(c)}` : String.fromCharCode(c))).join('')})`;
const num = (v: number) => (Math.round(v * 100) / 100).toString();

// ---------- datas e variáveis ----------
type Day = { y: number; m: number; d: number };
function parseDay(s: unknown): Day | null {
  const v = String(s || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if (m) return { y: +m[3], m: +m[2], d: +m[1] };
  return null;
}
const dayTxt = (d: number) => (d === 1 ? '1º' : String(d));
const longDate = (x: Day) => `${dayTxt(x.d)} de ${MONTHS[x.m - 1]} de ${x.y}`;

function datePhrase(t: TrainingInfo) {
  const a = parseDay(t && t.startDate);
  const b = parseDay(t && t.endDate) || a;
  if (!a || !b) return t && t.datesFormatted ? `em ${t.datesFormatted}` : '';
  if (a.y === b.y && a.m === b.m && a.d === b.d) return `no dia ${longDate(a)}`;
  if (a.y === b.y && a.m === b.m) {
    return b.d - a.d === 1
      ? `nos dias ${dayTxt(a.d)} e ${dayTxt(b.d)} de ${MONTHS[a.m - 1]} de ${a.y}`
      : `de ${dayTxt(a.d)} a ${dayTxt(b.d)} de ${MONTHS[a.m - 1]} de ${a.y}`;
  }
  if (a.y === b.y) return `de ${dayTxt(a.d)} de ${MONTHS[a.m - 1]} a ${dayTxt(b.d)} de ${MONTHS[b.m - 1]} de ${a.y}`;
  return `de ${longDate(a)} a ${longDate(b)}`;
}

function issueDate(data: CertificateData) {
  const t = data.training || {};
  const d = parseDay(t.endDate) || parseDay(t.startDate);
  if (d) return longDate(d);
  const when = data.issued_at ? new Date(data.issued_at) : new Date();
  return longDate({ y: when.getFullYear(), m: when.getMonth() + 1, d: when.getDate() });
}

function workloadText(w: unknown, fallback?: string) {
  const s = String(w || '').trim();
  if (!s) return fallback || '8 horas';
  const m = /^(\d+(?:[.,]\d+)?)\s*(h|hs|hr|hrs|hora|horas)?\.?$/i.exec(s);
  if (!m) return s;
  const n = m[1].replace('.', ',');
  return `${n} ${n === '1' ? 'hora' : 'horas'}`;
}

function variables(data: CertificateData, tpl: Template): Record<string, string> {
  const t = data.training || {};
  return {
    nome: String(data.full_name || '').trim().toLocaleUpperCase('pt-BR'),
    data: datePhrase(t),
    municipio: t.polo ? `${t.polo}${t.uf ? ` (${t.uf})` : ''}` : '',
    numero: t.number ? `${t.number}ª` : '',
    carga_horaria: workloadText(t.workload, tpl.defaultWorkload),
    evento: String(t.title || '').trim() // eventos (migração 0009): nome do evento
  };
}
const fill = (text: unknown, vars: Record<string, string>) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m));

export const validationUrl = (data: CertificateData) => `${String(data.base_url || '').trim().replace(/\/+$/, '')}/publico/certificado.html?c=${data.code || ''}`;

// ---------- parágrafo com negrito (**...**) ----------
type Word = { text: string; bold: boolean; space: boolean; sp?: number };
function richWords(text: string) {
  const words: Word[] = [];
  let space = false;
  String(text).split('**').forEach((part, i) => {
    const bold = i % 2 === 1;
    part.split(/(\s+)/).forEach(tok => {
      if (!tok) return;
      if (/^\s+$/.test(tok)) { space = true; return; }
      words.push({ text: tok, bold, space: space && words.length > 0 });
      space = false;
    });
  });
  return words;
}

function layoutParagraph(text: string, size: number, maxW: number) {
  const spaceW = textWidth(' ', 'TR', size);
  const lines: { words: Word[]; width: number }[] = [];
  let cur: Word[] = []; let curW = 0;
  richWords(text).forEach(w => {
    const ww = textWidth(w.text, w.bold ? 'TB' : 'TR', size);
    const sp = cur.length && w.space ? spaceW : 0;
    if (cur.length && curW + sp + ww > maxW) {
      lines.push({ words: cur, width: curW });
      cur = [Object.assign({}, w, { sp: 0 })]; curW = ww;
    } else {
      cur.push(Object.assign({}, w, { sp })); curW += sp + ww;
    }
  });
  if (cur.length) lines.push({ words: cur, width: curW });
  return lines;
}

type Box = { x: number; y: number; w: number; h: number };
function drawParagraph(ops: string[], text: string, opts: { size: number; maxW: number; maxLines: number; centerTop: number; cx: number }): Box {
  const cx = opts.cx;
  let size = opts.size;
  let lines = layoutParagraph(text, size, opts.maxW);
  while (lines.length > opts.maxLines && size > 9) { size -= 0.5; lines = layoutParagraph(text, size, opts.maxW); }
  const leading = size * 1.15;
  const firstTop = opts.centerTop - ((lines.length - 1) * leading) / 2;
  lines.forEach((line, i) => {
    const y = PAGE_H - (firstTop + i * leading);
    const x = cx - line.width / 2;
    let run = ''; let font: string | null = null;
    const parts = [`BT ${num(x)} ${num(y)} Td`];
    const flush = () => { if (run) parts.push(`${pdfString(run)} Tj`); run = ''; };
    line.words.forEach(w => {
      const f = w.bold ? 'TB' : 'TR';
      if (f !== font) { flush(); parts.push(`/${FONTS[f][0]} ${num(size)} Tf`); font = f; }
      run += (w.sp ? ' ' : '') + w.text;
    });
    flush();
    parts.push('ET');
    ops.push(parts.join(' '));
  });
  const w = Math.max(0, ...lines.map(l => l.width));
  return { x: cx - w / 2, y: firstTop - size * 0.8, w, h: (lines.length - 1) * leading + size * 1.1 };
}

function drawCentered(ops: string[], str: string, font: string, size: number, cx: number, top: number, maxW: number): Box {
  let s = size;
  while (maxW && s > 5 && textWidth(str, font, s) > maxW) s -= 0.25;
  const w = textWidth(str, font, s);
  ops.push(`BT /${FONTS[font][0]} ${num(s)} Tf ${num(cx - w / 2)} ${num(PAGE_H - top)} Td ${pdfString(str)} Tj ET`);
  return { x: cx - w / 2, y: top - s * 0.8, w, h: s * 1.1 };
}

// Deslocamento (pontos; x para a direita, y para baixo) ajustado na pré-visualização do painel (template.positions)
const clampOff = (v: unknown, lim: number) => Math.max(-lim, Math.min(lim, Number(v) || 0));
const offsetOf = (p?: { x?: number; y?: number } | null) => ({ x: clampOff(p && p.x, PAGE_W), y: clampOff(p && p.y, PAGE_H) });

// ---------- imagens ----------
export function jpegInfo(b: Uint8Array) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xFF) { i++; continue; }
    const m = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8], comps: b[i + 9] };
    }
    i += 2 + len;
  }
  throw new Error('Fundo do certificado inválido.');
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
const deflate = async (bytes: Uint8Array) => ({ data: await pipe(bytes, new CompressionStream('deflate')), filter: ' /Filter /FlateDecode' });

export function base64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// PNG (8 bits, sem entrelaçamento; cinza, RGB, paleta, com ou sem alfa) → pixels RGB + alfa
export async function decodePng(png: Uint8Array) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (sig.some((v, i) => png[i] !== v)) throw new Error('Assinatura não é PNG.');
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8; let w = 0; let h = 0; let depth = 0; let type = 0; let interlace = 0;
  let palette: Uint8Array | null = null; let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (pos + 8 <= png.length) {
    const len = dv.getUint32(pos);
    const name = String.fromCharCode(png[pos + 4], png[pos + 5], png[pos + 6], png[pos + 7]);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') { w = dv.getUint32(pos + 8); h = dv.getUint32(pos + 12); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (name === 'PLTE') palette = data;
    else if (name === 'tRNS') trns = data;
    else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!w || !h || depth !== 8 || interlace !== 0 || !channels) throw new Error('Formato de PNG da assinatura não suportado.');
  const joined = new Uint8Array(idat.reduce((s, c) => s + c.length, 0));
  let off = 0; for (const c of idat) { joined.set(c, off); off += c.length; }
  const raw = await pipe(joined, new DecompressionStream('deflate'));
  const stride = w * channels;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const r = raw[src + x];
      const a = x >= channels ? px[dst + x - channels] : 0;
      const b = y > 0 ? px[dst - stride + x] : 0;
      const c = y > 0 && x >= channels ? px[dst - stride + x - channels] : 0;
      let v = r;
      if (f === 1) v = r + a;
      else if (f === 2) v = r + b;
      else if (f === 3) v = r + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v = r + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      px[dst + x] = v & 0xFF;
    }
  }
  const rgb = new Uint8Array(w * h * 3);
  const alpha = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    let r = 0, g = 0, bl = 0, al = 255;
    if (type === 0) { r = g = bl = px[i]; }
    else if (type === 4) { r = g = bl = px[i * 2]; al = px[i * 2 + 1]; }
    else if (type === 2) { r = px[i * 3]; g = px[i * 3 + 1]; bl = px[i * 3 + 2]; }
    else if (type === 6) { r = px[i * 4]; g = px[i * 4 + 1]; bl = px[i * 4 + 2]; al = px[i * 4 + 3]; }
    else { const k = px[i]; if (palette) { r = palette[k * 3]; g = palette[k * 3 + 1]; bl = palette[k * 3 + 2]; } if (trns && k < trns.length) al = trns[k]; }
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = bl; alpha[i] = al;
  }
  return { w, h, rgb, alpha };
}

async function signatureImage(dataUrl: string) {
  const m = /^data:image\/png;base64,(.+)$/i.exec(String(dataUrl || '').trim());
  if (!m) throw new Error('Assinatura em formato desconhecido.');
  const img = await decodePng(base64ToBytes(m[1]));
  return { w: img.w, h: img.h, rgb: await deflate(img.rgb), alpha: await deflate(img.alpha) };
}

// ---------- QR Code (vetorial) ----------
function drawQr(ops: string[], text: string, x: number, yBottom: number, size: number) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cell = size / (n + 4);
  ops.push(`1 1 1 rg ${num(x)} ${num(yBottom)} ${num(size)} ${num(size)} re f`, '0 0 0 rg');
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ops.push(`${num(x + (c + 2) * cell)} ${num(yBottom + size - (r + 3) * cell)} ${num(cell + 0.02)} ${num(cell + 0.02)} re`);
    }
  }
  ops.push('f');
}

// ---------- montagem ----------
const SIGNER_LAYOUT: Record<number, { cx: number; w: number }[]> = {
  1: [{ cx: 509, w: 240 }],
  2: [{ cx: 379, w: 210 }, { cx: 640, w: 210 }],
  3: [{ cx: 330, w: 180 }, { cx: 515, w: 180 }, { cx: 700, w: 180 }]
};
const LINE_TOP = 446;

function enc(s: string) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF;
  return b;
}

type PdfObject = string | { dict: string; stream: Uint8Array } | null;
function writePdf(objects: PdfObject[]) {
  const chunks: Uint8Array[] = []; let len = 0;
  const push = (b: Uint8Array) => { chunks.push(b); len += b.length; };
  push(enc('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(len);
    if (o && typeof o === 'object') {
      push(enc(`${i + 1} 0 obj\n<< ${o.dict} /Length ${o.stream.length} >>\nstream\n`));
      push(o.stream);
      push(enc('\nendstream\nendobj\n'));
    } else {
      push(enc(`${i + 1} 0 obj\n${o}\nendobj\n`));
    }
  });
  const xref = len;
  push(enc(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`));
  push(enc(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF`));
  const out = new Uint8Array(len);
  let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** Gera o PDF do certificado. background = bytes do JPEG do fundo (assets/certificado/fundo.js). */
export async function generateCertificatePdf(data: CertificateData, background: Uint8Array, opts: { boxes?: (Box & { key: string })[] } = {}) {
  const tpl: Template = Object.assign({}, DEFAULT_TEMPLATE, (data && data.template) || {});
  const vars = variables(data, tpl);
  const positions: Positions = tpl.positions || {};
  const box = (key: string, b: Box) => { if (opts.boxes) opts.boxes.push(Object.assign({ key }, b)); };
  const ops: string[] = [];
  const objects: PdfObject[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    null,
    null,
    ...Object.values(FONTS).map(([, base]) => `<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`)
  ];
  const xobjects: string[] = [];

  const info = jpegInfo(background);
  objects.push({ dict: `/Type /XObject /Subtype /Image /Width ${info.w} /Height ${info.h} /ColorSpace /${info.comps === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode`, stream: background });
  xobjects.push(`/Bg ${objects.length} 0 R`);
  ops.push(`q ${PAGE_W} 0 0 ${PAGE_H} 0 0 cm /Bg Do Q`);

  ops.push('0 0 0 rg');
  const pBody = offsetOf(positions.body);
  box('body', drawParagraph(ops, fill(tpl.body, vars), { size: 12, maxW: 565, maxLines: 5, centerTop: 261 + pBody.y, cx: CENTER_X + pBody.x }));

  const pCity = offsetOf(positions.city);
  box('city', drawCentered(ops, `${String(tpl.city || '').trim()}${tpl.city ? ', ' : ''}${issueDate(data)}.`, 'TR', 12, CENTER_X + pCity.x, 353 + pCity.y, 540));

  const signers = (Array.isArray(tpl.signers) ? tpl.signers : []).filter(s => s && (s.name || s.image)).slice(0, 3);
  const layout = SIGNER_LAYOUT[signers.length] || [];
  for (let i = 0; i < signers.length; i++) {
    const s = signers[i]; const pos = layout[i];
    const pS = offsetOf(s.position);
    const cx = pos.cx + pS.x;
    const lineTop = LINE_TOP + pS.y;
    const lineY = PAGE_H - lineTop;
    ops.push(`0.2 0.2 0.2 RG 0.6 w ${num(cx - pos.w / 2)} ${num(lineY)} m ${num(cx + pos.w / 2)} ${num(lineY)} l S`);
    if (s.image) {
      try {
        const img = await signatureImage(s.image);
        const scale = Math.max(0.3, Math.min(2.5, Number(s.scale) || 1));
        const k = Math.min(190 / img.w, 80 / img.h) * scale;
        const w = img.w * k; const h = img.h * k;
        const bottomTop = lineTop + 3 + clampOff(s.offsetY, 200);
        const left = cx - w / 2 + clampOff(s.offsetX, 300);
        objects.push({ dict: `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceGray /BitsPerComponent 8${img.alpha.filter}`, stream: img.alpha.data });
        const smask = objects.length;
        objects.push({ dict: `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask ${smask} 0 R${img.rgb.filter}`, stream: img.rgb.data });
        xobjects.push(`/S${i} ${objects.length} 0 R`);
        ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(left)} ${num(PAGE_H - bottomTop)} cm /S${i} Do Q`);
        box(`sig${i}`, { x: left, y: bottomTop - h, w, h });
      } catch (_e) { /* assinatura ilegível: o certificado sai sem a imagem */ }
    }
    ops.push('0.13 0.13 0.13 rg');
    drawCentered(ops, String(s.name || ''), 'H', 9.6, cx, 459.5 + pS.y, pos.w + 40);
    const sLines = (Array.isArray(s.lines) ? s.lines : String(s.lines || '').split('\n')).filter(Boolean).slice(0, 4);
    sLines.forEach((line, j) => drawCentered(ops, line, 'H', 7.6, cx, 473 + pS.y + j * 11.5, pos.w + 50));
    box(`signer${i}`, { x: cx - pos.w / 2, y: lineTop - 3, w: pos.w, h: 476 + Math.max(0, sLines.length - 1) * 11.5 - LINE_TOP + 3 });
  }

  const url = validationUrl(data);
  const pQr = offsetOf(positions.qr);
  drawQr(ops, url, 15 + pQr.x, PAGE_H - 577 - pQr.y, 75);
  box('qr', { x: 15 + pQr.x, y: 502 + pQr.y, w: 75, h: 75 });
  ops.push('0 0 0 rg');
  const pUrl = offsetOf(positions.url);
  const ux = 224 + pUrl.x;
  const prefix = 'A autenticidade deste documento pode ser verificada por meio da URL: ';
  const maxW = PAGE_W - 224 - 12;
  let fs = 9;
  while (fs > 7 && textWidth(prefix + url, 'TR', fs) > maxW) fs -= 0.25;
  if (textWidth(prefix + url, 'TR', fs) <= maxW) {
    ops.push(`BT /F1 ${num(fs)} Tf ${num(ux)} ${num(PAGE_H - 578 - pUrl.y)} Td ${pdfString(prefix + url)} Tj ET`);
    box('url', { x: ux, y: 578 + pUrl.y - fs * 0.8, w: textWidth(prefix + url, 'TR', fs), h: fs * 1.1 });
  } else {
    ops.push(`BT /F1 8 Tf ${num(ux)} ${num(PAGE_H - 570 - pUrl.y)} Td ${pdfString(prefix.trim())} Tj ET`);
    ops.push(`BT /F1 8 Tf ${num(ux)} ${num(PAGE_H - 580 - pUrl.y)} Td ${pdfString(url)} Tj ET`);
    box('url', { x: ux, y: 570 + pUrl.y - 6.4, w: Math.max(textWidth(prefix.trim(), 'TR', 8), textWidth(url, 'TR', 8)), h: 18.8 });
  }

  const content = ops.join('\n');
  objects[3] = { dict: '', stream: enc(content) };
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R /F4 8 0 R >> /XObject << ${xobjects.join(' ')} >> >> /Contents 4 0 R >>`;
  objects.push(`<< /Title ${pdfString(`Certificado - ${vars.nome}`)} /Producer (CapacitaTE) >>`);
  return writePdf(objects);
}

/** Mesmo nome de arquivo do navegador (js/core/certificatePdf.js, fileName). */
export function certificateFileName(fullName: string | null | undefined, number?: number | null) {
  const name = String(fullName || 'participante').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `certificado-${number ? `${number}CTE-` : ''}${name || 'participante'}.pdf`;
}
