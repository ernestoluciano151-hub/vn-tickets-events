-- AlterTable
ALTER TABLE "devices" ADD COLUMN     "active_user_id" UUID,
ADD COLUMN     "shift_started_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "shift_pins" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "pin_hash" TEXT NOT NULL,
    "issued_by_user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shift_pins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_shifts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),

    CONSTRAINT "device_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shift_pins_organization_id_event_id_idx" ON "shift_pins"("organization_id", "event_id");

-- CreateIndex
CREATE INDEX "shift_pins_user_id_idx" ON "shift_pins"("user_id");

-- CreateIndex
CREATE INDEX "device_shifts_device_id_started_at_idx" ON "device_shifts"("device_id", "started_at");

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_active_user_id_fkey" FOREIGN KEY ("active_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shift_pins" ADD CONSTRAINT "shift_pins_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shift_pins" ADD CONSTRAINT "shift_pins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shift_pins" ADD CONSTRAINT "shift_pins_issued_by_user_id_fkey" FOREIGN KEY ("issued_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_shifts" ADD CONSTRAINT "device_shifts_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_shifts" ADD CONSTRAINT "device_shifts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Limites e coerência do PIN de turno.
ALTER TABLE "shift_pins" ADD CONSTRAINT "shift_pins_attempts_check" CHECK ("failed_attempts" BETWEEN 0 AND 5);
ALTER TABLE "shift_pins" ADD CONSTRAINT "shift_pins_locked_check" CHECK ("locked_at" IS NULL OR "failed_attempts" = 5);
-- No máximo um PIN não revogado por operador e evento (gerar outro revoga o anterior).
CREATE UNIQUE INDEX "shift_pins_one_active_per_user_event" ON "shift_pins" ("event_id", "user_id") WHERE "revoked_at" IS NULL;

ALTER TABLE "device_shifts" ADD CONSTRAINT "device_shifts_method_check" CHECK ("method" IN ('PAIRING', 'PIN'));
ALTER TABLE "device_shifts" ADD CONSTRAINT "device_shifts_window_check" CHECK ("ended_at" IS NULL OR "ended_at" >= "started_at");
-- No máximo um turno aberto por terminal.
CREATE UNIQUE INDEX "device_shifts_one_open_per_device" ON "device_shifts" ("device_id") WHERE "ended_at" IS NULL;

-- Terminais existentes: quem os preparou passa a ser o operador de turno (comportamento anterior).
UPDATE "devices" SET "active_user_id" = "user_id", "shift_started_at" = "created_at" WHERE "revoked_at" IS NULL;
INSERT INTO "device_shifts" ("id", "organization_id", "device_id", "user_id", "method", "started_at", "ended_at")
SELECT gen_random_uuid(), "organization_id", "id", "user_id", 'PAIRING', "created_at", "revoked_at" FROM "devices";
