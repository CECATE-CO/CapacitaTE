#!/usr/bin/env bash
# CapacitaTE - instala o compilador LaTeX dos relatórios (PDF pronto pelo botão "Baixar em PDF (LaTeX)").
# Rodar NO SERVIDOR, dentro desta pasta:  bash instalar-latex.sh
# Se o Supabase não estiver em ~/supabase-capacitate:  SUPA_DIR=/caminho/da/pasta bash instalar-latex.sh
# O que faz: sobe o container capacitate-latex (TeX Live) na rede do Supabase e cria no Kong a rota /latex/.
# Não mexe no banco nem nos dados. Faz backup do kong.yml antes de alterar. Pode ser rodado de novo sem problema.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SUPA_DIR="${SUPA_DIR:-$HOME/supabase-capacitate}"
APP_DIR="${APP_DIR:-$HOME/latex-relatorios}"
PUBLIC_URL="${PUBLIC_URL:-https://capacitate.transportesufg.eng.br}"
ORIGINS="${ALLOWED_ORIGINS:-https://capacitate.vercel.app,https://mathmorato.github.io,null}"
say() { printf '\n\033[1;33m> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || fail "Docker não encontrado."
docker info >/dev/null 2>&1 || fail "Sem permissão no Docker. Rode com: sudo SUPA_DIR=$SUPA_DIR bash $0"
[ -f "$SUPA_DIR/docker-compose.yml" ] || fail "Não achei o Supabase em $SUPA_DIR. Rode: SUPA_DIR=/caminho/da/pasta bash $0"
KONG_YML="$SUPA_DIR/volumes/api/kong.yml"
[ -f "$KONG_YML" ] || fail "Não achei $KONG_YML."
for f in Dockerfile compose.yaml server.py; do [ -f "$HERE/$f" ] || fail "Arquivo $f ausente nesta pasta."; done

say "1/5 Rede e chave do Supabase"
NETWORK=$(docker inspect supabase-kong --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' 2>/dev/null | awk '{print $1}')
[ -n "$NETWORK" ] || fail "Container supabase-kong não encontrado. O Supabase está rodando? (docker compose ps)"
ANON=$(grep '^ANON_KEY=' "$SUPA_DIR/.env" | cut -d= -f2- | tr -d '"')
[ -n "$ANON" ] || fail "ANON_KEY não encontrada em $SUPA_DIR/.env."
echo "rede: $NETWORK"

say "2/5 Copiando o serviço para $APP_DIR"
mkdir -p "$APP_DIR"
cp "$HERE/Dockerfile" "$HERE/compose.yaml" "$HERE/server.py" "$APP_DIR/"
cat > "$APP_DIR/.env" <<EOF
SUPABASE_URL=$PUBLIC_URL
SUPABASE_ANON_KEY=$ANON
ALLOWED_ORIGINS=$ORIGINS
SUPABASE_NETWORK=$NETWORK
EOF
chmod 600 "$APP_DIR/.env"

say "3/5 Construindo e iniciando (a primeira vez baixa o TeX Live, ~1 GB; pode levar alguns minutos)"
cd "$APP_DIR"
docker compose up -d --build
for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:8092/health >/dev/null 2>&1 && break
  sleep 2
  [ "$i" -eq 30 ] && fail "O serviço não respondeu. Veja: cd $APP_DIR && docker compose logs"
done

say "4/5 Rota /latex/ no Kong (gateway do Supabase)"
if grep -q 'name: capacitate-latex' "$KONG_YML"; then
  echo "rota já existe; nada a alterar"
else
  BKP="$KONG_YML.antes-latex-$(date +%Y%m%d-%H%M)"
  cp "$KONG_YML" "$BKP"
  BLOCK=$(mktemp)
  cat > "$BLOCK" <<'EOF'
  ## CapacitaTE - compilador LaTeX dos relatórios (instalar-latex.sh)
  - name: capacitate-latex
    url: http://capacitate-latex:8080/
    connect_timeout: 10000
    read_timeout: 120000
    write_timeout: 120000
    routes:
      - name: capacitate-latex-route
        strip_path: true
        paths:
          - /latex/
EOF
  awk -v blockfile="$BLOCK" '
    { print }
    !done && /^services:[[:space:]]*$/ { while ((getline line < blockfile) > 0) print line; done=1 }
    END { if (!done) exit 3 }
  ' "$BKP" > "$KONG_YML" || { cp "$BKP" "$KONG_YML"; fail "Não encontrei a linha 'services:' no kong.yml; nada foi alterado."; }
  rm -f "$BLOCK"
  echo "backup: $BKP"
  (cd "$SUPA_DIR" && docker compose restart kong)
fi

say "5/5 Conferindo"
sleep 5
LOCAL=$(curl -fsS http://127.0.0.1:8092/health 2>/dev/null || echo 'sem resposta')
PUBLIC=$(curl -sS "$PUBLIC_URL/latex/health" 2>/dev/null || echo 'sem resposta')
echo "serviço local:  $LOCAL"
echo "endereço público: $PUBLIC"
if echo "$PUBLIC" | grep -q 'capacitate-latex-relatorios'; then
  printf '\n\033[1;32mPronto. O botão "Baixar em PDF (LaTeX)" já entrega o PDF.\033[0m\n'
else
  printf '\n\033[1;31mO serviço está rodando, mas o endereço público ainda não chega nele.\033[0m\n'
  echo "Veja o LEIA-ME.txt (seção 'Se o endereço público não responder')."
fi
