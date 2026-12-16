-- CreateEnum
CREATE TYPE "EmailTemplate" AS ENUM ('PASSWORD_RESET', 'PASSWORD_CHANGED', 'ORDER_TICKETS', 'REFUND_SUCCEEDED', 'REFUND_REJECTED', 'TRIAL_ENDING', 'SUBSCRIPTION_RENEWAL_FAILED', 'SUBSCRIPTION_ENDED', 'PAYOUT_PAID', 'PAYOUT_REJECTED');

-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "email_messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "template" "EmailTemplate" NOT NULL,
    "to_email" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "status" "EmailStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "provider_message_id" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "is_simulated" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_resets" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_dedupe_key_key" ON "email_messages"("dedupe_key");

-- CreateIndex
CREATE INDEX "email_messages_status_next_attempt_at_idx" ON "email_messages"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "email_messages_created_at_idx" ON "email_messages"("created_at");

-- CreateIndex
CREATE INDEX "password_resets_user_id_created_at_idx" ON "password_resets"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Invariantes (ADR-0018)
ALTER TABLE "email_messages"
  ADD CONSTRAINT "email_messages_attempts_check" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "email_messages_to_email_lower" CHECK ("to_email" = lower("to_email") AND position('@' in "to_email") > 1),
  ADD CONSTRAINT "email_messages_sent_has_proof" CHECK ("status" <> 'SENT' OR ("sent_at" IS NOT NULL AND "provider_message_id" IS NOT NULL)),
  ADD CONSTRAINT "email_messages_failed_has_reason" CHECK ("status" <> 'FAILED' OR "last_error" IS NOT NULL);

ALTER TABLE "password_resets"
  ADD CONSTRAINT "password_resets_expiry_after_creation" CHECK ("expires_at" > "created_at" - interval '1 second');

CREATE UNIQUE INDEX "email_messages_provider_message_id_key" ON "email_messages"("provider_message_id") WHERE "provider_message_id" IS NOT NULL;
