/**
 * CapacitaTE - Administração › Certificados (modelo do certificado: texto, cidade, carga horária e assinaturas)
 * Cada "Salvar" cria uma nova versão do modelo (certificate_templates, RPC admin_save_certificate_template, migração
 * 0007). As imagens das assinaturas são tratadas no navegador (fundo transparente, recorte) e guardadas no modelo.
 * Um modelo novo vale só para os certificados emitidos daqui em diante: os já emitidos mantêm a versão com que foram
 * gerados (a assinatura já feita não muda). O modelo inicial já vem com as assinaturas de Daniela e Willer.
 * Versão: v.4.5.9
 */

(function () {
  CapacitaTE.adminViews = CapacitaTE.adminViews || {};
  const MAX_SIGNERS = 3;

  CapacitaTE.adminViews.certificados = async function (body) {
    const { el, toast, client, fmtDateTime } = CapacitaTE.adminUI;
    const P = CapacitaTE.certificatePdf;
    const migrationMsg = (err) => {
      const m = (err && err.message) || String(err || '');
      if (/certificate_templates|admin_save_certificate_template|schema cache|does not exist|PGRST20/i.test(m)) return 'A migração 0007 (certificados) ainda não foi aplicada no Supabase. Rode supabase/migrations/0007_certificados.sql no SQL Editor.';
      return m || 'Falha inesperada.';
    };

    const { data: rows, error } = await client().from('certificate_templates').select('*').order('id', { ascending: false }).limit(1);
    // Sem a migração 0007: abre com o modelo padrão para pré-visualizar; só o "Salvar" fica bloqueado
    const noMigration = !!error;
    if (error && !/certificate_templates|schema cache|does not exist|PGRST20|42P01/i.test(error.message || '')) throw new Error(migrationMsg(error));
    const current = rows && rows[0];
    const base0 = current && current.config ? P.DEFAULT_TEMPLATE : await P.defaultTemplate();
    const tpl = JSON.parse(JSON.stringify(Object.assign({}, base0, (current && current.config) || {})));
    tpl.signers = (Array.isArray(tpl.signers) ? tpl.signers : []).map(s => Object.assign({ name: '', lines: [], image: '', scale: 1, offsetX: 0, offsetY: 0, position: null }, s));
    tpl.positions = Object.assign({}, tpl.positions || {});
    body.textContent = '';
    const signerInputs = new Map(); // assinatura → campos de tamanho e ajuste (atualizados ao arrastar na pré-visualização)
    let scheduleRender = () => {};

    // ---------- texto ----------
    const bodyInput = el('textarea', { class: 'form-control', rows: '5', id: 'cert-body', 'aria-label': 'Texto do certificado' });
    bodyInput.value = tpl.body || '';
    const cityInput = el('input', { class: 'form-control', type: 'text', id: 'cert-city', value: tpl.city || '' });
    const workloadInput = el('input', { class: 'form-control', type: 'text', id: 'cert-workload', value: tpl.defaultWorkload || '' });
    const textCard = el('div', { class: 'glass-card', style: 'margin-bottom:1rem;' }, [
      el('h3', { style: 'margin:0 0 0.3rem; font-size:1rem;', text: 'Modelo do certificado' }),
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.8rem;', text: 'O fundo, os logos e o título seguem o modelo do CECATE-CO. O texto abaixo muda para cada pessoa e capacitação.' }),
      el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'cert-body', text: 'Texto' }), bodyInput]),
      el('div', { class: 'admin-muted', style: 'font-size:0.82rem; margin:-0.3rem 0 0.9rem;' }, [
        el('strong', { text: 'Campos automáticos: ' }),
        ...P.VARIABLES_HELP.map(([k, d], i) => el('span', {}, [el('code', { text: k }), ` ${d}${i < P.VARIABLES_HELP.length - 1 ? ' · ' : ''}`]))
      ]),
      el('div', { style: 'display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:0.8rem;' }, [
        el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: 'cert-city', text: 'Cidade da emissão' }), cityInput]),
        el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: 'cert-workload', text: 'Carga horária quando a capacitação não informa' }), workloadInput])
      ]),
      el('p', { class: 'admin-muted', style: 'margin:0.7rem 0 0; font-size:0.82rem;', text: 'A data da emissão é o último dia da capacitação. A carga horária vem do cadastro da capacitação (Etapa 1).' })
    ]);

    // ---------- assinaturas ----------
    const signersBox = el('div', { class: 'cert-signers' });
    const addBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Adicionar assinatura' });
    const drawSigners = () => {
      signersBox.textContent = '';
      signerInputs.clear();
      tpl.signers.forEach((s, i) => signersBox.appendChild(signerCard(s, i)));
      addBtn.disabled = tpl.signers.length >= MAX_SIGNERS;
      scheduleRender();
    };
    addBtn.addEventListener('click', () => {
      if (tpl.signers.length >= MAX_SIGNERS) return;
      tpl.signers.push({ name: '', lines: [], image: '', scale: 1, offsetX: 0, offsetY: 0, position: null });
      drawSigners();
    });

    function signerCard(s, i) {
      const name = el('input', { class: 'form-control', type: 'text', id: `cert-s${i}-name`, value: s.name || '' });
      name.addEventListener('input', () => { s.name = name.value; });
      const lines = el('textarea', { class: 'form-control', rows: '3', id: `cert-s${i}-lines` });
      lines.value = (Array.isArray(s.lines) ? s.lines : []).join('\n');
      lines.addEventListener('input', () => { s.lines = lines.value.split('\n').map(v => v.trim()).filter(Boolean).slice(0, 4); });
      const preview = el('div', { class: 'cert-sign-preview' }, s.image ? el('img', { src: s.image, alt: `Assinatura de ${s.name || 'quem assina'}` }) : el('span', { text: 'Sem imagem da assinatura' }));
      const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', style: 'display:none;', id: `cert-s${i}-file` });
      file.addEventListener('change', async () => {
        const f = file.files && file.files[0];
        if (!f) return;
        if (f.size > 15 * 1024 * 1024) { toast('A imagem passa de 15 MB. Use um arquivo menor.', 'warning'); return; }
        try {
          s.image = await P.processSignature(f);
          toast('Assinatura carregada: o fundo branco foi removido e as bordas recortadas. Salve o modelo para valer.', 'success');
          drawSigners();
        } catch (err) { toast(err.message || 'Não foi possível ler a imagem.', 'error'); }
      });
      const scale = el('input', { class: 'form-control', type: 'number', min: '30', max: '250', step: '5', id: `cert-s${i}-scale`, value: String(Math.round((Number(s.scale) || 1) * 100)) });
      scale.addEventListener('input', () => { s.scale = Math.max(0.3, Math.min(2.5, (Number(scale.value) || 100) / 100)); });
      const offset = el('input', { class: 'form-control', type: 'number', min: '-200', max: '200', step: '0.5', id: `cert-s${i}-offset`, value: String(Number(s.offsetY) || 0) });
      offset.addEventListener('input', () => { s.offsetY = Math.max(-200, Math.min(200, Number(offset.value) || 0)); });
      const offsetX = el('input', { class: 'form-control', type: 'number', min: '-300', max: '300', step: '0.5', id: `cert-s${i}-offsetx`, value: String(Number(s.offsetX) || 0) });
      offsetX.addEventListener('input', () => { s.offsetX = Math.max(-300, Math.min(300, Number(offsetX.value) || 0)); });
      signerInputs.set(s, { offset, offsetX });
      return el('div', { class: 'glass-card cert-signer' }, [
        el('div', { class: 'forms-toolbar', style: 'margin-bottom:0.6rem;' }, [
          el('strong', { text: `Assinatura ${i + 1}` }),
          el('button', { type: 'button', class: 'btn btn-secondary btn-sm admin-danger-btn', text: 'Remover', onclick: () => { tpl.signers.splice(i, 1); drawSigners(); } })
        ]),
        el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: `cert-s${i}-name`, text: 'Nome (como aparece no certificado)' }), name]),
        el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: `cert-s${i}-lines`, text: 'Cargo e instituição (uma linha por linha do certificado, até 4)' }), lines]),
        el('label', { class: 'form-label', text: 'Imagem da assinatura' }),
        preview,
        el('div', { class: 'admin-actions', style: 'margin:0.5rem 0 0.8rem;' }, [
          el('label', { class: 'btn btn-secondary btn-sm', for: `cert-s${i}-file`, text: s.image ? 'Trocar imagem' : 'Enviar imagem' }), file,
          s.image ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Remover imagem', onclick: () => { s.image = ''; drawSigners(); } }) : null
        ]),
        el('div', { style: 'display:grid; grid-template-columns:repeat(3, 1fr); gap:0.6rem;' }, [
          el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: `cert-s${i}-scale`, text: 'Tamanho (%)' }), scale]),
          el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: `cert-s${i}-offsetx`, text: 'Esquerda (−) / direita (+)' }), offsetX]),
          el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: `cert-s${i}-offset`, text: 'Subir (−) / descer (+)' }), offset])
        ]),
        el('p', { class: 'admin-muted', style: 'margin:0.4rem 0 0; font-size:0.8rem;', text: 'Posição da imagem em relação à linha, em pontos. Também dá para arrastar na pré-visualização.' })
      ]);
    }

    const signersCard = el('div', { class: 'glass-card', style: 'margin-bottom:1rem;' }, [
      el('div', { class: 'forms-toolbar', style: 'margin-bottom:0.3rem;' }, [el('h3', { style: 'margin:0; font-size:1rem;', text: 'Assinaturas' }), addBtn]),
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.8rem;', text: 'Até 3 assinaturas, da esquerda para a direita. Envie uma foto ou digitalização da assinatura em fundo branco (PNG ou JPG).' }),
      signersBox
    ]);
    drawSigners();

    // ---------- salvar e pré-visualizar ----------
    const point = (p) => (p && (Number(p.x) || Number(p.y)) ? { x: Number(p.x) || 0, y: Number(p.y) || 0 } : null);
    const collect = () => {
      const positions = {};
      ['body', 'city', 'qr', 'url'].forEach(k => { const p = point(tpl.positions[k]); if (p) positions[k] = p; });
      return {
        body: bodyInput.value.trim(),
        city: cityInput.value.trim(),
        defaultWorkload: workloadInput.value.trim(),
        signers: tpl.signers.map(s => ({ name: String(s.name || '').trim(), lines: (s.lines || []).filter(Boolean), image: s.image || '', scale: Number(s.scale) || 1, offsetX: Number(s.offsetX) || 0, offsetY: Number(s.offsetY) || 0, position: point(s.position) }))
          .filter(s => s.name || s.image),
        positions
      };
    };
    // Assinaturas que aparecem no certificado, na ordem do PDF (as sem nome e sem imagem ficam de fora)
    const visibleSigners = () => tpl.signers.filter(s => String(s.name || '').trim() || s.image);
    const previewBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Visualizar PDF de exemplo' });
    previewBtn.addEventListener('click', async () => {
      const win = window.open('', '_blank');
      previewBtn.disabled = true;
      try {
        const blob = await P.generate(P.sample(collect()));
        const url = URL.createObjectURL(blob);
        if (win) win.location.href = url;
        else { const a = el('a', { href: url, download: 'certificado-exemplo.pdf' }); document.body.appendChild(a); a.click(); a.remove(); }
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (err) { if (win) win.close(); toast(err.message || 'Não foi possível gerar o exemplo.', 'error'); }
      finally { previewBtn.disabled = false; }
    });
    const saveBtn = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Salvar modelo' });
    if (noMigration) { saveBtn.disabled = true; saveBtn.title = 'Rode a migração 0007 no Supabase para salvar.'; }
    saveBtn.addEventListener('click', async () => {
      const cfg = collect();
      if (!cfg.body) return toast('O texto do certificado não pode ficar vazio.', 'warning');
      if (!/\{nome\}/.test(cfg.body)) return toast('O texto precisa ter o campo {nome}.', 'warning');
      if (cfg.signers.some(s => !s.name)) return toast('Informe o nome de cada assinatura.', 'warning');
      saveBtn.disabled = true;
      try {
        const { error: err } = await client().rpc('admin_save_certificate_template', { p_config: cfg });
        if (err) throw err;
        toast('Modelo salvo. Vale para os certificados emitidos daqui em diante; os já emitidos continuam como estão.', 'success');
        CapacitaTE.adminUI.reload('certificados');
      } catch (err) { toast(migrationMsg(err), 'error'); saveBtn.disabled = false; }
    });

    // ---------- pré-visualização com arrastar ----------
    // O PDF de exemplo é gerado de verdade (o mesmo do certificado) e desenhado num canvas pelo pdf.js; por cima, uma
    // alça por elemento (caixas devolvidas por certificatePdf.generate). Arrastar (ou usar as setas do teclado) muda o
    // deslocamento em pontos: template.positions (texto, cidade e data, QR Code, endereço), signers[i].position (bloco
    // da assinatura) e signers[i].offsetX/offsetY (só a imagem da assinatura).
    const PAGE_W = 842; const PAGE_H = 595;
    const stage = el('div', { class: 'cert-stage' });
    const canvas = el('canvas', { class: 'cert-stage-canvas', 'aria-hidden': 'true' });
    const overlay = el('div', { class: 'cert-stage-overlay' });
    const stageMsg = el('div', { class: 'cert-stage-msg', text: 'Gerando a pré-visualização…' });
    stage.append(canvas, overlay, stageMsg);
    const status = el('p', { class: 'admin-muted', style: 'margin:0.5rem 0 0; font-size:0.82rem; min-height:1.2em;', 'aria-live': 'polite' });
    let boxes = [];

    const labelOf = (key) => {
      const m = /^(signer|sig)(\d)$/.exec(key);
      if (m) return `${m[1] === 'sig' ? 'Imagem da assinatura' : 'Assinatura (bloco)'} ${Number(m[2]) + 1}`;
      return { body: 'Texto do certificado', city: 'Cidade e data', qr: 'QR Code', url: 'Endereço de validação' }[key] || key;
    };
    // Lê e grava o deslocamento de cada elemento (y positivo = para baixo)
    const accessor = (key) => {
      const m = /^(signer|sig)(\d)$/.exec(key);
      if (m) {
        const s = visibleSigners()[Number(m[2])];
        if (!s) return null;
        if (m[1] === 'sig') {
          return {
            get: () => ({ x: Number(s.offsetX) || 0, y: Number(s.offsetY) || 0 }),
            set: (p) => {
              s.offsetX = Math.max(-300, Math.min(300, p.x)); s.offsetY = Math.max(-200, Math.min(200, p.y));
              const inp = signerInputs.get(s);
              if (inp) { inp.offsetX.value = String(s.offsetX); inp.offset.value = String(s.offsetY); }
            }
          };
        }
        return { get: () => Object.assign({ x: 0, y: 0 }, s.position || {}), set: (p) => { s.position = { x: p.x, y: p.y }; } };
      }
      return { get: () => Object.assign({ x: 0, y: 0 }, tpl.positions[key] || {}), set: (p) => { tpl.positions[key] = { x: p.x, y: p.y }; } };
    };
    const describe = (key) => {
      const a = accessor(key);
      if (!a) return '';
      const p = a.get();
      const h = p.x ? `${Math.abs(p.x)} pt para a ${p.x > 0 ? 'direita' : 'esquerda'}` : '';
      const v = p.y ? `${Math.abs(p.y)} pt para ${p.y > 0 ? 'baixo' : 'cima'}` : '';
      return `${labelOf(key)}: ${[h, v].filter(Boolean).join(' e ') || 'posição padrão'}.`;
    };
    const snap = (v) => Math.round(v * 2) / 2;

    function placeHandles(focusKey) {
      overlay.textContent = '';
      boxes.forEach(b => {
        const pad = 2;
        const handle = el('button', {
          type: 'button', class: `cert-handle${/^sig/.test(b.key) ? ' cert-handle-sig' : ''}`, 'data-key': b.key,
          title: `${labelOf(b.key)} — arraste ou use as setas (Shift: 10 pt)`, 'aria-label': `${labelOf(b.key)}. Use as setas para mover; Shift move 10 pontos.`
        });
        Object.assign(handle.style, {
          left: `${((b.x - pad) / PAGE_W) * 100}%`, top: `${((b.y - pad) / PAGE_H) * 100}%`,
          width: `${((b.w + pad * 2) / PAGE_W) * 100}%`, height: `${((b.h + pad * 2) / PAGE_H) * 100}%`
        });
        handle.addEventListener('pointerdown', (e) => startDrag(e, b, handle));
        handle.addEventListener('keydown', (e) => {
          const step = e.shiftKey ? 10 : 1;
          const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
          if (!d) return;
          e.preventDefault();
          const a = accessor(b.key); if (!a) return;
          const p = a.get();
          a.set({ x: snap(p.x + d[0]), y: snap(p.y + d[1]) });
          status.textContent = describe(b.key);
          scheduleRender(0, b.key);
        });
        handle.addEventListener('focus', () => { status.textContent = describe(b.key); });
        overlay.appendChild(handle);
      });
      if (focusKey) { const h = overlay.querySelector(`[data-key="${focusKey}"]`); if (h) h.focus({ preventScroll: true }); }
    }

    function startDrag(e, b, handle) {
      if (e.button !== 0) return;
      e.preventDefault();
      const a = accessor(b.key); if (!a) return;
      const start = a.get();
      const rect = stage.getBoundingClientRect();
      const ptPerPx = PAGE_W / rect.width;
      const x0 = e.clientX; const y0 = e.clientY;
      // "Fantasma": recorte do canvas que acompanha o ponteiro; o lugar antigo fica esmaecido até redesenhar
      const k = canvas.width / PAGE_W;
      const ghost = document.createElement('canvas');
      ghost.width = Math.max(1, Math.round(b.w * k)); ghost.height = Math.max(1, Math.round(b.h * k));
      try { ghost.getContext('2d').drawImage(canvas, b.x * k, b.y * k, b.w * k, b.h * k, 0, 0, ghost.width, ghost.height); } catch (err) { /* canvas vazio */ }
      ghost.className = 'cert-ghost';
      Object.assign(ghost.style, { left: `${(b.x / PAGE_W) * 100}%`, top: `${(b.y / PAGE_H) * 100}%`, width: `${(b.w / PAGE_W) * 100}%`, height: `${(b.h / PAGE_H) * 100}%` });
      const veil = el('div', { class: 'cert-veil' });
      Object.assign(veil.style, { left: ghost.style.left, top: ghost.style.top, width: ghost.style.width, height: ghost.style.height });
      overlay.append(veil, ghost);
      handle.classList.add('is-dragging');
      handle.setPointerCapture(e.pointerId);
      let dx = 0; let dy = 0;
      const move = (ev) => {
        dx = snap((ev.clientX - x0) * ptPerPx); dy = snap((ev.clientY - y0) * ptPerPx);
        const t = `translate(${dx / ptPerPx}px, ${dy / ptPerPx}px)`;
        ghost.style.transform = t; handle.style.transform = t;
        const p = { x: snap(start.x + dx), y: snap(start.y + dy) };
        status.textContent = describe(b.key).replace(/:.*$/, `: ${p.x} pt na horizontal, ${p.y} pt na vertical…`);
      };
      const end = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        if (dx || dy) {
          a.set({ x: snap(start.x + dx), y: snap(start.y + dy) });
          status.textContent = describe(b.key);
          scheduleRender(0, b.key);
        } else {
          ghost.remove(); veil.remove(); handle.classList.remove('is-dragging'); handle.focus({ preventScroll: true });
        }
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    }

    // Gera o PDF e desenha (um de cada vez; pedidos durante o desenho viram um só no fim)
    let rendering = false; let again = null; let timer = null;
    async function render(focusKey) {
      if (rendering) { again = focusKey || again || ''; return; }
      if (!window.pdfjsLib) { stageMsg.textContent = 'Pré-visualização indisponível neste navegador: use "Visualizar PDF de exemplo".'; return; }
      rendering = true;
      try {
        const found = [];
        const blob = await P.generate(P.sample(collect()), { boxes: found });
        const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
        try {
          const page = await doc.getPage(1);
          const cssW = stage.clientWidth || 800;
          const scale = Math.min(3, (cssW / PAGE_W) * (window.devicePixelRatio || 1));
          const vp = page.getViewport({ scale });
          const off = document.createElement('canvas');
          off.width = Math.round(vp.width); off.height = Math.round(vp.height);
          await page.render({ canvasContext: off.getContext('2d'), viewport: vp }).promise;
          canvas.width = off.width; canvas.height = off.height;
          canvas.getContext('2d').drawImage(off, 0, 0);
        } finally { doc.destroy(); }
        boxes = found;
        stageMsg.hidden = true;
        placeHandles(focusKey);
      } catch (err) {
        stageMsg.hidden = false;
        stageMsg.textContent = `Não foi possível gerar a pré-visualização: ${err.message || err}`;
      } finally {
        rendering = false;
        if (again !== null) { const k = again; again = null; render(k || undefined); }
      }
    }
    scheduleRender = (delay = 350, focusKey) => { clearTimeout(timer); timer = setTimeout(() => render(focusKey), delay); };
    [textCard, signersCard].forEach(card => card.addEventListener('input', () => scheduleRender()));
    if (window.ResizeObserver) {
      let lastW = 0;
      new ResizeObserver(() => { const w = stage.clientWidth; if (w && Math.abs(w - lastW) > 40) { lastW = w; scheduleRender(250); } }).observe(stage);
    }

    const resetBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Voltar às posições padrão', onclick: () => {
      tpl.positions = {};
      tpl.signers.forEach(s => { s.position = null; s.offsetX = 0; s.offsetY = 0; });
      drawSigners();
      status.textContent = 'Posições padrão restauradas. Salve o modelo para valer.';
    } });
    const previewCard = el('div', { class: 'glass-card', style: 'margin-bottom:1rem;' }, [
      el('div', { class: 'forms-toolbar', style: 'margin-bottom:0.3rem;' }, [el('h3', { style: 'margin:0; font-size:1rem;', text: 'Pré-visualização' }), resetBtn]),
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.8rem;', text: 'Certificado de exemplo com o modelo abaixo. Arraste o texto, a cidade e data, as assinaturas (o bloco inteiro ou só a imagem), o QR Code e o endereço de validação. Clique num elemento e use as setas para o ajuste fino (Shift move 10 pontos). As mudanças valem depois de "Salvar modelo".' }),
      stage, status
    ]);

    const base = CapacitaTE.config.getPublicBaseUrl();
    const publicPage = `${base}/publico/certificado.html`;
    const actionsCard = el('div', { class: 'glass-card' }, [
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.8rem; font-size:0.85rem;', text: 'O modelo salvo vale para os certificados emitidos daqui em diante. Os certificados já emitidos não mudam: continuam com o texto e as assinaturas com que foram gerados.' }),
      el('div', { class: 'admin-actions' }, [previewBtn, saveBtn]),
      el('p', { class: 'admin-muted', style: 'margin:0.9rem 0 0; font-size:0.85rem;' }, [
        current ? `Versão ${current.id}, salva em ${fmtDateTime(current.created_at)}. ` : '',
        'Página pública para baixar os certificados pelo CPF: ', el('a', { href: publicPage, target: '_blank', rel: 'noopener', class: 'cert-link', text: publicPage })
      ])
    ]);

    if (noMigration) {
      body.append(el('div', { class: 'glass-card', style: 'border-left:4px solid var(--accent-amber); margin-bottom:1rem;' }, [
        el('strong', { text: 'Modo de pré-visualização' }),
        el('p', { class: 'admin-muted', style: 'margin:0.3rem 0 0;', text: 'A migração 0007 (certificados) ainda não foi aplicada no Supabase. Você já pode editar o texto, trocar as assinaturas e clicar em "Visualizar PDF de exemplo"; para salvar o modelo, rode supabase/migrations/0007_certificados.sql no SQL Editor.' })
      ]));
    }
    body.append(previewCard, textCard, signersCard, actionsCard);
    scheduleRender(0);
    if (!noMigration) body.append(await allCertificatesCard());
  };

  /**
   * Todos os certificados (todas as capacitações que a pessoa pode ver): busca por nome, CPF ou código,
   * baixar o PDF guardado no Supabase e enviar por e-mail com o PDF anexo (migração 0008).
   */
  async function allCertificatesCard() {
    const { el, toast, client, fmtDateTime } = CapacitaTE.adminUI;
    const S = CapacitaTE.certificateStore;
    const card = el('div', { class: 'glass-card', style: 'margin-top:1rem;' });
    const listBox = el('div');
    const progress = el('p', { class: 'admin-muted', role: 'status', 'aria-live': 'polite', style: 'margin:0.4rem 0 0;' });
    const input = el('input', { class: 'form-control', type: 'search', placeholder: 'Buscar por nome, CPF ou código (mínimo 3 caracteres)', 'aria-label': 'Buscar certificados' });
    const can = (training) => CapacitaTE.can('avaliacao', 'edit', training);
    let rows = [];

    async function load(term) {
      let q = client().from('certificates')
        .select('id, code, cpf, full_name, training_id, email_sent_at, email_status, created_at, pdf_path, pdf_at, trainings(number, polo, uf)')
        .order('created_at', { ascending: false }).limit(200);
      const digits = term.replace(/\D/g, '');
      if (/^[0-9a-f]{8,32}$/i.test(term) && /[a-f]/i.test(term)) q = q.ilike('code', `${term.toLowerCase()}%`);
      else if (digits.length >= 3 && digits.length === term.replace(/[.\-\s]/g, '').length) q = q.like('cpf', `%${digits}%`);
      else if (term.length >= 3) q = q.ilike('full_name', `%${term}%`);
      const { data, error } = await q;
      if (error) throw error;
      const cpfs = [...new Set((data || []).map(x => x.cpf))];
      // Liberado = avaliou na capacitação
      const evals = cpfs.length ? await client().from('evaluations').select('cpf, training_id').in('cpf', cpfs) : { data: [] };
      const ok = new Set((evals.data || []).map(e => `${e.training_id}|${e.cpf}`));
      rows = (data || []).map(x => Object.assign(x, { ok: ok.has(`${x.training_id}|${x.cpf}`) }));
      draw();
    }

    function draw() {
      listBox.textContent = '';
      const trs = rows.map(x => {
        const t = x.trainings || {};
        return el('tr', {}, [
          el('td', { text: x.full_name || '—' }),
          el('td', { text: CapacitaTE.cpf.mask(x.cpf) || '—' }),
          el('td', { text: [t.number ? `${t.number}ª CTE` : '', t.polo ? `${t.polo}${t.uf ? `/${t.uf}` : ''}` : ''].filter(Boolean).join(' – ') || x.training_id }),
          el('td', {}, x.ok ? [el('span', { class: 'cert-status-ok', text: 'Liberado' }), x.pdf_path ? el('span', { class: 'cert-stored', title: `Guardado em ${fmtDateTime(x.pdf_at)}`, text: 'PDF guardado' }) : null] : el('span', { class: 'cert-status-wait', text: 'Aguardando avaliação' })),
          el('td', { class: 'admin-muted', text: x.email_status === 'enviado' ? `Enviado em ${fmtDateTime(x.email_sent_at)}` : '—' }),
          el('td', { class: 'perm-col' }, x.ok ? el('div', { class: 'admin-actions' }, [
            el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Baixar', onclick: async (e) => {
              const btn = e.currentTarget; btn.disabled = true;
              try { await S.download(x, { number: t.number, canStore: can(x.training_id) }); draw(); } catch (err) { toast(err.message || String(err), 'error'); } finally { btn.disabled = false; }
            } }),
            can(x.training_id) ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: x.email_status === 'enviado' ? 'Reenviar e-mail' : 'Enviar e-mail', onclick: async (e) => {
              const btn = e.currentTarget; btn.disabled = true;
              try {
                if (!x.pdf_path) { progress.textContent = 'Guardando o PDF no Supabase...'; await S.ensureStored(x); }
                const r = await S.email([x.code]);
                progress.textContent = '';
                if (r.failed.length) throw new Error(r.failed[0].error);
                x.email_status = 'enviado'; x.email_sent_at = new Date().toISOString();
                toast(`Certificado enviado para ${x.full_name || 'o participante'}.`, 'success');
                draw();
              } catch (err) { progress.textContent = ''; toast(err.message || String(err), 'error'); } finally { btn.disabled = false; }
            } }) : null
          ]) : null)
        ]);
      });
      listBox.append(trs.length
        ? el('div', { class: 'data-table-container', style: 'overflow-x:auto;' }, el('table', { class: 'data-table admin-table' }, [
          el('thead', {}, el('tr', {}, ['Nome', 'CPF', 'Capacitação', 'Situação', 'E-mail', ''].map(h => el('th', { text: h })))),
          el('tbody', {}, trs)]))
        : el('p', { class: 'admin-muted', text: 'Nenhum certificado encontrado.' }));
    }

    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => load(input.value.trim()).catch(err => toast(err.message || String(err), 'error')), 350);
    });
    card.append(
      el('h3', { style: 'margin:0 0 0.3rem; font-size:1rem;', text: 'Todos os certificados' }),
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.8rem;', text: 'Certificados de todas as capacitações (os 200 mais recentes, ou o resultado da busca). Os PDFs ficam guardados no Supabase (Storage); emitir para todos e guardar em lote ficam na Avaliação de cada capacitação.' }),
      input, progress, listBox
    );
    try { await load(''); } catch (err) {
      listBox.append(el('p', { class: 'admin-muted', text: /pdf_path|pdf_at/i.test(err.message || '') ? 'Rode a migração 0008 no Supabase para guardar e listar os PDFs.' : (err.message || String(err)) }));
    }
    return card;
  }
})();
