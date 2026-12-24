#!/usr/bin/env bash
# Backup lógico da base de dados (pg_dump formato custom, comprimido) para ./backups/.
# Não imprime credenciais: usa as variáveis do próprio contentor postgres.
# Uso:  bash scripts/backup.sh            (retém os últimos 14 ficheiros por omissão)
#       BACKUP_RETENTION=30 bash scripts/backup.sh
#       BACKUP_METRICS_DIR=/var/lib/vn-tickets/metrics bash scripts/backup.sh
#         → escreve vn_backup.prom para o textfile collector do node-exporter (alerta de atraso, ADR-0015)
# Com BACKUP_AGE_RECIPIENT=age1… no .env (ou no ambiente) o ficheiro é cifrado com `age` (.dump.age). Só a
# chave PÚBLICA está no servidor: quem ficar com os ficheiros não os consegue ler. A chave privada
# guarda-se fora (ver docs/DEPLOYMENT.md).
# Recomendado: cron diário + cópia off-site cifrada (ver docs/DEPLOYMENT.md). Testar restauros.
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."
RETENTION="${BACKUP_RETENTION:-14}"
[[ "$RETENTION" =~ ^[1-9][0-9]*$ ]] || { echo "BACKUP_RETENTION tem de ser um número inteiro ≥ 1." >&2; exit 1; }
RECIPIENT="${BACKUP_AGE_RECIPIENT:-}"
if [[ -z "$RECIPIENT" && -f .env ]]; then RECIPIENT="$(sed -n 's/^BACKUP_AGE_RECIPIENT=//p' .env | tail -n 1)"; fi
if [[ -n "$RECIPIENT" ]]; then
  # Falhar antes de criar um ficheiro em claro.
  command -v age > /dev/null || { echo "BACKUP_AGE_RECIPIENT definido, mas o 'age' não está instalado." >&2; exit 1; }
  [[ "$RECIPIENT" =~ ^age1[a-z0-9]+$ ]] || { echo "BACKUP_AGE_RECIPIENT tem de ser uma chave pública age (age1…)." >&2; exit 1; }
fi
DIR="backups"
mkdir -p "$DIR"
chmod 700 "$DIR"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/vntickets-$STAMP.dump"
TMP="$OUT.partial"
trap 'rm -f -- "$TMP" "$TMP.age"' EXIT

docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6 --no-owner' > "$TMP"

# Validação mínima: o ficheiro tem de ser legível pelo pg_restore.
docker compose exec -T postgres pg_restore --list < "$TMP" > /dev/null

if [[ -n "$RECIPIENT" ]]; then
  # O ficheiro em claro só existe até aqui (pasta 700, ficheiro 600); o trap apaga-o sempre.
  age --encrypt --recipient "$RECIPIENT" --output "$TMP.age" "$TMP"
  OUT="$OUT.age"
  mv "$TMP.age" "$OUT"
else
  mv "$TMP" "$OUT"
fi
chmod 600 "$OUT"
if [[ -z "$RECIPIENT" ]]; then echo "Aviso: backup SEM cifra (BACKUP_AGE_RECIPIENT por definir)." >&2; fi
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

# Retenção local (apenas ficheiros deste script, cifrados ou não). O nome ordena por data.
find "$DIR" -maxdepth 1 -type f \( -name 'vntickets-*.dump' -o -name 'vntickets-*.dump.age' \) \
  | sort -r | tail -n +"$((RETENTION + 1))" | while read -r old; do
  rm -f -- "$old"
  echo "Removido backup antigo: $old"
done
