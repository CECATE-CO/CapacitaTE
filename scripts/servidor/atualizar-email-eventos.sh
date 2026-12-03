#!/usr/bin/env bash
# v.4.6.2 — atualiza somente a Edge Function certificados no Supabase próprio.
# Execute no servidor: bash atualizar-email-eventos.sh /caminho/do/supabase
# Não aplica SQL, não altera SMTP e não envia e-mails.
set -euo pipefail
DIR=${1:-$(docker inspect supabase-auth --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}')}
[ -f "$DIR/docker-compose.yml" ] || { echo 'Informe a pasta do Supabase.' >&2; exit 1; }
[ -f "$DIR/volumes/functions/certificados/index.ts" ] || { echo 'Instale primeiro a função certificados existente.' >&2; exit 1; }
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
curl -fsSL https://raw.githubusercontent.com/mathmorato/auto-report-cecate-co/main/supabase/functions/certificados/index.ts -o "$WORK/index.ts"
grep -q 'Versão: v.4.6.2' "$WORK/index.ts" || { echo 'Arquivo inesperado; atualização cancelada.' >&2; exit 1; }
cp "$DIR/volumes/functions/certificados/index.ts" "$DIR/volumes/functions/certificados/index.ts.bak"
cp "$WORK/index.ts" "$DIR/volumes/functions/certificados/index.ts"
cd "$DIR"
docker compose restart functions
echo 'Função certificados atualizada. O envio é acionado manualmente na aba Envio por e-mail do evento.'
