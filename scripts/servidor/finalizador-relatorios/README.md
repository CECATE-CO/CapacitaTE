# Finalização dos índices no servidor

O navegador produz o DOCX, mas não executa o layout do Word. Os números de `buildReportIndices`
são estimativas. `w:updateFields` pede uma atualização ao editor; não calcula páginas durante o download.

Este serviço usa LibreOffice headless para localizar os marcadores do relatório no layout real.
Atualiza **somente os resultados em cache dos campos PAGEREF no pacote original**. Não converte o
arquivo final pelo LibreOffice: mantém estilos, fontes, imagens, margens, títulos, legendas,
sumários nativos e links. A introdução continua na página 1; capa e páginas preliminares não entram
nessa contagem. Repete o cálculo até os índices e o total de páginas estabilizarem.

## Ativação na VPS Linux

1. Copie esta pasta para a VPS que hospeda o gateway do CapacitaTE. Precisa de Docker Compose.
2. Crie `.env` **nesta pasta do servidor**, sem versionar:

   ```dotenv
   SUPABASE_URL=https://capacitate.transportesufg.eng.br
   SUPABASE_ANON_KEY=chave-publica-da-instalacao
   ALLOWED_ORIGINS=https://seu-site.vercel.app,https://mathmorato.github.io
   ```

   Origens não incluem caminhos nem barra final. Use as origens efetivas da publicação.
   A sessão é validada no Supabase e exige um perfil ativo. Não há service_role neste serviço.

3. Crie `fonts/` e coloque nela as fontes usadas nos relatórios, incluindo Times New Roman e Arial,
   para que o cálculo não dependa de substituição de fontes. Não versione esses arquivos.
   O serviço recusa finalizar se uma fonte explícita do documento estiver indisponível.
4. Execute `docker compose up -d --build`. O serviço escuta apenas em `127.0.0.1:8091` na VPS.
5. No proxy HTTPS existente, encaminhe `/reports/` para `http://127.0.0.1:8091/`.
   Exemplo de bloco Nginx **dentro do servidor HTTPS já existente**:

   ```nginx
   location /reports/ {
       client_max_body_size 64m;
       proxy_read_timeout 140s;
       proxy_send_timeout 140s;
       proxy_pass http://127.0.0.1:8091/;
   }
   ```

   Preserve as rotas atuais do Supabase. Se houver outro proxy, configure os mesmos limites.
   Não encaminhe essa rota por uma função Vercel: relatórios com fotos podem superar seu limite de corpo.
6. Confira `https://capacitate.transportesufg.eng.br/reports/health`.
   Confira também as fontes com `docker compose exec report-finalizer fc-match --format='%{family}' 'Times New Roman'`.
7. Na configuração pública carregada pelo **site publicado**, adicione:

   ```js
   window.APP_ENV = {
     // ... configuração pública existente, preservada ...
     REPORT_FINALIZER_URL: 'https://capacitate.transportesufg.eng.br/reports/finalize'
   };
   ```

   Com a configuração via `.env` do projeto, preencha `REPORT_FINALIZER_URL` e execute
   `atualizar-env.bat`; publique também o `js/env.local.js` gerado no ambiente de hospedagem
   (o arquivo permanece ignorado pelo Git). Não publique o `.env` nem chaves privadas.

Depois de ativado, os dois caminhos de download aguardam a resposta binária confirmada pelo serviço.
Se o motor falhar, o site informa o erro e permite tentar novamente; não baixa silenciosamente um
arquivo não finalizado. **Sem a URL configurada, o download anterior é preservado, com aviso de que
os números ainda são estimados. A integração não está ativa apenas por publicar este código.**

## Validação antes de ativar

```sh
python3 -m unittest discover -s scripts/servidor/finalizador-relatorios -p 'test_*.py' -v
node scripts/testes-finalizacao-relatorio.js
```

No servidor, gere e baixe um relatório real com títulos personalizados, tabelas extensas,
gráficos, fotografias e apêndices. Compare os índices com as páginas de seus alvos; confira capa,
sumário e ao menos uma tabela e uma figura. Abra no Word **sem atualizar campos** para conferir
os resultados salvos. Teste também um relatório curto, sem figuras, e um com mais de uma página
de índices. A pasta de exemplos deste checkout não contém relatórios de referência.

O motor Linux não estava disponível no ambiente Windows de implementação. O teste integrado
do container e a inspeção visual de relatórios reais na VPS são obrigatórios antes da ativação.
Na validação local, um relatório sintético de 15 páginas apresentou 3 diferenças entre os 14
PAGEREF estimados e as páginas medidas pelo Word; o atualizador de caches foi conferido com esse mapa.
Também foi gerado e inspecionado estruturalmente um relatório extenso com 23 referências e 9 figuras.
LibreOffice e Word podem paginar de formas diferentes, mesmo com as mesmas fontes; esta solução
não garante identidade de layout entre editores. Se houver divergência na validação do Word,
não ative a URL: precisão específica do Word exige um motor compatível com seu layout.

## Operação

Um trabalho por vez, limite de 64 MiB de entrada, limite de expansão do ZIP, tempo máximo de
120 segundos, macros e recursos externos bloqueados. Os arquivos e perfis do LibreOffice ficam
em diretórios temporários e são apagados após cada requisição. O container usa usuário sem
privilégios, filesystem somente leitura e `/tmp` em memória; não registra conteúdo nem tokens.
Não há alteração no IndexedDB ou no Supabase: o serviço processa uma cópia binária do relatório.

Referências: [cursor de páginas do LibreOffice](https://api.libreoffice.org/docs/idl/ref/interfacecom_1_1sun_1_1star_1_1text_1_1XPageCursor.html)
e [atualização de campos do Word](https://support.microsoft.com/en-us/word/update-fields).
