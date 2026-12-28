#!/usr/bin/env bash
# Atualizar a aplicação no servidor e voltar à versão anterior (ver docs/DEPLOYMENT.md).
#
#   bash scripts/deploy.sh update              constrói o commit atual, faz backup, migra e arranca
#   bash scripts/deploy.sh rollback <versão>   volta a uma imagem já construída neste servidor
#   bash scripts/deploy.sh status              versão em uso e imagens disponíveis
#
# A versão é o commit. Fica em VN_VERSION no .env só depois de a app responder, para que qualquer
# `docker compose up` posterior use essa imagem. O rollback troca a app e o worker, NUNCA a base de
# dados: por isso as migrações têm de ser compatíveis com a versão anterior (expand → contract).
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."
[[ -f .env ]] || { echo "Falta o .env (ver docs/DEPLOYMENT.md, secção 1)." >&2; exit 1; }

env_value() { sed -n "s/^$1=//p" .env | tail -n 1; }
current_version() { env_value VN_VERSION; }

save_version() {
  local tmp=".env.deploy.$$"
  { grep -v '^VN_VERSION=' .env || true; echo "VN_VERSION=$1"; } > "$tmp"
  mv "$tmp" .env
}

start_version() {
  VN_VERSION="$1" docker compose --profile app up -d --no-build --wait --wait-timeout 180 app worker || return 1
  if [[ -n "$PROXY_PORT" ]]; then
    # Primeiro a app, para o proxy ter a quem perguntar. O `reload` aplica regras novas sem cortar ligações.
    docker compose --profile app --profile proxy up -d --no-deps --wait --wait-timeout 60 proxy || return 1
    docker compose --profile proxy exec -T proxy nginx -c /etc/nginx/vn-tickets/container.conf -s reload || return 1
  fi
}

# Uma regra inválida no Nginx tem de parar a atualização antes de tocar no que está a correr.
check_proxy() {
  [[ -n "$PROXY_PORT" ]] || return 0
  docker compose --profile proxy run --rm --no-deps -T proxy -t
}

PREVIOUS="$(current_version)"
# Preenchido só quando outro proxy ocupa as portas 80/443 (ADR-0024): liga o Nginx em contentor.
PROXY_PORT="$(env_value PROXY_HOST_PORT)"

case "${1:-}" in
  update)
    if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
      echo "Há alterações por guardar no repositório: a versão deixaria de corresponder ao commit." >&2; exit 1
    fi
    VERSION="$(git rev-parse --short=12 HEAD)"
    echo "Versão $VERSION (em uso: ${PREVIOUS:-nenhuma})"
    check_proxy
    # Construir primeiro: se falhar, nada mudou no que está a correr.
    VN_VERSION="$VERSION" docker compose --profile app build app migrate
    docker compose up -d --wait postgres redis
    if [[ -n "$PREVIOUS" ]]; then bash scripts/backup.sh; fi
    VN_VERSION="$VERSION" docker compose --profile app run --rm migrate
    if ! start_version "$VERSION"; then
      echo "A versão $VERSION não ficou saudável. Ver: docker compose --profile app logs --tail 200 app worker" >&2
      if [[ -n "$PREVIOUS" ]]; then echo "Voltar atrás: bash scripts/deploy.sh rollback $PREVIOUS" >&2; fi
      exit 1
    fi
    save_version "$VERSION"
    echo "Em uso: $VERSION"
    if [[ -n "$PREVIOUS" && "$PREVIOUS" != "$VERSION" ]]; then
      echo "Para voltar atrás: bash scripts/deploy.sh rollback $PREVIOUS"
    fi
    ;;
  rollback)
    VERSION="${2:?Indique a versão (ver: bash scripts/deploy.sh status)}"
    docker image inspect "vn-tickets-app:$VERSION" > /dev/null 2>&1 || {
      echo "A imagem vn-tickets-app:$VERSION não existe neste servidor." >&2; exit 1; }
    start_version "$VERSION"
    save_version "$VERSION"
    echo "Em uso: $VERSION (a base de dados não foi alterada)"
    ;;
  status)
    echo "Em uso: ${PREVIOUS:-nenhuma}"
    docker image ls vn-tickets-app --format '{{.Tag}}  {{.CreatedSince}}  {{.Size}}'
    ;;
  *)
    sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 1 ;;
esac
