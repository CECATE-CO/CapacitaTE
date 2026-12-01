/**
 * CapacitaTE - Paginação do relatório Word calculada no navegador
 * O Word só sabe as páginas reais quando abre o documento; o sumário e os índices do .docx levam números em cache
 * (campos PAGEREF). Este módulo simula a paginação do Word: monta cada parágrafo e tabela com as mesmas medidas
 * (fonte, largura da área de texto, entrelinha, espaçamentos, recuos, imagens, linhas de tabela, cabeçalho repetido),
 * mede no navegador e distribui pelas páginas com as regras do Word ("manter com o próximo", "manter linhas juntas",
 * quebras de página, linha que não se divide). Depois grava as páginas encontradas nos campos PAGEREF do .docx.
 * É usado quando o finalizador do servidor (scripts/servidor/finalizador-relatorios) não está configurado.
 * Versão: v.4.6.1
 */

(function (root) {
  const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  const PX_TO_PT = 0.75;
  const LINE_FACTOR = 1.15; // altura da linha "simples" do Word para Times New Roman/Arial (ascendente + descendente + entrelinha da fonte)
  const EPS = 0.5;
  // O texto do navegador sai um fio mais largo que o do Word (arredondamento das larguras dos caracteres);
  // sem compensação, alguns parágrafos longos ganham uma linha a mais. Calibrado contra o Word em 316 parágrafos de
  // 4 relatórios: de 1,2% a 2,0% todas as contagens de linhas batem; usa o meio da faixa.
  const WIDTH_SCALE = 1.016;

  const kids = (el, name) => (el ? Array.from(el.childNodes).filter(n => n.nodeType === 1 && n.namespaceURI === W_NS && (!name || n.localName === name)) : []);
  const kid = (el, name) => kids(el, name)[0] || null;
  const wattr = (el, name) => (el ? el.getAttributeNS(W_NS, name) || el.getAttribute('w:' + name) || '' : '');
  const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };

  async function deflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /** Reempacota o .docx (XML comprimido, imagens como estão) */
  async function writeDocx(files, crc32) {
    const enc = new TextEncoder();
    const chunks = []; const central = []; let offset = 0;
    const names = Object.keys(files).sort((a, b) => (a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : 0));
    for (const nameStr of names) {
      const data = files[nameStr];
      if (!data) continue;
      const name = enc.encode(nameStr);
      const compress = /\.(xml|rels)$/i.test(nameStr);
      const body = compress ? await deflateRaw(data) : data;
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, compress ? 8 : 0, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
      chunks.push(new Uint8Array(lh.buffer), name, body);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, compress ? 8 : 0, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + body.length;
    }
    const size = central.reduce((s, c) => s + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    const count = central.length / 2;
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
    return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  class Paginator {
    constructor(files, Converter) {
      this.files = files;
      this.cv = new Converter(files); // reaproveita a leitura de estilos/propriedades do conversor LaTeX
      this.cv.loadStyles();
      this.host = null;
    }

    fontFamily(font) {
      return /arial|helvetica|calibri|verdana|segoe|sans/i.test(font || '') ? 'Arial, "Liberation Sans", Arimo, sans-serif' : '"Times New Roman", "Liberation Serif", Tinos, serif';
    }

    lineHeight(pp, size) {
      if (pp.lineRule === 'exact') return pp.line / 20;
      if (pp.lineRule === 'atLeast') return Math.max(pp.line / 20, size * LINE_FACTOR);
      return size * LINE_FACTOR * (pp.line / 240);
    }

    // Parágrafo → elemento HTML com as mesmas medidas do Word
    paragraphEl(p, widthPt) {
      const pp = this.cv.paraProps(kid(p, 'pPr'));
      const size = this.cv.paraSize(p, pp.style);
      const lh = this.lineHeight(pp, size);
      const base = this.cv.runProps(null, pp.style);
      const el = document.createElement('div');
      const align = pp.jc === 'center' ? 'center' : pp.jc === 'right' || pp.jc === 'end' ? 'right' : pp.jc === 'both' || pp.jc === 'distribute' ? 'justify' : 'left';
      el.style.cssText = `box-sizing:border-box;width:${widthPt * (this.widthScale || WIDTH_SCALE)}pt;margin:0;padding:0 ${Math.max(0, pp.indRight / 20)}pt 0 ${Math.max(0, pp.indLeft / 20)}pt;` +
        `font-family:${this.fontFamily(base.font)};font-size:${size}pt;line-height:${lh}pt;text-align:${align};text-indent:${pp.firstLine / 20}pt;` +
        // white-space normal: como no Word, o espaço onde a linha quebra não ocupa largura (em pre-wrap ocuparia)
        'white-space:normal;overflow-wrap:break-word;word-break:normal;hyphens:manual;font-kerning:none;font-variant-ligatures:none;text-rendering:optimizeSpeed;';
      let hasImage = false; let maxImg = 0; let pageBreak = false; let textAfterBreak = false; let textBeforeBreak = false;
      const add = (node) => {
        for (const n of Array.from(node.childNodes)) {
          if (n.nodeType !== 1 || n.namespaceURI !== W_NS) continue;
          const ln = n.localName;
          if (ln === 'r') {
            const rp = this.cv.runProps(kid(n, 'rPr'), pp.style);
            const span = document.createElement('span');
            span.style.cssText = `font-size:${rp.size}pt;font-weight:${rp.bold ? 700 : 400};font-style:${rp.italic ? 'italic' : 'normal'};font-family:${this.fontFamily(rp.font)};`;
            for (const c of Array.from(n.childNodes)) {
              if (c.nodeType !== 1) continue;
              if (c.localName === 't') { span.appendChild(document.createTextNode(rp.caps ? c.textContent.toUpperCase() : c.textContent)); if (pageBreak) textAfterBreak = true; else textBeforeBreak = true; }
              else if (c.localName === 'tab') { const t = document.createElement('span'); t.style.cssText = 'display:inline-block;width:36pt'; span.appendChild(t); }
              else if (c.localName === 'br') { if (wattr(c, 'type') === 'page') pageBreak = true; else span.appendChild(document.createElement('br')); }
              else if (c.localName === 'drawing') {
                const ext = c.getElementsByTagNameNS(WP_NS, 'extent')[0];
                const w = ext ? num(ext.getAttribute('cx')) / 12700 : 0;
                const h = ext ? num(ext.getAttribute('cy')) / 12700 : 0;
                const img = document.createElement('span');
                img.style.cssText = `display:inline-block;width:${w}pt;height:${h}pt;vertical-align:baseline;`;
                span.appendChild(img);
                hasImage = true; maxImg = Math.max(maxImg, h);
              }
            }
            el.appendChild(span);
          } else if (ln === 'hyperlink' || ln === 'fldSimple' || ln === 'smartTag' || ln === 'ins') add(n);
        }
      };
      add(p);
      if (!el.textContent && !hasImage) el.appendChild(document.createTextNode('​'));
      // A última linha também acomoda a marca de parágrafo (¶), que tem o tamanho da fonte do parágrafo; quando ela é
      // maior que o texto (ex.: células com texto 10 pt e marca 11 pt), o Word aumenta a altura dessa linha.
      const markSize = this.cv.runProps(kid(kid(p, 'pPr'), 'rPr'), pp.style).size;
      const markExtra = hasImage ? 0 : Math.max(0, this.lineHeight(pp, markSize) - lh);
      return { el, pp, size, lh, hasImage, maxImg, pageBreak, textAfterBreak, textBeforeBreak, markExtra };
    }

    // Margem interna padrão das células: a do estilo de tabela padrão do documento, se houver; senão zero
    tableStylePad() {
      if (this.defPad != null) return this.defPad;
      this.defPad = 0;
      const bytes = this.files['word/styles.xml'];
      if (bytes) {
        const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
        const st = Array.from(doc.getElementsByTagNameNS(W_NS, 'style')).find(s => wattr(s, 'type') === 'table' && (wattr(s, 'default') === '1' || wattr(s, 'default') === 'true'));
        const mar = st && st.getElementsByTagNameNS(W_NS, 'tblCellMar')[0];
        const left = mar && (kid(mar, 'left') || kid(mar, 'start'));
        if (left) this.defPad = num(wattr(left, 'w')) / 20;
      }
      return this.defPad;
    }

    // Largura (pt) da maior palavra da célula, com a fonte de cada trecho
    longestWord(tc) {
      if (!this.ctx2d) this.ctx2d = document.createElement('canvas').getContext('2d');
      let max = 0;
      Array.from(tc.getElementsByTagNameNS(W_NS, 'p')).forEach(p => {
        const style = wattr(kid(kid(p, 'pPr'), 'pStyle'), 'val');
        Array.from(p.getElementsByTagNameNS(W_NS, 'r')).forEach(r => {
          const rp = this.cv.runProps(kid(r, 'rPr'), style);
          const text = Array.from(r.getElementsByTagNameNS(W_NS, 't')).map(t => t.textContent).join('');
          if (!text.trim()) return;
          this.ctx2d.font = `${rp.italic ? 'italic ' : ''}${rp.bold ? 'bold ' : ''}${rp.size}pt ${this.fontFamily(rp.font)}`;
          text.split(/\s+/).forEach(w => { if (w) max = Math.max(max, this.ctx2d.measureText(w).width * PX_TO_PT); });
        });
      });
      return max;
    }

    measure(el) {
      this.host.appendChild(el);
      const h = el.getBoundingClientRect().height * PX_TO_PT;
      el.remove();
      return h;
    }

    bookmarks(el) {
      return Array.from(el.getElementsByTagNameNS(W_NS, 'bookmarkStart')).map(b => wattr(b, 'name')).filter(n => n && !n.startsWith('_GoBack'));
    }

    paragraphUnit(p, widthPt) {
      const m = this.paragraphEl(p, widthPt);
      let height = this.measure(m.el);
      // Linha só com imagem: no Word ela tem a altura da imagem (sem a descendente da fonte)
      if (m.hasImage && !m.textBeforeBreak && !m.textAfterBreak) height = Math.max(m.maxImg, m.pp.lineRule === 'exact' ? m.lh : 0);
      const lines = Math.max(1, Math.round(height / m.lh));
      const lineH = m.hasImage ? height : height / lines;
      height += m.markExtra;
      return {
        type: 'p', node: p, height, lineH, lines: m.hasImage ? 1 : lines,
        before: m.pp.before / 20, after: m.pp.after / 20, keepNext: m.pp.keepNext, keepLines: !!kid(kid(p, 'pPr'), 'keepLines'),
        pageBreakBefore: !!kid(kid(p, 'pPr'), 'pageBreakBefore') || (m.pageBreak && !m.textBeforeBreak && m.textAfterBreak),
        pageBreakAfter: m.pageBreak && (m.textBeforeBreak || !m.textAfterBreak),
        empty: !m.textBeforeBreak && !m.textAfterBreak && !m.hasImage,
        bookmarks: this.bookmarks(p)
      };
    }

    // Tabela → altura de cada linha (com bordas, margens das células, mesclagens e alturas fixas)
    tableUnit(tbl, widthPt) {
      const tblPr = kid(tbl, 'tblPr');
      const rows = kids(tbl, 'tr');
      const grid = kids(kid(tbl, 'tblGrid'), 'gridCol').map(g => num(wattr(g, 'w')));
      const tblW = kid(tblPr, 'tblW');
      let tableW = widthPt;
      if (wattr(tblW, 'type') === 'dxa') tableW = num(wattr(tblW, 'w')) / 20;
      else if (wattr(tblW, 'type') === 'pct') { const v = wattr(tblW, 'w'); tableW = widthPt * (String(v).includes('%') ? num(v, 100) / 100 : num(v, 5000) / 5000); }
      const mar = kid(tblPr, 'tblCellMar');
      // Sem tblCellMar e sem estilo de tabela no documento (caso do gerador), o Word usa margem interna zero
      // (medido: código "5101258", de 35 pt, cabe numa coluna de 39,5 pt)
      const defPad = this.tableStylePad();
      const padL = mar ? num(wattr(kid(mar, 'left') || kid(mar, 'start'), 'w'), 0) / 20 : defPad;
      const padR = mar ? num(wattr(kid(mar, 'right') || kid(mar, 'end'), 'w'), 0) / 20 : defPad;
      const padT = mar ? num(wattr(kid(mar, 'top'), 'w'), 0) / 20 : 0;
      const padB = mar ? num(wattr(kid(mar, 'bottom'), 'w'), 0) / 20 : 0;
      const tb = kid(tblPr, 'tblBorders');
      // Larguras das colunas (mesma regra do conversor LaTeX: tcW das células; senão a grade)
      const matrix = rows.map(tr => { let col = 0; return kids(tr, 'tc').map(tc => { const tcPr = kid(tc, 'tcPr'); const span = Math.max(1, num(wattr(kid(tcPr, 'gridSpan'), 'val'), 1)); const vmEl = kid(tcPr, 'vMerge'); const c = { tc, tcPr, col, span, vm: vmEl ? (wattr(vmEl, 'val') === 'restart' ? 'restart' : 'continue') : '' }; col += span; return c; }); });
      const ncols = Math.max(grid.length, ...matrix.map(r => r.reduce((s, c) => s + c.span, 0)), 1);
      const widths = new Array(ncols).fill(0);
      matrix.flat().forEach(c => {
        if (c.span !== 1 || widths[c.col]) return;
        const w = kid(c.tcPr, 'tcW'); const t = wattr(w, 'type'); const v = wattr(w, 'w');
        if (t === 'pct') widths[c.col] = tableW * (String(v).includes('%') ? num(v) / 100 : num(v) / 5000);
        else if (t === 'dxa' && num(v) > 0) widths[c.col] = num(v) / 20;
      });
      const known = widths.filter(Boolean);
      if (known.length < ncols) {
        const gsum = grid.reduce((a, b) => a + b, 0);
        if (!known.length && gsum > ncols * 150) grid.forEach((g, i) => { widths[i] = g / 20; });
        else { const rest = Math.max(10, tableW - known.reduce((a, b) => a + b, 0)) / Math.max(1, ncols - known.length); for (let i = 0; i < ncols; i++) if (!widths[i]) widths[i] = rest; }
      }
      // Monta a tabela HTML
      // Sem tblLayout "fixed", o Word usa o ajuste automático: mantém a largura preferida de cada coluna e só alarga
      // a coluna em que uma palavra inteira não cabe (ex.: código IBGE), tirando a diferença das colunas com folga.
      const fixed = wattr(kid(tblPr, 'tblLayout'), 'type') === 'fixed';
      if (!fixed) {
        const minW = new Array(ncols).fill(0);
        matrix.flat().forEach(c => {
          if (c.span !== 1) return;
          const m = kid(c.tcPr, 'tcMar');
          const pad = (m && kid(m, 'left') ? num(wattr(kid(m, 'left'), 'w')) / 20 : padL) + (m && kid(m, 'right') ? num(wattr(kid(m, 'right'), 'w')) / 20 : padR);
          minW[c.col] = Math.max(minW[c.col], this.longestWord(c.tc) + pad + 0.5);
        });
        let deficit = 0;
        for (let i = 0; i < ncols; i++) if (minW[i] > widths[i]) { deficit += minW[i] - widths[i]; widths[i] = minW[i]; }
        if (deficit > 0) {
          const slack = widths.map((w, i) => (minW[i] < w ? w - minW[i] : 0));
          const total = slack.reduce((a, b) => a + b, 0);
          if (total > 0) { const k = Math.min(1, deficit / total); for (let i = 0; i < ncols; i++) widths[i] -= slack[i] * k; }
        }
      }
      const table = document.createElement('table');
      table.style.cssText = `border-collapse:collapse;table-layout:fixed;width:${widths.reduce((a, b) => a + b, 0)}pt;border-spacing:0;`;
      const cg = document.createElement('colgroup');
      widths.forEach(w => { const c = document.createElement('col'); c.style.width = `${w}pt`; cg.appendChild(c); });
      table.appendChild(cg);
      const border = (tcPr, side, fallback) => {
        const b = kid(kid(tcPr, 'tcBorders'), side) || fallback;
        if (!b || /^(none|nil)$/i.test(wattr(b, 'val') || 'none')) return 0;
        return Math.max(0.25, num(wattr(b, 'sz'), 4) / 8);
      };
      const spanDown = (ri, col) => { let n = 1; while (ri + n < rows.length) { const c = matrix[ri + n].find(x => x.col === col); if (c && c.vm === 'continue') n++; else break; } return n; };
      const trs = rows.map((tr, ri) => {
        const row = document.createElement('tr');
        const trPr = kid(tr, 'trPr');
        const hEl = kid(trPr, 'trHeight');
        matrix[ri].forEach(c => {
          if (c.vm === 'continue') return;
          const td = document.createElement('td');
          if (c.span > 1) td.colSpan = c.span;
          if (c.vm === 'restart') td.rowSpan = spanDown(ri, c.col);
          let w = 0; for (let i = c.col; i < c.col + c.span; i++) w += widths[i] || 0;
          const bt = border(c.tcPr, 'top', ri === 0 ? kid(tb, 'top') : kid(tb, 'insideH'));
          const bb = border(c.tcPr, 'bottom', ri === rows.length - 1 ? kid(tb, 'bottom') : kid(tb, 'insideH'));
          const m = kid(c.tcPr, 'tcMar');
          const pl = m && kid(m, 'left') ? num(wattr(kid(m, 'left'), 'w')) / 20 : padL;
          const pr = m && kid(m, 'right') ? num(wattr(kid(m, 'right'), 'w')) / 20 : padR;
          const pt = m && kid(m, 'top') ? num(wattr(kid(m, 'top'), 'w')) / 20 : padT;
          const pb = m && kid(m, 'bottom') ? num(wattr(kid(m, 'bottom'), 'w')) / 20 : padB;
          td.style.cssText = `padding:${pt}pt ${pr}pt ${pb}pt ${pl}pt;vertical-align:top;border-top:${bt}pt solid #000;border-bottom:${bb}pt solid #000;border-left:0;border-right:0;width:${Math.max(1, w - pl - pr)}pt;`;
          const inner = Math.max(4, w - pl - pr);
          kids(c.tc).forEach(b => {
            if (b.localName === 'p') {
              const m2 = this.paragraphEl(b, inner);
              m2.el.style.paddingTop = `${m2.pp.before / 20}pt`;
              m2.el.style.paddingBottom = `${m2.pp.after / 20 + m2.markExtra}pt`;
              if (!fixed) m2.el.style.overflowWrap = 'normal';
              td.appendChild(m2.el);
            } else if (b.localName === 'tbl') {
              const sub = this.tableUnit(b, inner);
              const filler = document.createElement('div');
              filler.style.height = `${sub.rows.reduce((a, r) => a + r, 0)}pt`;
              td.appendChild(filler);
            }
          });
          row.appendChild(td);
        });
        if (hEl) row.dataset.h = String(num(wattr(hEl, 'val')) / 20);
        if (hEl) row.dataset.rule = wattr(hEl, 'hRule') || 'atLeast';
        table.appendChild(row);
        return row;
      });
      this.host.appendChild(table);
      const heights = trs.map(r => {
        let h = r.getBoundingClientRect().height * PX_TO_PT;
        if (r.dataset.h) { const v = num(r.dataset.h); h = r.dataset.rule === 'exact' ? v : Math.max(h, v); }
        return h;
      });
      table.remove();
      let header = 0;
      while (header < rows.length && kid(kid(rows[header], 'trPr'), 'tblHeader')) header++;
      return { type: 'tbl', node: tbl, rows: heights, header, bookmarks: this.bookmarks(tbl) };
    }

    sectionsOf(body) {
      const sections = []; let current = [];
      Array.from(body.childNodes).filter(n => n.nodeType === 1 && n.namespaceURI === W_NS).forEach(el => {
        if (el.localName === 'sectPr') { sections.push({ nodes: current, sectPr: el }); current = []; return; }
        const sp = el.localName === 'p' ? kid(kid(el, 'pPr'), 'sectPr') : null;
        if (el.localName === 'sdt') kids(kid(el, 'sdtContent')).forEach(x => current.push(x));
        else current.push(el);
        if (sp) { sections.push({ nodes: current, sectPr: sp }); current = []; }
      });
      if (current.length) sections.push({ nodes: current, sectPr: sections.length ? sections[sections.length - 1].sectPr : null });
      return sections;
    }

    /** Simula a paginação e devolve { marcador: página (numeração da seção) } */
    paginate(doc) {
      const body = doc.getElementsByTagNameNS(W_NS, 'body')[0];
      const result = {};
      this.host = document.createElement('div');
      this.host.setAttribute('aria-hidden', 'true');
      this.host.style.cssText = 'position:absolute;left:-20000px;top:0;visibility:hidden;pointer-events:none;contain:layout;';
      document.body.appendChild(this.host);
      let pageNo = 0;
      try {
        this.sectionsOf(body).forEach(sec => {
          const g = this.cv.sectionGeometry(sec.sectPr);
          const textW = g.w - g.left - g.right;
          const H = g.h - g.top - g.bottom;
          const pg = kid(sec.sectPr, 'pgNumType');
          const start = pg ? wattr(pg, 'start') : '';
          pageNo = start ? num(start, 1) : pageNo + 1;
          let y = 0;
          let hardTop = true; // início da página por quebra explícita/seção (o espaço "antes" vale)
          const units = sec.nodes.map(n => (n.localName === 'p' ? this.paragraphUnit(n, textW) : n.localName === 'tbl' ? this.tableUnit(n, textW) : null)).filter(Boolean);
          // Parágrafos vazios no fim da seção (marca da quebra de seção) não ocupam página nova
          while (units.length && units[units.length - 1].type === 'p' && units[units.length - 1].empty && !units[units.length - 1].bookmarks.length) units.pop();
          let pendingAfter = 0; // espaço "depois" do bloco anterior (só vale se houver bloco seguinte na mesma página)
          const newPage = (hard) => { pageNo++; y = 0; hardTop = hard; pendingAfter = 0; };
          // Medido no Word (modo 15): entre parágrafos vale o MAIOR entre o "depois" do anterior e o "antes" do
          // seguinte; no topo da página, o "antes" só vale depois de quebra explícita ou início de seção.
          const gapOf = (u) => (y === 0 ? (hardTop ? (u.before || 0) : 0) : Math.max(pendingAfter, u.before || 0));
          const firstPiece = (u) => (u.type === 'tbl' ? u.rows.slice(0, u.header + 1).reduce((a, b) => a + b, 0) : (u.keepLines || u.lines <= 1 ? u.height : u.lineH));
          for (let i = 0; i < units.length; i++) {
            const u = units[i];
            if (u.type === 'p' && u.pageBreakBefore && y > 0) newPage(true);
            if (u.type === 'tbl') {
              const hh = u.rows.slice(0, u.header).reduce((a, b) => a + b, 0);
              const firstRow = u.rows[u.header] || 0;
              const gap = y === 0 ? 0 : pendingAfter;
              if (y > 0 && y + gap + hh + firstRow > H + EPS) newPage(false);
              u.bookmarks.forEach(b => { if (!(b in result)) result[b] = pageNo; });
              if (this.trace) this.trace.push(`${pageNo}\t${(y + (y === 0 ? 0 : pendingAfter) + g.top).toFixed(1)}\t[tabela ${u.rows.map(r => r.toFixed(1)).join(',')}]`);
              y += (y === 0 ? 0 : pendingAfter) + hh + firstRow;
              for (let r = u.header + 1; r < u.rows.length; r++) {
                if (y + u.rows[r] > H + EPS) { newPage(false); y = hh; }
                y += u.rows[r];
              }
              pendingAfter = 0; hardTop = false;
              continue;
            }
            // "Manter com o próximo": do início deste parágrafo até o 1º trecho do bloco seguinte, tudo na mesma página
            if (u.keepNext && y > 0) {
              let need = gapOf(u); let prev = null; let j = i;
              while (j < units.length && units[j].type === 'p' && units[j].keepNext && need <= H) {
                const v = units[j];
                if (prev) need += Math.max(prev.after, v.before);
                need += v.keepLines || v.lines <= 1 ? v.height : v.lineH;
                if (!(v.keepLines || v.lines <= 1) && j > i) break;
                prev = v; j++;
              }
              const next = units[j];
              if (next && prev) need += (next.type === 'tbl' ? prev.after : Math.max(prev.after, next.before || 0)) + firstPiece(next);
              if (need <= H && y + need > H + EPS) newPage(false);
            }
            const unsplit = u.keepLines || u.lines <= 1;
            let gap = gapOf(u);
            if (y > 0 && y + gap + (unsplit ? u.height : u.lineH) > H + EPS) { newPage(false); gap = gapOf(u); }
            u.bookmarks.forEach(b => { if (!(b in result)) result[b] = pageNo; });
            y += gap;
            if (this.trace) this.trace.push(`${pageNo}\t${(y + g.top).toFixed(1)}\t${u.height.toFixed(1)}\t${(u.node.textContent || '').slice(0, 40)}\t${u.lines}`);
            if (unsplit) y += u.height;
            else {
              let remaining = u.lines;
              while (remaining > 0) {
                const fit = Math.max(1, Math.floor((H - y + EPS) / u.lineH));
                if (remaining <= fit) { y += remaining * u.lineH; remaining = 0; } else { remaining -= fit; newPage(false); }
              }
              y += Math.max(0, u.height - u.lines * u.lineH); // marca de parágrafo maior na última linha
            }
            pendingAfter = u.after;
            hardTop = false;
            if (u.pageBreakAfter) newPage(true);
          }
        });
      } finally {
        this.host.remove();
        this.host = null;
      }
      return result;
    }
  }

  // Grava as páginas nos campos PAGEREF (simples e complexos) do document.xml
  function applyPages(doc, pages) {
    let changed = 0;
    const setText = (runs, value) => {
      const ts = runs.flatMap(r => Array.from(r.getElementsByTagNameNS(W_NS, 't')));
      if (!ts.length) return;
      if (ts[0].textContent !== String(value)) changed++;
      ts[0].textContent = String(value);
      ts.slice(1).forEach(t => { t.textContent = ''; });
    };
    Array.from(doc.getElementsByTagNameNS(W_NS, 'fldSimple')).forEach(f => {
      const m = /^\s*PAGEREF\s+(\S+)/i.exec(wattr(f, 'instr'));
      if (m && pages[m[1]] != null) setText(kids(f, 'r'), pages[m[1]]);
    });
    // Campos complexos: begin → instrText "PAGEREF x" → separate → resultado → end
    const runs = Array.from(doc.getElementsByTagNameNS(W_NS, 'r'));
    for (let i = 0; i < runs.length; i++) {
      const instr = runs[i].getElementsByTagNameNS(W_NS, 'instrText')[0];
      const m = instr && /^\s*PAGEREF\s+(\S+)/i.exec(instr.textContent);
      if (!m || pages[m[1]] == null) continue;
      let j = i + 1; while (j < runs.length && !Array.from(runs[j].getElementsByTagNameNS(W_NS, 'fldChar')).some(c => wattr(c, 'fldCharType') === 'separate')) j++;
      const result = []; j++;
      while (j < runs.length && !Array.from(runs[j].getElementsByTagNameNS(W_NS, 'fldChar')).some(c => wattr(c, 'fldCharType') === 'end')) { result.push(runs[j]); j++; }
      setText(result, pages[m[1]]);
      i = j;
    }
    return changed;
  }

  root.reportPagination = {
    /** Recebe o .docx gerado e devolve { blob, pages, changed } com o sumário e os índices paginados */
    async finalize(blob) {
      const internal = root.reportLatexGenerator && root.reportLatexGenerator._internal;
      if (!internal || typeof CompressionStream === 'undefined' || typeof document === 'undefined') return { blob, pages: {}, changed: 0 };
      const files = await internal.readZip(await blob.arrayBuffer());
      const xml = new TextDecoder().decode(files['word/document.xml']);
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) return { blob, pages: {}, changed: 0 };
      if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) { /* segue */ } }
      const pages = new Paginator(files, internal.Converter).paginate(doc);
      const changed = applyPages(doc, pages);
      if (!changed) return { blob, pages, changed };
      let out = new XMLSerializer().serializeToString(doc);
      if (!/^<\?xml/.test(out)) out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + out;
      files['word/document.xml'] = new TextEncoder().encode(out);
      return { blob: await writeDocx(files, internal.crc32), pages, changed };
    },
    _internal: { Paginator, applyPages }
  };
})(typeof window !== 'undefined' ? window : globalThis);
