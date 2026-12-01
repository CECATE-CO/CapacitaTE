/**
 * CapacitaTE - Página pública de certificados (sem login)
 * ?c=<código>: valida o certificado e oferece o download (link do e-mail e do QR Code do próprio certificado).
 * Sem código: a pessoa informa o CPF, recebe um código de 6 dígitos no e-mail do cadastro (migração 0008) e vê os
 * seus certificados por 1 hora nesta aba. O download usa o PDF guardado no Supabase (Edge Function certificados)
 * e, se ainda não houver arquivo guardado, gera o PDF aqui com o mesmo modelo.
 * Funções do servidor: public_certificate (0007), public_certificate_request_code, public_certificate_verify_code e
 * public_certificates_by_token (0008).
 * Versão: v.4.6.1
 */

(function () {
  const VERSION = 'v.4.6.1';
  const NETWORK_ERROR = 'Não foi possível consultar. Verifique sua conexão e tente novamente.';
  const CONTACTS = 'Dúvidas: WhatsApp (62) 3209-6723 · Instagram @cecate.co · https://cecate.fct.ufg.br/';
  const cpfLib = CapacitaTE.cpf;
  const pdf = CapacitaTE.certificatePdf;
  const app = document.getElementById('pub-app');
  const state = { cpf: '', email: '', maskedName: '', token: '', resendTimer: null };

  // ---------- utilidades ----------
  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'disabled') node.disabled = !!v;
      else node.setAttribute(k, v === true ? '' : v);
    });
    (Array.isArray(children) ? children : [children]).forEach(c => {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  const card = (children) => el('section', { class: 'pub-card' }, children);
  const alertBox = (text, type = 'error') => el('div', { class: `pub-alert pub-alert-${type}`, role: type === 'error' ? 'alert' : 'status', text });
  const contactsLine = () => el('p', { class: 'pub-help', text: CONTACTS });
  const title = (sub) => [el('h1', { class: 'pub-title', text: 'Certificados' }), el('p', { class: 'pub-subtitle', text: sub || 'Capacitação em Transporte Escolar · CECATE Centro-Oeste' })];

  function render(...nodes) {
    app.textContent = '';
    nodes.forEach(n => n && app.appendChild(n));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function rpc(name, params) {
    let res;
    try { res = await CapacitaTE.supabaseClient.get().rpc(name, params); } catch (e) { throw new Error(NETWORK_ERROR); }
    if (res.error) {
      const msg = res.error.message || '';
      if (/fetch|network|Failed to/i.test(msg)) throw new Error(NETWORK_ERROR);
      throw new Error(msg || 'Não foi possível concluir. Tente novamente.');
    }
    return res.data;
  }

  // "Aguarde N segundos" (limite de tentativas): contador no botão
  function startCooldown(message, btn, msgEl, label) {
    const m = /Aguarde (\d+) segundos/.exec(message || '');
    if (!m) return false;
    let left = parseInt(m[1], 10);
    btn.disabled = true;
    const tick = () => {
      if (left <= 0) { clearInterval(timer); btn.disabled = false; btn.textContent = label; msgEl.textContent = 'Pode tentar novamente.'; return; }
      msgEl.textContent = `Muitas tentativas. Aguarde ${left} segundo${left === 1 ? '' : 's'} para tentar novamente.`;
      btn.textContent = `Aguarde ${left}s`;
      left--;
    };
    const timer = setInterval(tick, 1000);
    tick();
    return true;
  }

  function trainingLabel(t) {
    t = t || {};
    if (t.kind === 'evento') return t.title || 'Evento'; // webinars, palestras e workshops (migração 0009)
    return [t.number ? `${t.number}ª Capacitação em Transporte Escolar` : 'Capacitação em Transporte Escolar', t.polo ? `${t.polo}${t.uf ? ` (${t.uf})` : ''}` : ''].filter(Boolean).join(' – ');
  }
  const trainingDates = (t) => (t && (t.datesFormatted || pdf.datePhrase(t).replace(/^(no dia|nos dias|de|em) /, ''))) || '';

  // PDF guardado no Supabase (Storage), entregue pela Edge Function certificados (que gera e guarda o arquivo se ainda
  // não existir). Se a função falhar, devolve false e o PDF é gerado aqui mesmo, com o mesmo modelo.
  async function downloadStored(code) {
    try {
      const base = SUPABASE_CONFIG.url.replace(/\/+$/, '');
      const res = await fetch(`${base}/functions/v1/certificados`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_CONFIG.anonKey },
        body: JSON.stringify({ action: 'stored', code })
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data || !data.stored || !data.path) return false;
      const a = document.createElement('a');
      a.href = base + data.path;
      a.download = data.filename || 'Certificado.pdf';
      document.body.appendChild(a); a.click(); a.remove();
      return true;
    } catch (e) {
      return false;
    }
  }

  async function downloadByCode(code, btn) {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Gerando o PDF...';
    try {
      if (!(await downloadStored(code))) {
        const data = await rpc('public_certificate', { p_code: code });
        if (!data || !data.found) throw new Error('Certificado não encontrado.');
        if (!data.available) throw new Error(data.reason || 'Este certificado ainda não está liberado.');
        await pdf.download(data);
      }
      btn.textContent = 'Baixar novamente';
    } catch (ex) {
      btn.textContent = label;
      btn.after(alertBox(ex.message));
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- validação / download pelo código ----------
  async function showByCode(code) {
    render(card(el('p', { class: 'pub-loading', text: 'Consultando o certificado...' })));
    let data;
    try { data = await rpc('public_certificate', { p_code: code }); } catch (ex) {
      return render(card([...title(), alertBox(ex.message), searchLink(), contactsLine()]));
    }
    if (!data || !data.found) {
      return render(card([...title('Validação de certificado'), alertBox('Certificado não encontrado. Confira o endereço ou o QR Code.'), searchLink(), contactsLine()]));
    }
    const t = data.training || {};
    if (!data.available) {
      return render(card([
        ...title('Validação de certificado'),
        alertBox(data.reason || 'Este certificado ainda não está liberado.', 'info'),
        el('div', { class: 'pub-receipt' }, el('dl', {}, [el('dt', { text: 'Participante' }), el('dd', { text: data.masked_name || '—' }), el('dt', { text: t.kind === 'evento' ? (t.eventType || 'Evento') : 'Capacitação' }), el('dd', { text: trainingLabel(t) })])),
        searchLink(), contactsLine()
      ]));
    }
    const btn = el('button', { type: 'button', class: 'pub-btn pub-btn-primary', text: 'Baixar certificado (PDF)' });
    btn.addEventListener('click', () => downloadByCode(code, btn));
    render(card([
      ...title('Validação de certificado'),
      alertBox('Certificado válido, emitido pelo CECATE Centro-Oeste.', 'success'),
      el('div', { class: 'pub-receipt' }, el('dl', {}, [
        ['Participante', data.full_name],
        [t.kind === 'evento' ? (t.eventType || 'Evento') : 'Capacitação', trainingLabel(t)],
        ['Data', trainingDates(t)],
        ['Carga horária', pdf.workloadText(t.workload, data.template && data.template.defaultWorkload)],
        ['Código', data.code]
      ].filter(([, v]) => v).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]))),
      el('div', { class: 'pub-actions' }, btn),
      searchLink(), contactsLine()
    ]));
  }

  function searchLink() {
    return el('button', { type: 'button', class: 'pub-link-btn', text: 'Consultar meus certificados pelo CPF', onclick: () => { history.replaceState(null, '', location.pathname); showCpf(); } });
  }

  // ---------- consulta pelo CPF + código enviado ao e-mail (migração 0008) ----------
  const TOKEN_KEY = 'capacitate_cert_token';
  const RESEND_SECONDS = 60;
  const token = {
    get() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return state.token || ''; } },
    set(v) { state.token = v; try { sessionStorage.setItem(TOKEN_KEY, v); } catch (e) { /* sem sessionStorage */ } },
    clear() { state.token = ''; try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* sem sessionStorage */ } }
  };

  function showCpf(errorText = '') {
    clearInterval(state.resendTimer);
    const input = el('input', { class: 'pub-input', id: 'f-cpf', type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '000.000.000-00', maxlength: '14', 'aria-describedby': 'f-cpf-error', value: state.cpf ? cpfLib.format(state.cpf) : '' });
    input.addEventListener('input', () => { input.value = cpfLib.inputMask(input.value); });
    const err = el('span', { class: 'pub-error', id: 'f-cpf-error', role: 'alert', text: errorText });
    const label = 'Enviar código para o meu e-mail';
    const btn = el('button', { type: 'submit', class: 'pub-btn pub-btn-primary', text: label });
    const form = el('form', { novalidate: true }, [
      el('div', { class: `pub-field${errorText ? ' has-error' : ''}` }, [el('label', { class: 'pub-label', for: 'f-cpf' }, ['CPF', el('span', { class: 'pub-req', 'aria-hidden': 'true', text: '*' })]), input, err]),
      el('div', { class: 'pub-actions' }, btn)
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const digits = cpfLib.normalize(input.value);
      if (!cpfLib.isValid(digits)) { err.textContent = 'CPF inválido. Confira os números.'; input.closest('.pub-field').classList.add('has-error'); input.focus(); return; }
      btn.disabled = true; btn.textContent = 'Enviando...';
      try {
        const r = await rpc('public_certificate_request_code', { p_cpf: digits });
        if (!r || !r.ok) {
          btn.disabled = false; btn.textContent = label;
          input.closest('.pub-field').classList.add('has-error');
          err.textContent = (r && r.message) || 'Não foi possível enviar o código.';
          return;
        }
        state.cpf = digits;
        state.email = r.email;
        state.maskedName = r.masked_name;
        showCode();
      } catch (ex) {
        btn.disabled = false; btn.textContent = label;
        input.closest('.pub-field').classList.add('has-error');
        if (!startCooldown(ex.message, btn, err, label)) err.textContent = ex.message;
      }
    });
    render(card([
      ...title(),
      el('p', { class: 'pub-intro', text: 'Consulte e baixe os certificados das capacitações de que você participou. Por segurança, enviaremos um código de 6 números para o e-mail do seu cadastro, como numa verificação em duas etapas.' }),
      el('p', { class: 'pub-help', text: 'O certificado é gerado quando você registra a presença ou responde à avaliação, e fica liberado assim que a avaliação da capacitação é respondida.' }),
      form, contactsLine()
    ]));
    setTimeout(() => input.focus(), 50);
  }

  function cpfBanner() {
    return el('div', { class: 'pub-cpf-banner' }, [
      el('span', { text: `CPF: ${cpfLib.mask(state.cpf)}` }),
      el('button', { type: 'button', class: 'pub-link-btn', text: 'trocar', onclick: () => { token.clear(); state.cpf = ''; showCpf(); } })
    ]);
  }

  function showCode(info = '') {
    const input = el('input', { class: 'pub-input pub-code-input', id: 'f-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '000000', maxlength: '6', 'aria-describedby': 'f-code-error' });
    const err = el('span', { class: 'pub-error', id: 'f-code-error', role: 'alert' });
    const label = 'Ver meus certificados';
    const btn = el('button', { type: 'submit', class: 'pub-btn pub-btn-primary', text: label });
    const resend = el('button', { type: 'button', class: 'pub-link-btn', disabled: true });
    const form = el('form', { novalidate: true }, [
      el('div', { class: 'pub-field' }, [el('label', { class: 'pub-label', for: 'f-code', text: 'Código de 6 números' }), input, err]),
      el('div', { class: 'pub-actions' }, btn)
    ]);
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 6);
      if (input.value.length === 6) { if (form.requestSubmit) form.requestSubmit(); else btn.click(); }
    });
    let sending = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (sending) return;
      if (input.value.length !== 6) { err.textContent = 'Digite os 6 números do código.'; input.focus(); return; }
      sending = true; btn.disabled = true; btn.textContent = 'Conferindo...'; err.textContent = '';
      try {
        const r = await rpc('public_certificate_verify_code', { p_cpf: state.cpf, p_code: input.value });
        if (r && r.ok) { token.set(r.token); await loadList(); return; }
        err.textContent = (r && r.message) || 'Código incorreto.';
        input.value = ''; input.focus();
        if (r && r.expired) { clearInterval(state.resendTimer); resend.disabled = false; resend.textContent = 'Pedir um novo código'; }
      } catch (ex) {
        if (!startCooldown(ex.message, btn, err, label)) err.textContent = ex.message;
        sending = false;
        return;
      }
      sending = false; btn.disabled = false; btn.textContent = label;
    });

    // "Reenviar" liberado depois de 60 s
    let left = RESEND_SECONDS;
    const tick = () => {
      if (left <= 0) { clearInterval(state.resendTimer); resend.disabled = false; resend.textContent = 'Não recebeu? Reenviar código'; return; }
      resend.textContent = `Reenviar código em ${left}s`;
      left--;
    };
    clearInterval(state.resendTimer);
    state.resendTimer = setInterval(tick, 1000);
    tick();
    resend.addEventListener('click', async () => {
      resend.disabled = true; resend.textContent = 'Enviando...';
      try {
        const r = await rpc('public_certificate_request_code', { p_cpf: state.cpf });
        if (!r || !r.ok) { err.textContent = (r && r.message) || 'Não foi possível reenviar.'; resend.disabled = false; resend.textContent = 'Reenviar código'; return; }
        state.email = r.email;
        showCode('Enviamos um novo código. O anterior deixou de valer.');
      } catch (ex) {
        err.textContent = ex.message; resend.disabled = false; resend.textContent = 'Reenviar código';
      }
    });

    render(card([
      ...title('Confira o seu e-mail'),
      cpfBanner(),
      info ? alertBox(info, 'success') : null,
      el('p', { class: 'pub-intro' }, [
        state.maskedName ? 'Encontramos certificados em nome de ' : '', state.maskedName ? el('strong', { text: state.maskedName }) : null, state.maskedName ? '. ' : '',
        'Enviamos um código de 6 números para ', el('strong', { text: state.email || 'o e-mail do seu cadastro' }), '. Ele vale por 15 minutos.'
      ]),
      form,
      el('div', { class: 'pub-cert-links' }, resend),
      el('p', { class: 'pub-help', text: 'Não encontrou? Procure também na caixa de spam ou lixo eletrônico. Se o e-mail do cadastro estiver errado, fale com a equipe do CECATE.' }),
      contactsLine()
    ]));
    setTimeout(() => input.focus(), 50);
  }

  async function loadList() {
    clearInterval(state.resendTimer);
    render(card(el('p', { class: 'pub-loading', text: 'Carregando os seus certificados...' })));
    try {
      const res = await rpc('public_certificates_by_token', { p_token: token.get() });
      state.cpf = res.cpf || state.cpf;
      showList(res);
    } catch (ex) {
      token.clear();
      showCpf(ex.message);
    }
  }

  function showList(res) {
    const items = (res && res.items) || [];
    const rows = items.map(it => {
      const t = it.training || {};
      const head = [el('strong', { text: trainingLabel(t) }), trainingDates(t) ? el('span', { class: 'pub-help', text: trainingDates(t) }) : null];
      if (!it.available) {
        return el('div', { class: 'pub-cert-item' }, [...head, alertBox(it.reason || 'Ainda não liberado.', 'info')]);
      }
      const btn = el('button', { type: 'button', class: 'pub-btn pub-btn-primary', text: 'Baixar certificado (PDF)' });
      btn.addEventListener('click', () => downloadByCode(it.code, btn));
      return el('div', { class: 'pub-cert-item' }, [...head, el('div', { class: 'pub-actions' }, btn)]);
    });
    render(card([
      ...title(), cpfBanner(),
      res && res.full_name ? el('p', { class: 'pub-intro' }, ['Certificados de ', el('strong', { text: res.full_name }), '.']) : null,
      rows.length ? el('div', { class: 'pub-cert-list' }, rows) : alertBox('Nenhum certificado encontrado.', 'info'),
      contactsLine()
    ]));
  }

  // ---------- início ----------
  function start() {
    const v = document.getElementById('pub-version');
    if (v) v.textContent = VERSION;
    const code = (new URLSearchParams(location.search).get('c') || '').trim().toLowerCase();
    if (code) showByCode(code); else if (token.get()) loadList(); else showCpf();
  }

  document.addEventListener('DOMContentLoaded', start);
})();
