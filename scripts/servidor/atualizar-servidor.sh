#!/usr/bin/env bash
# CapacitaTE - atualiza um Supabase próprio JÁ INSTALADO, sem apagar dados (v.4.5.8)
#   - copia as Edge Functions (_shared, enviar-confirmacao, enviar-certificados, admin-invite-user, certificados)
#   - aplica as migrações 0006, 0007 (certificados), 0008 (código por e-mail, PDF no Storage) e 0009 (eventos);
#     todas idempotentes
#   - acerta os endereços em app_settings (funções pela rede interna do docker e site na Vercel)
#   - recria os containers functions e auth para relerem a configuração
# Uso, no servidor:
#   curl -fsSL https://raw.githubusercontent.com/CECATE-CO/CapacitaTE/main/scripts/servidor/atualizar-servidor.sh -o atualizar.sh
#   bash atualizar.sh [/caminho/da/pasta/do/supabase] [https://endereco-do-site]
set -euo pipefail

say() { printf '\n\033[1;33m== %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

DIR=${1:-$(docker inspect supabase-auth --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' 2>/dev/null || pwd)}
SITE_URL=${2:-https://capacitate.vercel.app}
SITE_URL=${SITE_URL%/}
[ -f "$DIR/docker-compose.yml" ] || fail "Não encontrei docker-compose.yml em $DIR. Passe a pasta do Supabase: bash atualizar.sh /caminho"
[ -f "$DIR/.env" ] || fail "Não encontrei $DIR/.env"
cd "$DIR"
POSTGRES_PASSWORD=$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)
PSQL=(docker compose exec -T -e PGPASSWORD="$POSTGRES_PASSWORD" db psql -h localhost -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q)

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
say "Baixando o CapacitaTE"
git clone -q --depth 1 https://github.com/CECATE-CO/CapacitaTE "$WORK/capacitate"

say "Copiando as Edge Functions para $DIR/volumes/functions"
mkdir -p volumes/functions
for f in _shared enviar-confirmacao enviar-certificados admin-invite-user certificados; do
  rm -rf "volumes/functions/$f"
  cp -r "$WORK/capacitate/supabase/functions/$f" volumes/functions/
done
for f in enviar-confirmacao enviar-certificados admin-invite-user certificados; do
  [ -f "volumes/functions/$f/index.ts" ] || fail "volumes/functions/$f/index.ts não foi copiado"
done
ls -l volumes/functions

say "Aplicando as migrações 0006, 0007, 0008 e 0009"
for m in 0006_limite_90s 0007_certificados 0008_certificados_codigo_storage 0009_eventos; do
  echo "  $m"
  "${PSQL[@]}" < "$WORK/capacitate/supabase/migrations/$m.sql"
done
"${PSQL[@]}" <<'SQL'
update public.app_settings set value = 'http://kong:8000/functions/v1/enviar-confirmacao' where key = 'confirmation_function_url';
update public.app_settings set value = 'http://kong:8000/functions/v1/enviar-certificados' where key = 'certificates_function_url';
notify pgrst, 'reload schema';
SQL
"${PSQL[@]}" -c "update public.app_settings set value = '$SITE_URL' where key = 'public_base_url';"

if [ -f docker-compose.override.yml ] && ! grep -q 'recuperacao.html' docker-compose.override.yml; then
  echo
  echo "AVISO: o docker-compose.override.yml ainda aponta para os modelos de e-mail antigos."
  echo "Troque o bloco 'auth' pelo que está em email/README.md do CapacitaTE e acrescente PUBLIC_SITE_URL em 'functions'."
fi

say "Recriando os containers functions e auth"
docker compose up -d --force-recreate functions auth
sleep 8

say "Conferindo"
ANON=$(grep -E '^ANON_KEY=' .env | cut -d= -f2-)
for f in enviar-confirmacao enviar-certificados certificados; do
  printf '%s: ' "$f"
  curl -s -X POST "http://localhost:8000/functions/v1/$f" -H "apikey: $ANON" -H 'Content-Type: application/json' -d '{}' || true
  echo
done
echo "(esperado: enviar-confirmacao -> \"Registro inválido.\"; enviar-certificados -> \"Não autorizado.\"; certificados -> \"Ação inválida.\")"
docker compose exec -T auth env | grep -E 'MAILER_(TEMPLATES|SUBJECTS)_RECOVERY|SMTP_MAX' || echo "Modelos de e-mail ainda não configurados no auth (veja email/README.md)."
"${PSQL[@]}" -c "select key, value from public.app_settings where key in ('confirmation_function_url','certificates_function_url','public_base_url','rate_limit_enabled') order by key;"
say "Pronto"
