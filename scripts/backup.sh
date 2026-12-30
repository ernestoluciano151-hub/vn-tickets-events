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
# Com BACKUP_REMOTE=<remoto>:<contentor> no .env (ou no ambiente) envia o ficheiro cifrado e o seu SHA-256
# para fora do servidor com o rclone, configurado em BACKUP_RCLONE_CONFIG (por omissão
# ~/.config/vn-tickets/rclone.conf). Nunca envia um backup em claro. Se o envio falhar, o ficheiro fica
# no servidor e o script termina com erro. BACKUP_REMOTE= (vazio, no ambiente) salta o envio dessa vez.
# Recomendado: cron diário (ver docs/DEPLOYMENT.md). Testar restauros.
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
REMOTE="${BACKUP_REMOTE-}"
if [[ -z "${BACKUP_REMOTE+definido}" && -f .env ]]; then REMOTE="$(sed -n 's/^BACKUP_REMOTE=//p' .env | tail -n 1)"; fi
RCLONE_CONF="${BACKUP_RCLONE_CONFIG:-${HOME:-}/.config/vn-tickets/rclone.conf}"
if [[ -n "$REMOTE" ]]; then
  [[ -n "$RECIPIENT" ]] || { echo "BACKUP_REMOTE definido sem BACKUP_AGE_RECIPIENT: um backup em claro não sai do servidor." >&2; exit 1; }
  [[ "$REMOTE" =~ ^[A-Za-z0-9_-]+:[A-Za-z0-9._/-]+$ ]] || { echo "BACKUP_REMOTE tem de ter a forma <remoto>:<contentor>." >&2; exit 1; }
  command -v rclone > /dev/null || { echo "BACKUP_REMOTE definido, mas o 'rclone' não está instalado." >&2; exit 1; }
  [[ -s "$RCLONE_CONF" ]] || { echo "BACKUP_REMOTE definido, mas falta a configuração do rclone em $RCLONE_CONF." >&2; exit 1; }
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
echo "$(date -u +%FT%TZ) Backup criado: $OUT ($(du -h "$OUT" | cut -f1))"

if [[ -n "$REMOTE" ]]; then
  (cd "$DIR" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256")
  for f in "$OUT" "$OUT.sha256"; do
    rclone --config "$RCLONE_CONF" --contimeout 30s --timeout 5m copy "$f" "$REMOTE/" || {
      echo "$(date -u +%FT%TZ) ERRO: o backup ficou só no servidor; o envio para $REMOTE falhou." >&2; exit 1; }
  done
  echo "$(date -u +%FT%TZ) Enviado para $REMOTE"
fi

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
  rm -f -- "$old" "$old.sha256"
  echo "Removido backup antigo: $old"
done
