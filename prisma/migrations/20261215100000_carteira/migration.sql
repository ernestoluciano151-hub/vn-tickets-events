-- Carteira e pedidos de levantamento (ADR-0016). Migration aditiva: a tabela payout_requests
-- nunca foi usada (sem linhas), mas mesmo assim nada é apagado — a coluna de aprovação é renomeada.

-- O novo valor do enum não pode ser usado como literal do enum na mesma transação;
-- por isso as regras abaixo comparam `status::text`.
ALTER TYPE "PayoutStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- ------------------------------------------------------------------ payout_requests
ALTER TABLE "payout_requests" RENAME COLUMN "approved_by_user_id" TO "decided_by_user_id";

ALTER TABLE "payout_requests"
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cancelled_at" TIMESTAMPTZ(3),
  ADD COLUMN "cancelled_by_user_id" UUID,
  ADD COLUMN "decided_at" TIMESTAMPTZ(3),
  ADD COLUMN "failure_reason" TEXT,
  ADD COLUMN "idempotency_key" TEXT,
  ADD COLUMN "paid_at" TIMESTAMPTZ(3),
  ADD COLUMN "provider_reference" TEXT,
  ADD COLUMN "rejection_reason" TEXT;

UPDATE "payout_requests" SET "idempotency_key" = "id"::text WHERE "idempotency_key" IS NULL;
ALTER TABLE "payout_requests" ALTER COLUMN "idempotency_key" SET NOT NULL;

CREATE UNIQUE INDEX "payout_requests_idempotency_key_key" ON "payout_requests"("idempotency_key");
CREATE INDEX "payout_requests_status_created_at_idx" ON "payout_requests"("status", "created_at");

-- No máximo um levantamento em aberto por organização e moeda (pedido, em transferência ou falhado).
CREATE UNIQUE INDEX "payout_requests_one_open_per_currency"
  ON "payout_requests"("organization_id", "currency")
  WHERE "status" IN ('REQUESTED', 'APPROVED', 'PROCESSING', 'FAILED');

-- Referência do banco única por levantamento pago.
CREATE UNIQUE INDEX "payout_requests_provider_reference_key"
  ON "payout_requests"("provider_reference") WHERE "provider_reference" IS NOT NULL;

ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_requested_by_user_id_fkey"
  FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_decided_by_user_id_fkey"
  FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_cancelled_by_user_id_fkey"
  FOREIGN KEY ("cancelled_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payout_requests"
  ADD CONSTRAINT "payout_requests_attempts_non_negative" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "payout_requests_destination_present" CHECK (length(btrim("destination_label")) BETWEEN 2 AND 120 AND length("iban_masked") BETWEEN 8 AND 40),
  ADD CONSTRAINT "payout_requests_rejection_reason_length" CHECK ("rejection_reason" IS NULL OR length("rejection_reason") BETWEEN 5 AND 300),
  ADD CONSTRAINT "payout_requests_rejected_has_reason" CHECK ("status"::text <> 'REJECTED' OR ("rejection_reason" IS NOT NULL AND "decided_at" IS NOT NULL AND "decided_by_user_id" IS NOT NULL)),
  ADD CONSTRAINT "payout_requests_decided_states" CHECK ("status"::text NOT IN ('PROCESSING', 'PAID', 'FAILED') OR ("decided_at" IS NOT NULL AND "decided_by_user_id" IS NOT NULL)),
  ADD CONSTRAINT "payout_requests_paid_complete" CHECK ("status"::text <> 'PAID' OR ("paid_at" IS NOT NULL AND "provider_reference" IS NOT NULL)),
  ADD CONSTRAINT "payout_requests_cancelled_complete" CHECK ("status"::text <> 'CANCELLED' OR ("cancelled_at" IS NOT NULL AND "cancelled_by_user_id" IS NOT NULL));

-- Defesa em profundidade: um levantamento nunca pode exceder o saldo do ledger da organização
-- nessa moeda, descontados os outros levantamentos em aberto. Bloqueia a linha da organização,
-- por isso resiste a pedidos concorrentes. (A retenção por evento é verificada na aplicação.)
CREATE FUNCTION "payout_requests_within_balance"() RETURNS trigger AS $$
DECLARE
  balance BIGINT;
  open_total BIGINT;
BEGIN
  PERFORM 1 FROM "organizations" WHERE "id" = NEW."organization_id" FOR UPDATE;
  SELECT COALESCE(SUM("amount_minor"), 0) INTO balance
    FROM "ledger_entries"
   WHERE "organization_id" = NEW."organization_id" AND "currency" = NEW."currency";
  SELECT COALESCE(SUM("amount_minor"), 0) INTO open_total
    FROM "payout_requests"
   WHERE "organization_id" = NEW."organization_id" AND "currency" = NEW."currency"
     AND "id" <> NEW."id"
     AND "status"::text IN ('REQUESTED', 'APPROVED', 'PROCESSING', 'FAILED');
  IF NEW."amount_minor" > balance - open_total THEN
    RAISE EXCEPTION 'levantamento excede o saldo' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "payout_requests_within_balance"
  BEFORE INSERT ON "payout_requests"
  FOR EACH ROW EXECUTE FUNCTION "payout_requests_within_balance"();

-- ------------------------------------------------------------------ payout_accounts
CREATE TABLE "payout_accounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "currency" "Currency" NOT NULL,
    "holder_name" TEXT NOT NULL,
    "iban_masked" TEXT NOT NULL,
    "iban_country" TEXT NOT NULL,
    "updated_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payout_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payout_accounts_holder_length" CHECK (length(btrim("holder_name")) BETWEEN 2 AND 120),
    CONSTRAINT "payout_accounts_iban_country" CHECK ("iban_country" ~ '^[A-Z]{2}$'),
    CONSTRAINT "payout_accounts_iban_masked" CHECK (length("iban_masked") BETWEEN 8 AND 40)
);

CREATE UNIQUE INDEX "payout_accounts_organization_id_currency_key" ON "payout_accounts"("organization_id", "currency");

ALTER TABLE "payout_accounts" ADD CONSTRAINT "payout_accounts_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payout_accounts" ADD CONSTRAINT "payout_accounts_updated_by_user_id_fkey"
  FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
