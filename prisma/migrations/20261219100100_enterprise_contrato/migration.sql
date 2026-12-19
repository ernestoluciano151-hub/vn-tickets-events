-- ADR-0020: contrato Enterprise na subscrição (limites próprios e referência do contrato).
ALTER TABLE "subscriptions"
  ADD COLUMN "max_active_events" INTEGER,
  ADD COLUMN "max_gate_team" INTEGER,
  ADD COLUMN "contract_reference" TEXT;

ALTER TABLE "subscriptions"
  -- Referência obrigatória no Enterprise e só no Enterprise.
  ADD CONSTRAINT "subscriptions_enterprise_contract" CHECK (("plan" = 'ENTERPRISE') = ("contract_reference" IS NOT NULL)),
  -- Limites próprios só no Enterprise (os outros planos usam o catálogo do código).
  ADD CONSTRAINT "subscriptions_custom_limits_enterprise" CHECK ("plan" = 'ENTERPRISE' OR ("max_active_events" IS NULL AND "max_gate_team" IS NULL)),
  ADD CONSTRAINT "subscriptions_custom_limits_positive" CHECK (
    ("max_active_events" IS NULL OR "max_active_events" >= 1) AND ("max_gate_team" IS NULL OR "max_gate_team" >= 1)
  ),
  -- O contrato não tem mudanças marcadas nem cancelamento no fim do período (gere-se na plataforma).
  ADD CONSTRAINT "subscriptions_enterprise_no_schedule" CHECK (
    "plan" <> 'ENTERPRISE' OR ("scheduled_plan" IS NULL AND "scheduled_interval" IS NULL AND NOT "cancel_at_period_end")
  ),
  ADD CONSTRAINT "subscriptions_scheduled_not_enterprise" CHECK ("scheduled_plan" IS NULL OR "scheduled_plan" <> 'ENTERPRISE');

-- O Enterprise nunca é cobrado na aplicação.
ALTER TABLE "subscription_charges"
  ADD CONSTRAINT "subscription_charges_not_enterprise" CHECK ("plan" <> 'ENTERPRISE');
