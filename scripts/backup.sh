#!/usr/bin/env bash
# Backup lógico da base de dados (pg_dump formato custom, comprimido) para ./backups/.
# Não imprime credenciais: usa as variáveis do próprio contentor postgres.
# Uso:  bash scripts/backup.sh            (retém os últimos 14 ficheiros por omissão)
#       BACKUP_RETENTION=30 bash scripts/backup.sh
#       BACKUP_METRICS_DIR=/var/lib/vn-tickets/metrics bash scripts/backup.sh
#         → escreve vn_backup.prom para o textfile collector do node-exporter (alerta de atraso, ADR-0015)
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

# Métricas para a monitorização (só com sucesso; escrita atómica para o node-exporter não ler a meio).
if [ -n "${BACKUP_METRICS_DIR:-}" ]; then
  mkdir -p "$BACKUP_METRICS_DIR"
  SIZE_BYTES="$(wc -c < "$OUT" | tr -d ' ')"
  PROM_TMP="$BACKUP_METRICS_DIR/vn_backup.prom.$$"
  {
    echo "# HELP vn_backup_last_success_timestamp_seconds Hora do último backup da BD com sucesso (epoch, segundos)."
    echo "# TYPE vn_backup_last_success_timestamp_seconds gauge"
    echo "vn_backup_last_success_timestamp_seconds $(date -u +%s)"
    echo "# HELP vn_backup_last_size_bytes Tamanho do último backup da BD com sucesso (bytes)."
    echo "# TYPE vn_backup_last_size_bytes gauge"
    echo "vn_backup_last_size_bytes $SIZE_BYTES"
  } > "$PROM_TMP"
  chmod 644 "$PROM_TMP"
  mv "$PROM_TMP" "$BACKUP_METRICS_DIR/vn_backup.prom"
fi

# Retenção local (apenas ficheiros deste script).
ls -1t "$DIR"/vntickets-*.dump 2>/dev/null | tail -n +"$((RETENTION + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "Removido backup antigo: $old"
done
