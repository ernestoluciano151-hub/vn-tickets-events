-- ADR-0023: origem da reserva (HMAC por evento) para limitar os lugares por pagar por IP e por sessão.
-- Aditiva e compatível com a versão anterior. As colunas ficam a NULL quando o pedido deixa de estar pendente.
ALTER TABLE "orders" ADD COLUMN "origin_ip_hash" TEXT,
ADD COLUMN "origin_session_hash" TEXT;
