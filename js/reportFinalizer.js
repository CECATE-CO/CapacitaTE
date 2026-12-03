/**
 * CapacitaTE - Finalização da paginação dos relatórios no servidor
 * Versão: v.4.6.2
 */
(function (root) {
  const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  root.reportFinalizer = {
    getUrl() {
      const value = String(root.APP_ENV?.REPORT_FINALIZER_URL || '').trim();
      if (!value) return '';
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) {
        throw new Error('O endereço de finalização dos relatórios deve usar HTTPS.');
      }
      return url.href;
    },
    async finalize(blob) {
      const url = this.getUrl();
      if (!url) return { blob, finalized: false };
      const client = root.CapacitaTE?.auth?.client();
      const session = client ? (await client.auth.getSession()).data?.session : null;
      if (!session?.access_token) throw new Error('Entre novamente para finalizar o relatório.');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 150000);
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': DOCX_TYPE },
          body: blob, signal: controller.signal,
          credentials: 'omit', redirect: 'error', cache: 'no-store'
        });
        if (!response.ok) {
          const messages = {
            401: 'Sessão expirada. Entre novamente para finalizar o relatório.',
            403: 'Seu acesso à finalização do relatório não está autorizado.',
            413: 'O relatório excede o tamanho aceito pelo servidor.',
            429: 'O servidor está finalizando outro relatório. Tente novamente em instantes.',
            503: 'O serviço de paginação está indisponível. Tente novamente em instantes.',
            504: 'O cálculo das páginas demorou além do esperado. Tente novamente.'
          };
          throw new Error(messages[response.status] || 'Não foi possível finalizar os índices do relatório. Tente novamente.');
        }
        if (!response.headers.get('Content-Type')?.toLowerCase().startsWith(DOCX_TYPE) ||
            response.headers.get('X-Capacitate-Finalized') !== '1') {
          throw new Error('O servidor não confirmou a atualização dos índices. O arquivo não foi baixado.');
        }
        const result = await response.blob();
        const signature = new Uint8Array(await result.slice(0, 4).arrayBuffer());
        if (signature.length !== 4 || signature[0] !== 0x50 || signature[1] !== 0x4b ||
            signature[2] !== 3 || signature[3] !== 4) {
          throw new Error('O servidor devolveu um documento inválido. Tente novamente.');
        }
        return { blob: result, finalized: true };
      } catch (error) {
        if (error.name === 'AbortError') throw new Error('O cálculo das páginas demorou além do esperado. Tente novamente.');
        throw error;
      } finally { clearTimeout(timer); }
    }
  };
})(window);
