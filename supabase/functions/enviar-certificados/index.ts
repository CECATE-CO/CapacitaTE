// CapacitaTE - Edge Function enviar-certificados
// Migração 0007. Duas listas por rodada:
//  1. Certificados liberados (presença + avaliação) que ainda não foram por e-mail. Normalmente o link já sai na
//     confirmação da avaliação (enviar-confirmacao); aqui entram os que ficaram de fora.
//  2. Lembrete para quem tem presença e não avaliou, quando a capacitação termina (18h do último dia previsto, até
//     30 dias depois): a avaliação é o último passo para liberar o certificado; o e-mail leva o link do formulário.
// É chamada a cada hora pelo pg_cron (public._request_certificate_emails) e pelo botão "Enviar agora" do painel
// (RPC staff_send_certificate_emails). Publique com "Verify JWT" desligado.
//
// Segurança: só age com o segredo guardado em public.app_settings ('certificates_cron_secret'), que o próprio banco
// envia. A lista vem da função _pending_certificate_emails (service_role) e cada certificado é enviado uma vez
// (certificates.email_sent_at). Até 3 tentativas em caso de falha.
//
// Segredos (Edge Functions > Secrets), os mesmos da enviar-confirmacao: GMAIL_USER, GMAIL_APP_PASSWORD e, opcional,
// MAIL_FROM. Limite por execução: app_settings 'certificates_per_run' (padrão 15; o Gmail aceita ~500 por dia).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import nodemailer from 'npm:nodemailer@6.9.16';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function shell(inner: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif; max-width:560px; margin:0 auto; padding:24px; color:#202020;">
  <div style="background:#ffffff; border:1px solid #e5e5e5; border-top:4px solid #F6A800; border-radius:10px; padding:28px;">
    <p style="margin:0 0 4px; font-size:13px; color:#757575;">CECATE Centro-Oeste &middot; Capacitação em Transporte Escolar</p>
    ${inner}
    <p style="margin:16px 0 0; font-size:12px; color:#757575;">Dúvidas: WhatsApp (62) 3209-6723 &middot; Instagram @cecate.co &middot; https://cecate.fct.ufg.br/<br>Este é um e-mail automático; não é preciso responder.</p>
  </div>
  <p style="text-align:center; font-size:11px; color:#999; margin-top:16px;">Centro Colaborador de Apoio ao Transporte Escolar da Região Centro-Oeste &middot; UFG / FNDE</p>
</div>`;
}
const button = (url: string, label: string) => `<p style="margin:0 0 20px;"><a href="${esc(url)}" style="display:inline-block; background:#F6A800; color:#202020; text-decoration:none; font-weight:bold; padding:12px 22px; border-radius:8px;">${esc(label)}</a></p>
    <p style="margin:0 0 12px; font-size:13px; line-height:1.5; color:#555;">Se o botão não funcionar, copie e cole este endereço no navegador:<br><span style="word-break:break-all;">${esc(url)}</span></p>`;

function reminderHtml(first: string, cap: string, dates: string, url: string) {
  return shell(`<h2 style="margin:0 0 16px; font-size:20px;">Falta só um passo para o seu certificado</h2>
    <p style="margin:0 0 16px; font-size:15px; line-height:1.5;">Olá, ${esc(first)}! Obrigado pela participação na <strong>${esc(cap)}</strong>${dates ? ` (${esc(dates)})` : ''}. A sua presença está registrada.</p>
    <p style="margin:0 0 16px; font-size:15px; line-height:1.5;">Para ter acesso ao certificado, responda à <strong>avaliação da capacitação</strong>. Assim que você enviar a avaliação, o certificado é liberado na hora e chega neste e-mail.</p>
    ${button(url, 'Responder à avaliação')}`);
}

function emailHtml(first: string, cap: string, dates: string, url: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif; max-width:560px; margin:0 auto; padding:24px; color:#202020;">
  <div style="background:#ffffff; border:1px solid #e5e5e5; border-top:4px solid #F6A800; border-radius:10px; padding:28px;">
    <p style="margin:0 0 4px; font-size:13px; color:#757575;">CECATE Centro-Oeste &middot; Capacitação em Transporte Escolar</p>
    <h2 style="margin:0 0 16px; font-size:20px;">Seu certificado está disponível</h2>
    <p style="margin:0 0 16px; font-size:15px; line-height:1.5;">Olá, ${esc(first)}! Obrigado pela participação na <strong>${esc(cap)}</strong>${dates ? ` (${esc(dates)})` : ''}. O seu certificado já pode ser baixado.</p>
    <p style="margin:0 0 20px;"><a href="${esc(url)}" style="display:inline-block; background:#F6A800; color:#202020; text-decoration:none; font-weight:bold; padding:12px 22px; border-radius:8px;">Baixar meu certificado</a></p>
    <p style="margin:0 0 12px; font-size:13px; line-height:1.5; color:#555;">Se o botão não funcionar, copie e cole este endereço no navegador:<br><span style="word-break:break-all;">${esc(url)}</span></p>
    <p style="margin:16px 0 0; font-size:12px; color:#757575;">Dúvidas: WhatsApp (62) 3209-6723 &middot; Instagram @cecate.co &middot; https://cecate.fct.ufg.br/<br>Este é um e-mail automático; não é preciso responder.</p>
  </div>
  <p style="text-align:center; font-size:11px; color:#999; margin-top:16px;">Centro Colaborador de Apoio ao Transporte Escolar da Região Centro-Oeste &middot; UFG / FNDE</p>
</div>`;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);
  let payload: Record<string, any> = {};
  try { payload = await req.json(); } catch { return json({ error: 'Corpo inválido.' }, 400); }

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: settings } = await db.from('app_settings').select('key, value').in('key', ['certificates_cron_secret', 'public_base_url', 'certificates_per_run']);
  const cfg: Record<string, string> = Object.fromEntries((settings || []).map((r: any) => [r.key, r.value]));
  if (!cfg.certificates_cron_secret || String(payload.secret || '') !== cfg.certificates_cron_secret) return json({ error: 'Não autorizado.' }, 401);

  const base = String(cfg.public_base_url || 'https://mathmorato.github.io/CapacitaTE').replace(/\/+$/, '');
  const perRun = Math.max(1, Math.min(100, parseInt(cfg.certificates_per_run || '15', 10) || 15));
  const { data: pending, error } = await db.rpc('_pending_certificate_emails', { p_limit: perRun });
  if (error) return json({ error: error.message }, 500);
  const left = Math.max(0, perRun - ((pending && pending.length) || 0));
  let reminders: any[] = [];
  if (left) {
    const r = await db.rpc('_pending_certificate_reminders', { p_limit: left });
    if (r.error) return json({ error: r.error.message }, 500);
    reminders = r.data || [];
  }
  if ((!pending || !pending.length) && !reminders.length) return json({ ok: true, sent: 0, reminders: 0 });

  const user = Deno.env.get('GMAIL_USER');
  const pass = (Deno.env.get('GMAIL_APP_PASSWORD') || '').replace(/\s+/g, '');
  if (!user || !pass) return json({ error: 'Configure GMAIL_USER e GMAIL_APP_PASSWORD em Edge Functions > Secrets.' }, 500);
  const transporter = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
  const from = Deno.env.get('MAIL_FROM') || 'CECATE Centro-Oeste <cecate@ufg.br>';

  const capOf = (c: any) => [c.number ? `${c.number}ª Capacitação em Transporte Escolar` : 'Capacitação em Transporte Escolar', c.polo ? `${c.polo}${c.uf ? `/${c.uf}` : ''}` : ''].filter(Boolean).join(' – ');
  let sent = 0; let failed = 0; let reminded = 0;
  for (const c of reminders) {
    const cap = capOf(c);
    const url = `${base}/publico/avaliacao.html?t=${c.form_token}`;
    const first = String(c.full_name || '').split(/\s+/)[0] || 'participante';
    const text = `Olá, ${first}! Obrigado pela participação na ${cap}${c.dates ? ` (${c.dates})` : ''}. A sua presença está registrada.

Para ter acesso ao certificado, responda à avaliação da capacitação. Assim que você enviar a avaliação, o certificado é liberado na hora e chega neste e-mail:
${url}

Dúvidas: WhatsApp (62) 3209-6723 · Instagram @cecate.co · https://cecate.fct.ufg.br/
Este é um e-mail automático; não é preciso responder.`;
    try {
      await transporter.sendMail({ from, to: c.email, subject: `Falta a avaliação para liberar o seu certificado – ${cap}`, text, html: reminderHtml(first, cap, c.dates || '', url) });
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
  for (const c of (pending || []) as any[]) {
    const cap = capOf(c);
    const url = `${base}/publico/certificado.html?c=${c.code}`;
    const first = String(c.full_name || '').split(/\s+/)[0] || 'participante';
    const html = emailHtml(first, cap, c.dates || '', url);
    const text = `Olá, ${first}! Obrigado pela participação na ${cap}${c.dates ? ` (${c.dates})` : ''}. O seu certificado já pode ser baixado em:\n${url}\n\nDúvidas: WhatsApp (62) 3209-6723 · Instagram @cecate.co · https://cecate.fct.ufg.br/\nEste é um e-mail automático; não é preciso responder.`;
    try {
      await transporter.sendMail({ from, to: c.email, subject: `Seu certificado – ${cap}`, text, html });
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
