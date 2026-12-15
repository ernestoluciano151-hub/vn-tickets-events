# ADR-0016 — Carteira e pedidos de levantamento

**Estado:** aceite · **Data:** 2026-12-15 · Completa o ADR-0004 (pagamentos), o ADR-0011 (área de plataforma) e o ADR-0014 (reembolsos).

## Contexto
A plataforma recebe o dinheiro dos compradores (ADR-0004) e regista cada venda e cada estorno num ledger só de acrescentar. O organizador não tinha forma de ver quanto tem a receber nem de pedir esse dinheiro. O modelo `PayoutRequest` e a permissão `finance.payout` existiam desde o início, mas sem fluxo.

O prompt mestre exige: "Payouts reais exigem provider bancário, aprovação, reconciliação e trilho de auditoria. Até lá, ficam em modo simulado claramente identificado." Também proíbe efetuar transferências reais sem autorização explícita.

## Decisão

### Saldo (derivado do ledger)
- O saldo é calculado por moeda a partir do ledger; não há um campo "saldo" guardado que possa divergir.
- **Disponível** = ledger − receita retida − reembolsos em curso de eventos já libertados − levantamentos em aberto.
- **Receita retida:** a receita líquida (vendas menos reembolsos confirmados) de cada evento fica retida até **7 dias depois do fim do evento**. Cobre reembolsos tardios e reclamações. Eventos **cancelados** ficam retidos: o dinheiro é dos compradores até serem reembolsados.
- **Reembolsos em curso** (pedidos, aprovados, em processamento ou falhados) de eventos já libertados também são descontados, porque ainda vão sair do ledger.
- O disponível pode ficar **negativo** (um reembolso depois de um levantamento). Nesse caso não há levantamentos até as vendas seguintes compensarem; a carteira mostra o valor em falta.
- Não há comissão da plataforma nesta versão. Quando houver, será uma entrada `PLATFORM_FEE` no ledger e o cálculo não muda.

### Conta de destino
- Uma conta por organização e moeda (`payout_accounts`): titular e IBAN.
- O IBAN é validado (formato, comprimento do país, dígitos de controlo mod-97). Em kwanzas só se aceita IBAN angolano.
- **Só se guarda o IBAN mascarado** (`PT50 •••• 0154`). O IBAN completo nunca vai para a base de dados, os logs ou a auditoria, e não é devolvido ao formulário em caso de erro. Com um provider bancário real, o IBAN completo será entregue ao provider, que devolve uma referência de beneficiário.
- **Só o organizador** muda a conta (nova permissão `finance.payout_account`). O responsável financeiro pede levantamentos mas não escolhe para onde vai o dinheiro.
- **Proteção contra desvio:** depois de uma mudança de conta, os levantamentos ficam bloqueados durante **24 horas**. A mudança fica auditada com o IBAN anterior e o novo (mascarados) e não é permitida com um levantamento em curso.

### Pedido (organização)
- Quem tem `finance.payout` (organizador e responsável financeiro) pede um valor até ao disponível; vazio pede tudo. Mínimo: 5 000,00 Kz ou 10,00 €.
- No máximo **um levantamento em aberto por moeda** (índice único parcial): simplifica a reserva do saldo e a decisão da plataforma.
- O pedido copia o titular e o IBAN mascarado no momento: mudar a conta depois não muda um pedido já feito.
- **Idempotente** pela chave do formulário (verificada outra vez dentro da transação, depois do lock).
- A organização pode **cancelar** um pedido enquanto a plataforma não decidir.
- **Defesa na base de dados:** um trigger recusa qualquer levantamento acima do saldo do ledger menos os outros levantamentos em aberto. Bloqueia a linha da organização, por isso resiste a pedidos concorrentes. A retenção por evento depende do tempo e fica na aplicação.

### Decisão (plataforma)
- Quem aprova é a **plataforma**, não a organização: é a plataforma que tem o dinheiro e faz a transferência. Isto dá separação de funções (quem pede não aprova).
- Área `/admin/levantamentos` (super-admin com 2FA e verificação nos últimos 60 minutos, ADR-0011):
  - fila de pedidos, com o disponível da organização sem o próprio pedido;
  - transferências falhadas ou paradas, com "Tentar novamente";
  - histórico paginado e total transferido por moeda.
- **Aprovar:** com a organização bloqueada, confirma que o saldo continua a cobrir o pedido (pode ter havido reembolsos entretanto) e que a organização não está suspensa. Passa a `PROCESSING` e pede a transferência ao provider **fora** da transação.
- **Recusar** exige um motivo (5–300 caracteres), que a organização vê na carteira. O saldo volta a ficar disponível.
- A área de plataforma continua sem acesso a participantes, pedidos individuais e pagamentos dos compradores; vê só o que é preciso para pagar: organização, titular, IBAN mascarado, valor e saldo.

### Provider e ledger
- Nova porta `PayoutGateway.send()`, com a chave de idempotência igual ao id do levantamento. Responde `SUCCEEDED`, `PENDING` (fica em transferência com a referência do banco) ou `FAILED`.
- Só a transferência **confirmada** entra no ledger: entrada `PAYOUT` negativa com referência ao levantamento. A unicidade do ledger impede lançamentos em duplicado.
- Transferência falhada: o levantamento fica `FAILED`, o valor continua reservado e a plataforma repete (mesma chave: o banco nunca paga duas vezes) ou recusa. Um levantamento em transferência sem referência há mais de 2 minutos também pode ser repetido.
- **Modo simulado:** o adaptador `mock` confirma no momento com a referência `mock_po_<id>` e nenhum dinheiro se move. Os levantamentos ficam marcados `is_simulated` e as páginas mostram "Modo simulado". Os modos `sandbox` e `live` recusam com `INTEGRATION_DISABLED`.
- Sem webhooks de levantamento nesta versão: o provider real definirá como confirma transferências pendentes.

### Estados
`REQUESTED` (por aprovar) → `PROCESSING` (em transferência) → `PAID` (transferido) ou `FAILED` (falhou, repetível). `REQUESTED` → `REJECTED` (plataforma) ou `CANCELLED` (organização). `FAILED` → `REJECTED`. O valor `APPROVED` do enum original deixa de ser usado e fica por compatibilidade. CHECKs na base de dados garantem os campos de cada estado (quem decidiu e quando, motivo da recusa, data e referência do pagamento, quem cancelou).

### Ecrãs
- **Carteira** (`/app/carteira`, menu lateral para quem tem `finance.read`):
  - disponível, retido, em levantamento e já transferido, por moeda;
  - receita líquida por evento, com a data em que fica disponível;
  - pedido de levantamento (com confirmação) ou o estado do pedido em curso, com "Cancelar pedido";
  - conta de destino, com quem a alterou e quando;
  - histórico de levantamentos com o motivo das recusas.
- **Plataforma:** página `/admin/levantamentos` e um indicador "Levantamentos por decidir" na visão geral.

### Auditoria e tempo real
- Ações auditadas: `payout.account_created`, `payout.account_changed`, `payout.requested`, `payout.cancelled`, `platform.payout_approved`, `platform.payout_rejected`, `platform.payout_retried`, `payout.failed` e `payout.paid`. Só com o IBAN mascarado.
- Sinais na outbox: `payout.account_changed`, `payout.requested`, `payout.rejected` e `payout.paid` (para notificações quando houver email).

## Verificação
- **Testes unitários (7):** IBAN (PT, AO, SEPA, controlo errado, comprimento, país errado para kwanzas), máscara, data de libertação, evento cancelado e fórmula do disponível.
- **Testes de integração (17):**
  - retenção até 7 dias depois do fim e libertação;
  - reembolsos descontam ao evento; evento cancelado fica retido;
  - permissões (chefe de portaria sem acesso; responsável financeiro pede mas não muda a conta);
  - IBAN só mascarado na conta e na auditoria; IBAN inválido;
  - bloqueio de 24 h; mudança de conta com levantamento em curso;
  - mínimo, máximo, valor vazio, um em aberto por moeda;
  - idempotência com envios concorrentes; dois pedidos concorrentes com chaves diferentes;
  - cancelamento e isolamento entre organizações;
  - trigger da base de dados;
  - aprovação, ledger e saldo final; acesso só com super-admin e verificação recente;
  - reembolso entre o pedido e a aprovação; recusa;
  - transferência falhada e repetição com a mesma chave; transferência pendente.
- **No browser (build de produção):** venda num evento de teste, retenção, libertação, conta com IBAN errado e certo, bloqueio de 24 h, pedido acima do saldo e pedido válido, aprovação pela plataforma com 2FA, recusa com motivo visível à organização, páginas sem transbordo a 375 px.

## Consequências
+ O organizador vê, evento a evento, quanto tem e quando fica disponível, e pede o dinheiro sem intervenção manual na base de dados.
+ Cada transferência fica no ledger, com quem pediu, quem aprovou e a referência do banco.
+ A retenção e o bloqueio após mudança de conta reduzem o risco de pagar dinheiro que vai ser reembolsado e de desvio para uma conta alheia.
− Sem email, a organização só sabe da decisão voltando à carteira.
− A retenção de 7 dias e o mínimo são fixos. Torná-los configuráveis por organização ou por plano fica para as subscrições.
− Sem reconciliação automática com extratos bancários: chega com o provider real.
− O IBAN completo não fica em lado nenhum até haver provider; em modo simulado não é preciso.

## Alternativas rejeitadas
- **Guardar o saldo numa coluna.** Teria de ser mantido em cada venda, reembolso e levantamento, e qualquer falha faria o saldo divergir do ledger.
- **Aprovação pela própria organização.** A organização não tem o dinheiro; e quem pede não deve aprovar.
- **Guardar o IBAN completo cifrado.** Não é necessário em modo simulado e aumentaria o impacto de uma fuga. O provider bancário é o sítio certo para ele.
- **Libertar a receita no fim do evento, sem retenção.** Um reembolso tardio deixaria o saldo negativo com o dinheiro já transferido.
