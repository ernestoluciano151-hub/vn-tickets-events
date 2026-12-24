# ADR-0012 — Cupões de desconto

**Estado:** aceite · **Data:** 2026-12-04 · Completa o ADR-0004 (checkout). A repartição do desconto por bilhete, para reembolsos, está no ADR-0014.

## Decisão

### Modelo
- **Um cupão pertence a um evento** e o código é único nesse evento (`@@unique([eventId, code])`).
  - Formato: 3 a 30 maiúsculas, dígitos ou hífen, com CHECK na BD. O comprador pode escrever em minúsculas, porque o código é normalizado.
- **Tipos.**
  - **Percentagem** em pontos-base, de 0,01% a 99,99%.
  - **Valor fixo** em unidades mínimas, na moeda do evento (a moeda do evento não muda depois de criado).
  - 100% fica de fora: daria pedidos gratuitos, que ainda não têm fluxo próprio, porque o pagamento exige montante > 0.
- **Lotes abrangidos** (`discount_coupon_batches`, opcional). Sem nenhum lote, o cupão aplica-se a todos.
- **Imutável depois de criado:** tipo, valor e lotes. Pedidos pendentes foram calculados com eles, por isso para mudar a oferta cria-se outro cupão.
- **Ajustável:** limite de utilizações, validade e ativo/inativo. O limite nunca desce abaixo das utilizações já contadas; isto é verificado num `UPDATE` condicional.
- **O cupão nunca é apagado.** O pedido guarda `coupon_id` e um snapshot `coupon_code`.
  - CHECK `orders_coupon_consistent`: há desconto se e só se houver cupão.

### Cálculo
- Regra pura em `ticketing/domain/coupons.ts`. A mesma função serve a pré-visualização no browser e o servidor; o servidor recalcula sempre.
- **Percentagem:** incide sobre o subtotal das linhas abrangidas e arredonda **para baixo**, para nunca conceder mais do que o anunciado.
- **Valor fixo:** aplica-se **uma vez por pedido**, limitado ao subtotal das linhas abrangidas.
- **O total tem de ficar > 0.** Se o desconto cobrir tudo, o checkout recusa com uma mensagem clara.
- O desconto fica ao nível do pedido (`orders.discount_minor`); as linhas mantêm o preço cheio.
  - A repartição por linha, necessária para reembolsos parciais, fica para o ADR dos reembolsos.

### Utilizações (concorrência)
- `times_redeemed` conta as utilizações **em curso e confirmadas**, tal como o stock conta reservas e vendas.
- **No checkout**, na mesma transação da reserva de lugares e depois dela (ordem fixa: lotes e só depois o cupão), corre:
  `UPDATE discount_coupons SET times_redeemed = times_redeemed + 1 WHERE id = … AND active AND (expires_at IS NULL OR expires_at > now) AND times_redeemed < max_redemptions`.
  - Se não atualizar nenhuma linha, a transação inteira é revertida e os lugares não ficam presos.
  - O CHECK `times_redeemed <= max_redemptions` é a segunda barreira.
- **Quando um pedido expira ou é cancelado,** `releaseOrderHolds` liberta, na mesma transação, os lugares e a utilização do cupão.
- **Pagamento depois da expiração** (o stock é recuperado em `confirm-payment`):
  - volta a contar a utilização se ainda houver margem;
  - se não houver, **mantém o preço pago** (o comprador não tem culpa da corrida) e regista `coupon.limit_exceeded_on_late_payment` na auditoria.

### Segurança e abuso
- **Mensagens de erro.** Cupão inexistente, desativado ou de outro evento dão a mesma mensagem ("Código de cupão inválido."), para não revelar que códigos existem. "Expirou" e "atingiu o limite" só aparecem para códigos válidos.
- **Pré-visualização pública** limitada a 20 por IP a cada 10 min, além do limite do checkout (15/min por IP). *(Substituído pelo ADR-0023: contam os códigos errados, por sessão de compra e por IP, somando os dois caminhos.)*
- **Permissões.**
  - Gerir cupões exige `batch.write` (quem define preços: Organizador).
  - Consultar também está aberto a `finance.read` (Responsável Financeiro).
  - Tudo filtrado pela organização da sessão.
- **Auditoria:** `coupon.created`, `coupon.updated` (com o antes e o depois do limite e da validade), `coupon.activated` e `coupon.deactivated`.

### Interface
- **Checkout:** campo "Cupão de desconto" com "Aplicar"; o resumo mostra o subtotal, o desconto e o total. O cupão pode ser removido.
- **Página do pedido:** mostra o subtotal e o desconto com o código.
- **Backoffice:** `/app/eventos/:id/cupoes`.
  - Indicadores: cupões utilizáveis, pedidos pagos com cupão e desconto concedido.
  - Lista com estado (ativo, desativado, expirado, esgotado), utilizações e barra de progresso.
  - Formulário de criação (código, descrição interna, tipo, valor, limite, validade na hora local do evento, lotes).
  - Edição do limite e da validade, e ativar/desativar.

## Evidência
- **Testes.** 9 unitários e 9 de integração cobrem:
  - arredondamento, âmbito por lote, teto do valor fixo, conversão de percentagem sem float e o inverso de datas locais;
  - validação na criação (duplicado, 100%, validade no passado, lote de outro evento) e auditoria;
  - permissões e isolamento entre organizações;
  - o limite que não desce abaixo das utilizações;
  - a compra com desconto, com o pagamento a cobrar o valor com desconto;
  - **10 checkouts em simultâneo com limite 3 → exatamente 3**, sem lugares presos;
  - a libertação ao expirar ou cancelar;
  - o pagamento tardio acima do limite, honrado e auditado;
  - as recusas (inexistente, de outro evento, desativado, expirado, fora dos lotes, desconto total);
  - os CHECKs da BD.
- **Browser, servidor de desenvolvimento.**
  - Código inexistente recusado; `GERAL5000` aplicado só ao lote Geral (240 000 → 235 000 Kz).
  - Pagamento simulado do valor com desconto; página do pedido com subtotal e desconto.
  - Backoffice: indicadores certos, código duplicado recusado, criação com lote e validade, edição do limite e da validade, desativação.
  - O cupão desativado é recusado no checkout.
  - A 375 px não há scroll horizontal.

## Consequências
+ Campanhas com limite garantido mesmo sob picos de compras, sem locks de aplicação.
+ O desconto fica congelado no pedido, por isso relatórios e reembolsos futuros não dependem do estado atual do cupão.
− Um cupão por pedido; não há cumulação de cupões.
− Sem cupões de 100% nem bilhetes gratuitos, até existir um fluxo sem pagamento.
− Os limites são por cupão, não por comprador. Sem contas de comprador, "uma vez por pessoa" não é verificável de forma fiável.
− Reservas pendentes ocupam utilizações até expirarem (15 min por omissão), tal como ocupam lugares.

## Alternativas rejeitadas
- **Contar só pedidos pagos.** Permitiria ultrapassar o limite: N compradores reservam ao mesmo tempo e todos pagam.
- **Lock de aplicação ou Redis para o contador.** O `UPDATE` condicional na mesma transação já é atómico e não introduz outro ponto de falha (ver o ADR-0003).
- **Editar o valor de um cupão em uso.** Criaria pedidos pendentes com um preço diferente do anunciado.
- **Desconto repartido por linha já agora.** Só serve aos reembolsos parciais; fica para quando esse fluxo for desenhado.
