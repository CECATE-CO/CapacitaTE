/**
 * CapacitaTE - Administração › Certificados (modelo do certificado: texto, cidade, carga horária e assinaturas)
 * Cada "Salvar" cria uma nova versão do modelo (certificate_templates, RPC admin_save_certificate_template, migração
 * 0007). As imagens das assinaturas são tratadas no navegador (fundo transparente, recorte) e guardadas no modelo.
 * Um modelo novo vale só para os certificados emitidos daqui em diante: os já emitidos mantêm a versão com que foram
 * gerados (a assinatura já feita não muda). O modelo inicial já vem com as assinaturas de Daniela e Willer.
 * Versão: v.4.5.6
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
    tpl.signers = (Array.isArray(tpl.signers) ? tpl.signers : []).map(s => Object.assign({ name: '', lines: [], image: '', scale: 1, offsetY: 0 }, s));
    body.textContent = '';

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
      tpl.signers.forEach((s, i) => signersBox.appendChild(signerCard(s, i)));
      addBtn.disabled = tpl.signers.length >= MAX_SIGNERS;
    };
    addBtn.addEventListener('click', () => {
      if (tpl.signers.length >= MAX_SIGNERS) return;
      tpl.signers.push({ name: '', lines: [], image: '', scale: 1, offsetY: 0 });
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
      const offset = el('input', { class: 'form-control', type: 'number', min: '-60', max: '60', step: '1', id: `cert-s${i}-offset`, value: String(Number(s.offsetY) || 0) });
      offset.addEventListener('input', () => { s.offsetY = Math.max(-60, Math.min(60, Number(offset.value) || 0)); });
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
        el('div', { style: 'display:grid; grid-template-columns:1fr 1fr; gap:0.6rem;' }, [
          el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: `cert-s${i}-scale`, text: 'Tamanho (%)' }), scale]),
          el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: `cert-s${i}-offset`, text: 'Subir (−) / descer (+), em pontos' }), offset])
        ])
      ]);
    }

    const signersCard = el('div', { class: 'glass-card', style: 'margin-bottom:1rem;' }, [
      el('div', { class: 'forms-toolbar', style: 'margin-bottom:0.3rem;' }, [el('h3', { style: 'margin:0; font-size:1rem;', text: 'Assinaturas' }), addBtn]),
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.8rem;', text: 'Até 3 assinaturas, da esquerda para a direita. Envie uma foto ou digitalização da assinatura em fundo branco (PNG ou JPG).' }),
      signersBox
    ]);
    drawSigners();

    // ---------- salvar e pré-visualizar ----------
    const collect = () => ({
      body: bodyInput.value.trim(),
      city: cityInput.value.trim(),
      defaultWorkload: workloadInput.value.trim(),
      signers: tpl.signers.map(s => ({ name: String(s.name || '').trim(), lines: (s.lines || []).filter(Boolean), image: s.image || '', scale: Number(s.scale) || 1, offsetY: Number(s.offsetY) || 0 }))
        .filter(s => s.name || s.image)
    });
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
    body.append(textCard, signersCard, actionsCard);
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
