// CapacitaTE - Edge Function certificados (migração 0008): PDF guardado no Storage e envio por e-mail pela equipe.
// Versão: v.4.6.2
//
// O PDF fica no bucket privado "certificados" (<capacitação>/<código>.pdf). Desde a v.4.5.7 o próprio servidor gera e
// guarda o arquivo (../_shared/certificateFile.ts) assim que o certificado é liberado; o painel ainda pode regerar
// ("Guardar PDFs no Supabase"). Esta função:
//   { action: 'stored', code }   → { path, filename } do arquivo guardado (link assinado de 5 min, sem o endereço do
//                                  servidor: o navegador completa com a URL pública) ou { stored: false }.
//                                  Sem arquivo ainda, gera e guarda na hora (só certificado liberado).
//                                  Público: o código (32 hex) é o mesmo do link do e-mail e do QR Code do certificado.
//   { action: 'email', codes }   → { sent, failed }  Equipe (Authorization: Bearer <sessão>, editar a Avaliação da
//                                  capacitação, ou editar Eventos). Envia com o PDF em anexo (gerado se necessário).
//                                  Em eventos, falha do PDF impede o envio; capacitações mantêm o link. Até 10 por chamada.
// Publique com "Verify JWT" desligado. Ambiente: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (já existem),
// GMAIL_USER, GMAIL_APP_PASSWORD e, opcionais, MAIL_FROM e PUBLIC_SITE_URL.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { esc, layout, maskCpf, send } from '../_shared/email.ts';
import { BUCKET, certificateReleased, ensureCertificatePdf, pdfAttachment, siteUrl as siteOf } from '../_shared/certificateFile.ts';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const URL_ = Deno.env.get('SUPABASE_URL')!;
const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

// deno-lint-ignore no-explicit-any
type Cert = { id: string; code: string; cpf: string; training_id: string; full_name: string | null; pdf_path: string | null; [k: string]: any };

const capOf = (t: { number?: number | null; polo?: string; uf?: string } | null) => [t && t.number ? `${t.number}ª Capacitação em Transporte Escolar` : 'Capacitação em Transporte Escolar', t && t.polo ? `${t.polo}${t.uf ? `/${t.uf}` : ''}` : ''].filter(Boolean).join(' – ');
const released = (c: Cert) => certificateReleased(db, c);
const siteUrl = () => siteOf(db);

const permCache = new WeakMap<Request, Map<string, boolean>>();
async function staffCan(req: Request, trainingId: string) {
  const cache = permCache.get(req) || new Map<string, boolean>();
  permCache.set(req, cache);
  if (!cache.has(trainingId)) {
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    let ok = false;
    if (jwt) {
      const user = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${jwt}` } } });
      const { data: u } = await user.auth.getUser(jwt);
      if (u && u.user) {
        const { data: training, error: trainingError } = await db.from('trainings').select('kind').eq('id', trainingId).maybeSingle();
        if (trainingError || !training) return false;
        const { data, error } = await user.rpc('has_perm', { p_module: training.kind === 'evento' ? 'eventos' : 'avaliacao', p_action: 'edit', p_training: trainingId });
        ok = !error && data === true;
      }
    }
    cache.set(trainingId, ok);
  }
  return cache.get(trainingId)!;
}

async function emailCertificate(c: Cert) {
  if (!(await released(c))) throw new Error('ainda não liberado (falta a avaliação)');
  const [{ data: person, error: personError }, { data: t, error: trainingError }] = await Promise.all([
    db.from('people').select('full_name, email').eq('cpf', c.cpf).maybeSingle(),
    db.from('trainings').select('number, polo, uf, kind, data').eq('id', c.training_id).maybeSingle()
  ]);
  if (personError || trainingError) throw personError || trainingError;
  if (!t) throw new Error('Evento ou capacitação não encontrado.');
  let email = person && person.email;
  if (t && t.kind === 'evento') {
    const { data: attendance, error } = await db.from('attendance').select('email').eq('training_id', c.training_id).eq('cpf', c.cpf).order('submitted_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    email = (attendance && attendance.email) || email;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('sem e-mail válido no cadastro');
  const attachments = [];
  try { attachments.push(pdfAttachment(await ensureCertificatePdf(db, c))); } catch (e) {
    if (t && t.kind === 'evento') throw new Error('Não foi possível anexar o PDF. Nenhum e-mail foi enviado.');
    await db.from('audit_log').insert({ action: 'certificate.pdf_error', module_key: 'avaliacao', training_id: c.training_id, target: maskCpf(c.cpf), details: { message: String(e).slice(0, 300) } });
  }
  const cap = t && t.kind === 'evento' ? String(t.data?.title || 'Evento') : capOf(t);
  const url = `${await siteUrl()}/publico/certificado.html?c=${c.code}`;
  const first = String((person && person.full_name) || c.full_name || '').split(/\s+/)[0] || 'participante';
  const dates = t && t.data && t.data.datesFormatted;
  const html = layout('Seu certificado está disponível',
    `Olá, ${esc(first)}! Obrigado pela participação na <strong>${esc(cap)}</strong>${dates ? ` (${esc(dates)})` : ''}. ` +
      (attachments.length ? 'O seu certificado segue anexo a este e-mail, em PDF.' : 'O seu certificado já pode ser baixado pelo botão abaixo.'),
    [], `Você também pode baixá-lo a qualquer momento pelo botão acima. Se ele não funcionar, copie e cole no navegador: <span style="word-break:break-all;">${esc(url)}</span>`, {},
    { to: email, button: ['Baixar meu certificado', url], preheader: `Certificado da ${cap}` });
  await send(email, `Seu certificado – ${cap}`, html, attachments);
  const { error: savedError } = await db.from('certificates').update({ email_sent_at: new Date().toISOString(), email_status: 'enviado' }).eq('id', c.id);
  if (savedError) throw new Error('E-mail enviado, mas não foi possível registrar o envio. Confira antes de reenviar.');
  await db.from('audit_log').insert({ action: 'certificate.email', module_key: 'avaliacao', training_id: c.training_id, target: maskCpf(c.cpf), details: { anexo: attachments.length > 0 } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Método não permitido.' }, 405);
  // deno-lint-ignore no-explicit-any
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'Corpo inválido.' }, 400); }

  try {
    if (body.action === 'stored') {
      const code = String(body.code || '').trim().toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(code)) return json({ error: 'Código de certificado inválido.' }, 400);
      const { data: c } = await db.from('certificates').select('*').eq('code', code).maybeSingle();
      if (!c || !(await released(c as Cert))) return json({ stored: false });
      let file;
      try { file = await ensureCertificatePdf(db, c as Cert); } catch (_e) { return json({ stored: false }); }
      const filename = file.filename;
      const { data, error } = await db.storage.from(BUCKET).createSignedUrl(file.path, 300, { download: filename });
      if (error || !data) return json({ stored: false });
      return json({ stored: true, path: data.signedUrl.replace(/^https?:\/\/[^/]+/, ''), filename });
    }

    if (body.action === 'email') {
      const codes: string[] = (Array.isArray(body.codes) ? body.codes : []).slice(0, 10).map((x: unknown) => String(x).trim().toLowerCase());
      const { data: list, error: listError } = await db.from('certificates').select('*').in('code', codes);
      if (listError) throw listError;
      let sent = 0; const failed: { code: string; name: string | null; error: string }[] = [];
      for (const code of codes) {
        if (!(list || []).some((c: Cert) => c.code === code)) failed.push({ code, name: null, error: 'Certificado não encontrado' });
      }
      for (const c of (list || []) as Cert[]) {
        if (!(await staffCan(req, c.training_id))) { failed.push({ code: c.code, name: c.full_name, error: 'sem permissão' }); continue; }
        try { await emailCertificate(c); sent++; } catch (e) { failed.push({ code: c.code, name: c.full_name, error: String((e as Error).message || e).slice(0, 200) }); }
      }
      return json({ sent, failed });
    }

    return json({ error: 'Ação inválida.' }, 400);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
