/**
 * CapacitaTE - Página pública de certificados (sem login)
 * ?c=<código>: valida o certificado e oferece o download (link do e-mail e do QR Code do próprio certificado).
 * Sem código: a pessoa informa o CPF e a data de nascimento (ou o e-mail do cadastro) e vê os seus certificados.
 * Funções do servidor: public_certificate, public_certificate_check e public_certificates_by_cpf (migração 0007).
 * Versão: v.4.5.5
 */

(function () {
  const VERSION = 'v.4.5.5';
  const NETWORK_ERROR = 'Não foi possível consultar. Verifique sua conexão e tente novamente.';
  const CONTACTS = 'Dúvidas: WhatsApp (62) 3209-6723 · Instagram @cecate.co · https://cecate.fct.ufg.br/';
  const cpfLib = CapacitaTE.cpf;
  const pdf = CapacitaTE.certificatePdf;
  const app = document.getElementById('pub-app');
  const state = { cpf: '', check: null };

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
    return [t.number ? `${t.number}ª Capacitação em Transporte Escolar` : 'Capacitação em Transporte Escolar', t.polo ? `${t.polo}${t.uf ? ` (${t.uf})` : ''}` : ''].filter(Boolean).join(' – ');
  }
  const trainingDates = (t) => (t && (t.datesFormatted || pdf.datePhrase(t).replace(/^(no dia|nos dias|de|em) /, ''))) || '';

  async function downloadByCode(code, btn) {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Gerando o PDF...';
    try {
      const data = await rpc('public_certificate', { p_code: code });
      if (!data || !data.found) throw new Error('Certificado não encontrado.');
      if (!data.available) throw new Error(data.reason || 'Este certificado ainda não está liberado.');
      await pdf.download(data);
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
        el('div', { class: 'pub-receipt' }, el('dl', {}, [el('dt', { text: 'Participante' }), el('dd', { text: data.masked_name || '—' }), el('dt', { text: 'Capacitação' }), el('dd', { text: trainingLabel(t) })])),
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
        ['Capacitação', trainingLabel(t)],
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

  // ---------- consulta pelo CPF ----------
  function showCpf(errorText = '') {
    const input = el('input', { class: 'pub-input', id: 'f-cpf', type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '000.000.000-00', maxlength: '14', 'aria-describedby': 'f-cpf-error', value: state.cpf ? cpfLib.format(state.cpf) : '' });
    input.addEventListener('input', () => { input.value = cpfLib.inputMask(input.value); });
    const err = el('span', { class: 'pub-error', id: 'f-cpf-error', role: 'alert', text: errorText });
    const btn = el('button', { type: 'submit', class: 'pub-btn pub-btn-primary', text: 'Continuar' });
    const form = el('form', { novalidate: true }, [
      el('div', { class: `pub-field${errorText ? ' has-error' : ''}` }, [el('label', { class: 'pub-label', for: 'f-cpf' }, ['CPF', el('span', { class: 'pub-req', 'aria-hidden': 'true', text: '*' })]), input, err]),
      el('div', { class: 'pub-actions' }, btn)
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const digits = cpfLib.normalize(input.value);
      if (!cpfLib.isValid(digits)) { err.textContent = 'CPF inválido. Confira os números.'; input.closest('.pub-field').classList.add('has-error'); input.focus(); return; }
      btn.disabled = true; btn.textContent = 'Consultando...';
      try {
        state.cpf = digits;
        state.check = await rpc('public_certificate_check', { p_cpf: digits });
        afterCheck();
      } catch (ex) {
        btn.disabled = false; btn.textContent = 'Continuar';
        input.closest('.pub-field').classList.add('has-error');
        if (!startCooldown(ex.message, btn, err, 'Continuar')) err.textContent = ex.message;
      }
    });
    render(card([
      ...title(),
      el('p', { class: 'pub-intro', text: 'Consulte e baixe os certificados das capacitações de que você participou.' }),
      el('p', { class: 'pub-help', text: 'O certificado é gerado quando você registra a presença ou responde à avaliação, e fica liberado assim que a avaliação da capacitação é respondida.' }),
      form, contactsLine()
    ]));
    setTimeout(() => input.focus(), 50);
  }

  function cpfBanner() {
    return el('div', { class: 'pub-cpf-banner' }, [
      el('span', { text: `CPF: ${cpfLib.mask(state.cpf)}` }),
      el('button', { type: 'button', class: 'pub-link-btn', text: 'trocar', onclick: () => { state.cpf = ''; state.check = null; showCpf(); } })
    ]);
  }

  function afterCheck() {
    const ck = state.check || {};
    if (!ck.exists) {
      return render(card([...title(), cpfBanner(), alertBox('Não encontramos certificados para este CPF. O certificado é gerado quando a presença é registrada ou a avaliação da capacitação é respondida.', 'info'), contactsLine()]));
    }
    if (!ck.needs_birth_date && !ck.needs_email) {
      return render(card([...title(), cpfBanner(), alertBox('O seu cadastro não tem data de nascimento nem e-mail para confirmarmos que é você. Fale com a equipe do CECATE para receber o certificado.', 'info'), contactsLine()]));
    }
    showSecondFactor();
  }

  function showSecondFactor(errorText = '') {
    const ck = state.check;
    const byBirth = ck.needs_birth_date;
    const input = byBirth
      ? el('input', { class: 'pub-input', id: 'f-factor', type: 'date', 'aria-describedby': 'f-factor-error' })
      : el('input', { class: 'pub-input', id: 'f-factor', type: 'email', autocomplete: 'email', 'aria-describedby': 'f-factor-error' });
    const err = el('span', { class: 'pub-error', id: 'f-factor-error', role: 'alert', text: errorText });
    const btn = el('button', { type: 'submit', class: 'pub-btn pub-btn-primary', text: 'Ver meus certificados' });
    const what = byBirth ? 'a sua data de nascimento' : `o seu e-mail completo (${ck.masked_email})`;
    const form = el('form', { novalidate: true }, [
      el('p', { class: 'pub-intro' }, ['Encontramos certificados em nome de ', el('strong', { text: ck.masked_name || '—' }), `. Para confirmar que é você, informe ${what}.`]),
      el('div', { class: `pub-field${errorText ? ' has-error' : ''}` }, [el('label', { class: 'pub-label', for: 'f-factor', text: byBirth ? 'Data de nascimento' : 'E-mail' }), input, err]),
      el('div', { class: 'pub-actions' }, btn)
    ]);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!input.value) { err.textContent = 'Preencha para continuar.'; return; }
      btn.disabled = true; btn.textContent = 'Consultando...';
      try {
        const res = await rpc('public_certificates_by_cpf', { p_cpf: state.cpf, p_birth_date: byBirth ? input.value : null, p_email: byBirth ? null : input.value.trim() });
        showList(res);
      } catch (ex) {
        btn.disabled = false; btn.textContent = 'Ver meus certificados';
        input.closest('.pub-field').classList.add('has-error');
        if (!startCooldown(ex.message, btn, err, 'Ver meus certificados')) err.textContent = ex.message;
      }
    });
    render(card([...title(), cpfBanner(), form, contactsLine()]));
    setTimeout(() => input.focus(), 50);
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
    if (code) showByCode(code); else showCpf();
  }

  document.addEventListener('DOMContentLoaded', start);
})();
