// CapacitaTE - código compartilhado pelas Edge Functions (enviar-confirmacao, enviar-certificados e certificados)
// Visual dos e-mails igual ao da pasta email/ (faixa âmbar, logo do CECATE, rodapé grafite) e envio pelo Gmail.
// Versão: v.4.6.2
import nodemailer from 'npm:nodemailer@6.9.16';
import { Buffer } from 'node:buffer';

// Endereço do site (Vercel): logo dos e-mails, imagens do certificado e página de certificados
export const SITE = (Deno.env.get('PUBLIC_SITE_URL') || 'https://capacitate.vercel.app').replace(/\/+$/, '');
export const CERT_PAGE = `${SITE}/publico/certificado.html`;

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const tz = 'America/Sao_Paulo';
export const fmtDateTime = (iso: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const fmtDay = (key: string) => (/^\d{4}-\d{2}-\d{2}$/.test(key) ? key.split('-').reverse().join('/') : key);
export const maskCpf = (cpf: string) => `***.${String(cpf).slice(3, 6)}.${String(cpf).slice(6, 9)}-**`;

export type LayoutOptions = { preheader?: string; to?: string; button?: [string, string]; codeBox?: string };

export function layout(title: string, intro: string, rows: [string, string][], footer: string, contacts: Record<string, string> = {}, opts: LayoutOptions = {}) {
  const table = rows.filter(([, v]) => v).map(([k, v]) =>
    `<tr><td style="padding:6px 14px 6px 0;color:#71717a;vertical-align:top;white-space:nowrap;font-size:14px;">${esc(k)}</td><td style="padding:6px 0;font-size:14px;color:#3f3f46;"><strong>${esc(v)}</strong></td></tr>`).join('');
  const button = opts.button ? `<tr><td align="center" style="padding:0 32px 24px 32px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#F5A800" style="border-radius:6px;"><a href="${esc(opts.button[1])}" target="_blank" style="display:inline-block;padding:14px 32px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:#27272a;text-decoration:none;border-radius:6px;">${esc(opts.button[0])}</a></td></tr></table></td></tr>` : '';
  const codeBox = opts.codeBox ? `<tr><td align="center" style="padding:0 32px 24px 32px;"><div style="display:inline-block;padding:16px 28px;background-color:#fff7e0;border:2px dashed #F5A800;border-radius:8px;font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:bold;letter-spacing:10px;color:#27272a;">${esc(opts.codeBox)}</div></td></tr>` : '';
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background-color:#f3f4f6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(opts.preheader || title)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f3f4f6;">
<tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
    <tr><td style="height:6px;line-height:6px;font-size:0;background-color:#F5A800;">&nbsp;</td></tr>
    <tr><td align="center" style="padding:32px 32px 8px 32px;"><img src="${SITE}/email/logo_cecate.png" width="240" alt="CECATE Centro-Oeste" style="display:block;width:240px;max-width:100%;height:auto;border:0;"></td></tr>
    <tr><td style="padding:24px 32px 0 32px;font-family:Arial,Helvetica,sans-serif;color:#3f3f46;">
      <h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#3f3f46;font-weight:bold;">${esc(title)}</h1>
      <p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;">${intro}</p>
      ${table ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 0 20px 0;font-family:Arial,Helvetica,sans-serif;">${table}</table>` : ''}
    </td></tr>
    ${codeBox}${button}
    <tr><td style="padding:0 32px 24px 32px;font-family:Arial,Helvetica,sans-serif;color:#52525b;">
      <p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;">${footer}</p>
      <p style="margin:0;font-size:12px;line-height:1.6;color:#71717a;">Dúvidas: WhatsApp ${esc(contacts.whatsapp || '(62) 3209-6723')} · Instagram ${esc(contacts.instagram || '@cecate.co')} · ${esc(contacts.site || 'https://cecate.fct.ufg.br/')}</p>
    </td></tr>
    <tr><td style="padding:20px 32px;background-color:#3f3f46;font-family:Arial,Helvetica,sans-serif;color:#e4e4e7;font-size:12px;line-height:1.6;">
      <strong style="color:#F5A800;">CapacitaTE</strong> — Capacitação em Transporte Escolar<br>
      CECATE Centro-Oeste · Universidade Federal de Goiás (UFG) · FNDE<br>
      <span style="color:#a1a1aa;">Mensagem automática${opts.to ? ` enviada para ${esc(opts.to)}` : ''}. Não responda a este e-mail.</span>
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>`;
}

// Versão em texto simples (para leitores que não mostram HTML)
export function toText(html: string) {
  return html
    .replace(/<head[\s\S]*?<\/head>/i, '')
    .replace(/<div style="display:none[^>]*>[\s\S]*?<\/div>/i, '')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '$2: $1')
    .replace(/<\/(tr|p|h1|h2|div)>/gi, '\n')
    .replace(/<\/td><td[^>]*>/gi, ': ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export type Attachment = { filename: string; content: Uint8Array; contentType: string };

// Nodemailer monta o MIME corretamente (assunto com acentos, partes texto e HTML, anexos)
export async function send(to: string, subject: string, html: string, attachments: Attachment[] = []) {
  const user = Deno.env.get('GMAIL_USER');
  const pass = (Deno.env.get('GMAIL_APP_PASSWORD') || '').replace(/\s+/g, '');
  if (!user || !pass) throw new Error('Configure GMAIL_USER e GMAIL_APP_PASSWORD nos segredos das Edge Functions.');
  const transporter = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
  await transporter.sendMail({
    from: Deno.env.get('MAIL_FROM') || 'CECATE Centro-Oeste <cecate@ufg.br>', to, subject, text: toText(html), html,
    attachments: attachments.map(a => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType }))
  });
}
