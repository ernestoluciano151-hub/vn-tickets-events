#!/usr/bin/env bash
# Restauro de um backup para uma base de dados NOVA (nunca sobrescreve a base principal).
#
# Uso:  bash scripts/restore.sh backups/vntickets-YYYYMMDDTHHMMSSZ.dump vntickets_restore_check
#
# Backup cifrado (.dump.age): indicar a chave privada, que NÃO vive no servidor:
#   BACKUP_AGE_IDENTITY=/caminho/chave.txt bash scripts/restore.sh backups/….dump.age vntickets_restore_check
#
# O destino tem de ainda não existir. Serve para testar backups (drill de restauro) e para
# recuperação controlada: a troca para a base restaurada é uma decisão manual e documentada.
set -euo pipefail

cd "$(dirname "$0")/.."
FILE="${1:?Indique o ficheiro .dump}"
TARGET="${2:?Indique o nome da base de dados de destino (nova)}"

if [[ ! "$TARGET" =~ ^[a-z][a-z0-9_]{2,62}$ ]]; then
  echo "Nome de base de dados inválido: $TARGET" >&2; exit 1
fi
[[ -f "$FILE" ]] || { echo "Ficheiro não encontrado: $FILE" >&2; exit 1; }

# Lê o backup em claro para o stdout; um ficheiro cifrado nunca é escrito em claro no disco.
read_dump() {
  if [[ "$FILE" == *.age ]]; then age --decrypt --identity "$BACKUP_AGE_IDENTITY" "$FILE"; else cat "$FILE"; fi
}
if [[ "$FILE" == *.age ]]; then
  command -v age > /dev/null || { echo "Backup cifrado: falta instalar o 'age'." >&2; exit 1; }
  [[ -f "${BACKUP_AGE_IDENTITY:-}" ]] || { echo "Backup cifrado: indique a chave privada em BACKUP_AGE_IDENTITY." >&2; exit 1; }
fi
# Confirmar a chave e o ficheiro inteiro antes de criar a base de destino.
read_dump > /dev/null || { echo "Não foi possível ler o backup (chave errada ou ficheiro danificado)." >&2; exit 1; }

EXISTS=$(docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d postgres -tAc \"SELECT 1 FROM pg_database WHERE datname='$TARGET'\"")
if [[ "$EXISTS" == "1" ]]; then
  echo "A base '$TARGET' já existe. Este script não sobrescreve bases existentes." >&2; exit 1
fi

docker compose exec -T postgres sh -c "createdb -U \"\$POSTGRES_USER\" '$TARGET'"
read_dump | docker compose exec -T postgres sh -c "pg_restore -U \"\$POSTGRES_USER\" -d '$TARGET' --no-owner --exit-on-error"

echo "Restauro concluído em '$TARGET'. Verificação rápida:"
docker compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d '$TARGET' -c \"SELECT (SELECT count(*) FROM organizations) AS orgs, (SELECT count(*) FROM tickets) AS tickets, (SELECT count(*) FROM ledger_entries) AS ledger\""
