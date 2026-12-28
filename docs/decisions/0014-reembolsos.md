# ADR-0014 — Reembolsos

**Estado:** aceite · **Data:** 2026-12-11 · Completa o ADR-0004 (pagamentos), o ADR-0012 (cupões) e o ADR-0009 (check-in offline).

## Contexto
O modelo `Refund` e a permissão `finance.refund` existiam desde o início, mas não havia fluxo. Um organizador não tinha forma de devolver o dinheiro de um bilhete, nem de resolver um pedido em `PAYMENT_REVIEW` (pagamento que chegou depois de a reserva expirar, sem lugares).

O prompt mestre exige: "Reembolsos devem respeitar o montante efetivamente pago, estado do pagamento e política do evento; requerem autorização adequada." Também exige idempotência no reembolso e auditoria das operações financeiras. Reembolsos reais ficam bloqueados até haver um provider contratado e autorização explícita.

## Decisão

### Quem pede e quem decide
- **Comprador:** na página do pedido (o mesmo acesso por token HMAC do ADR-0004), escolhe os bilhetes e escreve o motivo. O pedido fica `REQUESTED` e os bilhetes continuam válidos até à decisão.
  - **Política:** até ao início do evento; a qualquer momento se o evento foi cancelado. Depois disso, só a equipa pode reembolsar.
  - No máximo um pedido por decidir em cada pedido (índice único parcial).
  - Rate limit: 5 por hora por pedido e 20 por hora por IP. *(Desde o ADR-0023, por IP só contam os acessos recusados.)*
- **Equipa** (`finance.refund`: organizador e responsável financeiro):
  - aprova ou recusa os pedidos dos compradores; a recusa exige um motivo, que o comprador vê;
  - cria reembolsos diretamente a partir do pedido (procura por código, email ou nome). Um reembolso criado pela equipa fica aprovado no momento.
- O chefe de portaria e os operadores não reembolsam.
- Não há dupla aprovação (quatro olhos) nesta versão: fica registado na auditoria quem criou, quem decidiu e quando.

### Montantes
- Reembolsa-se **por bilhete**. O valor de cada bilhete é o **valor líquido**: o preço do lote menos a sua parte do desconto do cupão.
  - O desconto está guardado no pedido (ADR-0012). É repartido pelos bilhetes dos lotes abrangidos, em proporção ao preço, com arredondamento para baixo e os cêntimos que sobram atribuídos aos maiores restos.
  - Resultado: a soma dos valores líquidos é **exatamente** o total pago. Dois reembolsos parciais nunca somam mais nem menos do que o pagamento.
- A equipa pode **reter uma parte** (por exemplo, uma taxa de cancelamento), indicando um valor menor. Nunca pode devolver mais do que o valor líquido dos bilhetes escolhidos.
- Pedido em `PAYMENT_REVIEW` sem bilhetes emitidos: o reembolso é do pagamento inteiro.
- **Defesa na base de dados:** um trigger recusa qualquer reembolso que faça a soma dos reembolsos não recusados de um pagamento passar o montante pago. O trigger bloqueia a linha do pagamento, por isso também resiste a inserções concorrentes.

### Bilhetes e lugares
- Ao **aprovar**, na mesma transação:
  - os bilhetes passam de `VALID` a `REFUNDED` com um `UPDATE … WHERE status = 'VALID'`. Se um check-in ganhou a corrida, a contagem falha e tudo é revertido;
  - os lugares voltam ao lote (`quantity_sold` desce) e podem ser vendidos de novo.
- Bilhetes que já deram entrada (`CHECKED_IN`) não podem ser reembolsados.
- A portaria recusa os bilhetes reembolsados com o resultado `REFUNDED`. Os terminais offline recebem o novo estado na sincronização seguinte (o caso "reembolso após a descarga" do ADR-0009 já estava testado).
- A utilização do cupão **não** é devolvida: o cupão foi usado num pedido pago.

### Provider e ledger
- A porta `PaymentGateway` ganha `refund()`, com a chave de idempotência enviada ao provider. Responde com uma de três situações:
  - `SUCCEEDED` (confirmação imediata);
  - `PENDING` (a confirmação chega depois pelos webhooks `refund.succeeded` / `refund.failed`, que passam pelo mesmo pipeline dos pagamentos: assinatura, janela anti-replay, deduplicação por event ID);
  - `FAILED`.
- O pedido ao provider é feito **fora** da transação da base de dados. A chave de idempotência é o id do reembolso:
  - se o processo cair a meio, o reembolso fica `PROCESSING` sem referência e pode ser repetido ao fim de 2 minutos;
  - um reembolso `FAILED` também pode ser repetido;
  - repetir nunca devolve o dinheiro duas vezes no provider.
- O **ledger** só regista o estorno (`REFUND`, valor negativo, referência ao reembolso) quando o provider **confirma**. A unicidade `(type, reference_type, reference_id)` impede lançamentos em duplicado.
- Depois da confirmação, o pagamento e o pedido passam a `PARTIALLY_REFUNDED` ou `REFUNDED`.
- Um reenvio do webhook de pagamento depois de um reembolso é tratado como já processado: não volta a emitir bilhetes nem a lançar a venda.
- Um bilhete anulado num reembolso que falhou **continua anulado**: a decisão de devolver já foi tomada, falta só o dinheiro. O reembolso aparece em "A precisar de atenção" até ser repetido com sucesso.
- Webhook com montante diferente do reembolso: fica auditado e o reembolso fica à espera de revisão. Não é dado como concluído.
- **Modo simulado:** o gateway `mock` confirma no momento e nenhum dinheiro se move. O painel mostra "Modo simulado". Os modos `sandbox` e `live` continuam bloqueados (ADR-0004).

### Ecrãs
- **Reembolsos** (`/app/reembolsos`, menu lateral para quem tem `finance.refund`):
  - totais reembolsados por moeda;
  - fila de pedidos dos compradores;
  - reembolsos falhados ou parados, com "Tentar novamente";
  - histórico paginado;
  - procura de pedidos.
- **Pedido** (`/app/reembolsos/pedido/:id`):
  - resumo do pagamento (total, reembolsado, por devolver);
  - valor líquido de cada bilhete;
  - painel de decisão do pedido do comprador;
  - formulário de novo reembolso, com confirmação;
  - histórico do pedido.
- A lista de participantes passa a ligar cada pedido a esta página, para quem tem `order.read`.
- O dashboard do evento mostra a **receita líquida** (vendas confirmadas menos reembolsos confirmados).
- A página pública do pedido mostra o estado de cada reembolso e o motivo de uma recusa.

### Auditoria e tempo real
- Ações auditadas: `refund.requested`, `refund.created`, `refund.approved`, `refund.rejected`, `refund.succeeded`, `refund.failed`, `refund.retried` e `refund.amount_mismatch`. Sem dados pessoais nem de pagamento.
- Os sinais `refund.*` vão pela outbox (ADR-0008), por isso o dashboard do evento atualiza-se sozinho.

## Verificação
- **Testes unitários:**
  - repartição do desconto (soma igual ao total em 144 combinações de preços e percentagens);
  - estado final do pagamento;
  - política do comprador.
- **Testes de integração (15):**
  - reembolso parcial: lugar devolvido, estorno no ledger, check-in recusado;
  - dois parciais com cupão somam exatamente o total;
  - retenção de parte do valor;
  - bilhete que já entrou;
  - duplo envio do formulário;
  - 10 reembolsos simultâneos do mesmo bilhete: 1 aceite;
  - trigger da base de dados;
  - isolamento entre organizações e permissões;
  - `PAYMENT_REVIEW` sem bilhetes;
  - falha do provider e repetição;
  - exceção de rede;
  - provider assíncrono com webhook de sucesso, duplicado, tardio e com montante errado;
  - pedido do comprador: aprovar, recusar, só um aberto, check-in antes da decisão, depois do início do evento, outra organização.

## Consequências
+ O organizador consegue devolver dinheiro sem tocar na base de dados, e cada cêntimo devolvido fica no ledger.
+ O bilhete deixa de dar entrada no momento da decisão, em todas as portarias.
+ Os pedidos em `PAYMENT_REVIEW` passam a ter saída.
− Sem email, o comprador só sabe da decisão voltando à página do pedido.
− A política do comprador é fixa (até ao início do evento). Uma política configurável por evento (prazo, percentagem retida) fica para depois.
− Não há dupla aprovação nem limites por utilizador; o controlo é a permissão `finance.refund` e a auditoria.
− Sem nota de crédito: a faturação certificada continua bloqueada.

## Alternativas rejeitadas
- **Anular os bilhetes só quando o provider confirma.** Entre a decisão e a confirmação, o bilhete ainda daria entrada. Com providers assíncronos isso pode levar horas.
- **Devolver os bilhetes a VALID se o reembolso falhar.** O lugar pode já ter sido vendido a outra pessoa, e a decisão de devolver o dinheiro mantém-se.
- **Reembolsar por valor livre, sem bilhetes.** Deixaria pedidos com bilhetes válidos e dinheiro devolvido, sem ligação entre os dois.
- **Repartir o desconto pelas linhas no checkout (ADR-0012).** Daria o mesmo resultado, mas obrigaria a migrar pedidos antigos. A repartição é determinística e calculada a partir do que já está guardado.
