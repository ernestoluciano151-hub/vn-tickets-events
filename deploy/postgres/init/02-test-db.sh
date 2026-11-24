#!/bin/sh
# Cria a base de dados de testes apenas em desenvolvimento/CI (POSTGRES_CREATE_TEST_DB=true).
set -eu
if [ "${POSTGRES_CREATE_TEST_DB:-false}" = "true" ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE DATABASE "${POSTGRES_DB}_test" OWNER "$POSTGRES_USER";
SQL
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${POSTGRES_DB}_test" -c 'CREATE EXTENSION IF NOT EXISTS "pgcrypto";'
fi
