#!/usr/bin/env bash
# Backup lógico da base de dados (pg_dump formato custom, comprimido) para ./backups/.
# Não imprime credenciais: usa as variáveis do próprio contentor postgres.
# Uso:  bash scripts/backup.sh            (retém os últimos 14 ficheiros por omissão)
#       BACKUP_RETENTION=30 bash scripts/backup.sh
# Recomendado: cron diário + cópia off-site cifrada (ver docs/DEPLOYMENT.md). Testar restauros.
set -euo pipefail

cd "$(dirname "$0")/.."
RETENTION="${BACKUP_RETENTION:-14}"
DIR="backups"
mkdir -p "$DIR"
chmod 700 "$DIR"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/vntickets-$STAMP.dump"
TMP="$OUT.partial"

docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6 --no-owner' > "$TMP"

# Validação mínima: o ficheiro tem de ser legível pelo pg_restore.
docker compose exec -T postgres pg_restore --list < "$TMP" > /dev/null
mv "$TMP" "$OUT"
chmod 600 "$OUT"
echo "Backup criado: $OUT ($(du -h "$OUT" | cut -f1))"

# Retenção local (apenas ficheiros deste script).
ls -1t "$DIR"/vntickets-*.dump 2>/dev/null | tail -n +"$((RETENTION + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "Removido backup antigo: $old"
done
