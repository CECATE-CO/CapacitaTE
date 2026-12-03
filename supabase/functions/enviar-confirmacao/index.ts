// CapacitaTE - Edge Function enviar-confirmacao
// Envia o e-mail de confirmação depois de uma inscrição, presença ou avaliação, e o código de acesso aos certificados.
// Versão: v.4.6.2
// É chamada pelos gatilhos do banco (migração 0004e, via pg_net) depois de cada INSERT em registrations,
// attendance e evaluations, e (migração 0008) em certificate_requests, com { table, record: { id } }.
// Publique com "Verify JWT" desligado.
//
// Segurança: a função não confia no conteúdo recebido. Ela usa só a tabela e o id do registro, relê a linha no banco
// (service_role) e envia para o e-mail gravado nela, uma única vez (marca answers.email_sent_at / sent_at).
// Assim, mesmo chamada por terceiros, no máximo reenvia ao próprio participante a mensagem que ele já receberia.
//
// Avaliação: a avaliação gera e libera o certificado (gatilho da migração 0007). Desde a v.4.5.7 o PDF é gerado aqui
// mesmo, guardado no Storage (../_shared/certificateFile.ts) e vai anexo ao e-mail, junto com o link; o certificado
// fica marcado como enviado (a rodada da enviar-certificados não repete). Se a geração falhar, vai só o link.
//
// Segredos: GMAIL_USER (login do Gmail), GMAIL_APP_PASSWORD (senha de app de 16 letras) e, opcionais, MAIL_FROM
// (padrão: "CECATE Centro-Oeste <cecate@ufg.br>") e PUBLIC_SITE_URL (padrão: https://capacitate.vercel.app).
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem no ambiente das Edge Functions.
// Visual e envio dos e-mails: ../_shared/email.ts (copie também a pasta _shared para o servidor).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { type Attachment, esc, fmtDateTime, fmtDay, layout, maskCpf, send } from '../_shared/email.ts';
import { ensureCertificatePdf, pdfAttachment, siteUrl } from '../_shared/certificateFile.ts';

const TABLES: Record<string, string> = { registrations: 'inscricao', attendance: 'presenca', evaluations: 'avaliacao', certificate_requests: 'avaliacao' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const protocol = (id: string) => id.replace(/-/g, '').slice(0, 8).toUpperCase();

// Código de acesso aos certificados (tabela certificate_requests, migração 0008). Envia uma única vez e apaga o código.
// deno-lint-ignore no-explicit-any
async function sendCertificateCode(db: any, id: string) {
  const { data: row } = await db.from('certificate_requests').select('*').eq('id', id).single();
  if (!row) return json({ error: 'Registro não encontrado.' }, 404);
  if (!row.pending_code || row.used_at || row.sent_at || new Date(row.expires_at).getTime() < Date.now()) return json({ ok: true, skipped: 'já enviado ou expirado' });
  const { data: person } = await db.from('people').select('full_name').eq('cpf', row.cpf).single();
  const first = String((person && person.full_name) || '').split(/\s+/)[0] || 'participante';
  const html = layout('Código de acesso aos certificados',
    `Olá, ${esc(first)}! Use o código abaixo para acessar os seus certificados das capacitações do CECATE Centro-Oeste. Ele vale por <strong>15 minutos</strong> e só pode ser usado uma vez.`,
    [['CPF', maskCpf(row.cpf)], ['Pedido em', fmtDateTime(row.created_at)]],
    'Se você não pediu este código, ignore este e-mail: ninguém acessa os seus certificados sem ele. Nunca informe o código a outras pessoas.',
    {}, { preheader: `Seu código: ${row.pending_code}`, to: row.email, codeBox: row.pending_code });
  try {
    await send(row.email, `${row.pending_code} é o seu código de acesso aos certificados – CECATE`, html);
  } catch (e) {
    await db.from('audit_log').insert({ action: 'email.error', module_key: 'avaliacao', target: maskCpf(row.cpf), details: { message: String(e).slice(0, 300) } });
    return json({ error: 'Falha no envio do e-mail.' }, 502);
  }
  await db.from('certificate_requests').update({ pending_code: null, sent_at: new Date().toISOString() }).eq('id', id);
  await db.from('audit_log').insert({ action: 'email.sent', module_key: 'avaliacao', target: maskCpf(row.cpf) });
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);
  // deno-lint-ignore no-explicit-any
  let payload: Record<string, any>;
  try { payload = await req.json(); } catch { return json({ error: 'Corpo inválido.' }, 400); }

  const table = String(payload.table || '');
  const id = String((payload.record && payload.record.id) || payload.id || '');
  if (!TABLES[table] || !/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Registro inválido.' }, 400);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  if (table === 'certificate_requests') return await sendCertificateCode(db, id);

  const { data: row, error } = await db.from(table).select('*').eq('id', id).single();
  if (error || !row) return json({ error: 'Registro não encontrado.' }, 404);
  if (row.answers && row.answers.email_sent_at) return json({ ok: true, skipped: 'já enviado' });
  if (!row.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) return json({ ok: true, skipped: 'sem e-mail' });

  const [{ data: form }, { data: training }] = await Promise.all([
    db.from('forms').select('config, module_key').eq('id', row.form_id).single(),
    db.from('trainings').select('*').eq('id', row.training_id).single()
  ]);
  // Eventos (migração 0009): nenhum e-mail automático; o envio em lote será acionado manualmente pelo painel
  if (training && training.kind === 'evento') return json({ ok: true, skipped: 'evento: sem e-mail automático' });
  const cfg = (form && form.config) || {};
  if (cfg.sendEmail === false) return json({ ok: true, skipped: 'envio desligado no formulário' });

  const site = await siteUrl(db);
  const certPage = `${site}/publico/certificado.html`;
  const t = training || { number: null, polo: '', uf: '', data: {} };
  const td = t.data || {};
  const cap = [t.number ? `${t.number}ª Capacitação em Transporte Escolar` : 'Capacitação em Transporte Escolar', t.polo ? `${t.polo}${t.uf ? `/${t.uf}` : ''}` : ''].filter(Boolean).join(' – ');
  const local = [td.locationVenue, td.locationAddress].filter(Boolean).join(' – ');
  const contacts = cfg.contacts || {};
  const first = String(row.full_name || '').split(/\s+/)[0] || 'participante';

  let subject = ''; let html = ''; let certificateId = '';
  const attachments: Attachment[] = [];
  if (table === 'registrations') {
    const waitlist = row.answers && row.answers.waitlist;
    subject = `${waitlist ? 'Inscrição em lista de espera' : 'Inscrição confirmada'} – ${cap}`;
    html = layout(waitlist ? 'Inscrição recebida (lista de espera)' : 'Inscrição confirmada',
      `Olá, ${esc(first)}! Recebemos a sua inscrição na <strong>${esc(cap)}</strong>.` +
        (waitlist ? ' <strong>As vagas do seu município nesta categoria já foram preenchidas: a sua inscrição ficou em lista de espera</strong> e a equipe do CECATE entrará em contato.' : ''),
      [['Protocolo', protocol(row.id)], ['Nome', row.full_name], ['Município', row.municipality], ['Categoria', row.category],
        ['Datas', td.datesFormatted || ''], ['Local', local], ['Enviada em', fmtDateTime(row.submitted_at)]],
      'Guarde este e-mail como comprovante. No dia da capacitação, registre a sua presença pelo QR Code disponível no local.', contacts,
      { to: row.email, preheader: `Protocolo ${protocol(row.id)} · ${td.datesFormatted || cap}` });
  } else if (table === 'attendance') {
    subject = `Presença registrada em ${fmtDay(row.session_key)} – ${cap}`;
    html = layout('Presença registrada',
      `Olá, ${esc(first)}! A sua presença na <strong>${esc(cap)}</strong> foi registrada.`,
      [['Dia', fmtDay(row.session_key)], ['Registrada em', fmtDateTime(row.submitted_at)], ['Nome', row.full_name], ['Município', row.municipality], ['Local', local]],
      'Nos outros dias da capacitação, registre a presença novamente pelo mesmo QR Code. O certificado é liberado quando você responder à avaliação da capacitação.', contacts,
      { to: row.email, preheader: `Presença de ${fmtDay(row.session_key)} registrada` });
  } else {
    // Certificado: gerado pela própria avaliação (gatilho da migração 0007; sem ela, segue sem link)
    const { data: cert } = await db.from('certificates').select('*').eq('training_id', row.training_id).eq('cpf', row.cpf).maybeSingle();
    if (cert) {
      certificateId = cert.id;
      const url = `${certPage}?c=${cert.code}`;
      try { attachments.push(pdfAttachment(await ensureCertificatePdf(db, cert, { site }))); } catch (e) {
        await db.from('audit_log').insert({ action: 'certificate.pdf_error', module_key: 'avaliacao', training_id: row.training_id, target: protocol(row.id), details: { message: String(e).slice(0, 300) } });
      }
      subject = `Seu certificado – ${cap}`;
      html = layout('Avaliação recebida: seu certificado está liberado',
        `Olá, ${esc(first)}! Obrigado por avaliar a <strong>${esc(cap)}</strong>. Com a avaliação, o seu certificado foi liberado` +
          (attachments.length ? ' e segue anexo a este e-mail, em PDF.' : '.'),
        [['Protocolo', protocol(row.id)], ['Nome', row.full_name], ['Enviada em', fmtDateTime(row.submitted_at)]],
        `Se o botão não funcionar, copie e cole no navegador: <span style="word-break:break-all;">${esc(url)}</span>. Os seus certificados também ficam em <a href="${esc(certPage)}" style="color:#1d6fc4;">Meus certificados</a>, com o seu CPF e um código enviado a este e-mail.`, contacts,
        { to: row.email, button: ['Baixar meu certificado', url], preheader: 'Seu certificado está liberado' });
    } else {
      subject = `Obrigado pela avaliação – ${cap}`;
      html = layout('Avaliação recebida',
        `Olá, ${esc(first)}! Obrigado por avaliar a <strong>${esc(cap)}</strong>. As suas respostas ajudam o CECATE a melhorar as próximas formações.`,
        [['Protocolo', protocol(row.id)], ['Nome', row.full_name], ['Enviada em', fmtDateTime(row.submitted_at)]],
        `Você pode baixar os seus certificados em <a href="${esc(certPage)}" style="color:#1d6fc4;">Meus certificados</a>. Acompanhe as próximas ações do CECATE Centro-Oeste pelo Instagram e pelo site.`, contacts,
        { to: row.email, preheader: 'Obrigado por avaliar a capacitação' });
    }
  }

  try {
    await send(row.email, subject, html, attachments);
  } catch (e) {
    await db.from('audit_log').insert({ action: 'email.error', module_key: TABLES[table], training_id: row.training_id, target: protocol(row.id), details: { message: String(e).slice(0, 300) } });
    return json({ error: 'Falha no envio do e-mail.' }, 502);
  }

  await db.from(table).update({ answers: Object.assign({}, row.answers || {}, { email_sent_at: new Date().toISOString() }) }).eq('id', row.id);
  if (certificateId) await db.from('certificates').update({ email_sent_at: new Date().toISOString(), email_status: 'enviado' }).eq('id', certificateId);
  await db.from('audit_log').insert({ action: 'email.sent', module_key: TABLES[table], training_id: row.training_id, target: protocol(row.id) });
  return json({ ok: true });
});
