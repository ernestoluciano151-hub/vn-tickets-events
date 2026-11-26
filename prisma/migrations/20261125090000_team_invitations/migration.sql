-- AlterTable
ALTER TABLE "memberships" ADD COLUMN     "assigned_gate_id" UUID,
ADD COLUMN     "suspended_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "invitations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "MembershipRole" NOT NULL,
    "assigned_gate_id" UUID,
    "token_hash" TEXT NOT NULL,
    "invited_by_user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "invitations_token_hash_key" ON "invitations"("token_hash");

-- CreateIndex
CREATE INDEX "invitations_organization_id_created_at_idx" ON "invitations"("organization_id", "created_at");

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_assigned_gate_id_fkey" FOREIGN KEY ("assigned_gate_id") REFERENCES "gates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_assigned_gate_id_fkey" FOREIGN KEY ("assigned_gate_id") REFERENCES "gates"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------- Regras adicionais (manuais)

-- No máximo um convite pendente (não aceite, não revogado) por organização + email.
CREATE UNIQUE INDEX "invitations_pending_org_email_key"
  ON "invitations" ("organization_id", "email")
  WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;

-- Email sempre normalizado em minúsculas; um convite não pode estar aceite e revogado.
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_email_lowercase_chk" CHECK ("email" = lower("email"));
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_single_outcome_chk"
  CHECK (NOT ("accepted_at" IS NOT NULL AND "revoked_at" IS NOT NULL));

CREATE INDEX "memberships_assigned_gate_id_idx" ON "memberships" ("assigned_gate_id");
