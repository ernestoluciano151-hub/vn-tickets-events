-- Check-in offline (ADR-0009). A tabela `devices` ainda não era usada (vazia em todos os
-- ambientes), por isso as novas colunas obrigatórias não precisam de valor por omissão.
-- AlterTable
ALTER TABLE "checkin_logs" ADD COLUMN     "client_scan_id" UUID,
ADD COLUMN     "local_result" "CheckinResult",
ADD COLUMN     "scanned_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "devices" ADD COLUMN     "event_id" UUID NOT NULL,
ADD COLUMN     "expires_at" TIMESTAMPTZ(3) NOT NULL,
ADD COLUMN     "last_sync_at" TIMESTAMPTZ(3),
ADD COLUMN     "user_id" UUID NOT NULL;

-- CreateIndex
CREATE INDEX "devices_event_id_idx" ON "devices"("event_id");

-- CreateIndex
CREATE INDEX "devices_user_id_idx" ON "devices"("user_id");

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkin_logs" ADD CONSTRAINT "checkin_logs_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Idempotência das leituras: o mesmo scanId (gerado no terminal) só é registado uma vez por organização.
CREATE UNIQUE INDEX "checkin_logs_org_client_scan_key"
  ON "checkin_logs"("organization_id", "client_scan_id") WHERE "client_scan_id" IS NOT NULL;

-- Conflitos offline (aceite no terminal, recusado pelo servidor): consulta do dashboard.
CREATE INDEX "checkin_logs_offline_conflicts_idx"
  ON "checkin_logs"("event_id") WHERE "local_result" = 'ACCEPTED' AND "result" <> 'ACCEPTED';

-- Registos offline têm sempre hora da leitura e scanId.
ALTER TABLE "checkin_logs" ADD CONSTRAINT "checkin_logs_offline_fields_check"
  CHECK ("source" <> 'OFFLINE_PROVISIONAL' OR ("scanned_at" IS NOT NULL AND "client_scan_id" IS NOT NULL AND "local_result" IS NOT NULL));

ALTER TABLE "devices" ADD CONSTRAINT "devices_name_check" CHECK (char_length("name") BETWEEN 2 AND 60);
