-- AlterTable
ALTER TABLE "discount_coupons" ADD COLUMN     "description" TEXT,
ADD COLUMN     "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "coupon_code" TEXT,
ADD COLUMN     "coupon_id" UUID;

-- CreateTable
CREATE TABLE "discount_coupon_batches" (
    "coupon_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,

    CONSTRAINT "discount_coupon_batches_pkey" PRIMARY KEY ("coupon_id","batch_id")
);

-- CreateIndex
CREATE INDEX "discount_coupon_batches_batch_id_idx" ON "discount_coupon_batches"("batch_id");

-- CreateIndex
CREATE INDEX "orders_coupon_id_status_idx" ON "orders"("coupon_id", "status");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "discount_coupons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discount_coupon_batches" ADD CONSTRAINT "discount_coupon_batches_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "discount_coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discount_coupon_batches" ADD CONSTRAINT "discount_coupon_batches_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "ticket_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cupões: formato do código e valor dentro dos limites do tipo.
-- Percentagem em pontos-base: 0,01% a 99,99% (100% daria pedidos gratuitos, ainda não suportados).
ALTER TABLE "discount_coupons" ADD CONSTRAINT "discount_coupons_code_format" CHECK ("code" ~ '^[A-Z0-9-]{3,30}$');
ALTER TABLE "discount_coupons" ADD CONSTRAINT "discount_coupons_value_valid" CHECK (
  ("type" = 'PERCENTAGE' AND "value" BETWEEN 1 AND 9999)
  OR ("type" = 'FIXED_AMOUNT' AND "value" > 0)
);

-- Pedidos: desconto só com cupão; código guardado sempre que há cupão.
ALTER TABLE "orders" ADD CONSTRAINT "orders_coupon_consistent" CHECK (
  ("coupon_id" IS NULL AND "coupon_code" IS NULL AND "discount_minor" = 0)
  OR ("coupon_id" IS NOT NULL AND "coupon_code" IS NOT NULL AND "discount_minor" > 0)
);
