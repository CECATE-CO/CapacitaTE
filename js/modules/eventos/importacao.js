/**
 * CapacitaTE - Eventos: leitura da planilha de respostas (Google Forms) para importar inscrição + presença
 * Reconhece as colunas pelo cabeçalho (mesmo modelo do formulário de presença: "Você já está inscrito?", CPF, nome,
 * telefone, e-mail; e, para quem não estava inscrito, nascimento, 2º telefone, município, estado, segmento e cargo).
 * - Junta as respostas repetidas do mesmo CPF (a mais recente vale; campos vazios são completados pela outra).
 * - CPF inválido não entra: vira pendência com todos os dados, para correção depois (admin_import_event).
 * - Estado em texto livre ("Minas Gerais", "MG", "Ubaí - MG") vira a sigla; o município é casado com a base do IBGE.
 * Função pura (sem rede): parse(linhas, ibge) → { rows, issues, stats }. Usada pela página Eventos e pelos testes.
 * Versão: v.4.6.2
 */

(function (root) {
  const UF_NAMES = {
    AC: 'acre', AL: 'alagoas', AP: 'amapa', AM: 'amazonas', BA: 'bahia', CE: 'ceara', DF: 'distrito federal',
    ES: 'espirito santo', GO: 'goias', MA: 'maranhao', MT: 'mato grosso', MS: 'mato grosso do sul', MG: 'minas gerais',
    PA: 'para', PB: 'paraiba', PR: 'parana', PE: 'pernambuco', PI: 'piaui', RJ: 'rio de janeiro', RN: 'rio grande do norte',
    RS: 'rio grande do sul', RO: 'rondonia', RR: 'roraima', SC: 'santa catarina', SP: 'sao paulo', SE: 'sergipe', TO: 'tocantins'
  };
  const NAME_TO_UF = Object.fromEntries(Object.entries(UF_NAMES).map(([uf, n]) => [n, uf]));

  const norm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  function cpfValid(c) {
    if (!/^\d{11}$/.test(c) || /^(\d)\1{10}$/.test(c)) return false;
    for (const n of [9, 10]) {
      let s = 0;
      for (let i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i);
      if ((s * 10) % 11 % 10 !== Number(c[n])) return false;
    }
    return true;
  }

  // Estado em texto livre → sigla ("Minas Gerais", "MG", "Estado de São Paulo", "Ubaí - MG")
  function ufOf(text) {
    const n = norm(text);
    if (!n) return '';
    if (/^[a-z]{2}$/.test(n) && UF_NAMES[n.toUpperCase()]) return n.toUpperCase();
    const bare = n.replace(/^estado (de |do |da )?/, '');
    if (NAME_TO_UF[bare]) return NAME_TO_UF[bare];
    const tail = /\b([a-z]{2})$/.exec(n);
    if (tail && UF_NAMES[tail[1].toUpperCase()]) return tail[1].toUpperCase();
    const hit = Object.entries(NAME_TO_UF).sort((a, b) => b[0].length - a[0].length).find(([name]) => n.includes(name));
    return hit ? hit[1] : '';
  }

  // Data do Excel (Date, número serial ou texto dd/mm/aaaa) → ISO
  function toDate(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v)) return v;
    if (typeof v === 'number') return new Date(Math.round((v - 25569) * 86400000));
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(String(v).trim());
    if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
    const d = new Date(v);
    return isNaN(d) ? null : d;
  }
  const isoDay = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null);

  // Cabeçalho → campo
  function mapHeader(headers) {
    const idx = {};
    const phones = [];
    headers.forEach((h, i) => {
      const n = norm(h);
      if (!n) return;
      // A ordem importa: "Estado no qual o seu município pertence" e a pergunta do caso de sucesso citam "município"
      if (n.includes('carimbo') || n.includes('data hora') || n === 'timestamp') idx.submitted_at ??= i;
      else if (n.includes('endereco de e mail')) idx.account_email ??= i;
      else if (n.includes('cpf')) idx.cpf ??= i;
      else if (n.includes('caso de sucesso') || n.includes('relate de forma')) idx.success_case ??= i;
      else if (n.includes('ja esta inscrito')) idx.was_registered ??= i;
      else if (n.includes('nascimento')) idx.birth_date ??= i;
      else if (n.includes('estado') || n === 'uf') idx.uf ??= i;
      else if (n.includes('cargo') && n.includes('cacs')) idx.role_cacs ??= i;
      else if (n.includes('cargo')) idx.role_gestao ??= i;
      else if (n.includes('faz parte')) idx.category ??= i;
      else if (n.includes('municipio')) idx.municipality ??= i;
      else if (n.includes('nome')) idx.full_name ??= i;
      else if (n.includes('telefone')) phones.push(i);
      else if (n.includes('e mail') || n === 'email') idx.email ??= i;
    });
    if (phones.length) idx.phone = phones[0];
    if (phones.length > 1) idx.phone2 = phones[1];
    return idx;
  }

  function buildIbgeIndex(ibge) {
    const byUf = {}; const byName = {};
    (ibge || []).forEach(m => {
      const k = norm(m.n);
      (byUf[m.u] = byUf[m.u] || {})[k] = m;
      (byName[k] = byName[k] || []).push(m);
    });
    return { byUf, byName };
  }

  // Município em texto livre (+ UF) → { name, ibge, uf } da base do IBGE
  function matchMunicipality(text, uf, index) {
    const t = clean(text);
    if (!t) return null;
    const find = (name, u) => {
      const k = norm(name).replace(/^(prefeitura|municipio|cidade)( municipal)?( de| do| da)? /, '');
      const inUf = u && index.byUf[u] ? index.byUf[u][k] : null;
      if (inUf) return inUf;
      const any = index.byName[k];
      // Sem UF (ou UF que não bate), só aceita nome que existe em um único estado
      return any && any.length === 1 && (!u || any[0].u === u) ? any[0] : null;
    };
    let m = find(t, uf);
    // "Divinópolis MG", "Hortolandia sp", "Ubaí - MG", "Rio Verde/GO": UF grudada no fim
    const tail = /[\s\-/,(]+([A-Za-z]{2})\)?\s*$/.exec(t);
    if (!m && tail && UF_NAMES[tail[1].toUpperCase()]) m = find(t.slice(0, tail.index), uf || tail[1].toUpperCase());
    return m ? { name: m.n, ibge: String(m.c), uf: m.u } : null;
  }

  function categoryOf(v) {
    const n = norm(v);
    if (!n) return '';
    if (n.includes('cacs')) return 'CACS-FUNDEB';
    if (n.includes('gest')) return 'Gestão municipal';
    return '';
  }

  /**
   * linhas: matriz [cabeçalho, ...linhas] (como XLSX.utils.sheet_to_json(ws, { header: 1, raw: true }))
   * ibge: window.IBGE_DATA ([{ c, n, u }])
   */
  function parse(linhas, ibge) {
    const rowsIn = (linhas || []).filter(r => Array.isArray(r) && r.some(v => v !== null && v !== undefined && String(v).trim() !== ''));
    if (rowsIn.length < 2) throw new Error('A planilha está vazia ou só tem o cabeçalho.');
    const idx = mapHeader(rowsIn[0]);
    if (idx.cpf == null || idx.full_name == null) throw new Error('Não encontrei as colunas de CPF e de nome completo na primeira linha da planilha.');
    const index = buildIbgeIndex(ibge);
    const get = (r, k) => (idx[k] == null ? '' : r[idx[k]]);
    const stats = { lines: rowsIn.length - 1, valid: 0, unique: 0, merged: 0, invalid: 0, municipalityNotFound: 0, stateNormalized: 0, columns: Object.keys(idx) };

    const parsed = rowsIn.slice(1).map((r, i) => {
      const when = toDate(get(r, 'submitted_at'));
      let cpf = digits(get(r, 'cpf'));
      if (cpf.length > 0 && cpf.length < 11 && typeof get(r, 'cpf') === 'number') cpf = cpf.padStart(11, '0');
      const rawUf = clean(get(r, 'uf'));
      const uf = ufOf(rawUf) || ufOf(get(r, 'municipality'));
      if (rawUf && uf) stats.stateNormalized++;
      const munText = clean(get(r, 'municipality'));
      const mun = munText ? matchMunicipality(munText, uf, index) : null;
      const reg = norm(get(r, 'was_registered'));
      const birth = toDate(get(r, 'birth_date'));
      return {
        line: i + 2,
        cpf,
        cpf_informado: clean(get(r, 'cpf')),
        full_name: clean(get(r, 'full_name')),
        email: clean(get(r, 'email') || get(r, 'account_email')).toLowerCase(),
        phone: digits(get(r, 'phone')),
        phone2: digits(get(r, 'phone2')),
        birth_date: birth ? isoDay(birth) : null,
        municipality: mun ? mun.name : munText,
        ibge_code: mun ? mun.ibge : '',
        uf: mun ? mun.uf : uf,
        municipio_informado: munText && !mun ? munText : '',
        estado_informado: rawUf,
        category: categoryOf(get(r, 'category')),
        role_gestao: clean(get(r, 'role_gestao')),
        role_cacs: clean(get(r, 'role_cacs')),
        success_case: clean(get(r, 'success_case')),
        was_registered: reg === 'sim',
        submitted_at: when ? when.toISOString() : null
      };
    });

    const issues = [];
    const byCpf = new Map();
    parsed.forEach(p => {
      if (!cpfValid(p.cpf)) { issues.push(Object.assign({ reason: 'CPF inválido' }, p)); return; }
      stats.valid++;
      if (!byCpf.has(p.cpf)) byCpf.set(p.cpf, []);
      byCpf.get(p.cpf).push(p);
    });
    stats.invalid = issues.length;

    // Respostas do mesmo CPF: a mais recente vale; o que estiver vazio nela vem da outra. Data = a primeira resposta.
    const rows = [];
    byCpf.forEach(list => {
      list.sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)));
      const out = Object.assign({}, list[0]);
      list.slice(1).forEach(o => Object.keys(o).forEach(k => {
        if ((out[k] === '' || out[k] === null || out[k] === undefined) && o[k] !== '' && o[k] != null) out[k] = o[k];
      }));
      out.was_registered = list.some(o => o.was_registered);
      out.submitted_at = list.map(o => o.submitted_at).filter(Boolean).sort()[0] || null;
      if (list.length > 1) { out.merged = list.length; stats.merged += list.length - 1; }
      if (out.municipio_informado) stats.municipalityNotFound++;
      delete out.line; delete out.cpf_informado;
      rows.push(out);
    });
    rows.sort((a, b) => a.full_name.localeCompare(b.full_name, 'pt-BR'));
    stats.unique = rows.length;
    return { rows, issues, stats };
  }

  const api = { parse, ufOf, cpfValid, matchMunicipality, buildIbgeIndex, mapHeader };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) { root.CapacitaTE = root.CapacitaTE || {}; root.CapacitaTE.eventImport = api; }
})(typeof window !== 'undefined' ? window : null);
