-- Subscrições SaaS (ADR-0017). Aditiva: novos tipos e tabelas; nada é apagado.

-- CreateEnum
CREATE TYPE "SubscriptionPlan" AS ENUM ('STARTER', 'BUSINESS');

-- CreateEnum
CREATE TYPE "BillingInterval" AS ENUM ('MONTHLY', 'ANNUAL');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'PAST_DUE', 'ENDED');

-- CreateEnum
CREATE TYPE "SubscriptionChargeKind" AS ENUM ('INITIAL', 'UPGRADE', 'RENEWAL');

-- CreateEnum
CREATE TYPE "SubscriptionChargeStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "plan" "SubscriptionPlan" NOT NULL,
    "interval" "BillingInterval" NOT NULL,
    "currency" "Currency" NOT NULL,
    "price_minor" BIGINT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "current_period_start" TIMESTAMPTZ(3) NOT NULL,
    "current_period_end" TIMESTAMPTZ(3) NOT NULL,
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "scheduled_plan" "SubscriptionPlan",
    "scheduled_interval" "BillingInterval",
    "renewal_failures" INTEGER NOT NULL DEFAULT 0,
    "last_renewal_attempt_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "is_simulated" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_charges" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" "SubscriptionChargeKind" NOT NULL,
    "plan" "SubscriptionPlan" NOT NULL,
    "interval" "BillingInterval" NOT NULL,
    "currency" "Currency" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "period_start" TIMESTAMPTZ(3) NOT NULL,
    "period_end" TIMESTAMPTZ(3) NOT NULL,
    "status" "SubscriptionChargeStatus" NOT NULL DEFAULT 'PENDING',
    "idempotency_key" TEXT NOT NULL,
    "provider_reference" TEXT,
    "failure_reason" TEXT,
    "requested_by_user_id" UUID,
    "paid_at" TIMESTAMPTZ(3),
    "is_simulated" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscription_charges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_organization_id_key" ON "subscriptions"("organization_id");

-- CreateIndex
CREATE INDEX "subscriptions_status_current_period_end_idx" ON "subscriptions"("status", "current_period_end");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_charges_idempotency_key_key" ON "subscription_charges"("idempotency_key");

-- CreateIndex
CREATE INDEX "subscription_charges_organization_id_created_at_idx" ON "subscription_charges"("organization_id", "created_at");

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_charges" ADD CONSTRAINT "subscription_charges_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_charges" ADD CONSTRAINT "subscription_charges_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Uma cobrança em curso por organização (evita cobrar duas vezes com pedidos concorrentes).
CREATE UNIQUE INDEX "subscription_charges_one_pending_per_org"
  ON "subscription_charges"("organization_id") WHERE "status" = 'PENDING';

-- Uma referência do provider nunca é usada em duas cobranças.
CREATE UNIQUE INDEX "subscription_charges_provider_reference_key"
  ON "subscription_charges"("provider_reference") WHERE "provider_reference" IS NOT NULL;

ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_price_positive" CHECK ("price_minor" > 0),
  ADD CONSTRAINT "subscriptions_period_order" CHECK ("current_period_end" > "current_period_start"),
  ADD CONSTRAINT "subscriptions_failures_nonnegative" CHECK ("renewal_failures" >= 0),
  ADD CONSTRAINT "subscriptions_ended_at" CHECK (("status" = 'ENDED') = ("ended_at" IS NOT NULL));

ALTER TABLE "subscription_charges"
  ADD CONSTRAINT "subscription_charges_amount_positive" CHECK ("amount_minor" > 0),
  ADD CONSTRAINT "subscription_charges_period_order" CHECK ("period_end" > "period_start"),
  ADD CONSTRAINT "subscription_charges_succeeded" CHECK (
    "status" <> 'SUCCEEDED' OR ("paid_at" IS NOT NULL AND "provider_reference" IS NOT NULL)),
  ADD CONSTRAINT "subscription_charges_failed" CHECK ("status" <> 'FAILED' OR "failure_reason" IS NOT NULL),
  ADD CONSTRAINT "subscription_charges_requester" CHECK ("kind" = 'RENEWAL' OR "requested_by_user_id" IS NOT NULL);

-- Período experimental sempre com data de fim (o registo já a define; corrige linhas antigas sem data).
UPDATE "organizations" SET "trial_ends_at" = "created_at" + INTERVAL '30 days'
 WHERE "status" = 'TRIAL' AND "trial_ends_at" IS NULL;
ALTER TABLE "organizations"
  ADD CONSTRAINT "organizations_trial_has_end" CHECK ("status" <> 'TRIAL' OR "trial_ends_at" IS NOT NULL);
