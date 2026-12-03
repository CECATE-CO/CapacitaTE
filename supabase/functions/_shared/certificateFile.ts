// CapacitaTE - PDF do certificado guardado no Storage, gerado automaticamente pelo servidor
// Versão: v.4.6.2
//
// ensureCertificatePdf(db, certificado): devolve o PDF guardado no bucket privado "certificados"
// (<capacitação>/<código>.pdf); se ainda não houver arquivo, gera com o modelo do certificado (certificatePdf.ts),
// guarda e registra em certificates.pdf_path/pdf_at. Usado pela enviar-confirmacao (avaliação), pela
// enviar-certificados (rodada de hora em hora) e pela certificados (download e envio pela equipe).
// Só gera certificado liberado (avaliação respondida): quem chama confere antes com certificateReleased().
// O fundo (JPEG) vem de assets/certificado/fundo.js do site publicado (ou do GitHub), guardado em memória.
import { base64ToBytes, certificateFileName, generateCertificatePdf, type Template } from './certificatePdf.ts';
import { SITE } from './email.ts';

export const BUCKET = 'certificados';
const GITHUB_RAW = 'https://raw.githubusercontent.com/CECATE-CO/CapacitaTE/main';

// deno-lint-ignore no-explicit-any
type Db = any;
// deno-lint-ignore no-explicit-any
export type CertRow = { id: string; code: string; cpf: string; training_id: string; full_name: string | null; template_id?: number | null; pdf_path?: string | null; created_at?: string; [k: string]: any };

/** Endereço público do site: app_settings.public_base_url (se não for o GitHub Pages antigo) ou PUBLIC_SITE_URL. */
export async function siteUrl(db: Db) {
  const { data } = await db.from('app_settings').select('value').eq('key', 'public_base_url').maybeSingle();
  const v = String((data && data.value) || '').replace(/\/+$/, '');
  return v && !/github\.io/i.test(v) ? v : SITE;
}

export async function certificateReleased(db: Db, c: CertRow) {
  // Evento (migração 0009): liberado na confirmação da presença
  const { data: t } = await db.from('trainings').select('*').eq('id', c.training_id).maybeSingle();
  if (t && t.kind === 'evento') return true;
  const { count } = await db.from('evaluations').select('id', { count: 'exact', head: true }).eq('training_id', c.training_id).eq('cpf', c.cpf);
  return (count || 0) > 0;
}

let backgroundCache: Uint8Array | null = null;
async function background(site: string) {
  if (backgroundCache) return backgroundCache;
  let lastError: unknown = null;
  for (const base of [site, GITHUB_RAW]) {
    try {
      const r = await fetch(`${base}/assets/certificado/fundo.js`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const m = /certificateBackground\s*=\s*['"]([A-Za-z0-9+/=]+)['"]/.exec(await r.text());
      if (!m) throw new Error('fundo.js sem a imagem');
      backgroundCache = base64ToBytes(m[1]);
      return backgroundCache;
    } catch (e) { lastError = e; }
  }
  throw new Error(`Não foi possível carregar o fundo do certificado (${String(lastError)}).`);
}

export type CertificateFile = { bytes: Uint8Array; path: string; filename: string; generated: boolean };

export async function ensureCertificatePdf(db: Db, c: CertRow, opts: { site?: string } = {}): Promise<CertificateFile> {
  const [{ data: t }, { data: person }] = await Promise.all([
    db.from('trainings').select('*').eq('id', c.training_id).maybeSingle(),
    db.from('people').select('full_name').eq('cpf', c.cpf).maybeSingle()
  ]);
  const fullName = String((person && person.full_name) || c.full_name || '').trim();
  const filename = certificateFileName(fullName, t && t.number);

  if (c.pdf_path) {
    const { data, error } = await db.storage.from(BUCKET).download(c.pdf_path);
    if (!error && data) return { bytes: new Uint8Array(await data.arrayBuffer()), path: c.pdf_path, filename, generated: false };
  }

  // Modelo do certificado (o vigente quando ele foi emitido; sem ele, o mais recente)
  let tplQuery = db.from('certificate_templates').select('config');
  tplQuery = c.template_id ? tplQuery.eq('id', c.template_id) : tplQuery.order('id', { ascending: false }).limit(1);
  const { data: tplRows } = await tplQuery;
  let template = ((tplRows && tplRows[0] && tplRows[0].config) || {}) as Template;
  const td = (t && t.data) || {};
  const isEvent = !!(t && t.kind === 'evento');
  // Evento (migração 0009): o texto do certificado vem do evento; fundo, assinaturas e posições continuam do modelo
  if (isEvent && String(td.certificateBody || '').trim()) template = { ...template, body: String(td.certificateBody) };

  const site = opts.site || await siteUrl(db);
  const bytes = await generateCertificatePdf({
    code: c.code,
    full_name: fullName,
    issued_at: c.created_at,
    training: { number: t && t.number, polo: t && t.polo, uf: t && t.uf, startDate: td.startDate, endDate: td.endDate, datesFormatted: td.datesFormatted, workload: td.workload, kind: t && t.kind, title: td.title },
    template,
    base_url: site
  }, await background(site));

  const path = `${c.training_id}/${c.code}.pdf`;
  const { error: upErr } = await db.storage.from(BUCKET).upload(path, new Blob([bytes], { type: 'application/pdf' }), { contentType: 'application/pdf', upsert: true });
  if (upErr) throw new Error(`Não foi possível guardar o PDF: ${upErr.message}`);
  await db.from('certificates').update({ pdf_path: path, pdf_at: new Date().toISOString() }).eq('id', c.id);
  c.pdf_path = path;
  return { bytes, path, filename, generated: true };
}

export const pdfAttachment = (f: CertificateFile) => ({ filename: f.filename, content: f.bytes, contentType: 'application/pdf' });
