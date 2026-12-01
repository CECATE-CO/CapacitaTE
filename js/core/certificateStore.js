/**
 * CapacitaTE - Certificados guardados no Supabase Storage (migração 0008)
 * O PDF é gerado pelo modelo do certificado (js/core/certificatePdf.js) e enviado ao bucket privado "certificados"
 * como <capacitação>/<código>.pdf; staff_certificate_pdf_saved registra o arquivo em certificates.pdf_path.
 * Baixar usa sempre o arquivo guardado (link assinado de 5 min). O envio por e-mail com o PDF anexo passa pela
 * Edge Function certificados. Usado pela Avaliação (lista da capacitação) e por Administração › Certificados.
 * Versão: v.4.5.9
 */

window.CapacitaTE = window.CapacitaTE || {};

(function () {
  const BUCKET = 'certificados';
  const client = () => CapacitaTE.supabaseClient.get();

  // Mesmo nome do PDF gerado na página pública (certificatePdf.fileName)
  const fileNameOf = (cert, number) => CapacitaTE.certificatePdf.fileName({ full_name: cert.full_name, training: { number } });

  /**
   * Garante o PDF no Storage (gera e envia se ainda não houver, ou se force). cert = { code, training_id, pdf_path }.
   * Devolve o caminho no bucket. Exige permissão de edição da Avaliação na capacitação.
   */
  async function ensureStored(cert, { force = false } = {}) {
    if (cert.pdf_path && !force) return cert.pdf_path;
    const res = await client().rpc('public_certificate', { p_code: cert.code });
    if (res.error) throw res.error;
    if (!res.data || !res.data.available) throw new Error((res.data && res.data.reason) || 'Certificado ainda não liberado.');
    const blob = await CapacitaTE.certificatePdf.generate(res.data);
    const path = `${cert.training_id}/${cert.code}.pdf`;
    const up = await client().storage.from(BUCKET).upload(path, blob, { contentType: 'application/pdf', upsert: true });
    if (up.error) {
      if (/bucket|not found/i.test(up.error.message || '')) throw new Error('O bucket "certificados" não existe no Storage: rode a migração 0008.');
      throw up.error;
    }
    const saved = await client().rpc('staff_certificate_pdf_saved', { p_code: cert.code, p_path: path });
    if (saved.error) throw saved.error;
    cert.pdf_path = path;
    cert.pdf_at = new Date().toISOString();
    return path;
  }

  /**
   * Baixa o PDF guardado. Se ainda não estiver no Storage e a pessoa puder editar, guarda antes; senão gera na hora.
   */
  async function download(cert, { number, canStore = true } = {}) {
    if (!cert.pdf_path && canStore) await ensureStored(cert);
    if (!cert.pdf_path) {
      const res = await client().rpc('public_certificate', { p_code: cert.code });
      if (res.error) throw res.error;
      if (!res.data || !res.data.available) throw new Error((res.data && res.data.reason) || 'Certificado ainda não liberado.');
      return CapacitaTE.certificatePdf.download(res.data);
    }
    const { data, error } = await client().storage.from(BUCKET).createSignedUrl(cert.pdf_path, 300, { download: fileNameOf(cert, number) });
    if (error) throw error;
    const a = document.createElement('a');
    a.href = data.signedUrl;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /**
   * Envia por e-mail (PDF anexo) pela Edge Function certificados, em lotes de 10. onProgress(enviados, falhas, total).
   */
  async function email(codes, onProgress) {
    const { data: s } = await client().auth.getSession();
    const jwt = s && s.session && s.session.access_token;
    if (!jwt) throw new Error('Sessão expirada. Entre de novo.');
    const base = SUPABASE_CONFIG.url.replace(/\/+$/, '');
    let sent = 0; const failed = [];
    for (let i = 0; i < codes.length; i += 10) {
      let res;
      try {
        res = await fetch(`${base}/functions/v1/certificados`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: SUPABASE_CONFIG.anonKey, Authorization: `Bearer ${jwt}` },
          body: JSON.stringify({ action: 'email', codes: codes.slice(i, i + 10) })
        });
      } catch (e) {
        throw new Error('Sem conexão com a Edge Function certificados.');
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.msg || `A função certificados respondeu ${res.status}. Confira se ela foi instalada no servidor.`);
      sent += data.sent || 0;
      failed.push(...(data.failed || []));
      if (onProgress) onProgress(sent, failed.length, codes.length);
    }
    return { sent, failed };
  }

  CapacitaTE.certificateStore = { ensureStored, download, email, fileNameOf, BUCKET };
})();
