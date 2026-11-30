# Modelos de e-mail — CapacitaTE / CECATE Centro-Oeste

Visual igual ao da PNITE: faixa âmbar `#F5A800`, logo do CECATE, botão âmbar e rodapé grafite `#3f3f46`.
A Vercel publica esta pasta em `https://capacitate.vercel.app/email/`, e o servidor do Supabase baixa os modelos por esse endereço.

## E-mails do login (Supabase Auth / GoTrue)

| Arquivo | E-mail | Variável do servidor | Assunto |
|---|---|---|---|
| `recuperacao.html` | Esqueci minha senha (`recovery`) | `GOTRUE_MAILER_TEMPLATES_RECOVERY` | CapacitaTE — Redefinição de senha |
| `convite.html` | Convite de usuário (`invite`) | `GOTRUE_MAILER_TEMPLATES_INVITE` | CapacitaTE — Convite de acesso |
| `confirmacao.html` | Confirmação de cadastro (`confirmation`) | `GOTRUE_MAILER_TEMPLATES_CONFIRMATION` | CapacitaTE — Confirme seu cadastro |
| `link-de-acesso.html` | Link de acesso sem senha (`magic_link`) | `GOTRUE_MAILER_TEMPLATES_MAGIC_LINK` | CapacitaTE — Seu link de acesso |
| `alterar-email.html` | Troca de e-mail (`email_change`) | `GOTRUE_MAILER_TEMPLATES_EMAIL_CHANGE` | CapacitaTE — Confirme seu novo e-mail |
| `reautenticacao.html` | Código de confirmação (`reauthentication`) | `GOTRUE_MAILER_TEMPLATES_REAUTHENTICATION` | CapacitaTE — Código de confirmação |
| `logo_cecate.png` | Logo (os programas de e-mail não mostram SVG) | — | — |

Variáveis: `{{ .ConfirmationURL }}` (link do botão), `{{ .Email }}` (rodapé), `{{ .NewEmail }}` (troca de e-mail) e `{{ .Token }}` (código).

## E-mails dos participantes (Edge Functions)

Eles não ficam nesta pasta: as funções montam o HTML com o mesmo visual (`supabase/functions/_shared/email.ts`).

| Quando | E-mail | Função |
|---|---|---|
| Inscrição enviada | Inscrição confirmada (ou lista de espera), com protocolo, datas e local | `enviar-confirmacao` |
| Presença registrada | Presença do dia | `enviar-confirmacao` |
| Avaliação enviada | Certificado liberado, com o botão "Baixar meu certificado" | `enviar-confirmacao` |
| Pedido em "Meus certificados" | Código de 6 dígitos (15 minutos, uso único) | `enviar-confirmacao` |
| Rodada de hora em hora | Certificado pendente e lembrete "falta a avaliação" | `enviar-certificados` |
| Botão "Enviar e-mail" do painel | Certificado com o PDF guardado em anexo | `certificados` |

## Ativação no servidor (Supabase auto-hospedado)

Na pasta do docker compose do Supabase, no servidor:

1. Crie ou complete o arquivo `docker-compose.override.yml`. Assim não é preciso mexer no `docker-compose.yml` nem no `.env`.
   O script `scripts/servidor/instalar-supabase.sh` já gera este arquivo; se ele já existir, troque só o bloco `auth`
   e acrescente `PUBLIC_SITE_URL` em `functions`:
   ```yaml
   services:
     auth:
       environment:
         GOTRUE_MAILER_TEMPLATES_INVITE: https://capacitate.vercel.app/email/convite.html
         GOTRUE_MAILER_TEMPLATES_RECOVERY: https://capacitate.vercel.app/email/recuperacao.html
         GOTRUE_MAILER_TEMPLATES_CONFIRMATION: https://capacitate.vercel.app/email/confirmacao.html
         GOTRUE_MAILER_TEMPLATES_EMAIL_CHANGE: https://capacitate.vercel.app/email/alterar-email.html
         GOTRUE_MAILER_TEMPLATES_MAGIC_LINK: https://capacitate.vercel.app/email/link-de-acesso.html
         GOTRUE_MAILER_TEMPLATES_REAUTHENTICATION: https://capacitate.vercel.app/email/reautenticacao.html
         GOTRUE_MAILER_SUBJECTS_INVITE: "CapacitaTE — Convite de acesso"
         GOTRUE_MAILER_SUBJECTS_RECOVERY: "CapacitaTE — Redefinição de senha"
         GOTRUE_MAILER_SUBJECTS_CONFIRMATION: "CapacitaTE — Confirme seu cadastro"
         GOTRUE_MAILER_SUBJECTS_EMAIL_CHANGE: "CapacitaTE — Confirme seu novo e-mail"
         GOTRUE_MAILER_SUBJECTS_MAGIC_LINK: "CapacitaTE — Seu link de acesso"
         GOTRUE_MAILER_SUBJECTS_REAUTHENTICATION: "CapacitaTE — Código de confirmação"
         GOTRUE_SMTP_MAX_FREQUENCY: "10s"
     functions:
       environment:
         PUBLIC_SITE_URL: https://capacitate.vercel.app
   ```
2. No `.env` do mesmo diretório, confira: `SITE_URL=https://capacitate.vercel.app`,
   `ADDITIONAL_REDIRECT_URLS=https://capacitate.vercel.app/**` e `DISABLE_SIGNUP=true`.
3. Aplique com `docker compose up -d auth functions`. Não use `restart`, porque ele não relê a configuração.
4. Confira com `docker compose exec auth env | grep MAILER`.

Os modelos só são lidos depois que a Vercel publicar a versão que tem a pasta `email/`.
