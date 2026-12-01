# CapacitaTE — Backlog e estado do projeto

> **Para o agente que continuar:** leia este arquivo depois de `CLAUDE.md`, `.agents/rules/guidelines.md`,
> `.agents/specs/capacitate-modular.md` e `.agents/specs/formularios.md` (estrutura oficial dos 3 formulários públicos,
> escrita pelo usuário; vale sobre os PDFs). Para a futura migração a um Supabase local: `.agents/specs/migracao-supabase-local.md`. Ele registra o que já foi feito, o que está aplicado no Supabase,
> o que falta e as decisões tomadas com o usuário. **Atualize-o a cada versão.**

Última atualização: 01/12/2026 · versão **v.4.6.1** · branch ativa desta alteração: `main` (local, AGUARDANDO TESTE DO USUÁRIO; não commitar antes da liberação).

**v.4.6.1 (01/12/2026) — Eventos pontuais (webinars, palestras, workshops) com inscrição, presença e certificado (pedido do usuário):**
- **Modelo:** evento = registro de `trainings` com `kind = 'evento'` (migração **0009_eventos.sql**, também no fim do `schema.sql`; pendente no servidor: pacote `Downloads/eventos-servidor.zip` com `instalar-eventos.sh`, ou `atualizar-servidor.sh` depois do push). Reaproveita formulários, respostas, pessoas e certificados das capacitações.
- **Regras do evento:** certificado liberado na confirmação da presença (`_certificate_block_reason`); texto do certificado do próprio evento (`data.certificateBody`, campos `{nome}`, `{evento}`, `{data}`, `{carga_horaria}`) aplicado em `public_certificate` (`_certificate_template_for`), no servidor (`certificateFile.ts`) e no navegador; município de todo o Brasil (`config.nationalMunicipality`: UF + município do IBGE, validado em `_check_person`); `public_submit_attendance` devolve o código do certificado (só na presença recém-registrada).
- **Nenhum e-mail automático para eventos:** `_request_confirmation_email` ignora respostas de eventos (verifica a tabela de origem porque o mesmo gatilho atende os códigos de "Meus certificados"); `enviar-confirmacao` também pula; rodada horária e lembretes excluem `kind = 'evento'`. Aba "Envio por e-mail" preparada e desativada.
- **Painel › Eventos** (`js/modules/eventos/module.js`, só admin ou permissão "eventos"): lista, cadastro (tipo, nome, modalidade, datas, carga horária, local, texto do certificado com PDF de exemplo), links de inscrição (passo 1) e presença (passo 2), abas Inscrição/Presença (mesmas telas das capacitações, sem painel de vagas), certificados (`staff_event_certificates`: uma chamada, modelo enviado uma vez), "Gerar e guardar PDFs" com progresso real, importar planilha, pendências (CPF inválido com os dados; corrigir e importar ou descartar: `import_issues`, `admin_resolve_import_issue`, `admin_dismiss_import_issue`).
- **Importação** (`js/modules/eventos/importacao.js`, função pura): reconhece as colunas do Google Forms pelo cabeçalho (ordem importa: "Estado no qual o seu município pertence" e a pergunta do caso de sucesso citam "município"), junta respostas repetidas do mesmo CPF (mais recente vale; vazios completados), CPF inválido vira pendência, estado vira UF, município casado com o IBGE (aceita "Divinópolis MG", "Ubaí - MG"). `admin_import_event` grava pessoa (sem sobrescrever dados existentes), inscrição, presença (no dia do evento) e certificado, em lotes de até 300.
- **Planilha do Webinar Aspectos de Regulação do Transporte Escolar (26/11/2026, 2 h)**, analisada localmente (pasta `dados-sensiveis/`, fora do Git): 477 respostas, 440 participantes únicos, 31 respostas repetidas (conferido: mesmo nome/telefone/e-mail), 6 CPFs inválidos (viram pendência), 144 de 147 municípios casados com o IBGE. Decisões do usuário: todas as respostas ganham certificado (inclusive de 25/11 e de depois de 26/11); texto aprovado do certificado; acesso por "Meus certificados" com código no e-mail. A carga real é feita pelo usuário no painel (regra: o agente não grava no banco).
- Outros: `db.js` não traz eventos para a lista local de capacitações; formulários públicos com o nome do evento, UF + município e certificado na tela de presença; "Meus certificados" mostra o nome do evento; contraste da tela verde de presença e título longo sob o botão de tema corrigidos.
- Validações: SQL com pglast (57 comandos, 15 blocos PL/pgSQL) e `schema.sql` (405); Edge Functions conferidas; telas testadas no Edge headless com Supabase simulado e dados fictícios (lista, cadastro, abas, importação, pendências, e-mail, geração dos PDFs) nos temas claro e escuro; fluxo público de presença de evento de ponta a ponta (payload com UF/IBGE, botão do certificado); certificado do evento conferido; testes 50/50, 16/16, 29/29 (certificado no servidor) e finalização ok.

**v.4.6.0 (01/12/2026) — reaplica sobre a v.4.5.9 as mudanças que estavam só no computador do usuário (antes numeradas v.4.5.6 e v.4.5.7, números que o remoto passou a usar para outras versões):**
- **Relatório em PDF via LaTeX** (feito sobre a v.4.5.5 e trazido para cá): relatório em PDF via
LaTeX, com sumário e índices paginados corretamente. Decisão tomada com o usuário: o LaTeX não corrige o sumário do Word
(convertido para Word, o sumário volta a ser um campo que o Word precisa recalcular); por isso a opção é gerar o PDF.
- Botão "Baixar em PDF (LaTeX)" na Geração do Relatório (`app.downloadDocxReport('latex')`, mesma preparação de dados e
  gráficos do Word).
- `js/reportLatexGenerator.js` converte o próprio .docx gerado por `reportDocxGenerator.js` em LaTeX (XeLaTeX): seções
  com margens próprias, cabeçalhos e rodapés (fancyhdr), capa e tabelas de layout (tabular com alturas exatas e
  sombreamento), tabelas de dados (longtable, cabeçalho repetido, mesclagens, bordas por célula), imagens, legendas e
  títulos. Sumário, índice de figuras e de tabelas: `\addcontentsline` + `\@starttoc`, com as páginas reais. Assim,
  qualquer mudança no conteúdo do Word vale para o PDF.
- Sem `APP_ENV.REPORT_LATEX_URL`: baixa `NNCTE_Relatório_LaTeX.zip` (main.tex, img/, latexmkrc e LEIA-ME.txt) para o
  Overleaf (compilador XeLaTeX) ou `latexmk -xelatex`. Com a URL: envia ao serviço `scripts/servidor/latex-relatorios`
  (Docker + TeX Live, mesma autenticação do finalizador, sem shell-escape, openin/openout restritos) e baixa o PDF.
  `atualizar-env.js` aceita `REPORT_LATEX_URL`.
- Validação: o .tex gerado de um relatório sintético completo (com fotos, apêndices e tabelas mescladas) passou na
  checagem estrutural (chaves, ambientes, imagens, comandos). A compilação real não foi feita no ambiente do agente,
  porque o download de um motor LaTeX foi bloqueado; o teste de compilação fica com o usuário (exemplo em
  `Downloads/exemplo-relatorio-latex.zip`).
- 1º teste do usuário no Overleaf: falhou porque o Overleaf compilou com pdfLaTeX (ignorou o latexmkrc) e o preâmbulo
  exigia fontspec. Corrigido: o preâmbulo usa `iftex` (pdfLaTeX: T1 + utf8 + tgtermes/tgheros; XeLaTeX: fontspec) e
  `clean()` troca ou remove caracteres que o pdfLaTeX não imprime (havia emoji nas respostas da 16ª).
- 2º teste: o usuário confirmou que o relatório da 16ª saiu perfeito no Overleaf.
- PDF pronto pelo sistema: o botão consulta `<Supabase>/latex/health` (ou `REPORT_LATEX_URL`). Com o serviço no ar,
  compila e baixa o PDF; sem ele, ou se a compilação falhar, baixa o .zip. `instalar-latex.sh` sobe o container
  `capacitate-latex` na rede do Supabase e cria a rota `/latex/` no Kong (backup do kong.yml); não exige mudança no
  túnel da Cloudflare. Limite de 90 s, por causa dos 100 s da Cloudflare. Pacote para quem administra o servidor:
  `Downloads/latex-relatorios-servidor.zip`. Ainda NÃO instalado no servidor.
- Sumário do Word mais preciso sem servidor (`js/reportPagination.js`): se o finalizador do servidor não estiver ativo,
  o download do Word simula a paginação no navegador e grava as páginas nos campos PAGEREF (sumário, índice de figuras
  e de tabelas). Regras medidas no Word (modo 15) por automação COM: entre parágrafos vale o MAIOR entre o "depois" e o
  "antes"; o "antes" some no topo de página por quebra natural; linha só de imagem = altura da imagem; a marca de
  parágrafo (11 pt) pode aumentar a última linha (células com texto 10 pt); tabelas sem estilo têm margem interna
  ZERO; ajuste automático = largura preferida, alargando só a coluna em que uma palavra inteira não cabe;
  `white-space: normal` (o espaço da quebra não ocupa largura); texto do navegador ~1,6% mais largo que o do Word
  (`WIDTH_SCALE` = 1,016, faixa válida de 1,2% a 2,0%). Validação contra o Word: 5 documentos (sintético, 16ª,
  18ª, 20ª e uma variante em Arial), 123 entradas de sumário/índices, ANTES 90 erradas, AGORA 0; 400 contagens de
  linhas de parágrafo, todas iguais. O .docx final abre no Word e exibe os números certos sem atualizar campos.
  Cerca de 3 s por relatório.

- **Caixa de rolagem da Tabela 1:** Cadastro da capacitação › Tabela 1 (municípios convocados) com caixa de rolagem própria (`.mun-table-scroll`, até 480 px; cabeçalho fixo), para listas longas como "Brasil (todos os estados)" (pedido do usuário).

**v.4.5.9 (01/12/2026) — portas do ambiente local (pedido do usuário):**
- **CapacitaTE roda na porta 8100** (`python -m http.server 8100` ou `npx serve . -l 8100`, abrir `http://localhost:8100/`). **A PNITE roda na 8000**: o agente nunca usa, ocupa nem encerra processos nessa porta. Regra nova em `.agents/rules/guidelines.md` §3.5 e resumo no `CLAUDE.md`.
- Ajustados: §16 de `capacitate-modular.md` (validação por servidor local na 8100), instrução de `scripts/validar-exportacao.html` e `.env.example` (o exemplo `http://localhost:8000` do Supabase saiu; a 8000 local é da PNITE). `.claude/launch.json` local (fora do Git) com a 8100.
- Não mudou: a 8000 de `scripts/servidor/*.sh` e de `http://kong:8000/...` é o Kong dentro do servidor (docker), não o computador do usuário. Redirect URLs do Auth já aceitam `localhost:*`, então a 8100 funciona no login sem configurar nada.

**v.4.5.8 (01/12/2026) — pré-visualização do certificado com arrastar (pedido do usuário):**
- Administração › Certificados abre com **"Pré-visualização"**: o PDF de exemplo real (mesmo gerador do certificado) desenhado pelo pdf.js num canvas, com uma alça por elemento. Arrastar (ou setas; Shift = 10 pt) move: texto, cidade e data, QR Code, endereço de validação, bloco de cada assinatura e só a imagem da assinatura. Redesenha a cada mudança do texto/assinaturas. "Voltar às posições padrão" zera tudo. Vale depois de "Salvar modelo" (nova versão do modelo; certificados já emitidos não mudam).
- Modelo (`certificate_templates.config`): `positions: { body, city, qr, url }` e, em cada assinatura, `position` (bloco) e `offsetX` (imagem; `offsetY` já existia, agora ±200). Deslocamentos em pontos, y para baixo, limitados à página. Sem eles, o PDF sai idêntico ao da v.4.5.7 (conferido byte a byte).
- `certificatePdf.generate(data, { boxes })` (navegador) e `generateCertificatePdf(data, fundo, { boxes })` (servidor) aplicam as posições e devolvem as caixas dos elementos; os dois continuam iguais (teste 29/29, inclusive com posições e caixas).
- Validações: `testes-certificado-servidor.mjs` 29/29; testes 34/34 e 16/16; painel testado no Edge headless com Supabase simulado (arrastar 5 elementos, teclado, campos da assinatura atualizados, "Salvar" grava as posições, restaurar); Edge Functions empacotadas com esbuild.
- **Servidor:** para os certificados gerados pelo servidor seguirem as posições, rodar de novo `atualizar-servidor.sh` (copia o `_shared/certificatePdf.ts` novo). Sem isso, o servidor ignora as posições e usa o layout padrão.

**v.4.5.7 (01/12/2026) — PDF do certificado gerado, guardado e anexado pelo servidor, sem ninguém clicar (pedido do usuário: "a emissão tem que ser automática"):**
- A emissão já era automática (gatilhos da 0007 na presença e na avaliação). O que dependia do painel era o PDF: agora as Edge Functions geram o arquivo com o mesmo modelo, guardam no bucket `certificados` e registram `pdf_path/pdf_at`.
- `supabase/functions/_shared/certificatePdf.ts`: porte de `js/core/certificatePdf.js` com o mesmo layout (decodificador de PNG próprio para as assinaturas; QR Code por `_shared/qrcode.js`, cópia de `js/vendor/qrcode.min.js`). **Ao mudar o layout de um, mude o outro**; `scripts/testes-certificado-servidor.mjs` compara os dois byte a byte.
- `supabase/functions/_shared/certificateFile.ts` (`ensureCertificatePdf`): devolve o PDF guardado ou gera e guarda. O fundo vem de `<site>/assets/certificado/fundo.js` (reserva: GitHub `main`), guardado em memória.
- Onde roda: `enviar-confirmacao` (confirmação da avaliação = certificado liberado, agora com o **PDF anexo**), `enviar-certificados` (rodada de hora em hora, com anexo) e `certificados` (`stored` gera se faltar; `email` da equipe). Se a geração falhar, o e-mail vai só com o link e fica `certificate.pdf_error` no `audit_log`.
- Painel: texto da Avaliação › Certificados explica que tudo é automático; os botões "Emitir para todos" e "Guardar PDFs" ficam para registros anteriores aos certificados ou para refazer PDFs depois de trocar o modelo.
- **Servidor (01/12, com o usuário):** `confirmation_function_url` ainda apontava para o projeto antigo (`tjvhbkhttxbjajcznfrp.supabase.co`, "Couldn't resolve host name") e foi corrigido à mão para `http://kong:8000/...`; e-mail de inscrição confirmado. Migrações 0007 e 0008 aplicadas pelo SQL Editor. Presenças anteriores à 0007 não têm certificado (usar "Emitir para todos").
- Validações: `testes-certificado-servidor.mjs` 17/17 (PDF do servidor idêntico ao do navegador em 4 casos sem assinatura; PNG das assinaturas; PNG RGBA com filtros 0–4), PDF com assinaturas conferido visualmente; testes 34/34 e 16/16; Edge Functions empacotadas com esbuild. **Não executado no servidor.**
- **Pendente do usuário:** rodar `atualizar-servidor.sh` (copia as funções novas, inclusive `_shared/certificatePdf.ts`, `certificateFile.ts` e `qrcode.js`); conferir `certificates_function_url` = `http://kong:8000/functions/v1/enviar-certificados` e o job `capacitate-certificados` (pg_cron); testar respondendo a uma avaliação.

**v.4.5.6 (30/11/2026) — login no padrão da PNITE, e-mails novos e certificados com código por e-mail e PDF no Storage (pedidos do usuário, em cima dos certificados do José da v.4.5.4):**
- **Histórico:** em paralelo, a `develop` recebeu um sistema de certificados próprio (commit `d82c5aa`, "v.4.4.7", guardado no branch local `backup/v4.4.7-certificados-proprios`). Ao sincronizar, a `main` já tinha o do José (v.4.5.3–v.4.5.5). Decisão do usuário: manter a base do José e acrescentar o que faltava; a `develop` volta a ser igual à `main`.
- **E-mails do login** em `email/` (publicados pela Vercel em `https://capacitate.vercel.app/email/`; visual da PNITE): `recuperacao`, `convite`, `confirmacao`, `link-de-acesso`, `alterar-email`, `reautenticacao` + `logo_cecate.png`. Substituem `supabase/templates/` (apagada). Ativação: `email/README.md` (bloco `auth` do `docker-compose.override.yml`). `instalar-supabase.sh` já usa os novos endereços, copia todas as funções e grava `public_base_url`.
- **Login:** mensagens do Auth em português (`auth.translateError`), botão de mostrar/ocultar senha, "Esqueci minha senha" com contagem "Enviar de novo em Ns" (10 s ou o tempo pedido pelo servidor, `GOTRUE_SMTP_MAX_FREQUENCY=10s`).
- **E-mails dos participantes** com o mesmo visual (`supabase/functions/_shared/email.ts`, usado por `enviar-confirmacao`, `enviar-certificados` e `certificados`). A lógica do José foi mantida (link do certificado na avaliação, rodada de hora em hora, lembrete). `public_base_url` do GitHub Pages é ignorado (usa `PUBLIC_SITE_URL`, padrão Vercel).
- **Migração 0008_certificados_codigo_storage.sql** (também no fim do `schema.sql`):
  - "Meus certificados" (`publico/certificado.html`): CPF → **código de 6 dígitos no e-mail do cadastro** (15 min, 5 tentativas, só o último vale; e-mail pela `enviar-confirmacao`) → acesso de 1 h na aba (`public_certificates_by_token`). `public_certificate_check` e `public_certificates_by_cpf` (data de nascimento) deixam de ser públicas. O link `?c=<código>` do e-mail/QR continua igual.
  - **PDF no Storage:** bucket privado `certificados` (`<capacitação>/<código>.pdf`), colunas `certificates.pdf_path/pdf_at`, políticas do Storage para quem edita/vê a Avaliação da capacitação, RPC `staff_certificate_pdf_saved`. O PDF é gerado no navegador com o modelo do José (`certificatePdf.js`) e enviado pelo painel (`js/core/certificateStore.js`). A página pública baixa o arquivo guardado (Edge Function nova `certificados`, `stored`) e, sem arquivo, gera na hora.
  - `staff_issue_certificates(capacitação)`: emite para todos com presença ou avaliação (inclusive anteriores à 0007); liberação continua após a avaliação.
- **Painel:** Avaliação › Certificados ganhou "Emitir para todos com presença ou avaliação", "Guardar PDFs no Supabase", "Enviar por e-mail com o PDF" (lote) e, por pessoa, "Baixar" (arquivo guardado) e "Enviar/Reenviar e-mail"; busca por nome ou CPF; selo "PDF guardado". Administração › Certificados ganhou **"Todos os certificados"** (todas as capacitações; busca por nome, CPF ou código; baixar; enviar e-mail).
- Corrigido: contagem regressiva dos formulários públicos (regex `/Aguarde (d+) segundos/` sem a barra).
- **Encontrado no servidor (30/11):** `enviar-confirmacao` responde "could not find an appropriate entrypoint" (função mal instalada em `volumes/functions`): nenhum e-mail de confirmação sai. Nenhuma das migrações 0007/0008 está aplicada. Correção: `scripts/servidor/atualizar-servidor.sh` (copia as 5 pastas de funções, aplica 0006/0007/0008, acerta `confirmation_function_url`, `certificates_function_url` e `public_base_url`, recria `functions` e `auth`).
- Validações: testes 50/50 e 16/16; login, "Meus certificados" (código, lista, PDF guardado e gerado) e `certificateStore` testados no navegador com respostas simuladas; SQL analisado com pglast (0008: 31 comandos; schema.sql: 348) e corpos PL/pgSQL; Edge Functions empacotadas com esbuild. **Não executados no servidor** (SQL, Storage e funções).
- **Pendente do usuário:** rodar `atualizar-servidor.sh`; trocar o bloco `auth` do `docker-compose.override.yml` (email/README.md) e pôr `PUBLIC_SITE_URL` em `functions`; `DISABLE_SIGNUP=true`; `SITE_URL`/`ADDITIONAL_REDIRECT_URLS` com a Vercel.

**v.4.5.5 (pedidos do usuário):** (a) texto do comprovante da avaliação: "Você pode acessar seus certificados aqui:
Meus certificados"; (b) Cadastro da capacitação › "Cadastrar Município Convocado" (Tabela 1, `app.js`
`onWizardMunUfChange`/`saveMunicipalityInPage`): UF ganhou "Brasil (todos os estados)" e "Região Centro-Oeste (GO, MT,
MS, DF)" e a lista de municípios ganhou "Todos os municípios do estado"; adiciona de uma vez, pula os já cadastrados,
calcula a distância até o polo de cada um e pede confirmação (bloqueado na edição de um município). Antes essas opções
existiam só no painel de vagas (v.4.4.9); (c) painel de vagas ganhou "Região Centro-Oeste" e "Todos os estados" virou
"Brasil (todos os estados)".

**v.4.5.4 — certificados (pedido do usuário):** (a) o modelo padrão já vem com as assinaturas de Daniela Oshiro Yanaze
(FNDE) e Willer Luciano Carvalho (UFG/CECATE-CO): PNG transparente e recortado em `assets/certificado/assinaturas.js`
(carregado sob demanda por `certificatePdf.defaultTemplate()` quando ainda não há modelo no banco) e as mesmas imagens no
modelo inicial da 0007; (b) certificados já emitidos não mudam de assinatura: saiu a opção "Aplicar também aos
certificados já emitidos" e a RPC passou a `admin_save_certificate_template(p_config jsonb)` (sem `p_apply_all`; a 0007
apaga a versão antiga). Cada certificado fica com o `template_id` do modelo vigente quando foi gerado; (c) a avaliação
também gera o certificado (gatilho `evaluation_issue_certificate`, insert/update em evaluations): quem avalia participou,
mesmo sem presença registrada. Liberado = avaliação respondida (`_certificate_block_reason` não exige mais presença;
`_pending_certificate_emails`, `public_submit_evaluation` e o e-mail da `enviar-confirmacao` também não). O comprovante
da avaliação tem o botão "Gerar meu certificado (PDF)" (gera no próprio `avaliacao.html`, que passou a carregar
`qrcode.min.js` e `certificatePdf.js`) e o texto "Pode baixar os seus certificados aqui: Meus certificados". Lembretes
continuam só para quem tem presença e não avaliou. Em 29/11/2026 a v.4.5.3
voltou ao site (commit 7470e55); a 0007 ainda NÃO está aplicada no Supabase próprio: usar o pacote com
`instalar-certificados.sh` (faz backup, aplica a 0007 e corrige `certificates_function_url` para `http://kong:8000/...`).

**v.4.5.3:** Administração › Certificados abre em "modo de pré-visualização" com o modelo padrão quando a 0007 ainda não foi aplicada (PDF de exemplo funciona; Salvar bloqueado).

**v.4.5.2 — ajustes dos certificados pedidos pelo usuário:** (a) capacitações antigas não ganham certificado (a 0007
não faz mais a carga das presenças antigas); (b) quem avalia recebe o certificado na hora: o e-mail de confirmação da
avaliação (`enviar-confirmacao`) leva o link e marca o certificado como enviado; a rodada horária só cobre quem ficou de
fora (15 min depois da avaliação); (c) quem tem presença e não avaliou recebe, a partir das 18h do último dia (até 30
dias), um lembrete "falta a avaliação" com o link do formulário de avaliação aberto (`_pending_certificate_reminders`,
colunas `reminder_sent_at`/`reminder_attempts`, um por pessoa). As regras de 'v.4.5.1' abaixo valem com estas mudanças.

**v.4.5.1 — Certificados (pedido do usuário, AGUARDANDO TESTE LOCAL E MIGRAÇÃO):**
- Regras combinadas: a presença gera o certificado (gatilho `attendance_issue_certificate`); o download só é liberado
  depois da avaliação; quem avaliou recebe o link por e-mail quando a capacitação termina (18h do último dia previsto,
  janela de 30 dias, até 15 por hora, pg_cron `capacitate-certificados`); qualquer pessoa baixa pelo CPF + data de
  nascimento (ou e-mail do cadastro) em `publico/certificado.html`; `?c=<código>` valida e baixa (URL e QR no PDF).
- Migração **0007_certificados.sql (pendente: o usuário precisa rodar)**: `certificate_templates` (versões do modelo),
  `certificates` (código 32 hex, `template_id`, controle de e-mail), RPCs `public_certificate`, `public_certificate_check`,
  `public_certificates_by_cpf`, `admin_save_certificate_template`, `staff_send_certificate_emails`; `public_submit_evaluation`
  passa a devolver `certificate_code`.
  Acrescentada ao fim de `supabase/schema.sql`; o instalador do servidor copia a função nova e ajusta a URL.
- Edge Function **`enviar-certificados` (pendente: publicar com Verify JWT desligado)**; usa os segredos do Gmail já
  existentes e o segredo `certificates_cron_secret` de `app_settings`.
- PDF no navegador, sem biblioteca: `js/core/certificatePdf.js` (Times/Helvetica WinAnsi com tabelas de largura,
  negrito com `**`, assinaturas PNG com SMask, QR vetorial). Fundo em `assets/certificado/fundo.js` (JPEG base64,
  carregado sob demanda para funcionar também com o painel aberto do computador), feito do certificado modelo
  enviado pelo usuário, com o trecho dos nomes de quem assina apagado (agora os nomes vêm do modelo).
- Painel: Administração › **Certificados** (texto com campos {nome} {data} {municipio} {numero} {carga_horaria},
  cidade, carga horária padrão, até 3 assinaturas com envio de imagem — fundo branco removido e bordas recortadas no
  navegador —, tamanho e posição, PDF de exemplo, "aplicar aos já emitidos"); Avaliação ganhou a seção Certificados
  (situação, e-mail, baixar, "Enviar e-mails pendentes agora"). A tela de avaliação enviada mostra "Baixar meu certificado".
- As imagens das assinaturas **não** vão para o repositório: o admin envia pelo painel (ficam no banco).
- Validado: SQL com pglast (50 comandos, 10 funções plpgsql), PDF gerado no Edge headless com as assinaturas reais
  (Daniela/FNDE e Willer) e renderizado com PyMuPDF; telas novas em modo claro e escuro com dados simulados; 34/34 e 16/16.
  Não testado contra a nuvem (migração não aplicada) nem o envio real de e-mail.

**v.4.5.0:** Painel de vagas com caixa de rolagem própria (cabeçalho e Total fixos). **v.4.4.9:** "Adicionar cidade
convidada" ganhou "Todos os municípios do estado" e "Todos os estados" (todos os municípios do país), com confirmação.
As duas aguardam teste do usuário (sem commit).

**v.4.4.8:** por solicitação do usuário, `.env.example` foi restaurado integralmente ao conteúdo
anterior à integração do finalizador (base `1ef145a`). As demais alterações do relatório foram
preservadas. Rodapés e cabeçalhos JS atualizados conforme as regras. Conferida igualdade byte a
byte do arquivo restaurado. Mantido somente commit local, sem push, conforme decisão do usuário.

**v.4.4.7 — integração de finalização dos índices (PENDENTE DE ATIVAÇÃO):** a paginação do gerador
era uma estimativa por alturas fixas; `updateFields` já existia e apenas delegava a atualização ao Word.
Por decisão do usuário, a solução deve funcionar exclusivamente pelo site, sem componente local.
Preparado serviço Docker/Linux autenticado pelo Supabase, com LibreOffice para medir os marcadores,
convergência de paginação e atualização apenas dos caches PAGEREF no DOCX original, preservando o layout.
`reportFinalizer.js` aguarda esse serviço nos dois caminhos de download; falhas de um serviço configurado
impedem entregar um arquivo não confirmado. Sem `APP_ENV.REPORT_FINALIZER_URL`, o download anterior continua
disponível com aviso de páginas estimadas. **O problema em produção ainda depende de publicar o serviço,
instalar as mesmas fontes e configurar essa URL no site.** Instruções em
`scripts/servidor/finalizador-relatorios/README.md`. Sem acesso à VPS nesta sessão; Docker/LibreOffice Linux
indisponíveis neste Windows. Validação do motor na VPS e conferência visual no Word pendentes; motores
diferentes podem divergir na paginação. Não apresentar a integração como correção já ativa em produção.

Validações desta versão: 34/34 testes do núcleo, 16/16 de formulários, 11/11 testes Python
(pacote/estabilização/API com motor simulado), testes JS do finalizador e bloqueio do download em falhas,
sintaxe dos scripts, geração sintética curta (14 referências) e extensa (23 referências, 9 figuras).
O Word instalado mediu 15 páginas no relatório curto: havia 3 divergências nos 14 PAGEREF estimados;
a atualização dos caches com esse mapa foi validada sem reformatar o pacote. A renderização visual
não foi concluída: LibreOffice ausente e exportação PDF do Word bloqueou, sendo interrompida;
a instância de teste foi encerrada. Avisos usam o componente toast e os estilos claro/escuro existentes.

---

## 0. Retomada rápida (atualizada em 25/10/2026, versão v.3.9.9)

**Novidades após a retomada abaixo:** (a) e-mail de confirmação **funcionando** (segredos do Gmail cadastrados; 0004e e 0004f
aplicadas; testado pela auditoria `net._http_response` = 200). (b) **v.3.9.9 — Lixeira:** botão Excluir em inscrições,
presenças e avaliações; a resposta vai para `public.deleted_responses` e pode ser restaurada (seção "Lixeira" de cada
módulo). Migração **0004g aplicada** pelo usuário. RPCs `staff_delete_response(p_table, p_id)` e `staff_restore_response(p_deleted)`;
exigem edição no módulo; auditoria `submission.delete`/`submission.restore`. Testado com a conta robô (excluir, restaurar,
anônimo bloqueado). Restaurar falha se já houver resposta ativa do mesmo CPF.

**v.4.0.0:** botão "Excluir permanentemente" (com confirmação) na Lixeira; RPC `staff_purge_response`, auditoria `submission.purge`. **Migração 0004h pendente: o usuário precisa rodá-la no SQL Editor** (sem ela o botão dá erro).

**v.4.0.1:** o Painel de vagas (Inscrição) tem "Adicionar cidade convidada" (UF + cidade do catálogo IBGE): grava em `training.municipalities` (Etapa 2 do cadastro) e atualiza as cidades do formulário. Sem teste automatizado na interface (só `node --check`); o usuário deve conferir.

**v.4.0.2:** o e-mail de confirmação chegava com cabeçalhos no corpo (o denomailer quebrava o assunto acentuado longo). A função `enviar-confirmacao` agora usa `npm:nodemailer` e envia versão texto e HTML. Função reimplantada e **testada pelo usuário em 25/10/2026: o e-mail chega correto (Outlook, tema escuro)**. Resta testar presença e avaliação.

**v.4.0.3 (Fase 5, parte 1):** Relatório etapas 7 e 8 com "Usar dados do CapacitaTE" (`app.importFromCapacitaTE`, `xlsxExport.fetchRows`; mesmas linhas da exportação entregues ao mesmo parser; `training.sources.*` = capacitate|arquivo). Etapa 11 mostra a fonte e 4 conferências cruzadas (`crossCheckIssues`). Testado: ida e volta exportação→parser em node e a lógica das conferências; botões não testados no navegador.

**v.4.0.4:** Configurações › Conexão com a Nuvem não exige mais que cada pessoa informe endereço e chave: o site já usa o projeto padrão (`js/core/config.js`) e o card mostra "Conectado automaticamente"; os campos ficaram em "Avançado" (instalações próprias).

**v.4.0.5:** (a) Reorganização pedida pelo usuário: o **Relatório final** saiu da página da capacitação e virou aba de **Relatórios** (nova tela `view-report-final`, `app.renderReportFinal`); a página `#capacitacao/<id>` tem 3 etapas: 1 Cadastro e inscrição, 2 Presença, 3 Avaliação (cada uma com o seu formulário e a sua exportação). (b) Admin ganhou as abas **Pessoas** (busca, edição, histórico) e **Importar base** (mapeamento de colunas, pré-visualização, política de conflito, lotes de 500, planilha de rejeitadas). (c) Criadas, **sem aplicar**: `0004h_lixeira_excluir_definitivo.sql` (precisa ser rodada: botão Excluir permanentemente), `0004i_pessoas_importacao.sql` (precisa ser rodada: Pessoas e Importar), `0005_rls_endurecida.sql` (só depois do checklist em `publicacao-e-seguranca.md`). Nada disso foi testado no navegador nem contra a nuvem (as funções SQL novas dependem de o usuário aplicar as migrações).

**v.4.1.0 (fechamento do escopo combinado):** Modo recepção (botão no cartão de cada formulário: QR em tela cheia), inclusão manual de respostas (inscrição e presença, via `staff_submit`, testada na nuvem), barras na prévia da avaliação, `scripts/testes-formularios.html` e `node scripts/testes-formularios.js` (16/16), checklist de segurança em Configurações (verificações ao vivo).

**v.4.1.1:** o botão Excluir da lista de capacitações (e `openConfirmDeleteModal`) só aparece e funciona para administrador (`app.canDeleteTraining`); antes qualquer usuário via. Correção pedida pelo usuário; o banco só passa a impor isso com a 0005.

**v.4.1.2:** sincronização automática (`app.startAutoSync`): 4 s após abrir, a cada 2 min com a aba visível, ao voltar para a aba e ao recuperar a internet; só com login; usa `syncWithCloud({silent:true})` (sem aviso se nada mudou, não recarrega o assistente enquanto a pessoa digita; trava contra execuções simultâneas). Não testada ao longo do tempo no navegador.

**v.4.1.3:** Painel de vagas (Inscrição): "Adicionar por planilha" (colunas Município e UF, ou Código IBGE; ignora as que já existem e informa as não encontradas) e "Baixar planilha modelo" (aba Cidades com exemplos da UF da capacitação e aba Instruções). Lógica de busca testada em node; fluxo de arquivo não testado no navegador.

**v.4.1.4:** as cidades do formulário se atualizam sozinhas quando a lista da capacitação muda (quem pode editar, ao abrir/atualizar a tela; uma tentativa por lista nova; se falhar, o aviso com o botão continua). Não testada no navegador.

**v.4.1.5:** (a) Admin › Importar base ganhou "Importar também como respostas de uma capacitação" (RPC `admin_import_responses`, migração **0004j**): inscrição, presença (dia pelo carimbo, fuso de Brasília) e avaliação (notas pelas colunas `[item]`), mantendo o carimbo original, sem e-mail, repetidas ignoradas. (b) Prévia da avaliação: distribuição da nota geral e palavras mais citadas. Nada testado no navegador nem na nuvem (a 0004j não foi aplicada).

**v.4.1.6:** removidos os botões "Voltar a rascunho" e "Gerar novo link" dos 3 formulários (a RPC `staff_rotate_token` continua no banco, sem uso na tela); o modo recepção agora abre ao clicar no QR Code (botão da barra removido). Não testado no navegador.

**v.4.1.7:** Painel de vagas: a planilha de cidades agora abre uma janela de confirmação com as cidades encontradas para marcar/desmarcar antes de importar (e avisos de repetidas e não encontradas); novo botão "Excluir cidades..." (escolhe e confirma; inscrições já feitas não são apagadas); a UF escolhida no seletor vale para as linhas da planilha sem UF. Não testado no navegador.

**v.4.1.8:** corrigido o "Marcar todas" das janelas de cidades (o atualizador do contador desmarcava a própria caixa no meio do laço; lógica reproduzida e testada em node).

**v.4.1.9:** o município sede (flag `isSede` ou nome do polo na UF da capacitação) não pode ser excluído em "Excluir cidades..." (caixa desabilitada com a nota "município sede"; a gravação também ignora a sede). Não testado no navegador.

**v.4.2.0:** removido o botão "Encerrar" dos 3 formulários (sem Encerrar e sem Voltar a rascunho, o estado só avança de rascunho para aberto; `updateForm` ainda aceita status se for preciso). Na tela de Inscrição o Painel de vagas (com a importação/adição/exclusão de cidades) vem primeiro; o cartão do formulário (QR Code, link) fica logo abaixo. Não testado no navegador.

**v.4.2.1:** o seletor de UF do Painel de vagas começa em "Selecionar UF" (antes vinha GO); a lista de cidades fica desabilitada até escolher a UF. Na planilha, linhas sem UF usam a UF escolhida ou, se nenhuma, a da capacitação.

**v.4.2.2:** carregamento (barra animada, tempo mínimo de 0,7 s) ao ler a planilha de cidades, ao adicionar e ao excluir cidades (`showBusy` em `formularios/base.js`). Não testado no navegador.

**v.4.2.3:** Painel de vagas com coluna UF e linhas compactas (`table-compact`; `c.table(headers, rows, empty, extraClass)`). Não testado no navegador.

**v.4.2.4:** removido o rótulo "UF" solto ao lado do seletor de UF no Painel de vagas (o seletor já diz "Selecionar UF").

**v.4.2.5:** depois da barra de carregamento (importar cidades por planilha e excluir cidades), aparece a confirmação "Concluído" com a mensagem e o botão Continuar; a lista só atualiza depois do clique (`showBusy` devolve `done(mensagem)`, `pickModal` aceita `afterClose`). Não testado no navegador.

**v.4.2.6:** Painel de vagas com a coluna "Código INEP" (código do município, igual ao IBGE de 7 dígitos) antes do Município. Interpretação do pedido "código INEP e a cidade": o usuário pode ter querido outra coisa (confirmar).

**v.4.2.7:** células e cabeçalhos do Painel de vagas centralizados (`.table-compact`).

**v.4.2.8:** a barra de carregamento das cidades agora é de 0 a 100% com porcentagem na tela e duração mínima de 1,5 s (sobe até 90% com o tempo e fecha em 100% quando o trabalho termina). O usuário escreveu "0 a 10%"; interpretado como 0 a 100% (confirmar).

**v.4.2.9:** Painel de vagas com a coluna "Distância da sede" (km em linha reta, via `convocacaoParser.calculateDistanceToPolo`; "Sede" para o polo). Cidades adicionadas pelo painel (avulsa e planilha) já gravam `distanceKm` calculado (antes ficava 0). Não testado no navegador.

**v.4.3.0 (revisão geral, 25/10/2026):** varredura no navegador automático (conta robô) de Dashboard, Capacitações, Relatórios (3 abas), Configurações, Administração (5 abas), etapas 1-3 da 16ª e assistente (etapas 1, 3, 7, 8, 11, 12): sem erros de JavaScript. Achados e correções:
- A 0005 já está aplicada no banco (anon recebe 401). Antes do login o app tentava sincronizar, recebia 401 e mostrava "Modo Local (Offline)": `db.syncFromCloud` agora só roda com login (ou no modo de transição).
- **A 17ª CTE (`cap_1792950620999`) não existe mais na nuvem**: entre 21:13 e 21:17 de 25/10 ela foi excluída pelo botão Excluir da lista (único caminho que apaga na nuvem); a exclusão apagou em cascata os formulários e as respostas. Se ainda existir no navegador do usuário, a sincronização a reenviaria, mas os formulários/respostas não voltam.
- Exclusão de capacitação: o aviso dizia "banco de dados local"; agora diz que apaga também na nuvem com formulários e respostas (sem Lixeira). A exclusão passa a ser registrada na auditoria (`training.delete`) e, se a nuvem recusar, o usuário é avisado (antes o erro era engolido e a capacitação voltava na sincronização).
- Limpeza antiga `cap_16cte_pontes_lacerda` no início agora é só local.
- Observação: usuário não administrador só vê as capacitações em que tem permissão (0005); capacitações locais fora dessa permissão contam como "falha" ao sincronizar.

**v.4.3.1:** páginas públicas dos formulários voltam a abrir no tema **claro** por padrão; botão "Modo escuro/claro" no canto superior direito, escolha lembrada no navegador (`publico/publico-tema.js`, carregado no `<head>`; `publico.css` com `:root[data-theme="dark"]`). Testado em navegador automático (claro por padrão, clique alterna e salva). Substitui o "escuro por padrão" da v.3.9.7.

**v.4.3.2:** os formulários de inscrição, presença e avaliação já nascem **abertos** (`createForm` grava `status: aberto`; textos e aviso atualizados). Atenção: o link já recebe respostas antes de a pessoa conferir a configuração. Não testado no navegador.

**v.4.3.3:** a exportação (e o "Usar dados do CapacitaTE") da presença agora preenche nascimento, telefone, município, categoria e cargos de quem já era inscrito, buscando na inscrição e no cadastro de pessoas (`xlsxExport.attendanceRowsComplete`). Isso muda a decisão da v.3.9.6 de deixar essas colunas em branco para inscritos (como no formulário original do Google); `attendanceRows` padrão continua em branco e o `validar-exportacao.html` segue válido. Testado em node com dados simulados.

**v.4.3.4:** quadro de frequência sem a coluna "% presença": agora a coluna é "Certificado" (Sim se esteve presente em pelo menos um dia; regra do usuário: um dia já basta). O filtro "Somente faltosos" virou "Inscritos sem nenhuma presença". O relatório Word/estatísticas não foram alterados (continuam com as taxas de participação próprias).

**v.4.3.5:** a importação de municípios por planilha usa **a mesma janela** em todos os lugares (assistente, Banco de municípios e Painel de vagas, contexto `painel` em `openImportMunicipalitiesModal(ctx, training, onDone)`): conferência com contadores, distâncias a partir do polo, busca e marcação; ao confirmar mostra a barra 0-100% (mín. 1,5 s) e a tela "Concluído" com Continuar. "Baixar planilha modelo" dentro da janela e no painel. O "Importar por planilha" simplificado da v.4.1.3 foi removido. Testado no navegador automático (abrir pelo painel, ler planilha de 3 linhas, barra, confirmação, Continuar, gravação e atualização do formulário simuladas sem tocar nos dados).

**v.4.3.6:** removido o resumo "N presentes hoje / N inscritos · dia: N" do cartão do formulário de presença (o quadro de frequência continua mais abaixo).

**v.4.3.7 (revisão geral final, 25/10/2026):** testes do núcleo 34/34, formulários 16/16, sintaxe de todos os JS OK; varredura no navegador automático de todas as telas (painel, Relatórios, Configurações, Administração, etapas da 17ª, assistente) e das 3 páginas públicas reais da 17ª (claro e escuro) sem erros de JavaScript. Banco: 0004h, 0004i, 0004j e 0005 aplicadas (funções respondem; anon recebe 401). Corrigido: o convite do formulário de inscrição ficava congelado com a quantidade de municípios e o estado do momento da criação ("1 municípios do Estado de Goiás"); agora acompanha a lista ("23 municípios dos Estados de Goiás e Mato Grosso"), inclusive nos formulários antigos (corrigido ao abrir a tela; o da 17ª já foi corrigido).

**v.4.3.8:** migração para Supabase local preparada: `.env.example` com blocos A (Supabase que o app usa) e B (migração: `ORIGEM_DB_URL`, `DESTINO_DB_URL`, `DESTINO_CONFIRMACAO_URL`, `PG_IMAGEM`); `.env` do usuário refeito no novo modelo (nuvem antiga guardada em comentário); `migrar-para-local.bat` + `scripts/migrar-para-local.js` (pg_dump/psql via Docker; copia estrutura, dados e usuários do login com senhas). **Não testado:** nesta máquina não há Docker nem Supabase local ainda.

**v.4.3.9:** migração pode rodar no próprio servidor do Supabase (porta 5432 fechada para fora): `PG_REDE` no .env põe o container do pg_dump/psql na rede do docker do Supabase (host `db`); sem ela, `--add-host=host.docker.internal:host-gateway` (Linux). .env do usuário conferido: ORIGEM via Session pooler aws-0-us-east-1 testada (PG 17, 4 usuários).

**v.4.4.6 (08/11/2026):** ao recarregar a página (F5) o painel reabre a tela da URL (ex.: `#capacitacao/<id>/3`, `#admin/usuarios`, `#wizard/<id>/7`) com os dados recarregados, em vez de sempre voltar ao Dashboard (decisão anterior desfeita a pedido do usuário). Hashes do login (access_token, type=recovery/invite, error) continuam indo ao Dashboard e são limpos da URL. Não testado no navegador.

**v.4.4.5 (08/11/2026):** prévia da avaliação: a taxa de resposta passava de 100% (ex.: 200%) quando alguém avaliava sem ter registrado presença. Agora participantes = CPFs com presença + CPFs que só avaliaram (participou sem inscrição/presença), e a taxa = avaliações / participantes. O cartão mostra a divisão ("N com presença + N só na avaliação"). Relatório Word/estatísticas não alterados.

**v.4.4.4 (08/11/2026):** avaliação pública falhava com "Informe o cargo que você ocupa na gestão municipal" para quem não tinha cadastro (o servidor `_check_person` exige o cargo e a avaliação não tinha o campo). Correção só na tela, sem migração: `FORM_SCHEMAS.avaliacao` ganhou as seções `cargo_gestao`/`cargo_cacs` (mesma pergunta da inscrição, conforme a categoria), logo após a Identificação; quem tem cadastro já recebe o cargo preenchido. A avaliação continua sendo gravada com CPF e dados mesmo sem inscrição/presença (exceto se o formulário tiver `onlyForAttendees`). Exportação da avaliação inalterada. Não testado no navegador (Node ausente na máquina).

**v.4.4.3 (05/11/2026):** criação de usuário com senha pela API da Vercel `api/admin/users.js` (POST `/api/admin/users`, sem dependências): valida o token da sessão em `/auth/v1/user`, exige `profiles.is_admin` e `is_active`, valida e-mail, senha (8 a 72) e nome, ignora `role`/`app_metadata`/`email_confirm` do cliente, chama `/auth/v1/admin/users` com a service_role, vincula o UUID por upsert em `profiles` (o gatilho `on_auth_user_created` já cria o perfil), grava permissões e auditoria `user.create`. Erros: 401, 403, 400, 409 (e-mail existente), 502/504 (no timeout confere se a conta foi criada), 500 (perfil não gravado). Tela Administração › Usuários: "Cadastrar usuário" com "Forma de acesso" (convite ou senha agora). **Pendente do usuário:** na Vercel, variáveis privadas `SUPABASE_URL` (https do gateway, sem /auth/v1), `SUPABASE_SERVICE_ROLE_KEY` e opcional `SUPABASE_EMAIL_CONFIRM=true` (sem ela a conta fica com e-mail não confirmado e, se a confirmação for obrigatória no Auth, não entra até confirmar); depois, novo deploy. Só funciona no site da Vercel (no GitHub Pages a rota não existe).

**v.4.4.0:** app aponta para o Supabase próprio (`https://capacitate.transportesufg.eng.br`, chave publishable em `config.js`); banco local criado do zero pelo usuário (schema.sql + 0005, sem migrar dados da nuvem; a nuvem fica como cópia). Nova `0006_limite_90s.sql` (também no fim do schema.sql): `_rate_hit` com janela padrão de 90 s, mensagem "Aguarde N segundos" e limite ligado; as páginas públicas mostram contador regressivo e liberam o botão no fim (`startCooldown` em publico.js). URL pública dos QR: salvo no navegador > PUBLIC_BASE_URL do .env > endereço do próprio site quando em https (Vercel/Pages) > GitHub Pages. `atualizar-env.js` e a tela de Configurações recusam chaves `sb_secret_`. **Pendente do usuário:** rodar a 0006 no SQL Editor do servidor; publicar no Vercel e pôr a URL do Vercel em SITE_URL/ADDITIONAL_REDIRECT_URLS do Auth e em PUBLIC_BASE_URL do .env.

**v.4.4.1:** removido o "Continuar sem login (modo transição)" (botão, `continueWithoutLogin`, opção `allowTransition`): sem sessão, a tela de login é sempre exigida; sem admin no servidor ela avisa "Nenhum administrador cadastrado". Servidor próprio sem admin ainda (has_admin=false) e com `disable_signup=false`: primeiro admin criado pelo Studio (Add user) + `bootstrap_admin`; pedir `DISABLE_SIGNUP=true` e SMTP no .env do docker.

**v.4.4.2:** `scripts/servidor/instalar-supabase.sh`: reinstala do zero o Supabase próprio no servidor (apaga a instalação antiga após digitar APAGAR; baixa supabase/docker; gera JWT_SECRET/ANON/SERVICE_ROLE/senhas; SMTP Gmail, DISABLE_SIGNUP, URLs; docker-compose.override.yml com modelos de e-mail em pt (raw GitHub) e segredos GMAIL_* das functions; copia as 2 Edge Functions; aplica schema.sql + 0005, URL da função e limite ligado; cria o admin confirmado + bootstrap_admin + superadmin; grava CREDENCIAIS.txt). Decisão do usuário: ficar no servidor da UFG, do zero. Depois de rodar: trocar a chave pública em config.js. Não testado num servidor real.
Situação dos dados: a 17ª CTE voltou à nuvem (sincronizada do navegador do usuário) com os 3 formulários abertos; há **duas capacitações "18"** (`cap_1792964120170` e `cap_1792963949609`) e uma sem número (`cap_1792963109769`) — conferir duplicidade; 3 pessoas "Teste Automatizado" ainda no banco.

**E-mails (25/10/2026, 18:27-18:29):** os 3 e-mails de confirmação (inscrição, presença e avaliação da 17ª CTE) chegaram corretamente ao usuário: validado de ponta a ponta. A 17ª CTE foi recadastrada pelo usuário depois da exclusão acidental.

**Pendências finais (25/10/2026):**
1. **Usuário, SQL Editor, nesta ordem:** `0004h`, `0004i`, `0004j` (botões Excluir permanentemente, Pessoas/Importar base, Importar respostas históricas).
2. **Usuário, conferir no navegador** (tudo o que foi feito desde a v.4.0.3 foi validado só por sintaxe e testes de SQL/REST): Relatórios › Relatório final; etapas 2 e 3; adicionar cidade (manual e por planilha) e atualização automática das cidades do formulário; Excluir/Lixeira/Restaurar; Modo recepção; Incluir manualmente; gráficos da avaliação; checklist; Admin › Pessoas e Importar base (incluindo respostas históricas com a planilha de uma capacitação antiga); sincronização automática; Excluir capacitação só para administrador.
3. **Usuário:** testar e-mails de presença e avaliação (só o de inscrição foi validado).
4. **Segurança final:** com o checklist todo OK, `0005_rls_endurecida.sql` (reverter: bloco no fim do arquivo) e religar o limite de tentativas (`update app_settings set value='true' where key='rate_limit_enabled'`).
5. **Limpeza:** apagar as pessoas "Teste Automatizado" (SQL na seção 5).
6. **Permissões:** a conta "Matheus Morato" (perfil Usuário) precisa das permissões em Administração › Permissões.
7. **Não feito:** nuvem de palavras em imagem (a prévia usa lista de palavras com tamanho proporcional; a nuvem completa continua no Relatório); testes automatizados das páginas públicas no navegador.

## 0.1 Retomada anterior (troca de sessão/conta em 25/10/2026, versão v.3.9.7)

**Onde paramos:** Fases 0–4 concluídas; Fase 3 com pendências menores; Fases 5 e 6 por fazer. A última entrega foi a
v.3.9.7 (formulários conforme `formularios.md`, PDF, tema escuro, limite de tentativas desligado).

**Primeiro, confirme com o usuário se ele já fez (e teste em seguida):**
1. Segredos `GMAIL_USER` e `GMAIL_APP_PASSWORD` em Edge Functions > Secrets (sem eles a função `enviar-confirmacao`
   responde "Configure GMAIL_USER..."). Teste: chamar `POST /functions/v1/enviar-confirmacao` com
   `{"table":"registrations","record":{"id":"<id>"}}` de uma inscrição real e ver `answers.email_sent_at` e `audit_log`
   (`email.sent`/`email.error`). A inscrição do usuário na 17ª CTE (`cap_1792950620999`, e-mail matheus.h.h@hotmail.com)
   ainda não recebeu e-mail.
2. Migrações **0004e** (gatilhos pg_net do e-mail) e **0004f** (limite desligado; regras de nome/nascimento) no SQL Editor.
   Teste da 0004e: inscrição nova em formulário de teste → `answers.email_sent_at` preenchido em poucos segundos.
3. Limpeza das pessoas "Teste Automatizado" (SQL na seção 5).

**Próximas tarefas, em ordem sugerida:**
1. Fase 5 (seção 13 da especificação): etapas 7 e 8 do Relatório com "Usar dados do CapacitaTE" (montar as linhas no
   formato de `xlsxExport.registrationRows/attendanceRows/evaluationRows` e passar ao mesmo
   `excelParser.parseRegistrationRows/parseAttendanceRows/parseEvaluationRows`); registrar `data.sources.*`; conferências
   cruzadas na etapa 11; Admin › Importar base e Admin › Pessoas (seção 7.3/7.4); RPC `admin_import_people`.
2. Fase 6: migração 0005 (RLS endurecida em `trainings`/`master_team`, revogar anon), checklist em Configurações,
   religar o limite de tentativas (`app_settings.rate_limit_enabled = 'true'`) antes de divulgar amplamente.
3. Pendências menores: inclusão manual de respostas (`staff_submit`, já existe no SQL), modo recepção (QR no telão),
   gráficos/nuvem de palavras na prévia da avaliação, `scripts/testes-formularios.html` (seção 4.5 do `formularios.md`).

**Como o usuário prefere trabalhar:** português; respostas objetivas; configuração do Supabase por SQL para colar no
SQL Editor; cada versão vai para `develop` e para `main` (merge num `git worktree` temporário, nunca `git checkout main`
na pasta dele); atualizar este backlog em toda versão.

**Mapa rápido do código:**
| O quê | Onde |
|---|---|
| Núcleo (config, client, router, registro, auth, permissões, QR, exportação, esquema dos formulários) | `js/core/` |
| Página da capacitação (3 etapas) | `js/modules/capacitacao/module.js` |
| Telas de inscrição/presença/avaliação | `js/modules/formularios/base.js` + `js/modules/{inscricao,presenca,avaliacao}/module.js` |
| Administração | `js/modules/admin/` |
| Relatório (assistente de 12 etapas, modo cadastro) | `js/app.js` (`openWizard(id, passo, { mode })`) + `js/modules/relatorio/module.js` |
| Páginas públicas | `publico/` (motor `publico.js`, esquema em `js/core/formSchema.js`) |
| SQL | `supabase/migrations/0001…0008` e `supabase/schema.sql` (tudo menos a 0005, idempotente) |
| Edge Functions | `supabase/functions/admin-invite-user`, `enviar-confirmacao`, `enviar-certificados`, `certificados` e `_shared/` (`email.ts`, `certificatePdf.ts`, `certificateFile.ts`, `qrcode.js`) |
| Modelos de e-mail do Auth | `email/` (publicados pela Vercel; ver `email/README.md`) |
| Testes | `scripts/testes-core.html` (+ `node scripts/testes-core.js`), `scripts/validar-exportacao.html` (servidor local) |

**IDs úteis:** 16ª CTE `cap_1792886367131` (Pontes e Lacerda/MT); 17ª CTE `cap_1792950620999` (Goiânia/GO, formulários
do usuário em rascunho, incluindo 2 formulários de presença por dia do modelo antigo, que ele pode excluir).

## 1. Decisões combinadas com o usuário

- **develop e main juntas:** toda versão concluída vai para a `develop` e, em seguida, merge `--no-ff` na `main`
  com a mensagem `v.X.Y.Z: sincroniza branch main com a develop (...)`. A `main` é o site no ar:
  https://mathmorato.github.io/CapacitaTE/
- **Senhas:** o admin não vê senhas de outros. Desde a v.4.4.3 (pedido do usuário, documento "Criação de usuários pela API do Supabase na VPS", 05/11/2026) pode **definir a senha inicial** ao criar a conta pela rota da Vercel `/api/admin/users`; o convite por e-mail continua disponível. Cada pessoa cria a senha pelo
  link do convite ou por "Esqueci minha senha". Criar/trocar senha exige digitar duas vezes e força mínima
  "Razoável" (v.3.8.9).
- **Administrador Chefe** (coluna `profiles.is_superadmin`): só `morato@ufg.br`. Só ele exclui usuários e altera
  nomes de outros. Não pode ser rebaixado, desativado nem excluído. O papel só muda pelo SQL Editor.
- **Admins:** `morato@ufg.br` (Administrador Chefe), `jose.souza@discente.ufg.br` e a conta de testes
  `morato+robo@ufg.br` (admin, criada pelo usuário para os testes automatizados do agente; a senha fica com o
  usuário — peça a ele se precisar, nunca grave em arquivo).
- **E-mails:** enviados pelo SMTP do Gmail da conta `morato@ufg.br`, com remetente `cecate@ufg.br` (alias já
  autorizado no Gmail). Resend e domínio próprio foram descartados (sem custo e sem depender da TI).
  Modelos em português em `email/` (v.4.5.6; lidos pelo servidor por URL da Vercel). Antes ficavam em `supabase/templates/`.
- **Segundo fator** dos formulários públicos: data de nascimento (ou e-mail, se não houver data). Não remover sem
  decisão explícita do usuário (LGPD).
- **Sem domínio próprio por enquanto**; Site URL = GitHub Pages.
- **Limite de tentativas desligado** (25/10, o usuário estava testando e foi bloqueado): `app_settings.rate_limit_enabled = 'false'`.
  Religar antes de divulgar amplamente (risco: tentativa de datas de nascimento para ver dados de outra pessoa).
- **Presença em formulário único** (decisão do usuário no chat, posterior ao `formularios.md`, que ainda fala em um token por sessão): a "sessão" é o dia do envio.
- **Formulários públicos em tema escuro por padrão** e comprovante em **PDF** (não imagem).
- **Configuração do Supabase sempre por SQL** (arquivo em `supabase/migrations/` para colar no SQL Editor). Telas do painel
  só para o que o SQL não alcança (publicar Edge Function, segredos das funções, SMTP e modelos de e-mail do Auth).

## 2. Configuração do Supabase (projeto `tjvhbkhttxbjajcznfrp`, organização CECATE-CO)

| Item | Situação |
|---|---|
| Migração 0002 (login, perfis, permissões, auditoria) | ✅ aplicada |
| Migração 0002b (Administrador Chefe) | ✅ aplicada |
| Migração 0003 (pessoas, formulários, respostas) | ✅ aplicada |
| Migração 0004 (funções públicas dos formulários) | ✅ aplicada |
| Migração 0004b (Meu perfil, foto, limite de tentativas, textos "Administrador Chefe") | ✅ aplicada (25/10) |
| Migração 0004c (notas da avaliação com itens padrão) | ✅ aplicada (teste de 25/10 gravou as 7 notas) |
| Migração 0004d (presença em formulário único; registro por dia do envio) | ✅ aplicada (teste de 25/10: session_key = dia do envio) |
| Edge Function **`enviar-confirmacao`** (e-mail após inscrição, presença e avaliação) | ✅ publicada (Verify JWT desligado) · ⏳ **faltam os segredos** `GMAIL_USER` e `GMAIL_APP_PASSWORD` (a função responde "Configure GMAIL_USER...") |
| Migração **0004e** (gatilhos pg_net que chamam a função; substituem os Database Webhooks do painel) | ⏳ **pendente** — o usuário precisa rodar |
| Migração **0004f** (limite de tentativas desligado por padrão, liberação dos bloqueados, nome com 2 palavras, nascimento ≥ 1920) | ⏳ **pendente** — o usuário precisa rodar |
| Migração 0005 (RLS endurecida: tirar acesso anônimo de `trainings`/`master_team`) | ⏳ não escrita (Fase 6) |
| Edge Function `admin-invite-user` (só ação `invite`) | ✅ publicada pelo painel, "Verify JWT" desligado |
| SMTP Gmail (smtp.gmail.com:465, user morato@ufg.br, remetente cecate@ufg.br) | ✅ |
| Site URL `https://mathmorato.github.io/CapacitaTE/` + Redirect URLs (Pages, localhost:*, 127.0.0.1:*) | ✅ |
| Modelos de e-mail em português (6) | ✅ |
| Cadastro aberto desligado (`disable_signup: true`) | ✅ conferido pela API |

Ordem para um projeto novo: `supabase/schema.sql` contém tudo (idempotente). Depois, primeiro admin com
`select public.bootstrap_admin('email');` e `update public.profiles set is_superadmin = true where email = '...';`.

## 3. Fases da especificação (seção 14)

| Fase | Situação | Versões |
|---|---|---|
| 0. Renomeação | ✅ | v.3.7.7 |
| 1. Núcleo modular (core, registro de módulos, router, menu gerado) | ✅ docx da 16ª CTE idêntico ao da v.3.7.6 | v.3.7.8 |
| 2. Login e permissões | ✅ testado no Supabase real | v.3.8.0 – v.3.8.5, v.3.8.7 |
| 3. Pessoas e formulários | 🔶 em andamento (falta inclusão manual, modo recepção, gráficos da avaliação, teste em celular real) | v.3.8.6 – v.3.9.0 |
| 4. Exportação .xlsx no formato Google Forms | ✅ teste 12.4: 18/18 (`scripts/validar-exportacao.html`) | v.3.9.6 |
| 5. Integração com o Relatório + importação da base | ⏳ | |
| 6. Segurança final (0005, checklist) | ⏳ | |

### Fase 3 — detalhamento

- ✅ Banco: 0003 e 0004 (+ correções 0004b e 0004c).
- ✅ Funções públicas testadas no Supabase real (formulário, CPF, segundo fator, duplicidade, fechado, LGPD,
  bloqueio de leitura anônima, auditoria com CPF mascarado).
- ✅ Páginas públicas `publico/inscricao.html`, `presenca.html`, `avaliacao.html` + `publico.js`/`publico.css` +
  `js/core/formSchema.js`. Teste ponta a ponta no Chrome a 360 px: inscrição, presença de inscrito (tela verde) e
  avaliação funcionam; claro e escuro OK.
- ✅ **Reorganização pedida pelo usuário (v.3.9.0):** o trabalho segue 3 etapas por capacitação, na página
  `#capacitacao/<id>/<etapa>` (`js/modules/capacitacao/module.js`), aberta pelo botão "Abrir" na lista de
  Capacitações e no Dashboard:
  1. **Cadastro e inscrição:** resumo dos dados da capacitação (botões para o assistente) + formulário de inscrição.
  2. **Presença e avaliação:** sessões de presença (uma por dia, criadas pelas datas, ou avulsas) + avaliação +
     cartão "Exportar em Excel" (botões desativados até a Fase 4).
  3. **Relatório final:** progresso e atalhos para o assistente de 12 etapas.
  **Cadastro inicial (v.3.9.1)** = só a identificação + as cidades convidadas: `app.openWizard(id, passo, { mode: 'cadastro' })`
  mostra apenas as etapas 1 e 3 do assistente (exibidas como "Etapa 1/2 do cadastro"), avança 1 → 3 sem exigir as
  etapas do relatório e "Concluir cadastro" leva a `#capacitacao/<id>/1`. "Nova Capacitação" já abre nesse modo.
  O restante (equipe, estrutura, fotos etc.) fica no Relatório final (modo normal, 12 etapas, numeração original). As cidades podem mudar depois do
  link gerado: o cartão do formulário mostra um aviso em destaque e atualiza a lista sem trocar link nem QR.
  Menu: Dashboard, Capacitações, **Relatórios** (abas Equipe Técnica | Estrutura do Curso), Administração,
  Configurações. Inscrição/Presença/Avaliação não têm item próprio no menu (registro com `menu: []`), mas
  continuam na matriz de permissões.
- ✅ Telas internas (`js/modules/formularios/base.js` + `inscricao|presenca|avaliacao/module.js`): criar formulário
  (municípios convocados e texto de apresentação automáticos), abrir/encerrar/rascunho, agendamento, configuração,
  link + QR (SVG, PNG 1024, SVG, cartaz A4), "Gerar novo link"; inscrição: painel de vagas e lista com
  cancelar/restaurar; presença: quadro de frequência e exclusão de registros; avaliação: médias por item
  (geral, CACS, Gestão), taxa de resposta e exclusão. Atualização automática a cada 30 s.
- ✅ QR: `js/vendor/qrcode.min.js` (qrcode-generator 1.4.4, MIT) + `js/core/qr.js`.
- ✅ **Fase 4 (v.3.9.6):** `js/core/xlsxExport.js` gera as 3 planilhas com abas, cabeçalhos (copiados das originais
  de `input/`, inclusive espaços, `
` e `

`), formatos e a aba "Inscritos" com COUNTIF/COUNTIFS e valores em
  cache. Datas gravadas como número de série calculado do dia/hora de parede (o SheetJS deslocava em 1 h datas de
  épocas com horário de verão: 19/02/2006 virava 18/02/2006 22:59). Botões na etapa 2 (permissão `export`, auditoria).
  Teste `scripts/validar-exportacao.html` (abrir por servidor local): cabeçalhos, valores, ExcelParser e StatsEngine.
- ✅ A pedido do usuário (v.3.9.6): removidos "Cancelar/Restaurar" das inscrições e "Excluir" dos registros de presença.
- ✅ **Formulários conforme `formularios.md` (v.3.9.7):** `FORM_SCHEMAS` em `js/core/formSchema.js` (seções, `showIf`,
  `exportHeader`), renderizador único em `publico/publico.js`: faixa "CPF: ***.xxx.xxx-** — trocar", resumo com "editar"
  antes de enviar a inscrição, seções condicionais limpas ao trocar a categoria, erro do servidor leva ao campo,
  "Outro:" na avaliação, legendas "1 = ruim / 5 = excelente", títulos dos comprovantes, botão "Confirmar presença".
  Tema escuro padrão; comprovante em PDF gerado no navegador (sem biblioteca; Helvetica/WinAnsi). Pendente:
  `scripts/testes-formularios.html` pedido na seção 4.5 do `formularios.md` (os testes ponta a ponta cobrem os fluxos).
- ⏳ **Próximo:** Fase 5 (Relatório usando os dados do CapacitaTE nas etapas 7 e 8 + importação da base) e Fase 6
  (segurança final, migração 0005). Pendências menores: inclusão manual (`staff_submit`), modo recepção, gráficos.
- ⏳ Teste em celular real (QR lido pela câmera) — só o usuário pode fazer.
- ⏳ Permissões: os módulos novos devem se registrar com `actions` para aparecerem na matriz de permissões.

## 4. Também entregue (pedidos do usuário fora da especificação)

- Superadmin → "Administrador Chefe"; renomear e excluir usuários (v.3.8.5, v.3.8.7).
- Usuário no menu lateral (foto/iniciais, nome, papel) com menu "Editar perfil" / "Sair" (v.3.8.7).
- "Meu perfil": nome, e-mail (confirmação por link) e foto 160×160 guardada em `profiles.avatar` (v.3.8.7).
- Tela de carregamento ao abrir o painel (v.3.8.9).
- Convite com permissões por lista suspensa (nível por módulo) e perfis prontos (v.3.9.0).
- **Formulários públicos no desenho dos Google Forms do CECATE (v.3.9.2)**, a partir dos PDFs enviados pelo usuário:
  rótulos exatos ("Nome Completo:", "Confirme o E-mail", "Município que representa:", "CPF:  XXX.XXX.XXX-XX" etc.),
  seções condicionais "Gestores" e "CACS-FUNDEB", presença com cabeçalho "Polo - UF" + datas + texto de boas-vindas
  e seção "Inscrição" com o segundo telefone, avaliação com as seções "AVALIAR", "Instituição vinculada:" (obrigatória)
  e "CECATE". Diferenças mantidas de propósito: CPF primeiro (auto-preenchimento) e caixas de veracidade/LGPD.
  Texto de apresentação da inscrição com "convoca" e os canais de contato (inclui e-mail cecate@ufg.br).
- Modais "Sair do preenchimento": barra de carregamento animada e tempo mínimo de 1,2 s (v.3.9.2).
- **Presença em formulário único (v.3.9.3, decisão do usuário):** um link/QR para todos os dias. Com
  `session_key = 'unico'`, o servidor grava cada presença com o dia do envio (`_attendance_session`, fuso
  America/Sao_Paulo, migração 0004d); a pessoa registra presença em cada dia e o quadro de frequência tem uma
  coluna por dia. Formulários por dia criados antes ficam listados como "modelo anterior" (só excluir).
- **E-mail de confirmação (v.3.9.4, pedido do usuário):** Edge Function `enviar-confirmacao` chamada por Database
  Webhooks (trocados na v.3.9.5 por gatilhos pg_net da migração 0004e, URL em `app_settings`); relê o registro no banco pelo id (não confia no corpo recebido), envia pelo SMTP do Gmail (porta 465,
  remetente cecate@ufg.br) e marca `answers.email_sent_at` (envio único). Opção "Enviar e-mail de confirmação" por
  formulário (`config.sendEmail`, ligada por padrão). Auditoria `email.sent` / `email.error`. Limite do Gmail
  ~500/dia (usuário confirmou que não chega perto).
- Cartão do formulário em rascunho mostra aviso em destaque com "Abrir agora" (v.3.9.3): o usuário achou que a
  inscrição "não funcionava" porque o formulário estava em rascunho.
- Confirmação de senha e medidor de força (v.3.8.9).
- `input/` e `output/` fora do Git (v.3.7.9) — ainda estão no histórico antigo; reescrever só se o usuário pedir.

## 5. Pendências do usuário

00. **Certificados (v.4.5.1):** rodar `supabase/migrations/0007_certificados.sql`; publicar a Edge Function `enviar-certificados` (Verify JWT desligado); se o aviso "pg_cron indisponível" aparecer, ativar a extensão pg_cron (Database > Extensions) e rodar a 0007 de novo; enviar as imagens das assinaturas em Administração › Certificados.

0. **E-mail de confirmação:** criar os segredos `GMAIL_USER` e `GMAIL_APP_PASSWORD` em Edge Functions > Secrets e rodar a 0004e e a 0004f no SQL Editor.
1. Configurar o e-mail de confirmação: publicar `enviar-confirmacao` (Verify JWT desligado), segredos `GMAIL_USER` e `GMAIL_APP_PASSWORD`, e rodar `supabase/migrations/0004e_email_gatilhos.sql` (gatilhos no lugar dos webhooks, que no painel novo ficam em Integrations).
   Modelos do login: ver `email/README.md` (v.4.5.6).
2. Abrir os formulários (estão em rascunho) quando quiser divulgar os links.
3. Limpar as pessoas de teste (SQL abaixo).
4. Testar no celular real e ler o QR.
5. Validar o texto de consentimento LGPD com a UFG (`formSchema.DEFAULTS.consentText`).
6. Enviar a base histórica de pessoas (Fase 5).

```sql
-- Limpeza dos dados de teste (pessoas "Teste Automatizado" criadas pelos testes do agente)
delete from public.evaluations  where cpf in (select cpf from public.people where full_name = 'Teste Automatizado');
delete from public.attendance   where cpf in (select cpf from public.people where full_name = 'Teste Automatizado');
delete from public.registrations where cpf in (select cpf from public.people where full_name = 'Teste Automatizado');
delete from public.people where full_name = 'Teste Automatizado';
```

## 6. Como testar (para o agente)

- **Servidor local na porta 8100** (`http://localhost:8100/`); a 8000 é da PNITE e não pode ser usada nem derrubada (guidelines §3.5).
- Os testes rodam com Python + Chrome headless via CDP (scripts temporários no scratchpad da sessão, não versionados):
  login na API com a conta robô, criação de formulários temporários com `session_key = 'teste-e2e'`, navegação
  nas páginas públicas a 360 px e limpeza ao final (apagar os `forms` remove as respostas em cascata; `people`
  só sai pelo SQL acima).
- Regressão do Relatório: gerar o .docx da 16ª CTE com os dados de `input/` na versão atual e na v.3.7.6 e comparar
  `word/document.xml` (deve ser idêntico; duas imagens de páginas de PDF variam a cada execução, normal).
- `scripts/testes-core.html` e `node scripts/testes-core.js`: CPF, formatos, router, registro e permissões.
- SQL: validar com `pglast` (parser do Postgres) antes de entregar; o agente não executa SQL no projeto.

### Regras de segurança dos testes (obrigatórias — aprendidas em 25/10/2026)

- **Nunca apagar nem alterar dados que o teste não criou.** Em 25/10 um roteiro apagou um formulário de inscrição
  criado pelo usuário na 16ª CTE (recriado em seguida). Testes que criam formulários devem usar uma capacitação
  de teste própria ou conferir o `id` do que acabaram de criar antes de apagar.
- **Sincronizar a `main` sem trocar de branch na pasta do usuário:** em 25/10, `git checkout main` com a `main`
  local desatualizada apagou `input/` e `output/` do disco (eram rastreados nas versões antigas; restaurados com
  `git restore --source=75ed084 --worktree -- input output`). Use um `git worktree` temporário para o merge na `main`.

## 7. Problemas conhecidos

- O modal de confirmação do app (`openConfirmModal`) mostra "concluído" sem esperar ações assíncronas; na exclusão
  de usuários o resultado real aparece em um toast.
- Topbar pode quebrar o título em telas médias (cosmético).
- Aviso de cidades alteradas no cartão do formulário (v.3.9.0) não foi testado no navegador com dados reais (o teste foi interrompido para não mexer nos formulários do usuário).
