/**
 * CapacitaTE - Módulo Eventos (webinars, palestras, workshops): cadastro, links de inscrição (passo 1) e presença
 * (passo 2), importação de respostas de planilha, pendências de importação e certificados (migração 0009).
 * O evento é um registro de trainings com kind = 'evento': os formulários, as respostas e os certificados usam as
 * mesmas tabelas e telas das capacitações (CapacitaTE.formModules). O certificado sai na confirmação da presença.
 * Nenhum e-mail automático: envio manual em lote ou individual na seção "Envio por e-mail".
 * Versão: v.4.6.2
 */

(function () {
  const F = CapacitaTE.formModules;
  const { el, toast, client, errMsg } = F;
  const ICON_ATTRS = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const ICON = `<svg ${ICON_ATTRS}><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line><path d="M12 13.5l1.2 2.4 2.6.4-1.9 1.8.5 2.6-2.4-1.3-2.4 1.3.5-2.6-1.9-1.8 2.6-.4z"></path></svg>`;
  const TYPES = ['Webinar', 'Palestra', 'Workshop', 'Seminário', 'Live', 'Curso', 'Outro'];
  const MODALITIES = ['On-line', 'Presencial', 'Híbrido'];
  const FEMININE = ['Palestra', 'Live'];
  const fmtDate = (iso) => (iso ? CapacitaTE.formats.formatDate(iso) : '—');
  const fmtDateTime = (v) => (v ? CapacitaTE.formats.formatDateTime(v) : '—');
  const maskCpf = (c) => CapacitaTE.cpf.mask(c) || '—';

  // "no dia 26 de novembro de 2026" → "26 de novembro de 2026"
  function datesText(startDate, endDate) {
    const P = CapacitaTE.certificatePdf;
    if (!P || !startDate) return '';
    return P.datePhrase({ startDate, endDate: endDate || startDate }).replace(/^(no dia|nos dias|de|em) /, '');
  }

  // Texto padrão do certificado (editável): o nome do evento e a data entram pelos campos {evento} e {data}
  function defaultBody(type, modality) {
    const art = FEMININE.includes(type) ? 'da' : 'do';
    const feito = FEMININE.includes(type) ? 'realizada' : 'realizado';
    const how = modality === 'On-line' ? ' on-line' : modality === 'Híbrido' ? ' em formato híbrido' : '';
    return `Certificamos que {nome} participou ${art} **{evento}**, ${feito}${how} {data}, promovid${FEMININE.includes(type) ? 'a' : 'o'} pelo Centro Colaborador de Apoio ao Transporte Escolar do Centro-Oeste (CECATE-CO), com carga horária total de {carga_horaria}.`;
  }

  function eventFromRow(row) {
    return Object.assign({}, row.data || {}, { id: row.id, kind: 'evento', number: null, polo: '', uf: '', created_at: row.created_at });
  }

  async function loadEvents() {
    const { data, error } = await client().from('trainings').select('*').eq('kind', 'evento').order('created_at', { ascending: false });
    if (error) {
      if (/kind|column/i.test(error.message || '')) throw new Error('A migração 0009 (eventos) ainda não foi aplicada no Supabase.');
      throw error;
    }
    return (data || []).map(eventFromRow);
  }

  async function loadEvent(id) {
    const { data, error } = await client().from('trainings').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return data && data.kind === 'evento' ? eventFromRow(data) : null;
  }

  async function latestTemplate() {
    const { data } = await client().from('certificate_templates').select('config').order('id', { ascending: false }).limit(1);
    if (data && data[0] && data[0].config) return data[0].config;
    return CapacitaTE.certificatePdf.defaultTemplate ? await CapacitaTE.certificatePdf.defaultTemplate() : CapacitaTE.certificatePdf.DEFAULT_TEMPLATE;
  }

  // Formulários do evento: inscrição (passo 1) e presença (passo 2), com o município de todo o Brasil
  async function ensureForms(ev) {
    const defaults = CapacitaTE.formSchema.DEFAULTS;
    const when = datesText(ev.startDate, ev.endDate);
    const common = { municipalities: [], nationalMunicipality: true, contacts: defaults.contacts };
    const wanted = {
      inscricao: Object.assign({}, common, {
        title: `${ev.title} – Inscrição`,
        intro: `O Centro Colaborador de Apoio ao Transporte Escolar da Região Centro-Oeste (CECATE-CO) convida gestores municipais e conselheiros do CACS-FUNDEB para ${FEMININE.includes(ev.eventType) ? 'a' : 'o'} ${ev.title}${when ? `, ${when}` : ''}${ev.modality ? ` (${ev.modality.toLowerCase()})` : ''}, com carga horária de ${ev.workload} hora${Number(ev.workload) === 1 ? '' : 's'}.\n\nComece pelo seu CPF: se você já participou de outra ação do CECATE, seus dados serão preenchidos automaticamente.`,
        allowEdit: true, truthStatement: defaults.truthStatement, maxPerMunicipalityPerCategory: null
      }),
      presenca: Object.assign({}, common, {
        title: `${ev.title} – Lista de Presença`,
        intro: 'Registre sua presença com o CPF. Se você já se inscreveu, basta confirmar seus dados. Ao confirmar a presença, o seu certificado é gerado na hora.'
      })
    };
    const training = Object.assign({}, ev, { number: null, polo: '', uf: '', municipalities: [] });
    const out = {};
    for (const mod of ['inscricao', 'presenca']) {
      const forms = await F.loadForms(mod, ev.id);
      let form = forms.find(f => f.session_key === 'unico') || forms[0];
      if (!form) form = await F.createForm(mod, training, 'unico', wanted[mod]);
      else if (form.config && (form.config.title !== wanted[mod].title || !form.config.nationalMunicipality)) {
        // Nome do evento mudou: acompanha o título (o texto de apresentação editado à mão é mantido)
        await F.updateForm(form, { config: Object.assign({}, form.config, { title: wanted[mod].title, nationalMunicipality: true, municipalities: [] }) });
      }
      out[mod] = form;
    }
    return out;
  }

  // ---------- progresso real (gerar PDFs, importar) ----------
  function progressOverlay(text) {
    const title = el('strong', { text });
    const fill = el('span', { style: 'width:0%;' });
    const pct = el('small', { class: 'busy-pct', text: '0%' });
    const detail = el('small', { class: 'admin-muted', text: 'Aguarde, não feche esta janela.' });
    const card = el('div', { class: 'busy-card glass-card' }, [title, el('div', { class: 'busy-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill), pct, detail]);
    const node = el('div', { class: 'busy-overlay', role: 'status', 'aria-live': 'polite' }, card);
    document.body.appendChild(node);
    return {
      set(done, total, msg) {
        const n = total ? Math.round((done / total) * 100) : 0;
        fill.style.width = `${n}%`; pct.textContent = `${n}% (${done} de ${total})`;
        fill.parentNode.setAttribute('aria-valuenow', String(n));
        if (msg) detail.textContent = msg;
      },
      async finish(message) {
        await new Promise(resolve => {
          const ok = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Continuar', onclick: resolve });
          card.textContent = '';
          card.append(el('div', { class: 'busy-check', 'aria-hidden': 'true', text: '✓' }), el('strong', { text: 'Concluído' }),
            el('p', { class: 'admin-muted', style: 'margin:0.4rem 0 0.8rem; white-space:pre-line;', text: message }), ok);
          node.setAttribute('role', 'alertdialog');
          ok.focus();
        });
        node.remove();
      },
      close() { node.remove(); }
    };
  }

  // ---------- cadastro / edição ----------
  async function renderEditor(container, ev) {
    const isNew = !ev;
    ev = ev || { eventType: 'Webinar', modality: 'On-line', workload: '2', startDate: '', endDate: '', title: '', certificateBody: defaultBody('Webinar', 'On-line') };
    container.textContent = '';
    const input = (id, attrs) => el('input', Object.assign({ class: 'form-control', id }, attrs));
    const type = el('select', { class: 'form-control', id: 'ev-type' }, TYPES.map(t => el('option', { value: t, text: t })));
    type.value = TYPES.includes(ev.eventType) ? ev.eventType : 'Outro';
    const modality = el('select', { class: 'form-control', id: 'ev-modality' }, MODALITIES.map(t => el('option', { value: t, text: t })));
    modality.value = ev.modality || 'On-line';
    const title = input('ev-title', { type: 'text', value: ev.title || '', placeholder: 'Ex.: Webinar Aspectos de Regulação do Transporte Escolar' });
    const start = input('ev-start', { type: 'date', value: ev.startDate || '' });
    const end = input('ev-end', { type: 'date', value: ev.endDate && ev.endDate !== ev.startDate ? ev.endDate : '' });
    const workload = input('ev-workload', { type: 'number', min: '0.5', step: '0.5', value: ev.workload || '' });
    const venue = input('ev-venue', { type: 'text', value: ev.locationVenue || '', placeholder: 'Opcional (presencial ou híbrido)' });
    const body = el('textarea', { class: 'form-control', id: 'ev-body', rows: '4' });
    body.value = ev.certificateBody || defaultBody(type.value, modality.value);
    let bodyTouched = !isNew;
    body.addEventListener('input', () => { bodyTouched = true; });
    const refreshBody = () => { if (!bodyTouched) body.value = defaultBody(type.value, modality.value); };
    type.addEventListener('change', refreshBody);
    modality.addEventListener('change', refreshBody);

    const collect = () => ({
      eventType: type.value, title: title.value.trim().replace(/\s+/g, ' '), modality: modality.value,
      startDate: start.value, endDate: end.value || start.value, workload: String(workload.value || '').replace(',', '.'),
      locationVenue: venue.value.trim(), certificateBody: body.value.trim(),
      datesFormatted: datesText(start.value, end.value || start.value)
    });
    const validate = (d) => {
      if (!d.title) return 'Informe o nome do evento.';
      if (!d.startDate) return 'Informe a data do evento.';
      if (d.endDate < d.startDate) return 'A data de término é anterior à de início.';
      if (!(Number(d.workload) > 0)) return 'Informe a carga horária em horas.';
      if (!/\{nome\}/.test(d.certificateBody)) return 'O texto do certificado precisa ter o campo {nome}.';
      return '';
    };

    const preview = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Visualizar PDF de exemplo', onclick: async () => {
      const d = collect();
      const problem = validate(d);
      if (problem) return toast(problem, 'warning');
      const win = window.open('', '_blank');
      try {
        const tpl = Object.assign({}, await latestTemplate(), { body: d.certificateBody });
        const blob = await CapacitaTE.certificatePdf.generate({
          code: '0123456789abcdef0123456789abcdef', full_name: 'Nome Completo da Pessoa Participante',
          training: { kind: 'evento', title: d.title, startDate: d.startDate, endDate: d.endDate, workload: d.workload }, template: tpl
        });
        const url = URL.createObjectURL(blob);
        if (win) win.location.href = url; else { const a = el('a', { href: url, download: 'certificado-exemplo.pdf' }); document.body.appendChild(a); a.click(); a.remove(); }
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (err) { if (win) win.close(); toast(errMsg(err), 'error'); }
    } });

    const save = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: isNew ? 'Cadastrar evento e gerar os links' : 'Salvar alterações', onclick: async () => {
      const d = collect();
      const problem = validate(d);
      if (problem) return toast(problem, 'warning');
      save.disabled = true;
      try {
        const { data: id, error } = await client().rpc('admin_save_event', { p_id: isNew ? null : ev.id, p_data: d });
        if (error) throw error;
        const saved = await loadEvent(id);
        await ensureForms(saved);
        toast(isNew ? 'Evento cadastrado. Os links de inscrição e de presença já estão abertos.' : 'Evento atualizado.', 'success');
        window.location.hash = `eventos/${id}`;
      } catch (err) {
        toast(errMsg(err), 'error');
        save.disabled = false;
      }
    } });

    const help = CapacitaTE.certificatePdf.VARIABLES_HELP.filter(([k]) => ['{nome}', '{evento}', '{data}', '{carga_horaria}', '**texto**'].includes(k));
    const group = (label, node, hint) => el('div', { class: 'form-group', style: 'margin:0;' }, [el('label', { class: 'form-label', for: node.id, text: label }), node, hint ? el('small', { class: 'admin-muted', text: hint }) : null]);
    container.append(
      el('div', { class: 'forms-header' }, [
        el('div', {}, [
          el('h2', { style: 'margin:0; display:flex; align-items:center; gap:0.5rem;' }, [el('span', { class: 'forms-header-icon', html: ICON }), isNew ? 'Novo evento' : 'Editar evento']),
          el('p', { style: 'color:var(--text-secondary); margin:0.25rem 0 0;', text: 'Webinars, palestras e workshops: inscrição, presença e certificado pelo CPF.' })
        ]),
        el('a', { class: 'btn btn-secondary btn-sm', href: isNew ? '#eventos' : `#eventos/${ev.id}`, text: 'Voltar' })
      ]),
      el('div', { class: 'glass-card' }, [
        el('div', { style: 'display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:0.8rem; margin-bottom:0.9rem;' }, [
          group('Tipo de evento', type), group('Modalidade', modality), group('Data (início)', start), group('Data de término', end, 'Só se durar mais de um dia'),
          group('Carga horária (horas)', workload)
        ]),
        el('div', { style: 'display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:0.8rem; margin-bottom:0.9rem;' }, [
          group('Nome do evento', title, 'Aparece nos formulários, no certificado (campo {evento}) e em "Meus certificados".'),
          group('Local', venue)
        ]),
        group('Texto do certificado', body),
        el('p', { class: 'admin-muted', style: 'font-size:0.82rem; margin:0.4rem 0 0.9rem;' }, [
          el('strong', { text: 'Campos automáticos: ' }),
          ...help.map(([k, d], i) => el('span', {}, [el('code', { text: k }), ` ${d}${i < help.length - 1 ? ' · ' : ''}`]))
        ]),
        el('p', { class: 'admin-muted', style: 'font-size:0.82rem; margin:0 0 0.9rem;', text: 'Fundo, logos e assinaturas vêm do modelo de Administração › Certificados. O certificado é gerado na confirmação da presença.' }),
        el('div', { class: 'admin-actions' }, [preview, save])
      ])
    );
  }

  // ---------- lista ----------
  async function renderList(container) {
    container.textContent = '';
    const canEdit = CapacitaTE.can('eventos', 'edit');
    container.append(el('div', { class: 'forms-header' }, [
      el('div', {}, [
        el('h2', { style: 'margin:0; display:flex; align-items:center; gap:0.5rem;' }, [el('span', { class: 'forms-header-icon', html: ICON }), 'Eventos']),
        el('p', { style: 'color:var(--text-secondary); margin:0.25rem 0 0;', text: 'Webinars, palestras e workshops do Transporte Escolar. O participante consulta e baixa o certificado pelo CPF, junto com os das capacitações.' })
      ]),
      canEdit ? el('a', { class: 'btn btn-primary btn-sm', href: '#eventos/novo', text: 'Novo evento' }) : null
    ]));
    const box = el('div', { class: 'glass-card' }, el('p', { class: 'admin-muted', text: 'Carregando...' }));
    container.append(box);
    try {
      const events = await loadEvents();
      const counts = {};
      if (events.length) {
        const { data } = await client().from('certificates').select('training_id').in('training_id', events.map(e => e.id));
        (data || []).forEach(c => { counts[c.training_id] = (counts[c.training_id] || 0) + 1; });
      }
      box.textContent = '';
      const rows = events.map(e => el('tr', {}, [
        el('td', {}, el('a', { href: `#eventos/${e.id}`, class: 'cert-link', text: e.title || '(sem nome)' })),
        el('td', { text: e.eventType || '—' }),
        el('td', { text: e.datesFormatted || fmtDate(e.startDate) }),
        el('td', { text: e.modality || '—' }),
        el('td', { class: 'perm-col', text: `${e.workload || '—'} h` }),
        el('td', { class: 'perm-col', text: String(counts[e.id] || 0) })
      ]));
      box.append(F.table(['Evento', 'Tipo', 'Data', 'Modalidade', 'Carga horária', 'Certificados'], rows, 'Nenhum evento cadastrado ainda. Use "Novo evento".'));
    } catch (err) {
      box.textContent = '';
      box.append(el('p', { class: 'auth-message-error', text: errMsg(err) }));
    }
  }

  // ---------- página do evento ----------
  const TABS = [
    { key: 'resumo', title: 'Resumo e certificados' },
    { key: 'inscricao', title: 'Passo 1 · Inscrição' },
    { key: 'presenca', title: 'Passo 2 · Presença' },
    { key: 'importar', title: 'Importar planilha' },
    { key: 'pendencias', title: 'Pendências' },
    { key: 'email', title: 'Envio por e-mail' }
  ];

  async function renderEvent(container, id, tab) {
    container.textContent = '';
    container.append(el('p', { class: 'admin-muted', text: 'Carregando...' }));
    let ev;
    try { ev = await loadEvent(id); } catch (err) { container.textContent = ''; container.append(el('p', { class: 'auth-message-error', text: errMsg(err) })); return; }
    container.textContent = '';
    if (!ev) { container.append(el('div', { class: 'glass-card' }, el('p', { class: 'auth-message-error', text: 'Evento não encontrado.' }))); return; }
    const canEdit = CapacitaTE.can('eventos', 'edit', ev.id);
    tab = TABS.some(t => t.key === tab) ? tab : 'resumo';

    let forms = {};
    try { forms = canEdit ? await ensureForms(ev) : {}; } catch (err) { toast(errMsg(err), 'error'); }
    const { count: pending } = await client().from('import_issues').select('id', { count: 'exact', head: true }).eq('training_id', ev.id).eq('status', 'pendente');

    container.append(
      el('div', { class: 'forms-header' }, [
        el('div', {}, [
          el('h2', { style: 'margin:0; display:flex; align-items:center; gap:0.5rem;' }, [el('span', { class: 'forms-header-icon', html: ICON }), ev.title]),
          el('p', { style: 'color:var(--text-secondary); margin:0.25rem 0 0;', text: [ev.eventType, ev.datesFormatted || fmtDate(ev.startDate), ev.modality, `${ev.workload} h`].filter(Boolean).join(' · ') })
        ]),
        el('div', { class: 'admin-actions' }, [
          canEdit ? el('a', { class: 'btn btn-secondary btn-sm', href: `#eventos/${ev.id}/editar`, text: 'Editar evento' }) : null,
          el('a', { class: 'btn btn-secondary btn-sm', href: '#eventos', text: 'Todos os eventos' })
        ])
      ]),
      el('div', { class: 'admin-tabs', role: 'tablist' }, TABS.map(t => el('a', {
        href: `#eventos/${ev.id}/${t.key}`, role: 'tab', 'aria-selected': String(t.key === tab),
        class: `btn btn-sm ${t.key === tab ? 'btn-primary' : 'btn-secondary'}`,
        text: t.key === 'pendencias' && pending ? `${t.title} (${pending})` : t.title
      })))
    );
    const body = el('div');
    container.append(body);
    try {
      if (tab === 'inscricao' || tab === 'presenca') await F.renderEmbedded(tab, body, ev.id);
      else if (tab === 'importar') renderImport(body, ev, canEdit);
      else if (tab === 'pendencias') await renderIssues(body, ev, canEdit);
      else if (tab === 'email') await renderEmail(body, ev, canEdit);
      else await renderSummary(body, ev, forms, canEdit);
    } catch (err) {
      body.textContent = '';
      body.append(el('p', { class: 'auth-message-error', text: errMsg(err) }));
    }
  }

  function linkCard(step, title, form) {
    const url = form ? F.publicUrl(form) : '';
    const copy = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Copiar link', disabled: !url, onclick: async () => {
      try { await navigator.clipboard.writeText(url); toast('Link copiado.', 'success'); } catch (e) { toast(url, 'info'); }
    } });
    return el('div', { class: 'glass-card', style: 'margin:0;' }, [
      el('small', { class: 'admin-muted', text: step }),
      el('h3', { style: 'margin:0.15rem 0 0.4rem; font-size:1rem;', text: title }),
      url ? el('a', { href: url, target: '_blank', rel: 'noopener', class: 'cert-link', style: 'word-break:break-all; font-size:0.85rem;', text: url }) : el('p', { class: 'admin-muted', text: 'Formulário ainda não criado.' }),
      el('div', { class: 'admin-actions', style: 'margin-top:0.6rem;' }, [copy, url ? el('a', { class: 'btn btn-secondary btn-sm', href: url, target: '_blank', rel: 'noopener', text: 'Abrir' }) : null])
    ]);
  }

  async function renderSummary(body, ev, forms, canEdit) {
    const [regs, atts, certsRes] = await Promise.all([
      client().from('registrations').select('id', { count: 'exact', head: true }).eq('training_id', ev.id).eq('status', 'valida'),
      client().from('attendance').select('id', { count: 'exact', head: true }).eq('training_id', ev.id),
      client().rpc('staff_event_certificates', { p_training: ev.id })
    ]);
    if (certsRes.error) throw certsRes.error;
    const pack = certsRes.data || { items: [] };
    const certs = pack.items || [];
    const stored = certs.filter(c => c.pdf_path).length;
    const stat = (label, value) => el('div', { class: 'glass-card', style: 'margin:0; text-align:center;' }, [el('div', { style: 'font-size:1.6rem; font-weight:800;', text: String(value) }), el('small', { class: 'admin-muted', text: label })]);
    body.append(
      el('div', { style: 'display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:0.8rem; margin-bottom:1rem;' }, [
        stat('Inscritos', regs.count || 0), stat('Presenças confirmadas', atts.count || 0), stat('Certificados emitidos', certs.length), stat('PDFs guardados', stored)
      ]),
      el('div', { style: 'display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:0.8rem; margin-bottom:1rem;' }, [
        linkCard('Passo 1', 'Link do formulário de inscrição', forms.inscricao),
        linkCard('Passo 2', 'Link do formulário de presença (gera o certificado)', forms.presenca)
      ])
    );

    // Certificados
    const listBox = el('div');
    let term = '';
    const draw = () => {
      listBox.textContent = '';
      const t = term.toLowerCase();
      const rows = certs.filter(c => !t || `${c.full_name} ${c.cpf} ${c.municipality || ''}`.toLowerCase().includes(t)).map(c => el('tr', {}, [
        el('td', { text: c.full_name || '—' }),
        el('td', { text: maskCpf(c.cpf) }),
        el('td', { text: [c.municipality, c.uf].filter(Boolean).join(' / ') || '—' }),
        el('td', {}, c.pdf_path ? el('span', { class: 'cert-status-ok', text: 'PDF guardado' }) : el('span', { class: 'cert-status-wait', text: 'Gerado ao baixar' })),
        el('td', {}, el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Baixar', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try { await CapacitaTE.certificateStore.download(c, { canStore: canEdit }); } catch (err) { toast(errMsg(err), 'error'); }
          b.disabled = false;
        } }))
      ]));
      listBox.append(F.table(['Nome', 'CPF', 'Município / UF', 'Situação', ''], rows, term ? 'Nada encontrado.' : 'Nenhum certificado ainda: eles são gerados quando a presença é confirmada.'));
    };
    const storeBtn = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: `Gerar e guardar PDFs${certs.length - stored ? ` (${certs.length - stored})` : ''}`, disabled: !canEdit || certs.length === stored, onclick: () => storeAll(ev, pack, () => renderEventRoute(ev.id, 'resumo')) });
    body.append(el('div', { class: 'glass-card forms-section' }, [
      el('div', { class: 'forms-toolbar' }, [el('h3', { class: 'forms-section-title', text: `Certificados (${certs.length})` }), F.searchBox(v => { term = v; draw(); }, 'Buscar por nome, CPF ou município')]),
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.7rem;' }, [
        'O certificado é gerado na confirmação da presença e já fica liberado. O participante baixa em ',
        el('a', { href: `${CapacitaTE.config.getPublicBaseUrl()}/publico/certificado.html`, target: '_blank', rel: 'noopener', class: 'cert-link', text: 'Meus certificados' }),
        ' (CPF + código enviado ao e-mail do cadastro). "Gerar e guardar PDFs" deixa os arquivos prontos no Supabase.'
      ]),
      el('div', { class: 'admin-actions', style: 'margin-bottom:0.7rem;' }, storeBtn),
      listBox
    ]));
    draw();
  }

  // Gera e guarda no Storage os PDFs que faltam (dados de uma chamada só; 3 por vez)
  async function storeAll(ev, pack, after) {
    const todo = (pack.items || []).filter(c => !c.pdf_path);
    if (!todo.length) return toast('Todos os PDFs já estão guardados.', 'info');
    const prog = progressOverlay(`Gerando e guardando ${todo.length} certificado(s)...`);
    let done = 0; let fail = 0; let lastError = '';
    const queue = todo.slice();
    const worker = async () => {
      while (queue.length) {
        const c = queue.shift();
        try {
          const data = { code: c.code, full_name: c.full_name, issued_at: c.issued_at, training: pack.training, template: (pack.templates || {})[String(c.template_id)] || {}, base_url: pack.base_url };
          const blob = await CapacitaTE.certificatePdf.generate(data);
          const path = `${c.training_id}/${c.code}.pdf`;
          const up = await client().storage.from(CapacitaTE.certificateStore.BUCKET).upload(path, blob, { contentType: 'application/pdf', upsert: true });
          if (up.error) throw up.error;
          const saved = await client().rpc('staff_certificate_pdf_saved', { p_code: c.code, p_path: path });
          if (saved.error) throw saved.error;
        } catch (err) { fail++; lastError = errMsg(err); }
        done++;
        prog.set(done, todo.length, fail ? `${fail} falha(s). Última: ${lastError}` : null);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await prog.finish(`${todo.length - fail} PDF(s) guardado(s) no Supabase.${fail ? `\n${fail} falharam (${lastError}). Use o botão de novo para tentar só esses.` : ''}`);
    if (after) after();
  }

  // ---------- importar planilha ----------
  function renderImport(body, ev, canEdit) {
    if (!canEdit) { body.append(el('p', { class: 'admin-muted', text: 'Você não tem permissão para importar respostas.' })); return; }
    const file = el('input', { type: 'file', accept: '.xlsx,.xls,.csv', id: 'ev-import-file', class: 'form-control' });
    const out = el('div');
    file.addEventListener('change', async () => {
      out.textContent = '';
      const f = file.files && file.files[0];
      if (!f) return;
      if (!window.XLSX) return toast('A leitura de planilhas não está disponível nesta página.', 'error');
      try {
        const wb = window.XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const linhas = window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
        const parsed = CapacitaTE.eventImport.parse(linhas, window.IBGE_DATA || []);
        showPreview(out, ev, parsed, f.name);
      } catch (err) { out.append(el('p', { class: 'auth-message-error', text: errMsg(err) })); }
    });
    body.append(el('div', { class: 'glass-card forms-section' }, [
      el('h3', { class: 'forms-section-title', text: 'Importar respostas de planilha (Google Forms)' }),
      el('p', { class: 'admin-muted', text: 'Cada participante entra como inscrito com presença confirmada, e o certificado é emitido na hora. Nenhum e-mail é enviado. A planilha é lida aqui no navegador: só os dados dos participantes vão para o banco.' }),
      el('ul', { class: 'admin-muted', style: 'margin:0.3rem 0 0.9rem 1.1rem; font-size:0.88rem;' }, [
        el('li', { text: 'Colunas reconhecidas pelo nome: carimbo de data/hora, CPF, nome completo, e-mail, telefone, "já está inscrito?", nascimento, município, estado, segmento, cargo e caso de sucesso.' }),
        el('li', { text: 'Respostas repetidas do mesmo CPF são juntadas (vale a mais recente; o que faltar vem da outra).' }),
        el('li', { text: 'CPF inválido não entra: vira pendência com os demais dados, para corrigir depois na aba Pendências.' }),
        el('li', { text: 'Estado vira sigla da UF e o município é conferido com a base do IBGE.' })
      ]),
      el('label', { class: 'form-label', for: 'ev-import-file', text: 'Planilha (.xlsx)' }), file,
      out
    ]));
  }

  function showPreview(out, ev, parsed, fileName) {
    const { rows, issues, stats } = parsed;
    const notFound = rows.filter(r => r.municipio_informado);
    const item = (label, value) => el('li', {}, [el('strong', { text: `${value} ` }), label]);
    const go = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: `Importar ${rows.length} participante(s)${issues.length ? ` e registrar ${issues.length} pendência(s)` : ''}`, disabled: !rows.length && !issues.length, onclick: async () => {
      go.disabled = true;
      const prog = progressOverlay(`Importando ${rows.length} participante(s)...`);
      const total = { imported: 0, existing: 0, rejected: 0, issues: 0, certificates: 0 };
      try {
        const SIZE = 150;
        const chunks = [];
        for (let i = 0; i < rows.length; i += SIZE) chunks.push(rows.slice(i, i + SIZE));
        if (!chunks.length) chunks.push([]);
        for (let i = 0; i < chunks.length; i++) {
          const { data, error } = await client().rpc('admin_import_event', { p_training: ev.id, p_rows: chunks[i], p_issues: i === 0 ? issues : [] });
          if (error) throw error;
          ['imported', 'existing', 'rejected', 'issues'].forEach(k => { total[k] += Number(data[k] || 0); });
          total.certificates = Number(data.certificates || 0);
          prog.set(Math.min(rows.length, (i + 1) * SIZE), rows.length);
        }
        await prog.finish(`${total.imported} participante(s) importado(s) com presença confirmada.\n${total.existing ? `${total.existing} já estavam no evento.\n` : ''}${total.issues ? `${total.issues} pendência(s) registrada(s) (aba Pendências).\n` : ''}${total.certificates} certificado(s) emitido(s) no evento. Nenhum e-mail foi enviado.`);
        renderEventRoute(ev.id, 'resumo');
      } catch (err) {
        prog.close();
        toast(errMsg(err), 'error');
        go.disabled = false;
      }
    } });
    out.append(el('div', { class: 'glass-card', style: 'margin-top:1rem;' }, [
      el('h3', { style: 'margin:0 0 0.5rem; font-size:1rem;', text: `Prévia: ${fileName}` }),
      el('ul', { style: 'margin:0 0 0.8rem 1.1rem;' }, [
        item('linhas de resposta na planilha', stats.lines),
        item(`participantes únicos com CPF válido${stats.merged ? ` (${stats.merged} resposta(s) repetida(s) juntada(s))` : ''}`, stats.unique),
        item('com CPF inválido (viram pendência, com os demais dados)', stats.invalid),
        item(`com município informado${notFound.length ? `; ${notFound.length} não encontrado(s) no IBGE e mantido(s) como digitado(s)` : ', todos conferidos com o IBGE'}`, rows.filter(r => r.municipality).length)
      ]),
      issues.length ? el('details', { style: 'margin-bottom:0.8rem;' }, [
        el('summary', { text: `Ver as ${issues.length} linha(s) com CPF inválido` }),
        F.table(['Linha', 'CPF informado', 'Nome', 'E-mail', 'Telefone'], issues.map(i => el('tr', {}, [
          el('td', { text: String(i.line) }), el('td', { text: i.cpf_informado || '—' }), el('td', { text: i.full_name || '—' }),
          el('td', { text: i.email || '—' }), el('td', { text: F.fmtPhone ? F.fmtPhone(i.phone) : i.phone })
        ])), null, 'table-compact')
      ]) : null,
      notFound.length ? el('details', { style: 'margin-bottom:0.8rem;' }, [
        el('summary', { text: `Ver os ${notFound.length} município(s) não encontrados no IBGE` }),
        el('p', { class: 'admin-muted', text: notFound.map(r => `${r.municipio_informado}${r.uf ? ` (${r.uf})` : ''}`).join(' · ') })
      ]) : null,
      el('p', { class: 'admin-muted', style: 'font-size:0.85rem;', text: 'Quem já tiver presença neste evento não é duplicado. Os dados de quem já está na base de pessoas não são sobrescritos (só completados).' }),
      el('div', { class: 'admin-actions' }, go)
    ]));
  }

  // ---------- pendências ----------
  async function renderIssues(body, ev, canEdit) {
    const { data, error } = await client().from('import_issues').select('*').eq('training_id', ev.id).order('created_at');
    if (error) throw error;
    const open = (data || []).filter(i => i.status === 'pendente');
    const done = (data || []).filter(i => i.status !== 'pendente');
    const rows = open.map(i => {
      const r = i.row_data || {};
      // Começa com o CPF como foi informado (formatado), para a pessoa corrigir o dígito errado
      const typed = String(r.cpf || r.cpf_informado || '').replace(/\D/g, '');
      const cpf = el('input', { class: 'form-control', type: 'text', inputmode: 'numeric', 'aria-label': `CPF correto de ${r.full_name || 'participante'}`, value: (typed.length === 11 ? CapacitaTE.cpf.format(typed) : r.cpf_informado) || '', style: 'min-width:140px;' });
      const fix = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Importar com este CPF', disabled: !canEdit, onclick: async () => {
        const v = cpf.value.replace(/\D/g, '');
        if (!CapacitaTE.cpf.isValid(v)) return toast('CPF inválido. Confira os 11 dígitos.', 'warning');
        fix.disabled = true;
        const { error: err } = await client().rpc('admin_resolve_import_issue', { p_issue: i.id, p_cpf: v });
        if (err) { fix.disabled = false; return toast(errMsg(err), 'error'); }
        toast('Participante importado, com presença e certificado.', 'success');
        renderEventRoute(ev.id, 'pendencias');
      } });
      const dismiss = el('button', { type: 'button', class: 'btn btn-secondary btn-sm admin-danger-btn', text: 'Descartar', disabled: !canEdit, onclick: () => window.app.openConfirmModal({
        title: 'Descartar esta pendência?', msg: `A linha de ${r.full_name || 'participante'} sai da lista de pendências e não gera certificado. Ela continua registrada no histórico.`,
        successTitle: 'Pendência descartada', successMsg: 'A lista será atualizada.',
        onConfirm: async () => {
          const { error: err } = await client().rpc('admin_dismiss_import_issue', { p_issue: i.id });
          if (err) return toast(errMsg(err), 'error');
          renderEventRoute(ev.id, 'pendencias');
        }
      }) });
      return el('tr', {}, [
        el('td', { text: i.reason }),
        el('td', { text: r.cpf_informado || r.cpf || '—' }),
        el('td', { text: r.full_name || '—' }),
        el('td', { text: r.email || '—' }),
        el('td', { text: F.fmtPhone ? F.fmtPhone(r.phone || r.phone2) : (r.phone || '') }),
        el('td', { text: [r.municipality || r.municipio_informado, r.uf].filter(Boolean).join(' / ') || '—' }),
        el('td', { text: fmtDateTime(r.submitted_at) }),
        el('td', {}, cpf),
        el('td', {}, el('div', { class: 'admin-actions' }, [fix, dismiss]))
      ]);
    });
    body.append(el('div', { class: 'glass-card forms-section' }, [
      el('h3', { class: 'forms-section-title', text: `Pendências de importação (${open.length})` }),
      el('p', { class: 'admin-muted', text: 'Linhas que não puderam entrar (por exemplo, CPF inválido), com os dados informados para correr atrás. Corrija o CPF e importe: a pessoa entra como as demais, com presença e certificado.' }),
      F.table(['Motivo', 'CPF informado', 'Nome', 'E-mail', 'Telefone', 'Município / UF', 'Respondeu em', 'CPF correto', ''], rows, 'Nenhuma pendência.')
    ]));
    if (done.length) {
      body.append(el('details', { class: 'glass-card forms-section forms-config' }, [
        el('summary', { text: `Pendências já tratadas (${done.length})` }),
        F.table(['Situação', 'Nome', 'CPF usado', 'Em'], done.map(i => el('tr', {}, [
          el('td', { text: i.status === 'resolvida' ? 'Importada' : 'Descartada' }), el('td', { text: (i.row_data || {}).full_name || '—' }),
          el('td', { text: i.resolved_cpf ? maskCpf(i.resolved_cpf) : '—' }), el('td', { text: fmtDateTime(i.resolved_at) })
        ])), null, 'table-compact')
      ]));
    }
  }

  // ---------- envio manual por e-mail ----------
  const emailJobs = new Set();
  async function renderEmail(body, ev, canEdit) {
    const res = await client().rpc('staff_event_certificates', { p_training: ev.id });
    if (res.error) throw res.error;
    const items = (res.data && res.data.items) || [];
    const validEmail = c => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email || '');
    const controls = [];
    const progress = el('p', { class: 'admin-muted', role: 'status', 'aria-live': 'polite' });
    const results = el('div', { class: 'admin-muted', role: 'status' });
    const summary = el('p', { class: 'admin-muted' });
    const refresh = () => {
      summary.textContent = `${items.length} certificado(s); ${items.filter(validEmail).length} com e-mail válido; ${items.filter(c => c.email_sent_at).length} já enviado(s).`;
      controls.forEach(({ button, cert }) => {
        button.disabled = !canEdit || emailJobs.has(ev.id) || (cert ? !validEmail(cert) : !items.some(c => validEmail(c) && !c.email_sent_at));
        button.textContent = cert ? (cert.email_sent_at ? 'Reenviar e-mail' : 'Enviar e-mail') : `Enviar certificados pendentes (${items.filter(c => validEmail(c) && !c.email_sent_at).length})`;
      });
    };
    async function sendCertificates(selected) {
      if (!canEdit || emailJobs.has(ev.id) || !selected.length) return;
      const message = selected.length === 1
        ? `Enviar o certificado de ${selected[0].full_name} para ${selected[0].email}?`
        : `Enviar ${selected.length} certificados por e-mail, com o PDF anexo?`;
      if (!window.confirm(message)) return;
      emailJobs.add(ev.id);
      refresh();
      results.textContent = '';
      progress.textContent = 'Enviando certificados… Mantenha esta aba aberta.';
      let sent = 0; let failed = 0;
      try {
        const result = await CapacitaTE.certificateStore.email(selected.map(c => c.code), (ok, errors, total) => {
          sent = ok; failed = errors;
          progress.textContent = `${ok + errors} de ${total} processado(s): ${ok} enviado(s), ${errors} falha(s).`;
        });
        result.failed.forEach(f => results.append(el('p', { text: `${f.name || f.code}: ${f.error}` })));
        toast(`${result.sent} e-mail(s) enviado(s); ${result.failed.length} falha(s).`, result.failed.length ? 'warning' : 'success');
      } catch (err) {
        results.textContent = `Envio interrompido após ${sent} envio(s) confirmado(s) e ${failed} falha(s). ${errMsg(err)} Confira a situação antes de tentar novamente.`;
        toast('Envio interrompido. Confira os detalhes na tela.', 'error');
      } finally {
        // Reconsulta o estado persistido, inclusive após falha no meio de um lote.
        try {
          const latest = await client().rpc('staff_event_certificates', { p_training: ev.id });
          if (latest.error) throw latest.error;
          const byCode = new Map(((latest.data && latest.data.items) || []).map(c => [c.code, c]));
          items.forEach(c => Object.assign(c, byCode.get(c.code) || {}));
          rows.forEach(({ cert, status }) => { status.textContent = cert.email_sent_at ? `Enviado em ${fmtDateTime(cert.email_sent_at)}` : validEmail(cert) ? 'Pendente' : 'Sem e-mail válido'; });
          emailJobs.delete(ev.id);
          refresh();
        } catch (err) {
          emailJobs.delete(ev.id);
          results.append(el('p', { text: `Não foi possível atualizar a situação: ${errMsg(err)} Reabra esta aba antes de enviar novamente.` }));
          // Mantém os controles bloqueados até uma nova consulta.
        }
      }
    }
    const batch = el('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => sendCertificates(items.filter(c => validEmail(c) && !c.email_sent_at)) });
    controls.push({ button: batch });
    const rows = items.map(cert => {
      const status = el('td', { text: cert.email_sent_at ? `Enviado em ${fmtDateTime(cert.email_sent_at)}` : validEmail(cert) ? 'Pendente' : 'Sem e-mail válido' });
      const button = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: () => sendCertificates([cert]) });
      controls.push({ button, cert });
      return { cert, status, node: el('tr', {}, [el('td', { text: cert.full_name || '—' }), el('td', { text: cert.email || '—' }), status, el('td', {}, button)]) };
    });
    const search = el('input', { type: 'search', class: 'form-control', placeholder: 'Buscar participante por nome ou e-mail', 'aria-label': 'Buscar participante por nome ou e-mail', oninput: () => {
      const term = search.value.trim().toLocaleLowerCase('pt-BR');
      rows.forEach(({ cert, node }) => { node.hidden = !`${cert.full_name || ''} ${cert.email || ''}`.toLocaleLowerCase('pt-BR').includes(term); });
    } });
    refresh();
    body.append(el('div', { class: 'glass-card forms-section', style: 'border-left:4px solid var(--accent-amber);' }, [
      el('h3', { class: 'forms-section-title', text: 'Envio dos certificados por e-mail' }),
      el('p', { text: 'Envio manual com PDF anexo e link para acessar o certificado. O lote inclui apenas os certificados com e-mail válido ainda não enviados. Para enviar ou reenviar a uma pessoa, use a lista abaixo.' }),
      summary,
      !canEdit ? el('p', { class: 'admin-muted', text: 'É necessária permissão de edição de eventos para enviar certificados.' }) : null,
      el('div', { class: 'admin-actions' }, batch), progress, results, search,
      F.table(['Participante', 'E-mail', 'Situação', 'Ação'], rows.map(r => r.node), 'Nenhum certificado emitido.')
    ]));
  }

  // ---------- rotas ----------
  // Mesmo endereço: o navegador não dispara a troca de rota, então redesenha aqui
  function renderEventRoute(id, tab) {
    const target = `#eventos/${id}/${tab}`;
    if (window.location.hash === target) route(id, tab); else window.location.hash = target;
  }

  async function route(id, sub) {
    if (!CapacitaTE.can('eventos', 'view')) {
      toast('Você não tem acesso aos eventos.', 'warning');
      window.location.hash = 'dashboard';
      return;
    }
    const container = document.getElementById('module-container');
    if (!container || !window.app) return;
    window.app.navigateTo('module', false);
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.id === 'nav-eventos'));
    if (!CapacitaTE.auth || CapacitaTE.auth.mode !== 'authenticated') {
      container.textContent = '';
      container.append(el('div', { class: 'glass-card' }, el('p', { class: 'admin-muted', text: 'Entre com sua conta para gerenciar os eventos.' })));
      return;
    }
    if (!id) return renderList(container);
    if (id === 'novo') return CapacitaTE.can('eventos', 'edit') ? renderEditor(container, null) : renderList(container);
    if (sub === 'editar') {
      const ev = await loadEvent(id);
      return ev ? renderEditor(container, ev) : renderList(container);
    }
    return renderEvent(container, id, sub);
  }

  CapacitaTE.registerModule({
    key: 'eventos',
    title: 'Eventos',
    icon: ICON,
    order: 20,
    actions: ['view', 'edit'],
    perTraining: false,
    menu: [{ view: 'eventos', title: 'Eventos', icon: ICON, order: 20 }],
    mount: (container) => renderList(container),
    routes: {
      'eventos': () => route(null),
      'eventos/:id': ({ id }) => route(id),
      'eventos/:id/:sub': ({ id, sub }) => route(id, sub)
    }
  });

  CapacitaTE.eventsUI = { defaultBody, datesText, ensureForms, _internal: { renderList, renderEvent, renderEditor, showPreview, storeAll } };
})();
