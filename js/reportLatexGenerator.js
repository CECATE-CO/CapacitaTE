/**
 * CapacitaTE - Relatório em PDF via LaTeX
 * Converte o mesmo .docx gerado por reportDocxGenerator.js em um projeto LaTeX (XeLaTeX): capa, contracapa, equipe,
 * índices, conteúdo, tabelas, figuras, cabeçalhos e rodapés. O sumário, o índice de figuras e o índice de tabelas são
 * montados pelo próprio LaTeX (\addcontentsline + \@starttoc), então a paginação sai correta no PDF.
 * Com APP_ENV.REPORT_LATEX_URL configurado, envia o projeto ao compilador do servidor
 * (scripts/servidor/latex-relatorios) e baixa o PDF; sem ele, baixa o projeto .zip pronto para o Overleaf.
 * Versão: v.4.6.1
 */

(function (root) {
  const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';

  // ---------- ZIP (leitura com DecompressionStream, escrita sem compressão) ----------
  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZip(buffer) {
    const u8 = new Uint8Array(buffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Arquivo Word inválido (ZIP sem diretório central).');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      const lNameLen = dv.getUint16(local + 26, true);
      const lExtraLen = dv.getUint16(local + 28, true);
      const start = local + 30 + lNameLen + lExtraLen;
      const raw = u8.subarray(start, start + csize);
      files[name] = method === 0 ? raw.slice() : method === 8 ? await inflateRaw(raw) : null;
      p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /** files: [{ name, data: Uint8Array|string }] → Blob .zip (método "stored", nomes em UTF-8) */
  function writeZip(files) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const name = enc.encode(f.name);
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, 0, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
      chunks.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((s, c) => s + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
  }

  // ---------- XML ----------
  const kids = (el, name) => (el ? Array.from(el.childNodes).filter(n => n.nodeType === 1 && n.namespaceURI === W_NS && (!name || n.localName === name)) : []);
  const kid = (el, name) => kids(el, name)[0] || null;
  const wattr = (el, name) => (el ? el.getAttributeNS(W_NS, name) || el.getAttribute('w:' + name) || '' : '');
  const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
  const pt = (v) => `${(Math.round(v * 100) / 100).toFixed(2)}pt`;
  const on = (el) => !!el && !/^(0|false|off)$/i.test(wattr(el, 'val') || '');

  function parseXml(bytes) {
    const text = new TextDecoder().decode(bytes);
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('XML do Word inválido.');
    return doc;
  }

  function parseRels(bytes) {
    const map = {};
    if (!bytes) return map;
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
    Array.from(doc.getElementsByTagName('Relationship')).forEach(r => { map[r.getAttribute('Id')] = r.getAttribute('Target'); });
    return map;
  }

  // ---------- LaTeX ----------
  const SPECIAL = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&', '#': '\\#', '%': '\\%', '_': '\\_', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', ' ': '~' };
  // Símbolos fora do alfabeto latino viram equivalentes; o que o pdfLaTeX não imprime (emoji etc.) é removido
  const SYMBOLS = { '≥': '>=', '≤': '<=', '≠': '!=', '→': '->', '←': '<-', '−': '-', '‐': '-', '‑': '-', '′': "'", '″': '"', '×': 'x', '✓': '', '✔': '', '✕': 'x', '✗': 'x', '●': '•', '▪': '•', '‣': '•', '∙': '•', '‟': '"', '‹': '<', '›': '>', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ' };
  const SAFE = /[ -~ -ſ–—‘’‚“”„•…€™\n\t]/;
  const clean = (s) => Array.from(String(s || '').normalize('NFC')).map(ch => (SAFE.test(ch) ? ch : (SYMBOLS[ch] ?? ''))).join('');
  const esc = (s) => clean(s).replace(/[\\{}$&#%_~^ ]/g, c => SPECIAL[c]).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const hex = (c) => (/^[0-9a-f]{6}$/i.test(c || '') ? c.toUpperCase() : '');

  class Converter {
    constructor(files) {
      this.files = files;
      this.images = new Map(); // caminho no docx → nome no projeto
      this.styles = {};
      this.defaults = { rPr: null, pPr: null };
      this.headings = 0;
    }

    // ----- estilos (herança simples por basedOn) -----
    loadStyles() {
      const bytes = this.files['word/styles.xml'];
      if (!bytes) return;
      const doc = parseXml(bytes);
      const dd = doc.getElementsByTagNameNS(W_NS, 'docDefaults')[0];
      if (dd) {
        this.defaults.rPr = kid(kid(dd, 'rPrDefault'), 'rPr');
        this.defaults.pPr = kid(kid(dd, 'pPrDefault'), 'pPr');
      }
      Array.from(doc.getElementsByTagNameNS(W_NS, 'style')).forEach(s => {
        this.styles[wattr(s, 'styleId')] = { pPr: kid(s, 'pPr'), rPr: kid(s, 'rPr'), basedOn: wattr(kid(s, 'basedOn'), 'val') };
      });
    }

    styleChain(id) {
      const out = [];
      const seen = new Set();
      while (id && this.styles[id] && !seen.has(id)) { seen.add(id); out.unshift(this.styles[id]); id = this.styles[id].basedOn; }
      return out;
    }

    // Propriedades efetivas de execução (padrão → estilo do parágrafo → execução)
    runProps(rPr, pStyle) {
      const list = [this.defaults.rPr, ...this.styleChain(pStyle).map(s => s.rPr), rPr].filter(Boolean);
      const p = { size: 11, bold: false, italic: false, underline: false, color: '', font: '', caps: false };
      list.forEach(r => {
        const sz = kid(r, 'sz'); if (sz) p.size = num(wattr(sz, 'val'), 22) / 2;
        const b = kid(r, 'b'); if (b) p.bold = on(b);
        const i = kid(r, 'i'); if (i) p.italic = on(i);
        const u = kid(r, 'u'); if (u) p.underline = wattr(u, 'val') !== 'none';
        const c = kid(r, 'color'); if (c && hex(wattr(c, 'val'))) p.color = hex(wattr(c, 'val'));
        const f = kid(r, 'rFonts'); if (f && (wattr(f, 'ascii') || wattr(f, 'hAnsi'))) p.font = wattr(f, 'ascii') || wattr(f, 'hAnsi');
        const caps = kid(r, 'caps'); if (caps) p.caps = on(caps);
      });
      return p;
    }

    paraProps(pPr) {
      const style = wattr(kid(pPr, 'pStyle'), 'val');
      const list = [this.defaults.pPr, ...this.styleChain(style).map(s => s.pPr), pPr].filter(Boolean);
      const p = { style, jc: 'both', before: 0, after: 0, line: 240, lineRule: 'auto', indLeft: 0, indRight: 0, firstLine: 0, keepNext: false, outline: -1 };
      list.forEach(x => {
        const jc = kid(x, 'jc'); if (jc && wattr(jc, 'val')) p.jc = wattr(jc, 'val');
        const sp = kid(x, 'spacing');
        if (sp) {
          if (wattr(sp, 'before')) p.before = num(wattr(sp, 'before'));
          if (wattr(sp, 'after')) p.after = num(wattr(sp, 'after'));
          if (wattr(sp, 'line')) p.line = num(wattr(sp, 'line'), 240);
          if (wattr(sp, 'lineRule')) p.lineRule = wattr(sp, 'lineRule');
        }
        const ind = kid(x, 'ind');
        if (ind) {
          if (wattr(ind, 'left') || wattr(ind, 'start')) p.indLeft = num(wattr(ind, 'left') || wattr(ind, 'start'));
          if (wattr(ind, 'right') || wattr(ind, 'end')) p.indRight = num(wattr(ind, 'right') || wattr(ind, 'end'));
          if (wattr(ind, 'firstLine')) p.firstLine = num(wattr(ind, 'firstLine'));
          if (wattr(ind, 'hanging')) p.firstLine = -num(wattr(ind, 'hanging'));
        }
        if (kid(x, 'keepNext')) p.keepNext = on(kid(x, 'keepNext'));
        const ol = kid(x, 'outlineLvl'); if (ol) p.outline = num(wattr(ol, 'val'), -1);
      });
      if (p.outline >= 9) p.outline = -1;
      return p;
    }

    fontCmd(font) {
      if (!font) return '';
      return /arial|helvetica|calibri|verdana|segoe|sans/i.test(font) ? '\\fontsans' : '\\fontserif';
    }

    // ----- imagens -----
    imageFor(target, partDir) {
      let path = target.replace(/^\/+/, '');
      if (!/^word\//.test(path)) path = `${partDir}/${path}`.replace(/\/[^/]+\/\.\.\//g, '/');
      if (!this.files[path]) return '';
      if (!this.images.has(path)) {
        const base = path.split('/').pop().toLowerCase().replace(/[^a-z0-9.]+/g, '');
        const ext = (base.match(/\.(png|jpe?g)$/) || [])[0];
        if (!ext) return '';
        this.images.set(path, `img/i${this.images.size + 1}${ext}`);
      }
      return this.images.get(path);
    }

    drawing(dr, part) {
      const blip = dr.getElementsByTagNameNS(A_NS, 'blip')[0];
      const extent = dr.getElementsByTagNameNS(WP_NS, 'extent')[0];
      if (!blip) return '';
      const rid = blip.getAttributeNS(R_NS, 'embed') || blip.getAttribute('r:embed');
      const file = rid && part.rels[rid] ? this.imageFor(part.rels[rid], part.dir) : '';
      if (!file) return '';
      const w = extent ? num(extent.getAttribute('cx')) / 12700 : 0;
      const h = extent ? num(extent.getAttribute('cy')) / 12700 : 0;
      const opts = w && h ? `width=${pt(w)},height=${pt(h)}` : 'width=\\linewidth,keepaspectratio';
      return `\\includegraphics[${opts}]{${file}}`;
    }

    // ----- execuções e campos -----
    runsToLatex(nodes, pStyle, part, ctx) {
      let out = '';
      for (const n of nodes) {
        if (n.nodeType !== 1 || n.namespaceURI !== W_NS) {
          // Desenhos ficam em w:r > w:drawing (namespace W); outros namespaces são ignorados
          continue;
        }
        const name = n.localName;
        if (name === 'r') out += this.run(n, pStyle, part, ctx);
        else if (name === 'hyperlink' || name === 'smartTag' || name === 'ins' || name === 'customXml') out += this.runsToLatex(Array.from(n.childNodes), pStyle, part, ctx);
        else if (name === 'fldSimple') {
          const instr = wattr(n, 'instr').trim();
          if (/^PAGE\b/i.test(instr)) out += '\\thepage{}';
          else if (/^NUMPAGES\b/i.test(instr)) out += '\\pageref{LastPage}';
          else out += this.runsToLatex(Array.from(n.childNodes), pStyle, part, ctx);
        } else if (name === 'sdt') out += this.runsToLatex(Array.from(kid(n, 'sdtContent')?.childNodes || []), pStyle, part, ctx);
      }
      return out;
    }

    run(r, pStyle, part, ctx) {
      const rPr = kid(r, 'rPr');
      const p = this.runProps(rPr, pStyle);
      let text = '';
      for (const c of Array.from(r.childNodes)) {
        if (c.nodeType !== 1) continue;
        const ln = c.localName;
        if (c.namespaceURI === W_NS && ln === 'fldChar') {
          const t = wattr(c, 'fldCharType');
          if (t === 'begin') ctx.field = { instr: '', stage: 'instr' };
          else if (t === 'separate' && ctx.field) {
            ctx.field.stage = 'result';
            if (/^\s*PAGE\b/i.test(ctx.field.instr)) { text += '\\thepage{}'; ctx.field.stage = 'skip'; }
            else if (/^\s*NUMPAGES\b/i.test(ctx.field.instr)) { text += '\\pageref{LastPage}'; ctx.field.stage = 'skip'; }
          } else if (t === 'end') ctx.field = null;
          continue;
        }
        if (c.namespaceURI === W_NS && ln === 'instrText') { if (ctx.field) ctx.field.instr += c.textContent; continue; }
        if (ctx.field && ctx.field.stage !== 'result') continue;
        if (c.namespaceURI !== W_NS) continue;
        if (ln === 't') text += esc(p.caps ? c.textContent.toUpperCase() : c.textContent);
        else if (ln === 'tab') text += ctx.inToc ? '' : '\\quad{}';
        else if (ln === 'br') {
          const type = wattr(c, 'type');
          if (type === 'page') text += '\\PAGEBREAK';
          else if (type !== 'column') text += '\\newline{}';
        } else if (ln === 'drawing') text += this.drawing(c, part);
        else if (ln === 'noBreakHyphen') text += '-';
        else if (ln === 'softHyphen') text += '\\-';
        else if (ln === 'sym') text += '';
      }
      if (!text) return '';
      if (/^(\\includegraphics\[[^\]]*\]\{[^}]*\})+$/.test(text)) return text;
      const cmds = [];
      if (Math.abs(p.size - ctx.size) > 0.05) cmds.push(`\\fontsize{${p.size}}{${(p.size * 1.15).toFixed(2)}}\\selectfont`);
      const fc = this.fontCmd(p.font); if (fc && fc !== ctx.font) cmds.push(fc);
      if (p.bold) cmds.push('\\bfseries');
      if (p.italic) cmds.push('\\itshape');
      if (p.color && p.color !== '000000') cmds.push(`\\color[HTML]{${p.color}}`);
      const wrap = (seg) => {
        if (!seg) return '';
        const b = p.underline ? `\\uline{${seg}}` : seg;
        return cmds.length ? `{${cmds.join('')}{}${b}}` : b;
      };
      return text.split('\\PAGEBREAK').map(wrap).join('\\PAGEBREAK');
    }

    // Tamanho predominante do parágrafo (define a entrelinha)
    paraSize(p, pStyle) {
      const sizes = {};
      Array.from(p.getElementsByTagNameNS(W_NS, 'r')).forEach(r => {
        const len = Array.from(r.getElementsByTagNameNS(W_NS, 't')).reduce((s, t) => s + t.textContent.length, 0);
        const s = this.runProps(kid(r, 'rPr'), pStyle).size;
        sizes[s] = (sizes[s] || 0) + Math.max(1, len);
      });
      const best = Object.entries(sizes).sort((a, b) => b[1] - a[1])[0];
      return best ? num(best[0], 11) : this.runProps(null, pStyle).size;
    }

    plainText(el) {
      let s = '';
      Array.from(el.getElementsByTagNameNS(W_NS, '*')).forEach(n => {
        if (n.localName === 't') s += n.textContent;
        else if (n.localName === 'tab') s += ' ';
      });
      return s.replace(/\s+/g, ' ').trim();
    }

    // ----- parágrafos -----
    paragraph(p, part, opts = {}) {
      const pPr = kid(p, 'pPr');
      const pp = this.paraProps(pPr);
      const size = this.paraSize(p, pp.style);
      const baseFont = this.fontCmd(this.runProps(null, pp.style).font);
      const ctx = { size, font: baseFont, field: null, inToc: false };
      let content = this.runsToLatex(Array.from(p.childNodes), pp.style, part, ctx).trim();
      const hasContent = content.replace(/\\PAGEBREAK/g, '').length > 0;
      // Espaços muito grandes (contracapa) viram espaço flexível proporcional: a página não transborda
      const vsp = (v) => (v > 72 && !opts.inTable ? `\\vspace{\\stretch{${(v / 100).toFixed(2)}}}` : `\\vspace{${pt(v)}}`);
      const lineFactor = pp.lineRule === 'auto' ? pp.line / 240 : 1;
      const baseline = pp.lineRule === 'auto' ? size * 1.15 * lineFactor : Math.max(pp.line / 20, size);
      const align = pp.jc === 'center' ? '\\centering' : pp.jc === 'right' || pp.jc === 'end' ? '\\raggedleft' : pp.jc === 'left' || pp.jc === 'start' ? '\\raggedright' : '';
      const pieces = content.split('\\PAGEBREAK');
      const out = [];
      const before = opts.noSpace ? 0 : pp.before / 20;
      const after = opts.noSpace || opts.last ? 0 : pp.after / 20;
      pieces.forEach((piece, idx) => {
        if (idx > 0) out.push('\\newpage');
        const txt = piece.trim();
        if (!txt && pieces.length > 1) return;
        const isHeading = pp.outline >= 0 && txt && !opts.inTable;
        let pre = '';
        if (isHeading) {
          const level = ['section', 'subsection', 'subsubsection'][Math.min(pp.outline, 2)];
          pre = `\\needspace{6\\baselineskip}\\phantomsection\\addcontentsline{toc}{${level}}{${esc(this.plainText(p))}}`;
        }
        if (pp.style === 'Caption' && txt && !opts.inTable) {
          const plain = this.plainText(p);
          const instr = Array.from(p.getElementsByTagNameNS(W_NS, 'fldSimple')).map(f => wattr(f, 'instr')).join(' ') +
            Array.from(p.getElementsByTagNameNS(W_NS, 'instrText')).map(t => t.textContent).join(' ');
          const kind = /SEQ\s+Tabela/i.test(instr) || /^Tabela\b/i.test(plain) ? 'lot' : /SEQ\s+Figura/i.test(instr) || /^Figura\b/i.test(plain) ? 'lof' : '';
          if (kind) pre += `\\needspace{8\\baselineskip}\\phantomsection\\addcontentsline{${kind}}{${kind === 'lot' ? 'table' : 'figure'}}{${esc(plain)}}`;
        }
        const skipBefore = before > 0 && idx === 0 ? vsp(before) : '';
        const indent = [];
        if (pp.indLeft) indent.push(`\\leftskip=${pt(pp.indLeft / 20)}`);
        if (pp.indRight) indent.push(`\\rightskip=${pt(pp.indRight / 20)}`);
        const first = pp.firstLine > 0 ? `\\hspace*{${pt(pp.firstLine / 20)}}` : '';
        const body = txt || (opts.inTable ? '' : '\\mbox{}');
        if (!body) return;
        const fs = `\\fontsize{${size}}{${baseline.toFixed(2)}}\\selectfont`;
        out.push(`${skipBefore}{${pre}${baseFont}${fs}${align}${indent.join('')}\\noindent{}${first}${body}\\par}${pp.keepNext && !opts.inTable ? '\\nopagebreak' : ''}`);
      });
      if (after > 0 && (hasContent || !opts.inTable)) out.push(vsp(after));
      return out.join('\n');
    }

    // ----- tabelas -----
    cellBorder(tcPr, side, fallback) {
      const b = kid(kid(tcPr, 'tcBorders'), side);
      const src = b || fallback;
      if (!src) return null;
      const val = wattr(src, 'val');
      if (!val || /^(none|nil)$/i.test(val)) return null;
      return { size: Math.max(0.4, num(wattr(src, 'sz'), 4) / 8), color: hex(wattr(src, 'color')) || '000000' };
    }

    table(tbl, part, opts = {}) {
      const tblPr = kid(tbl, 'tblPr');
      const grid = kids(kid(tbl, 'tblGrid'), 'gridCol').map(g => num(wattr(g, 'w')));
      const rows = kids(tbl, 'tr');
      if (!rows.length) return '';
      const tb = kid(tblPr, 'tblBorders');
      const tblB = (side) => kid(tb, side);
      // Matriz de células: { tc, col, span, vm: 'restart'|'continue'|'' }
      const matrix = rows.map(tr => {
        let col = 0;
        return kids(tr, 'tc').map(tc => {
          const tcPr = kid(tc, 'tcPr');
          const span = Math.max(1, num(wattr(kid(tcPr, 'gridSpan'), 'val'), 1));
          const vmEl = kid(tcPr, 'vMerge');
          const vm = vmEl ? (wattr(vmEl, 'val') === 'restart' ? 'restart' : 'continue') : '';
          const cell = { tc, tcPr, col, span, vm };
          col += span;
          return cell;
        });
      });
      const ncols = Math.max(grid.length, ...matrix.map(r => r.reduce((s, c) => s + c.span, 0)));
      // Larguras: percentuais/dxa da primeira linha que cubra todas as colunas; senão, a grade
      const widths = new Array(ncols).fill(0);
      const tblW = kid(tblPr, 'tblW');
      const tblWType = wattr(tblW, 'type');
      let unit = 'frac';
      const cellW = (c) => {
        const w = kid(c.tcPr, 'tcW');
        const type = wattr(w, 'type');
        const v = wattr(w, 'w');
        if (type === 'pct') return { v: String(v).includes('%') ? num(v) / 100 : num(v) / 5000, u: 'frac' };
        if (type === 'dxa' && num(v) > 0) return { v: num(v) / 20, u: 'pt' };
        return null;
      };
      const all = matrix.flat().map(c => ({ c, w: cellW(c) })).filter(x => x.w);
      if (all.length) {
        unit = all.some(x => x.w.u === 'pt') && !all.some(x => x.w.u === 'frac') ? 'pt' : 'frac';
        all.filter(x => x.w.u === unit && x.c.span === 1).forEach(x => { if (!widths[x.c.col]) widths[x.c.col] = x.w.v; });
        all.filter(x => x.w.u === unit && x.c.span > 1).forEach(x => {
          const cols = Array.from({ length: x.c.span }, (_, k) => x.c.col + k).filter(k => k < ncols);
          const known = cols.reduce((s, k) => s + (widths[k] || 0), 0);
          const unknown = cols.filter(k => !widths[k]);
          if (unknown.length) unknown.forEach(k => { widths[k] = Math.max(0, x.w.v - known) / unknown.length; });
        });
        const knownVals = widths.filter(Boolean);
        if (knownVals.length && knownVals.length < ncols) {
          const rest = unit === 'frac'
            ? Math.max(0.02, 1 - knownVals.reduce((a, b) => a + b, 0)) / (ncols - knownVals.length)
            : knownVals.reduce((a, b) => a + b, 0) / knownVals.length;
          for (let i = 0; i < ncols; i++) if (!widths[i]) widths[i] = rest;
        }
      }
      if (!widths.some(Boolean) || widths.some(w => !w)) {
        const gsum = grid.reduce((s, g) => s + g, 0);
        const real = gsum > ncols * 150;
        for (let i = 0; i < ncols; i++) widths[i] = real ? (grid[i] || 0) / 20 : 1 / ncols;
        unit = real ? 'pt' : 'frac';
      }
      if (unit === 'frac') { const s = widths.reduce((a, b) => a + b, 0) || 1; for (let i = 0; i < ncols; i++) widths[i] /= s; }
      let tableFrac = 1;
      if (tblWType === 'pct') { const v = wattr(tblW, 'w'); tableFrac = String(v).includes('%') ? num(v, 100) / 100 : num(v, 5000) / 5000; }
      const totalPt = unit === 'pt' ? widths.reduce((a, b) => a + b, 0) : 0;
      const fixedWidthPt = tblWType === 'dxa' ? num(wattr(tblW, 'w')) / 20 : 0;
      // Margens internas das células
      const mar = kid(tblPr, 'tblCellMar');
      const ml = mar ? num(wattr(kid(mar, 'left') || kid(mar, 'start'), 'w'), 108) / 20 : 5.4;
      const mr = mar ? num(wattr(kid(mar, 'right') || kid(mar, 'end'), 'w'), 108) / 20 : 5.4;
      const sep = (ml + mr) / 2;
      const colWidth = (col, span) => {
        let w = 0;
        for (let i = col; i < col + span; i++) w += widths[i];
        if (unit === 'pt') {
          const scale = fixedWidthPt && totalPt ? fixedWidthPt / totalPt : 1;
          return `\\dimexpr${pt(w * scale)}-${pt(2 * sep)}\\relax`;
        }
        return `\\dimexpr${(w * tableFrac).toFixed(4)}\\linewidth-${pt(2 * sep)}\\relax`;
      };
      // Cabeçalho repetido
      let headerRows = 0;
      while (headerRows < rows.length && kid(kid(rows[headerRows], 'trPr'), 'tblHeader')) headerRows++;
      const nested = !!opts.nested;
      const useLong = !nested && !opts.inHeader && (headerRows > 0 || rows.length > 8);
      // Cobertura por coluna para bordas e mesclagens verticais
      const cover = matrix.map(r => { const a = new Array(ncols).fill(null); r.forEach(c => { for (let i = c.col; i < c.col + c.span && i < ncols; i++) a[i] = c; }); return a; });
      const last = rows.length - 1;
      // Cor e espessura das linhas: uma por tabela, definida antes do ambiente (não pode mudar entre as linhas)
      const rule = { width: 0, color: '' };
      const hBorder = (ri) => { // borda horizontal acima da linha ri (ri = rows.length → abaixo da última)
        const segs = new Array(ncols).fill(false);
        for (let c = 0; c < ncols; c++) {
          const above = ri > 0 ? cover[ri - 1][c] : null;
          const below = ri <= last ? cover[ri][c] : null;
          if (below && below.vm === 'continue') continue;
          const ba = above ? this.cellBorder(above.tcPr, 'bottom', ri - 1 === last ? tblB('bottom') : tblB('insideH')) : null;
          const bb = below ? this.cellBorder(below.tcPr, 'top', ri === 0 ? tblB('top') : tblB('insideH')) : null;
          const b = bb || ba;
          if (b) { segs[c] = true; rule.width = Math.max(rule.width, b.size); if (!rule.color) rule.color = b.color; }
        }
        if (!segs.some(Boolean)) return '';
        if (segs.every(Boolean)) return '\\hline';
        let out = '';
        for (let c = 0; c < ncols; c++) {
          if (!segs[c]) continue;
          let e = c; while (e + 1 < ncols && segs[e + 1]) e++;
          out += `\\cline{${c + 1}-${e + 1}}`;
          c = e;
        }
        return out;
      };
      // Quantas linhas uma célula "restart" ocupa
      const spanDown = (ri, col) => { let n = 1; while (ri + n <= last && cover[ri + n][col] && cover[ri + n][col].vm === 'continue' && cover[ri + n][col].col === col) n++; return n; };
      const lines = [];
      const env = useLong ? 'longtable' : 'tabular';
      const colSpec = Array.from({ length: ncols }, (_, i) => `p{${colWidth(i, 1)}}`).join('');
      for (let ri = 0; ri < rows.length; ri++) {
        const hb = hBorder(ri);
        if (hb) lines.push(hb);
        const trPr = kid(rows[ri], 'trPr');
        const hEl = kid(trPr, 'trHeight');
        const hRule = wattr(hEl, 'hRule');
        const hPt = hEl ? num(wattr(hEl, 'val')) / 20 : 0;
        const cells = matrix[ri].map((c, ci) => {
          const vAlign = wattr(kid(c.tcPr, 'vAlign'), 'val') || 'top';
          const colType = vAlign === 'center' ? 'm' : vAlign === 'bottom' ? 'b' : 'p';
          const left = ci === 0 ? this.cellBorder(c.tcPr, 'left', tblB('left') || tblB('start')) : null;
          const next = matrix[ri][ci + 1];
          const right = this.cellBorder(c.tcPr, 'right', next ? tblB('insideV') : (tblB('right') || tblB('end'))) ||
            (next ? this.cellBorder(next.tcPr, 'left', null) : null);
          const vl = (b) => (b ? `!{\\color[HTML]{${b.color}}\\vrule width ${pt(b.size)}}` : '');
          const shd = kid(c.tcPr, 'shd');
          const fill = hex(wattr(shd, 'fill'));
          const color = fill && fill !== 'FFFFFF' ? `\\cellcolor[HTML]{${fill}}` : '';
          let content = '';
          if (c.vm !== 'continue') content = this.blocks(Array.from(c.tc.childNodes), part, { inTable: true });
          if (c.vm === 'restart') {
            const n = spanDown(ri, c.col);
            c.mergedContent = content; c.mergedRows = n;
            content = '';
            if (n > 1) { for (let k = 1; k < n; k++) { const cont = cover[ri + k][c.col]; if (cont) cont.owner = c; } }
          }
          if (c.vm === 'continue' && c.owner && ri === (matrix.indexOf(matrix.find(r => r.includes(c.owner))) + c.owner.mergedRows - 1)) {
            content = `\\multirow{-${c.owner.mergedRows}}{=}{${c.owner.mergedContent}}`;
          } else if (c.vm === 'restart' && c.mergedRows === 1) content = c.mergedContent;
          if (hRule === 'exact' && hPt > 0) content = `\\parbox[c][${pt(Math.max(1, hPt - 0.6))}][c]{\\linewidth}{${content}}`;
          else if (hPt > 0 && content) content = `\\rule{0pt}{${pt(Math.min(hPt, 200) * 0.7)}}${content}`;
          const spec = `${vl(left)}${colType}{${colWidth(c.col, c.span)}}${vl(right)}`;
          return `\\multicolumn{${c.span}}{${spec}}{${color}${content}}`;
        });
        lines.push(`${cells.join(' & ')} \\\\`);
        if (useLong && headerRows && ri === headerRows - 1) {
          const nb = hBorder(ri + 1);
          if (nb) lines.push(nb);
          lines.push('\\endhead');
        }
      }
      const fb = hBorder(rows.length);
      if (fb) lines.push(fb);
      // Remove a borda duplicada logo após \endhead
      const cleaned = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i - 1] === '\\endhead' && /\\(hline|cline)/.test(lines[i]) && /\\(hline|cline)/.test(lines[i - 2] || '')) continue;
        cleaned.push(lines[i]);
      }
      const pre = `\\setlength{\\tabcolsep}{${pt(sep)}}\\renewcommand{\\arraystretch}{1.15}` +
        `\\arrayrulecolor[HTML]{${rule.color || '000000'}}\\setlength{\\arrayrulewidth}{${pt(rule.width || 0.4)}}`;
      if (env === 'longtable') {
        return `{${pre}\\setlength{\\LTpre}{2pt}\\setlength{\\LTpost}{2pt}\n\\begin{longtable}[c]{@{}${colSpec}@{}}\n${cleaned.join('\n')}\n\\end{longtable}}\\arrayrulecolor{black}`;
      }
      const block = `\\begin{tabular}{@{}${colSpec}@{}}\n${cleaned.join('\n')}\n\\end{tabular}`;
      if (nested || opts.inHeader) return `{${pre}${block}}`;
      return `{${pre}\\par\\noindent\\makebox[\\linewidth][c]{${block}}\\par}\\arrayrulecolor{black}`;
    }

    // ----- índices (TOC do Word → listas do LaTeX) -----
    tocKind(el) {
      const instr = Array.from(el.getElementsByTagNameNS(W_NS, 'instrText')).map(t => t.textContent).join(' ') +
        Array.from(el.getElementsByTagNameNS(W_NS, 'fldSimple')).map(f => wattr(f, 'instr')).join(' ');
      if (!/\bTOC\b/.test(instr)) return '';
      if (/\\c\s+"?Figura/i.test(instr)) return 'lof';
      if (/\\c\s+"?Tabela/i.test(instr)) return 'lot';
      return 'toc';
    }

    blocks(nodes, part, opts = {}) {
      const out = [];
      const elems = nodes.filter(n => n.nodeType === 1 && n.namespaceURI === W_NS);
      for (let i = 0; i < elems.length; i++) {
        const el = elems[i];
        const name = el.localName;
        if (name === 'p') {
          const style = wattr(kid(kid(el, 'pPr'), 'pStyle'), 'val');
          // Sumário/índices estáticos (sem campo TOC): troca o grupo de entradas pela lista do LaTeX
          if (!opts.inTable && /^(TOC\d|TableofFigures)$/.test(style)) {
            let j = i;
            let kind = style.startsWith('TOC') ? 'toc' : '';
            while (j < elems.length && elems[j].localName === 'p' && /^(TOC\d|TableofFigures)$/.test(wattr(kid(kid(elems[j], 'pPr'), 'pStyle'), 'val'))) {
              if (!kind) { const t = this.plainText(elems[j]); kind = /^Tabela/i.test(t) ? 'lot' : 'lof'; }
              j++;
            }
            out.push(`\\reportlist{${kind || 'toc'}}`);
            i = j - 1;
            continue;
          }
          const isLast = opts.inTable && !elems.slice(i + 1).some(e => e.localName === 'p' || e.localName === 'tbl');
          out.push(this.paragraph(el, part, { inTable: opts.inTable, last: isLast }));
        } else if (name === 'tbl') {
          out.push(this.table(el, part, { nested: opts.inTable, inHeader: opts.inHeader }));
        } else if (name === 'sdt') {
          const content = kid(el, 'sdtContent');
          const kind = this.tocKind(el);
          if (kind) {
            const heading = kids(content, 'p').find(p => /TOCHeading/i.test(wattr(kid(kid(p, 'pPr'), 'pStyle'), 'val')) && this.plainText(p));
            if (heading) out.push(this.paragraph(heading, part, {}));
            out.push(`\\reportlist{${kind}}`);
            const tail = kids(content, 'p').slice(-1)[0];
            if (tail && Array.from(tail.getElementsByTagNameNS(W_NS, 'br')).some(b => wattr(b, 'type') === 'page')) out.push('\\newpage');
          } else out.push(this.blocks(Array.from(content ? content.childNodes : []), part, opts));
        }
      }
      return out.filter(Boolean).join('\n');
    }

    // ----- cabeçalhos e rodapés -----
    headerFooter(rid, docRels) {
      if (!rid || !docRels[rid]) return '';
      const target = `word/${docRels[rid].replace(/^\/?word\//, '')}`;
      const bytes = this.files[target];
      if (!bytes) return '';
      const relPath = target.replace(/^word\//, 'word/_rels/') + '.rels';
      const part = { rels: parseRels(this.files[relPath]), dir: 'word' };
      const doc = parseXml(bytes);
      return this.blocks(Array.from(doc.documentElement.childNodes), part, { inHeader: true, inTable: false }).trim();
    }

    // Estimativa da altura do cabeçalho/rodapé (para \headheight)
    estimateHeight(latex) {
      const imgs = [...latex.matchAll(/height=([\d.]+)pt/g)].map(m => num(m[1]));
      const text = (latex.match(/\\par/g) || []).length;
      return Math.max(14, ...imgs.map(h => h + 10), text * 13 + 4);
    }

    sectionGeometry(sectPr) {
      const sz = kid(sectPr, 'pgSz');
      const m = kid(sectPr, 'pgMar');
      const twip = (v, d) => num(v, d) / 20;
      return {
        w: twip(wattr(sz, 'w'), 11906), h: twip(wattr(sz, 'h'), 16838), landscape: wattr(sz, 'orient') === 'landscape',
        top: twip(wattr(m, 'top'), 1440), bottom: twip(wattr(m, 'bottom'), 1440), left: twip(wattr(m, 'left'), 1440), right: twip(wattr(m, 'right'), 1440),
        header: twip(wattr(m, 'header'), 720), footer: twip(wattr(m, 'footer'), 720)
      };
    }

    async convert() {
      this.loadStyles();
      const docBytes = this.files['word/document.xml'];
      if (!docBytes) throw new Error('O arquivo Word não tem word/document.xml.');
      const doc = parseXml(docBytes);
      const body = doc.getElementsByTagNameNS(W_NS, 'body')[0];
      const docRels = parseRels(this.files['word/_rels/document.xml.rels']);
      const part = { rels: docRels, dir: 'word' };
      // Fonte principal do documento
      const mainFont = this.runProps(null, '').font || 'Times New Roman';
      const sansMain = /arial|helvetica|calibri|verdana|segoe|sans/i.test(mainFont);
      // Divide o corpo em seções (o sectPr no pPr do último parágrafo encerra a seção)
      const sections = [];
      let current = [];
      Array.from(body.childNodes).filter(n => n.nodeType === 1 && n.namespaceURI === W_NS).forEach(el => {
        if (el.localName === 'sectPr') { sections.push({ nodes: current, sectPr: el }); current = []; return; }
        const sp = el.localName === 'p' ? kid(kid(el, 'pPr'), 'sectPr') : null;
        current.push(el);
        if (sp) { sections.push({ nodes: current, sectPr: sp }); current = []; }
      });
      if (current.length) sections.push({ nodes: current, sectPr: sections.length ? sections[sections.length - 1].sectPr : null });

      const styles = [];
      const bodyParts = [];
      let prevHead = ''; let prevFoot = '';
      let numbered = false;
      let paper = 'a4paper';
      sections.forEach((sec, idx) => {
        const g = this.sectionGeometry(sec.sectPr);
        const refs = (type) => kids(sec.sectPr, type).find(r => (wattr(r, 'type') || 'default') === 'default');
        const hRef = refs('headerReference'); const fRef = refs('footerReference');
        const head = hRef ? this.headerFooter(hRef.getAttributeNS(R_NS, 'id') || hRef.getAttribute('r:id'), docRels) : prevHead;
        const foot = fRef ? this.headerFooter(fRef.getAttributeNS(R_NS, 'id') || fRef.getAttribute('r:id'), docRels) : prevFoot;
        prevHead = head; prevFoot = foot;
        const styleName = `secao${String.fromCharCode(97 + idx)}`;
        styles.push(`\\fancypagestyle{${styleName}}{\\fancyhf{}\\renewcommand{\\headrulewidth}{0pt}\\renewcommand{\\footrulewidth}{0pt}` +
          `${head ? `\\fancyhead[C]{\\parbox[b]{\\headwidth}{${head}}}` : ''}${foot ? `\\fancyfoot[C]{\\parbox[t]{\\headwidth}{${foot}}}` : ''}}`);
        const headH = head ? this.estimateHeight(head) : 0;
        const footH = foot ? this.estimateHeight(foot) : 0;
        const headsep = head ? Math.max(4, g.top - Math.max(g.header, 0) - headH) : Math.max(1, g.top / 2);
        const footskip = foot ? Math.max(footH + 2, g.bottom - g.footer) : Math.max(1, g.bottom / 2);
        if (idx === 0) paper = `paperwidth=${pt(g.w)},paperheight=${pt(g.h)}`;
        const geo = [`top=${pt(g.top)}`, `bottom=${pt(g.bottom)}`, `left=${pt(g.left)}`, `right=${pt(g.right)}`,
          `headheight=${pt(Math.max(headH, 1))}`, `headsep=${pt(headsep)}`, `footskip=${pt(footskip)}`].join(',');
        // Parágrafos vazios no fim da seção viram páginas em branco no LaTeX: são removidos
        const nodes = sec.nodes.slice();
        while (nodes.length) {
          const lastEl = nodes[nodes.length - 1];
          if (lastEl.localName === 'p' && !this.plainText(lastEl) && !lastEl.getElementsByTagNameNS(W_NS, 'drawing').length &&
            !Array.from(lastEl.getElementsByTagNameNS(W_NS, 'br')).some(b => wattr(b, 'type') === 'page')) nodes.pop();
          else break;
        }
        const pgNum = kid(sec.sectPr, 'pgNumType');
        const start = pgNum ? wattr(pgNum, 'start') : '';
        // \newgeometry não atualiza a largura do cabeçalho/rodapé do fancyhdr
        let opening = `${idx === 0 ? '' : '\\clearpage'}\\newgeometry{${geo}}\\setlength{\\headwidth}{\\textwidth}`;
        if (start) { opening += `\\pagenumbering{arabic}\\setcounter{page}{${num(start, 1)}}`; numbered = true; }
        opening += `\\pagestyle{${styleName}}\\thispagestyle{${styleName}}`;
        bodyParts.push(`% ===== Seção ${idx + 1} =====\n${opening}\n${this.blocks(nodes, part)}`);
      });

      const fontSetup = (family, name) => `\\newfontfamily${name}{${family}}[Extension=.otf,UprightFont=*-regular,BoldFont=*-bold,ItalicFont=*-italic,BoldItalicFont=*-bolditalic]`;
      const tex = `% Relatório CapacitaTE gerado automaticamente a partir do .docx (reportLatexGenerator.js)
% Compila com pdfLaTeX (padrão do Overleaf) ou XeLaTeX. O sumário e os índices usam as páginas reais
% (o Overleaf e o latexmk fazem as passagens necessárias sozinhos).
\\documentclass[11pt]{article}
\\usepackage{iftex}
\\ifPDFTeX
  \\usepackage[T1]{fontenc}
  \\usepackage[utf8]{inputenc}
  \\usepackage{textcomp}
  \\usepackage{tgtermes}
  \\usepackage{tgheros}
  \\newcommand\\fontserif{\\rmfamily}
  \\newcommand\\fontsans{\\sffamily}
  ${sansMain ? '\\renewcommand\\familydefault{\\sfdefault}' : ''}
\\else
  \\usepackage{fontspec}
  \\setmainfont{${sansMain ? 'texgyreheros' : 'texgyretermes'}}[Extension=.otf,UprightFont=*-regular,BoldFont=*-bold,ItalicFont=*-italic,BoldItalicFont=*-bolditalic]
  ${fontSetup('texgyretermes', '\\fontserif')}
  ${fontSetup('texgyreheros', '\\fontsans')}
\\fi
\\usepackage[brazil]{babel}
\\usepackage[${paper}]{geometry}
\\usepackage{graphicx}
\\usepackage[table]{xcolor}
\\usepackage{array,longtable,multirow}
\\usepackage{fancyhdr}
\\usepackage{needspace}
\\usepackage[normalem]{ulem}
\\usepackage{lastpage}
\\usepackage[hidelinks]{hyperref}
\\setlength{\\parindent}{0pt}
\\setlength{\\parskip}{0pt}
\\setlength{\\emergencystretch}{2em}
\\widowpenalty=10000
\\clubpenalty=10000
\\raggedbottom
\\makeatletter
\\renewcommand\\@dotsep{2.5}
\\renewcommand*\\l@section{\\@dottedtocline{1}{0pt}{0pt}}
\\renewcommand*\\l@subsection{\\@dottedtocline{2}{1.5em}{0pt}}
\\renewcommand*\\l@subsubsection{\\@dottedtocline{3}{3em}{0pt}}
\\renewcommand*\\l@figure{\\@dottedtocline{1}{0pt}{0pt}}
\\renewcommand*\\l@table{\\@dottedtocline{1}{0pt}{0pt}}
\\newcommand\\reportlist[1]{\\par\\begingroup\\fontsize{12}{16}\\selectfont\\setlength{\\parskip}{3pt}\\@starttoc{#1}\\endgroup\\par}
\\makeatother
${styles.join('\n')}
\\begin{document}
\\pagenumbering{Alph}
${bodyParts.join('\n\n')}
\\end{document}
`;
      const files = [{ name: 'main.tex', data: tex }];
      for (const [path, name] of this.images) files.push({ name, data: this.files[path] });
      return { tex, files, numbered };
    }
  }

  const README = `Relatório CapacitaTE em LaTeX
==============================

Este projeto foi gerado pelo CapacitaTE a partir do mesmo conteúdo do relatório em Word.
No PDF, o sumário, o índice de figuras e o índice de tabelas saem com as páginas corretas.

Como gerar o PDF
- Overleaf: Novo projeto > Enviar projeto > escolha este .zip e clique em Recompilar.
  Funciona com o compilador padrão (pdfLaTeX) e também com XeLaTeX.
- No computador (TeX Live ou MiKTeX): latexmk main.tex
  (ou rode pdflatex main.tex três vezes).

As fontes usadas são TeX Gyre Termes (equivalente à Times New Roman) e TeX Gyre Heros (equivalente à Arial),
que já vêm com o TeX Live, o MiKTeX e o Overleaf.
`;

  const generator = {
    _internal: { readZip, writeZip, crc32, esc, Converter },

    /** Converte um Blob .docx em { tex, files } */
    async convertDocx(blob) {
      const files = await readZip(await blob.arrayBuffer());
      return new Converter(files).convert();
    },

    async buildProject(training, metrics, chartsData = {}) {
      if (!root.reportDocxGenerator) throw new Error('O gerador do relatório Word não está disponível.');
      const docx = await root.reportDocxGenerator.generateDocxBlob(training, metrics, chartsData);
      if (!docx) throw new Error('Não foi possível gerar o conteúdo do relatório.');
      const { files } = await this.convertDocx(docx);
      files.push({ name: 'latexmkrc', data: '$pdf_mode = 1;\n$postscript_mode = $dvi_mode = 0;\n' });
      files.push({ name: 'LEIA-ME.txt', data: README });
      return writeZip(files);
    },

    // Endereço do compilador: APP_ENV.REPORT_LATEX_URL ou, por padrão, /latex/compile no mesmo servidor do Supabase
    getUrl() {
      const base = String(root.CapacitaTE?.config?.supabase?.url || '').replace(/\/+$/, '');
      const value = String(root.APP_ENV?.REPORT_LATEX_URL || (/^https:\/\//i.test(base) ? `${base}/latex/compile` : '')).trim();
      if (value && !/^https:\/\//i.test(value) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(value)) {
        throw new Error('O endereço do compilador LaTeX deve usar HTTPS.');
      }
      return value;
    },

    // O compilador está instalado e respondendo? (sem ele, o botão baixa o projeto .zip para o Overleaf)
    async isAvailable(url) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(url.replace(/\/compile\/?$/, '/health'), { cache: 'no-store', signal: controller.signal });
        if (!res.ok) return false;
        const data = await res.json();
        return data && data.service === 'capacitate-latex-relatorios';
      } catch (e) {
        return false;
      } finally {
        clearTimeout(timer);
      }
    },

    async compile(zip) {
      const url = this.getUrl();
      if (!url) return null;
      const client = root.CapacitaTE?.auth?.client?.();
      const session = client ? (await client.auth.getSession()).data?.session : null;
      if (!session?.access_token) throw new Error('Entre novamente para gerar o PDF.');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 120000);
      try {
        const response = await fetch(url, {
          method: 'POST', body: zip, redirect: 'error', signal: controller.signal,
          headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/zip' }
        });
        if (!response.ok) {
          const messages = { 401: 'Sessão expirada. Entre novamente.', 403: 'Seu acesso ao compilador não está autorizado.', 413: 'O relatório excede o tamanho aceito pelo servidor.', 422: 'O LaTeX não conseguiu compilar o relatório.', 429: 'O servidor está compilando outro relatório. Tente novamente em instantes.' };
          throw new Error(messages[response.status] || 'Não foi possível gerar o PDF no servidor.');
        }
        const pdf = await response.blob();
        const head = new Uint8Array(await pdf.slice(0, 5).arrayBuffer());
        if (String.fromCharCode(...head) !== '%PDF-') throw new Error('O servidor devolveu um arquivo que não é PDF.');
        return pdf;
      } catch (e) {
        if (e.name === 'AbortError') throw new Error('A compilação do PDF demorou demais. Tente novamente.');
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },

    async generateAndDownload(training, metrics, chartsData = {}) {
      const toast = (m, t) => root.app?.showToast(m, t);
      const zip = await this.buildProject(training, metrics, chartsData);
      const numero = String(training?.number || '').padStart(2, '0');
      const save = (blob, name) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      };
      const url = this.getUrl();
      if (url && await this.isAvailable(url)) {
        toast('Gerando o PDF no servidor (sumário e índices com as páginas reais)...', 'info');
        try {
          const pdf = await this.compile(zip);
          save(pdf, `${numero}CTE_Relatório_V01.pdf`);
          toast('PDF baixado com sumário e índices paginados pelo LaTeX!', 'success');
          return pdf;
        } catch (e) {
          // Falhou no servidor: entrega o projeto para compilar no Overleaf, sem perder o trabalho
          save(zip, `${numero}CTE_Relatório_LaTeX.zip`);
          toast(`${e.message} Baixamos o projeto LaTeX (.zip) para gerar o PDF no Overleaf.`, 'warning');
          return zip;
        }
      }
      save(zip, `${numero}CTE_Relatório_LaTeX.zip`);
      toast('Projeto LaTeX baixado (.zip). Envie para o Overleaf (Novo projeto > Enviar projeto) e clique em Recompilar; veja o LEIA-ME.txt.', 'success');
      return zip;
    }
  };

  root.reportLatexGenerator = generator;
})(typeof window !== 'undefined' ? window : globalThis);
