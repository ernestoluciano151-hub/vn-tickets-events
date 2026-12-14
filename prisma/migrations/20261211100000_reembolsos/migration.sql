-- Reembolsos (ADR-0014): origem do pedido, decisão, falhas e bilhetes abrangidos.

-- CreateEnum
CREATE TYPE "RefundSource" AS ENUM ('BUYER', 'STAFF');

-- AlterTable: colunas novas. event_id e source são preenchidos para linhas antigas antes do NOT NULL.
ALTER TABLE "refunds" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "completed_at" TIMESTAMPTZ(3),
ADD COLUMN     "decided_at" TIMESTAMPTZ(3),
ADD COLUMN     "decided_by_user_id" UUID,
ADD COLUMN     "event_id" UUID,
ADD COLUMN     "failure_reason" TEXT,
ADD COLUMN     "rejection_reason" TEXT,
ADD COLUMN     "source" "RefundSource",
ALTER COLUMN "requested_by_user_id" DROP NOT NULL;

UPDATE "refunds" r SET "event_id" = o."event_id" FROM "orders" o WHERE o."id" = r."order_id" AND r."event_id" IS NULL;
UPDATE "refunds" SET "source" = 'STAFF' WHERE "source" IS NULL;
UPDATE "refunds" SET "decided_at" = "created_at" WHERE "status" <> 'REQUESTED' AND "decided_at" IS NULL;
UPDATE "refunds" SET "completed_at" = "updated_at" WHERE "status" = 'SUCCEEDED' AND "completed_at" IS NULL;
UPDATE "refunds" SET "rejection_reason" = 'Sem motivo registado' WHERE "status" = 'REJECTED' AND "rejection_reason" IS NULL;

ALTER TABLE "refunds" ALTER COLUMN "event_id" SET NOT NULL,
ALTER COLUMN "source" SET NOT NULL;

-- CreateTable
CREATE TABLE "refund_tickets" (
    "refund_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,

    CONSTRAINT "refund_tickets_pkey" PRIMARY KEY ("refund_id","ticket_id")
);

-- CreateIndex
CREATE INDEX "refund_tickets_ticket_id_idx" ON "refund_tickets"("ticket_id");

-- CreateIndex
CREATE INDEX "refunds_organization_id_status_created_at_idx" ON "refunds"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "refunds_order_id_idx" ON "refunds"("order_id");

-- CreateIndex
CREATE INDEX "refunds_event_id_status_idx" ON "refunds"("event_id", "status");

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_tickets" ADD CONSTRAINT "refund_tickets_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_tickets" ADD CONSTRAINT "refund_tickets_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Regras de consistência do reembolso.
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_reason_length" CHECK (char_length("reason") BETWEEN 3 AND 500);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_attempts_non_negative" CHECK ("attempts" >= 0);
-- Pedido da equipa tem sempre autor; o do comprador não tem conta.
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_staff_has_requester" CHECK ("source" = 'BUYER' OR "requested_by_user_id" IS NOT NULL);
-- Fora de REQUESTED, a decisão está registada; recusa exige motivo.
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_decision_recorded" CHECK ("status" = 'REQUESTED' OR "decided_at" IS NOT NULL);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_rejection_has_reason" CHECK ("status" <> 'REJECTED' OR "rejection_reason" IS NOT NULL);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_succeeded_has_completion" CHECK ("status" <> 'SUCCEEDED' OR "completed_at" IS NOT NULL);
ALTER TABLE "refund_tickets" ADD CONSTRAINT "refund_tickets_amount_non_negative" CHECK ("amount_minor" >= 0);

-- No máximo um pedido do comprador por decidir em cada pedido.
CREATE UNIQUE INDEX "refunds_one_open_request_per_order" ON "refunds"("order_id") WHERE "status" = 'REQUESTED';
-- Referência do provider única por pagamento (procura dos webhooks de reembolso).
CREATE UNIQUE INDEX "refunds_payment_provider_reference" ON "refunds"("payment_id", "provider_reference") WHERE "provider_reference" IS NOT NULL;

-- Nunca reembolsar mais do que foi pago: soma dos reembolsos não recusados <= montante do pagamento.
-- Bloqueia a linha do pagamento para serializar inserções concorrentes (defesa em profundidade:
-- a aplicação já bloqueia o pedido antes de criar o reembolso).
CREATE OR REPLACE FUNCTION "refunds_within_payment"() RETURNS trigger AS $$
DECLARE
  paid BIGINT;
  committed BIGINT;
BEGIN
  SELECT "amount_minor" INTO paid FROM "payments" WHERE "id" = NEW."payment_id" FOR UPDATE;
  SELECT COALESCE(SUM("amount_minor"), 0) INTO committed
    FROM "refunds"
   WHERE "payment_id" = NEW."payment_id" AND "status" <> 'REJECTED' AND "id" <> NEW."id";
  IF NEW."status" <> 'REJECTED' AND committed + NEW."amount_minor" > paid THEN
    RAISE EXCEPTION 'reembolsos excedem o montante pago (pagamento %)', NEW."payment_id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "refunds_within_payment_check"
  BEFORE INSERT OR UPDATE OF "amount_minor", "status", "payment_id" ON "refunds"
  FOR EACH ROW EXECUTE FUNCTION "refunds_within_payment"();
