// CapacitaTE - Edge Function certificados (migração 0008): PDF guardado no Storage e envio por e-mail pela equipe.
// Versão: v.4.5.6
//
// O PDF é gerado no navegador pelo modelo do certificado (js/core/certificatePdf.js) e guardado pelo painel no bucket
// privado "certificados" (<capacitação>/<código>.pdf). Esta função:
//   { action: 'stored', code }   → { path, filename } do arquivo guardado (link assinado de 5 min, sem o endereço do
//                                  servidor: o navegador completa com a URL pública) ou { stored: false }.
//                                  Público: o código (32 hex) é o mesmo do link do e-mail e do QR Code do certificado.
//   { action: 'email', codes }   → { sent, failed }  Equipe (Authorization: Bearer <sessão>, editar a Avaliação da
//                                  capacitação). Envia o certificado com o PDF guardado em anexo (ou só o link,
//                                  se ainda não houver arquivo). Até 10 por chamada.
// Publique com "Verify JWT" desligado. Ambiente: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (já existem),
// GMAIL_USER, GMAIL_APP_PASSWORD e, opcionais, MAIL_FROM e PUBLIC_SITE_URL.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { SITE, esc, layout, maskCpf, send } from '../_shared/email.ts';

const BUCKET = 'certificados';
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
// Mesmo nome do PDF gerado no navegador (js/core/certificatePdf.js, fileName)
const fileName = (c: Cert, number?: number | null) => {
  const name = String(c.full_name || 'participante').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `certificado-${number ? `${number}CTE-` : ''}${name || 'participante'}.pdf`;
};

async function released(c: Cert) {
  const { count } = await db.from('evaluations').select('id', { count: 'exact', head: true }).eq('training_id', c.training_id).eq('cpf', c.cpf);
  return (count || 0) > 0;
}

async function siteUrl() {
  const { data } = await db.from('app_settings').select('value').eq('key', 'public_base_url').maybeSingle();
  const v = String((data && data.value) || '').replace(/\/+$/, '');
  return v && !/github\.io/i.test(v) ? v : SITE;
}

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
        const { data, error } = await user.rpc('has_perm', { p_module: 'avaliacao', p_action: 'edit', p_training: trainingId });
        ok = !error && data === true;
      }
    }
    cache.set(trainingId, ok);
  }
  return cache.get(trainingId)!;
}

async function emailCertificate(c: Cert) {
  if (!(await released(c))) throw new Error('ainda não liberado (falta a avaliação)');
  const [{ data: person }, { data: t }] = await Promise.all([
    db.from('people').select('full_name, email').eq('cpf', c.cpf).maybeSingle(),
    db.from('trainings').select('number, polo, uf, data').eq('id', c.training_id).maybeSingle()
  ]);
  const email = person && person.email;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('sem e-mail válido no cadastro');
  const attachments = [];
  if (c.pdf_path) {
    const { data, error } = await db.storage.from(BUCKET).download(c.pdf_path);
    if (!error && data) attachments.push({ filename: fileName(c, t && t.number), content: new Uint8Array(await data.arrayBuffer()), contentType: 'application/pdf' });
  }
  const cap = capOf(t);
  const url = `${await siteUrl()}/publico/certificado.html?c=${c.code}`;
  const first = String((person && person.full_name) || c.full_name || '').split(/\s+/)[0] || 'participante';
  const dates = t && t.data && t.data.datesFormatted;
  const html = layout('Seu certificado está disponível',
    `Olá, ${esc(first)}! Obrigado pela participação na <strong>${esc(cap)}</strong>${dates ? ` (${esc(dates)})` : ''}. ` +
      (attachments.length ? 'O seu certificado segue anexo a este e-mail, em PDF.' : 'O seu certificado já pode ser baixado pelo botão abaixo.'),
    [], `Você também pode baixá-lo a qualquer momento pelo botão acima. Se ele não funcionar, copie e cole no navegador: <span style="word-break:break-all;">${esc(url)}</span>`, {},
    { to: email, button: ['Baixar meu certificado', url], preheader: `Certificado da ${cap}` });
  await send(email, `Seu certificado – ${cap}`, html, attachments);
  await db.from('certificates').update({ email_sent_at: new Date().toISOString(), email_status: 'enviado' }).eq('id', c.id);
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
      if (!c || !c.pdf_path || !(await released(c as Cert))) return json({ stored: false });
      const { data: t } = await db.from('trainings').select('number').eq('id', c.training_id).maybeSingle();
      const filename = fileName(c as Cert, t && t.number);
      const { data, error } = await db.storage.from(BUCKET).createSignedUrl(c.pdf_path, 300, { download: filename });
      if (error || !data) return json({ stored: false });
      return json({ stored: true, path: data.signedUrl.replace(/^https?:\/\/[^/]+/, ''), filename });
    }

    if (body.action === 'email') {
      const codes: string[] = (Array.isArray(body.codes) ? body.codes : []).slice(0, 10).map((x: unknown) => String(x).trim().toLowerCase());
      const { data: list } = await db.from('certificates').select('*').in('code', codes);
      let sent = 0; const failed: { code: string; name: string | null; error: string }[] = [];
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
