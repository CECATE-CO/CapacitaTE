/**
 * CapacitaTE - Módulo Avaliação (formulário, taxa de resposta, médias por item e respostas)
 * Versão: v.4.5.4
 */

(function () {
  const F = CapacitaTE.formModules;

  /**
   * Certificados da capacitação (migração 0007): gerados na presença ou na avaliação, liberados na hora em que a pessoa avalia
   * (o link vai no e-mail de confirmação da avaliação). Quem não avaliou recebe, ao fim da capacitação, o lembrete
   * com o link da avaliação. "Enviar agora" antecipa a rodada de hora em hora.
   */
  async function certificatesSection(c, training, presentCpfs, evals, canEdit) {
    const { el } = c;
    const box = el('div', { class: 'glass-card forms-section' });
    const { data, error } = await c.client().from('certificates').select('id, code, cpf, full_name, email_sent_at, email_status, reminder_sent_at, created_at').eq('training_id', training.id).order('full_name');
    if (error) {
      box.append(el('h3', { class: 'forms-section-title', text: 'Certificados' }),
        el('p', { class: 'admin-muted', text: /certificates|schema cache|does not exist|PGRST20/i.test(error.message || '') ? 'A migração 0007 (certificados) ainda não foi aplicada no Supabase.' : c.errMsg(error) }));
      return box;
    }
    const evaluated = new Set(evals.map(e => e.cpf));
    // Liberado = avaliou (a avaliação também gera o certificado, mesmo sem presença registrada)
    const certs = (data || []).map(x => Object.assign(x, { ok: evaluated.has(x.cpf) }));
    const liberados = certs.filter(x => x.ok).length;
    const listBox = el('div');
    let term = '';
    const status = (x) => {
      if (x.ok) return el('span', { class: 'cert-status-ok', text: 'Liberado' });
      if (!presentCpfs.has(x.cpf)) return el('span', { class: 'cert-status-wait', text: 'Sem presença e sem avaliação' });
      return el('span', { class: 'cert-status-wait', text: 'Aguardando avaliação' });
    };
    const mail = (x) => {
      if (x.ok) {
        if (x.email_status === 'enviado') return `Certificado enviado em ${c.fmtDateTime(x.email_sent_at)}`;
        if (x.email_status === 'erro') return 'Falha no envio (nova tentativa na próxima hora)';
        return 'Certificado na fila de envio';
      }
      if (!presentCpfs.has(x.cpf)) return '—';
      return x.reminder_sent_at ? `Lembrete da avaliação enviado em ${c.fmtDateTime(x.reminder_sent_at)}` : 'Lembrete da avaliação sai ao fim da capacitação';
    };
    const download = async (x, btn) => {
      btn.disabled = true;
      try {
        const res = await c.client().rpc('public_certificate', { p_code: x.code });
        if (res.error) throw res.error;
        if (!res.data || !res.data.available) throw new Error((res.data && res.data.reason) || 'Certificado ainda não liberado.');
        await CapacitaTE.certificatePdf.download(res.data);
      } catch (err) { c.toast(c.errMsg(err), 'error'); }
      finally { btn.disabled = false; }
    };
    const draw = () => {
      listBox.textContent = '';
      const rows = certs
        .filter(x => !term || `${x.full_name || ''}`.toLowerCase().includes(term))
        .map(x => el('tr', {}, [
          el('td', { text: x.full_name || '—' }),
          el('td', { text: c.maskCpf(x.cpf) }),
          el('td', {}, status(x)),
          el('td', { class: 'admin-muted', text: mail(x) }),
          el('td', { class: 'perm-col' }, x.ok ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Baixar', onclick: (e) => download(x, e.currentTarget) }) : null)
        ]));
      listBox.append(c.table(['Nome', 'CPF', 'Situação', 'E-mail', ''], rows, term ? 'Nada encontrado.' : 'Nenhum certificado ainda: eles são gerados quando a presença é registrada ou a avaliação é respondida.'));
    };
    const publicPage = `${CapacitaTE.config.getPublicBaseUrl()}/publico/certificado.html`;
    const sendBtn = canEdit ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: 'Enviar e-mails pendentes agora', onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const { error: err } = await c.client().rpc('staff_send_certificate_emails');
        if (err) throw err;
        c.toast('Pedido enviado. Os certificados pendentes e os lembretes da avaliação (capacitações já terminadas) saem em instantes, até 15 por rodada.', 'success');
      } catch (err) { c.toast(c.errMsg(err), 'error'); }
      finally { btn.disabled = false; }
    } }) : null;
    box.append(
      el('div', { class: 'forms-toolbar' }, [el('h3', { class: 'forms-section-title', text: `Certificados (${liberados} liberados de ${certs.length})` }), c.searchBox(v => { term = v; draw(); }, 'Buscar por nome')]),
      el('p', { class: 'admin-muted', style: 'margin:0 0 0.7rem;' }, [
        'O certificado é gerado na presença ou na avaliação e liberado na hora em que a pessoa responde à avaliação: ela pode gerar o PDF no próprio comprovante, e o link vai no e-mail de confirmação da avaliação. Quem tem presença e não avaliou recebe, a partir das 18h do último dia da capacitação, um e-mail com o link da avaliação (último passo para o certificado). As pessoas também baixam pelo CPF em ',
        el('a', { href: publicPage, target: '_blank', rel: 'noopener', class: 'cert-link', text: publicPage }), '.'
      ]),
      sendBtn ? el('div', { class: 'admin-actions', style: 'margin-bottom:0.7rem;' }, sendBtn) : null,
      listBox
    );
    draw();
    return box;
  }

  F.register({
    key: 'avaliacao',
    title: 'Avaliação',
    stage: 2,
    order: 60,
    iconPaths: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>',

    async render(body, c) {
      const { el, training } = c;
      const form = c.forms.find(f => f.session_key === 'unico') || c.forms[0];
      const canEdit = c.can('avaliacao', 'edit', training.id);

      if (!form) {
        body.append(el('div', { class: 'glass-card' }, [
          el('h3', { style: 'margin:0 0 0.5rem; font-size:1rem;', text: 'Ainda não há formulário de avaliação para esta capacitação.' }),
          el('p', { class: 'admin-muted', text: 'Ele já é criado aberto (o link e o QR Code funcionam na hora), com os 7 itens de nota e as opções do formulário do Google usados hoje.' }),
          canEdit ? el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Criar formulário de avaliação', onclick: async (e) => {
            e.currentTarget.disabled = true;
            try { await c.createForm('avaliacao', training, 'unico'); c.toast('Formulário criado e aberto: o link e o QR Code já funcionam.', 'success'); c.rerender(); }
            catch (err) { c.toast(c.errMsg(err), 'error'); e.currentTarget.disabled = false; }
          } }) : null
        ]));
        return;
      }

      body.append(c.formCard(form, c));

      const [ev, att] = await Promise.all([
        c.client().from('evaluations').select('*').eq('training_id', training.id).order('submitted_at'),
        c.client().from('attendance').select('cpf').eq('training_id', training.id)
      ]);
      if (ev.error) throw ev.error;
      if (att.error) throw att.error;
      const evals = ev.data || [];
      // Participantes = CPFs com presença + quem avaliou sem ter registrado presença (participou sem inscrição/presença)
      const presentCpfs = new Set((att.data || []).map(a => a.cpf));
      const semPresenca = new Set(evals.map(e => e.cpf).filter(cpf => cpf && !presentCpfs.has(cpf))).size;
      const presentes = presentCpfs.size + semPresenca;
      const items = (form.config && form.config.ratingItems && form.config.ratingItems.length) ? form.config.ratingItems : CapacitaTE.formSchema.DEFAULTS.ratingItems;

      // Prévia dos resultados: médias por item, geral e separação CACS × Gestão
      const avg = (list, key) => {
        const vals = list.map(e => Number(e.ratings && e.ratings[key])).filter(v => v >= 1 && v <= 5);
        return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length) : null;
      };
      const fmtAvg = (v) => (v === null ? '—' : v.toFixed(2).replace('.', ','));
      const cacs = evals.filter(e => e.category === 'CACS-FUNDEB');
      const gest = evals.filter(e => e.category === 'Gestão municipal');
      const rows = items.map(it => el('tr', {}, [
        el('td', { text: it.label }),
        el('td', { class: 'perm-col', text: fmtAvg(avg(evals, it.key)) }),
        el('td', { class: 'perm-col', text: fmtAvg(avg(cacs, it.key)) }),
        el('td', { class: 'perm-col', text: fmtAvg(avg(gest, it.key)) }),
        el('td', {}, el('div', { class: 'eval-bar', role: 'img', 'aria-label': `Média geral ${fmtAvg(avg(evals, it.key))} de 5` }, el('span', { style: `width:${((avg(evals, it.key) || 0) / 5) * 100}%` })))
      ]));
      const rate = presentes ? Math.round((evals.length / presentes) * 100) : null;
      body.append(el('div', { class: 'glass-card forms-section' }, [
        el('h3', { class: 'forms-section-title', text: 'Prévia dos resultados' }),
        el('div', { class: 'forms-stats' }, [
          el('div', {}, [el('strong', { text: String(evals.length) }), el('span', { text: 'avaliações' })]),
          el('div', {}, [el('strong', { text: String(presentes) }), el('span', { text: semPresenca ? `participantes (${presentCpfs.size} com presença + ${semPresenca} só na avaliação)` : 'participantes (CPFs distintos)' })]),
          el('div', {}, [el('strong', { text: rate === null ? '—' : `${rate}%` }), el('span', { text: 'taxa de resposta' })])
        ]),
        c.table(['Item', 'Média geral', 'CACS-FUNDEB', 'Gestão municipal', 'Gráfico (0 a 5)'], rows),
        el('p', { class: 'admin-muted', style: 'margin-top:0.6rem;', text: 'Os gráficos e nuvens de palavras completos continuam no Relatório (etapas 8 e 12).' })
      ]));


      // Distribuição das notas (1 a 5) por item e palavras mais citadas nos comentários
      const STOP = new Set('a o as os um uma de da do das dos e em no na nos nas para por com sem que se foi ser sao mais muito muita muitos tambem como mas ao aos ou ja nao sim isso essa esse este esta ela ele foram tem ter ate sobre entre quando bem pouco poderia poderiam seria curso formacao capacitacao aspectos'.split(' '));
      const plain = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const freq = new Map();
      evals.forEach(e => [e.liked, e.improve, e.comments].forEach(txt => plain(txt).split(/[^a-z]+/).filter(w => w.length > 3 && !STOP.has(w)).forEach(w => freq.set(w, (freq.get(w) || 0) + 1))));
      const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24);
      const maxF = top.length ? top[0][1] : 1;
      const dist = [1, 2, 3, 4, 5].map(n => ({ n, c: evals.filter(e => Number(e.ratings && e.ratings.geral) === n).length }));
      const maxD = Math.max(1, ...dist.map(d => d.c));
      body.append(el('div', { class: 'glass-card forms-section' }, [
        el('h3', { class: 'forms-section-title', text: 'Nota geral e palavras mais citadas' }),
        el('div', { style: 'display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:1.2rem;' }, [
          el('div', {}, [el('strong', { text: 'Distribuição da nota geral' }),
            ...dist.map(d => el('div', { class: 'eval-dist-row' }, [el('span', { text: `Nota ${d.n}` }), el('div', { class: 'eval-bar' }, el('span', { style: `width:${(d.c / maxD) * 100}%` })), el('span', { text: String(d.c) })]))]),
          el('div', {}, [el('strong', { text: 'Palavras mais citadas (gostou, melhorar e comentários)' }),
            top.length ? el('div', { class: 'eval-words' }, top.map(([w, n]) => el('span', { class: 'eval-word', style: `font-size:${(0.8 + (n / maxF) * 1.1).toFixed(2)}rem;`, title: `${n} citação(ões)`, text: w })))
              : el('p', { class: 'admin-muted', text: 'Ainda não há comentários.' })])
        ])
      ]));

      // Respostas
      const listBox = el('div');
      let term = '';
      const draw = () => {
        listBox.textContent = '';
        const rs = evals
          .filter(e => !term || `${e.full_name} ${e.municipality} ${e.institution_name}`.toLowerCase().includes(term))
          .map(e => el('tr', {}, [
            el('td', { text: e.full_name || '—' }),
            el('td', { text: c.maskCpf(e.cpf) }),
            el('td', { text: e.municipality || '—' }),
            el('td', { text: e.category || '—' }),
            el('td', { class: 'perm-col', text: String((e.ratings && e.ratings.geral) || '—') }),
            el('td', { text: e.institution_name || '—' }),
            el('td', { text: c.fmtDateTime(e.submitted_at) }),
            el('td', { class: 'perm-col' }, canEdit ? c.deleteButton('evaluations', e, 'avaliação') : null)
          ]));
        listBox.append(c.table(['Nome', 'CPF', 'Município', 'Categoria', 'Nota geral', 'Instituição', 'Enviada em', ''], rs, term ? 'Nada encontrado.' : 'Nenhuma avaliação ainda.'));
      };
      body.append(el('div', { class: 'glass-card forms-section' }, [
        el('div', { class: 'forms-toolbar' }, [el('h3', { class: 'forms-section-title', text: `Respostas (${evals.length})` }), c.searchBox(v => { term = v; draw(); })]),
        listBox
      ]));
      draw();
      body.append(await certificatesSection(c, training, presentCpfs, evals, canEdit));
      const trash = await c.trashSection('evaluations', 'avaliações');
      if (trash) body.append(trash);
    }
  });
})();
