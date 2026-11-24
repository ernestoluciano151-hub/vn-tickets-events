-- O acesso do comprador ao pedido passa a usar um token HMAC derivado (sem armazenamento).
-- Ver docs/decisions/0004-checkout-pagamentos-e-acesso-a-pedidos.md
ALTER TABLE "orders" DROP COLUMN IF EXISTS "access_token_hash";
