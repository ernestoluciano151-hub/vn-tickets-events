-- ADR-0020: plano Enterprise atribuído pela plataforma. Migração separada: o valor novo de um
-- enum só pode ser usado depois de confirmado.
ALTER TYPE "SubscriptionPlan" ADD VALUE 'ENTERPRISE';
