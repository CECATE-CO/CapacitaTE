// CapacitaTE - Edge Function enviar-certificados
// Migração 0007. Duas listas por rodada:
//  1. Certificados liberados (avaliação respondida) que ainda não foram por e-mail. Normalmente o link já sai na
//     confirmação da avaliação (enviar-confirmacao); aqui entram os que ficaram de fora.
//  2. Lembrete para quem tem presença e não avaliou, quando a capacitação termina (18h do último dia previsto, até
//     30 dias depois): a avaliação é o último passo para liberar o certificado; o e-mail leva o link do formulário.
// É chamada a cada hora pelo pg_cron (public._request_certificate_emails) e pelo botão "Enviar agora" do painel
// (RPC staff_send_certificate_emails). Publique com "Verify JWT" desligado.
// Versão: v.4.6.0 (visual dos e-mails igual ao da pasta email/, por ../_shared/email.ts; o certificado vai anexo em
// PDF, gerado e guardado no Storage por ../_shared/certificateFile.ts quando ainda não existe; se falhar, vai só o link)
//
// Segurança: só age com o segredo guardado em public.app_settings ('certificates_cron_secret'), que o próprio banco
// envia. A lista vem da função _pending_certificate_emails (service_role) e cada certificado é enviado uma vez
// (certificates.email_sent_at). Até 3 tentativas em caso de falha.
//
// Segredos, os mesmos da enviar-confirmacao: GMAIL_USER, GMAIL_APP_PASSWORD e, opcionais, MAIL_FROM e PUBLIC_SITE_URL.
// Limite por execução: app_settings 'certificates_per_run' (padrão 15; o Gmail aceita ~500 por dia).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { type Attachment, SITE, esc, layout, send } from '../_shared/email.ts';
import { type CertRow, ensureCertificatePdf, pdfAttachment } from '../_shared/certificateFile.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);
  // deno-lint-ignore no-explicit-any
  let payload: Record<string, any> = {};
  try { payload = await req.json(); } catch { return json({ error: 'Corpo inválido.' }, 400); }

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: settings } = await db.from('app_settings').select('key, value').in('key', ['certificates_cron_secret', 'public_base_url', 'certificates_per_run']);
  // deno-lint-ignore no-explicit-any
  const cfg: Record<string, string> = Object.fromEntries((settings || []).map((r: any) => [r.key, r.value]));
  if (!cfg.certificates_cron_secret || String(payload.secret || '') !== cfg.certificates_cron_secret) return json({ error: 'Não autorizado.' }, 401);

  const configured = String(cfg.public_base_url || '').replace(/\/+$/, '');
  const base = configured && !/github\.io/i.test(configured) ? configured : SITE;
  const perRun = Math.max(1, Math.min(100, parseInt(cfg.certificates_per_run || '15', 10) || 15));
  const { data: pending, error } = await db.rpc('_pending_certificate_emails', { p_limit: perRun });
  if (error) return json({ error: error.message }, 500);
  const left = Math.max(0, perRun - ((pending && pending.length) || 0));
  // deno-lint-ignore no-explicit-any
  let reminders: any[] = [];
  if (left) {
    const r = await db.rpc('_pending_certificate_reminders', { p_limit: left });
    if (r.error) return json({ error: r.error.message }, 500);
    reminders = r.data || [];
  }
  if ((!pending || !pending.length) && !reminders.length) return json({ ok: true, sent: 0, reminders: 0 });

  // deno-lint-ignore no-explicit-any
  const capOf = (c: any) => [c.number ? `${c.number}ª Capacitação em Transporte Escolar` : 'Capacitação em Transporte Escolar', c.polo ? `${c.polo}${c.uf ? `/${c.uf}` : ''}` : ''].filter(Boolean).join(' – ');
  let sent = 0; let failed = 0; let reminded = 0;

  for (const c of reminders) {
    const cap = capOf(c);
    const url = `${base}/publico/avaliacao.html?t=${c.form_token}`;
    const first = String(c.full_name || '').split(/\s+/)[0] || 'participante';
    const html = layout('Falta só um passo para o seu certificado',
      `Olá, ${esc(first)}! Obrigado pela participação na <strong>${esc(cap)}</strong>${c.dates ? ` (${esc(c.dates)})` : ''}. A sua presença está registrada.<br><br>Para ter acesso ao certificado, responda à <strong>avaliação da capacitação</strong>. Assim que você enviar a avaliação, o certificado é liberado na hora e chega neste e-mail.`,
      [], `Se o botão não funcionar, copie e cole este endereço no navegador: <span style="word-break:break-all;">${esc(url)}</span>`, {},
      { to: c.email, button: ['Responder à avaliação', url], preheader: 'Responda à avaliação para liberar o certificado' });
    try {
      await send(c.email, `Falta a avaliação para liberar o seu certificado – ${cap}`, html);
      await db.from('certificates').update({ reminder_sent_at: new Date().toISOString() }).eq('id', c.id);
      await db.from('audit_log').insert({ action: 'certificate.reminder', module_key: 'avaliacao', target: String(c.id).slice(0, 8).toUpperCase() });
      reminded++;
    } catch (e) {
      const { data: row } = await db.from('certificates').select('reminder_attempts').eq('id', c.id).single();
      await db.from('certificates').update({ reminder_attempts: ((row && row.reminder_attempts) || 0) + 1 }).eq('id', c.id);
      await db.from('audit_log').insert({ action: 'certificate.reminder_error', module_key: 'avaliacao', target: String(c.id).slice(0, 8).toUpperCase(), details: { message: String(e).slice(0, 300) } });
      failed++;
    }
  }

  // deno-lint-ignore no-explicit-any
  for (const c of (pending || []) as any[]) {
    const cap = capOf(c);
    const url = `${base}/publico/certificado.html?c=${c.code}`;
    const first = String(c.full_name || '').split(/\s+/)[0] || 'participante';
    const attachments: Attachment[] = [];
    try {
      const { data: full } = await db.from('certificates').select('*').eq('id', c.id).single();
      if (full) attachments.push(pdfAttachment(await ensureCertificatePdf(db, full as CertRow, { site: base })));
    } catch (e) {
      await db.from('audit_log').insert({ action: 'certificate.pdf_error', module_key: 'avaliacao', target: c.code.slice(0, 8).toUpperCase(), details: { message: String(e).slice(0, 300) } });
    }
    const html = layout('Seu certificado está disponível',
      `Olá, ${esc(first)}! Obrigado pela participação na <strong>${esc(cap)}</strong>${c.dates ? ` (${esc(c.dates)})` : ''}. ` +
        (attachments.length ? 'O seu certificado segue anexo a este e-mail, em PDF, e também pode ser baixado pelo botão abaixo.' : 'O seu certificado já pode ser baixado.'),
      [], `Se o botão não funcionar, copie e cole este endereço no navegador: <span style="word-break:break-all;">${esc(url)}</span>`, {},
      { to: c.email, button: ['Baixar meu certificado', url], preheader: `Certificado da ${cap}` });
    try {
      await send(c.email, `Seu certificado – ${cap}`, html, attachments);
      await db.from('certificates').update({ email_sent_at: new Date().toISOString(), email_status: 'enviado' }).eq('id', c.id);
      await db.from('audit_log').insert({ action: 'certificate.email', module_key: 'avaliacao', target: c.code.slice(0, 8).toUpperCase() });
      sent++;
    } catch (e) {
      const { data: row } = await db.from('certificates').select('email_attempts').eq('id', c.id).single();
      await db.from('certificates').update({ email_status: 'erro', email_attempts: ((row && row.email_attempts) || 0) + 1 }).eq('id', c.id);
      await db.from('audit_log').insert({ action: 'certificate.email_error', module_key: 'avaliacao', target: c.code.slice(0, 8).toUpperCase(), details: { message: String(e).slice(0, 300) } });
      failed++;
    }
  }
  return json({ ok: true, sent, reminders: reminded, failed });
});
