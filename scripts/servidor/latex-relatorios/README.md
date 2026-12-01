# Relatório em PDF via LaTeX

O botão **Baixar em PDF (LaTeX)**, na etapa Geração do Relatório, gera o mesmo conteúdo do relatório em Word.
O navegador monta o .docx de sempre, converte esse conteúdo para LaTeX (`js/reportLatexGenerator.js`) e cria um projeto
com `main.tex` e as imagens. O LaTeX calcula a paginação, então o **sumário, o índice de figuras e o índice
de tabelas saem com as páginas corretas no PDF**. O Word continua com páginas estimadas; para ele existe o
finalizador em `../finalizador-relatorios`.

O botão detecta sozinho se este serviço está no ar. Ele consulta `GET <servidor do Supabase>/latex/health`, ou
`APP_ENV.REPORT_LATEX_URL` quando essa variável estiver configurada.

- **Com o serviço:** o botão envia o projeto e baixa `NNCTE_Relatório_V01.pdf` pronto. Se a compilação falhar,
  ele baixa o .zip.
- **Sem o serviço:** o botão baixa `NNCTE_Relatório_LaTeX.zip`. Para gerar o PDF, no Overleaf clique em
  **Novo projeto › Enviar projeto** e depois em **Recompilar**. O `.tex` funciona com pdfLaTeX (o padrão)
  e com XeLaTeX. No computador, rode `latexmk main.tex`.

## Instalação no servidor (automática)

Rode no servidor do Supabase, dentro desta pasta:

```sh
bash instalar-latex.sh
```

Se o Supabase não estiver em `~/supabase-capacitate`, rode `SUPA_DIR=/caminho bash instalar-latex.sh`.

O script faz o seguinte:

1. Lê a rede Docker do Supabase e a `ANON_KEY` do `.env` dele.
2. Copia o serviço para `~/latex-relatorios` e grava um `.env` com permissão 600.
3. Sobe o container `capacitate-latex`. Ele roda na rede do Supabase, com a porta 8092 aberta só em 127.0.0.1.
4. Acrescenta ao `volumes/api/kong.yml` a rota `/latex/` apontando para esse container e reinicia o Kong.
   - Antes de alterar, faz backup em `kong.yml.antes-latex-DATA`.
   - Se a rota já existir, não altera nada.
   - Não é preciso mexer no túnel da Cloudflare: o tráfego já chega ao Kong.
5. Confere `/health` no endereço local e no público.

As origens aceitas por padrão são `https://capacitate.vercel.app`, `https://mathmorato.github.io` e `null`. A origem
`null` é a do painel aberto direto do computador (`file://`). Para mudar, defina `ALLOWED_ORIGINS=...` antes do
comando. Para desligar o serviço, rode `cd ~/latex-relatorios && docker compose down`; o botão volta a baixar o .zip.

A Cloudflare encerra respostas que passam de 100 s, por isso o compilador tem limite de 90 s. Um relatório com
fotos leva bem menos.

## Segurança

- Exige sessão do Supabase com perfil ativo.
- Aceita só as origens configuradas.
- Faz um trabalho por vez, com limite de 96 MB e de 90 s.
- O .zip só pode conter `main.tex`, `latexmkrc`, `LEIA-ME.txt` e `img/*.png|jpg`.
- O XeLaTeX roda sem shell-escape e com leitura e escrita restritas à pasta temporária do trabalho.
- O container é somente leitura, roda sem capabilities e não guarda nem registra os relatórios.
