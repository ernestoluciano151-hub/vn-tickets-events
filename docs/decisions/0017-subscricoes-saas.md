# ADR-0017 — Subscrições SaaS, período experimental e limites por plano

**Estado:** aceite · **Data:** 2026-12-15 · Completa o ADR-0011 (área de plataforma) e o ADR-0016 (carteira).

## Contexto
Cada organização nasce em período experimental de 30 dias (`TRIAL`, `trial_ends_at`), mas nada acontecia quando o experimental terminava, e não havia planos. O prompt mestre pede "Subscrições SaaS, trial e controlo de permissões por plano". Também proíbe simular conformidade fiscal e cobranças reais sem provider contratado e autorização explícita.

O protótipo de referência (`planos_subscri_o_saas_per_odo_trial`) mostra três planos (Starter, Business Pro, Enterprise), ciclo mensal ou anual, e diz que, sem plano, o checkout fecha e a validação de QR nos portões é bloqueada. Também anuncia comissões por bilhete, SAF-T, "Flash Payout" e parceiros, que não existem no sistema.

## Decisão

### Planos (catálogo no código)
| | Starter | Business Pro | Enterprise |
|---|---|---|---|
| Preço mensal | 49,00 € · 49 000,00 Kz | 129,00 € · 129 000,00 Kz | Sob proposta |
| Anual | 10 mensalidades ("2 meses grátis") | 10 mensalidades | — |
| Eventos publicados em simultâneo | 2 | sem limite | sem limite |
| Equipa de portaria (com convites pendentes) | 3 | sem limite | sem limite |
| Subscrição | na aplicação | na aplicação | por contrato, atribuído pela plataforma (ADR-0020) |

- Os preços em euros vêm do protótipo. **Os preços em kwanzas são uma escolha provisória** (tabela própria, sem conversão cambial) e têm de ser confirmados pelo titular.
- **Só se anunciam capacidades que o sistema controla.** Comissão por bilhete, SAF-T, levantamento imediato, parceiros e suporte dedicado ficam fora dos cartões até existirem.
- O catálogo está no código (`subscriptions/domain/plans.ts`). A subscrição guarda o preço do período em curso; uma mudança de tabela aplica-se na renovação seguinte.
- O período experimental dá o produto completo (limites do Business Pro). O Enterprise aparece como "sob proposta"; a atribuição por contrato pela plataforma está no ADR-0020.

### O que depende do plano
- **Vendas públicas** (checkout) e **publicação de eventos** exigem plano em vigor: experimental por terminar, subscrição ativa ou em tolerância.
- Sem plano (experimental terminado, subscrição terminada) ou com a organização suspensa:
  - o checkout recusa com "As vendas deste evento estão temporariamente fechadas";
  - a página do evento mostra o mesmo aviso e o evento sai da listagem pública;
  - não é possível publicar eventos.
- **Nunca dependem do plano:** check-in dos bilhetes já vendidos, reembolsos e levantamentos. **Isto difere do protótipo**, que bloqueava a validação nos portões. Bloquear a entrada de quem já pagou prejudicaria o comprador e a credibilidade da plataforma; o dinheiro na carteira pertence à organização.
- **Limites:** o servidor verifica-os com a organização bloqueada (sem corridas):
  - eventos publicados que ainda não terminaram, ao publicar;
  - equipa de portaria (chefes e operadores ativos mais convites pendentes), ao convidar, ao mudar alguém para um papel de portaria e ao reativar um membro de portaria.
- Os limites só impedem acrescentar; nada existente é despublicado ou removido. Para não contornar isso, só se pode escolher (ou descer para) o Starter se a organização já cabe nos seus limites.
- A organização suspensa pela plataforma também deixa de vender. Antes, só não conseguia entrar; o checkout dos eventos publicados continuava aberto.

### Estado do plano (calculado, não guardado)
- `computeEntitlement` deriva o estado (`TRIAL`, `TRIAL_ENDED`, `ACTIVE`, `PAST_DUE`, `ENDED`, `SUSPENDED`) da organização, da subscrição e da hora atual.
- Não depende de o worker ter corrido: um período cancelado que acabou conta como terminado no momento certo.
- Subscrever de novo termina primeiro, na mesma transação, uma subscrição vencida que o worker ainda não fechou.
- `organizations.status` mantém o significado: `TRIAL` (nunca subscreveu), `ACTIVE` (já subscreveu), `SUSPENDED` (plataforma).
- Uma CHECK nova exige `trial_ends_at` em `TRIAL`; linhas antigas sem data recebem `created_at + 30 dias`.
- Uma organização `ACTIVE` sem subscrição fica sem plano (vendas fechadas). Nenhum caminho do código criava esse estado antes desta decisão (só edição manual da base de dados); a plataforma vê-a na coluna "Plano".

### Subscrever e mudar de plano (só o organizador)
- Nova permissão `subscription.manage`, só do organizador. O responsável financeiro vê a página (`finance.read`) mas não muda nada.
- **Subscrever durante o experimental não encurta o experimental:** cobra já e o período pago começa no fim do experimental.
- **Subir de plano:** é imediato e cobra a diferença proporcional ao tempo que falta, arredondada para cima à unidade mínima. Se o período ainda não começou, cobra a diferença completa.
- **Descer de plano ou mudar de ciclo:** fica marcado para a renovação, que cobra o preço novo. Escolher de novo o plano atual anula a mudança.
- **Cancelar:** sem fidelização, termina no fim do período e pode ser retomado até lá. Cancelar anula uma mudança marcada.

### Cobrança e renovação
- Nova porta `SubscriptionBillingGateway.charge()`. Cada cobrança (`subscription_charges`) tem uma chave de idempotência e o pedido ao provider é feito **fora da transação**.
- A subscrição só muda quando a cobrança é confirmada; uma recusa não muda o plano e mostra o motivo.
- **Sem resposta do provider:** a cobrança fica "por confirmar" e repete-se com a **mesma** chave, por isso nunca cobra duas vezes. Pode ser repetida pelo organizador depois de 2 minutos, ou automaticamente pelo worker.
- **Só uma cobrança por confirmar por organização** (índice único parcial). Pedidos simultâneos não cobram duas vezes; o duplo clique é absorvido pela chave do formulário.
- **Renovação (worker, a cada 5 minutos):**
  - cobra o período seguinte (com a mudança marcada) a partir do fim do anterior;
  - se a cobrança for recusada, a subscrição fica `PAST_DUE` e o plano mantém-se durante **7 dias de tolerância**;
  - tenta de novo de 24 em 24 horas, com uma chave nova por tentativa; o organizador pode "Pagar agora";
  - acabada a tolerância, a subscrição termina (`ENDED`) e a bilheteira fecha.
- **Modo simulado:** o adaptador `mock` aceita no momento (`mock_sub_<chave>`); as cobranças ficam marcadas `is_simulated`; `sandbox` e `live` recusam com `INTEGRATION_DISABLED`.
- Um provider real (cartão, Multicaixa Express, MB WAY, referência) terá provavelmente redirecionamento e webhook. Será desenhado com a documentação oficial.
- **As cobranças não são faturas.** A página diz isso; a faturação certificada depende da integração com o VN INVOICE.

### Ecrãs
- **Plano & Subscrição** (`/app/plano`, menu lateral para quem tem `finance.read`):
  - estado (dias de experimental com barra de progresso, plano e próxima renovação, renovação por pagar com "Pagar agora", ou vendas fechadas);
  - uso face aos limites;
  - cartões dos planos com ciclo mensal ou anual e a ação certa para o estado (subscrever, mudar já com o valor a pagar, mudar na renovação, plano atual);
  - cancelar ou retomar;
  - histórico de pagamentos.
- **Plataforma:** coluna "Plano" na lista de organizações e plano e renovação na ficha da organização.
- **Portal público:** aviso "Vendas temporariamente fechadas" e exclusão da listagem, sem revelar o motivo.

### Auditoria, eventos e métricas
- Ações auditadas:
  - `subscription.charge_created`, `subscription.activated`, `subscription.upgraded`, `subscription.renewed`;
  - `subscription.charge_failed`, `subscription.change_scheduled`, `subscription.change_unscheduled`;
  - `subscription.cancelled`, `subscription.resumed`, `subscription.ended` (com o motivo: cancelada ou sem pagamento).
- Sinais na outbox: `subscription.activated`, `subscription.upgraded`, `subscription.renewed`, `subscription.changed`, `subscription.renewal_failed` e `subscription.ended`.
- Contadores do worker (ADR-0015): `vn_worker_subscriptions_renewed_total`, `vn_worker_subscription_renewal_failures_total` e `vn_worker_subscriptions_ended_total`.

## Verificação
- **Testes unitários (8):**
  - preços mensais e anuais por moeda;
  - meses de calendário (31 de janeiro mais um mês, anos bissextos);
  - rateio da subida, incluindo período futuro e período terminado;
  - classificação das mudanças;
  - estados do plano (experimental, terminado, ativo, tolerância, cancelado, suspenso).
- **Testes de integração (22):**
  - checkout, publicação e listagem pública fechados depois do experimental; organização suspensa; CHECK do experimental;
  - subscrição durante o experimental (o período começa no fim) e depois dele;
  - idempotência com envios simultâneos; chaves diferentes em simultâneo;
  - Starter recusado acima dos limites; cobrança recusada; provider sem resposta e repetição com a mesma chave;
  - limite de eventos (os terminados não contam) e de equipa de portaria (com convites; reenvio do mesmo convite); experimental sem limites;
  - subida com rateio; descida marcada aplicada na renovação, sem cobrar duas vezes; descida recusada acima dos limites; anular uma mudança;
  - cancelar e retomar, fim do período e nova subscrição; nova subscrição antes de o worker passar;
  - renovação recusada (tolerância, nova tentativa só depois de 24 h, fim sem pagamento); pagar a renovação em atraso;
  - permissões (o responsável financeiro só vê, a portaria não vê) e isolamento da chave entre organizações.
- **No browser (build de produção):**
  - experimental com dias restantes;
  - subscrição do Starter durante o experimental;
  - subida para Business Pro com a diferença cobrada;
  - descida marcada para a renovação;
  - cancelar e, depois do fim do período, "A subscrição terminou" com a página pública a mostrar "Vendas temporariamente fechadas";
  - nova subscrição (encontrou e corrigiu o caso "período terminado, worker ainda por passar");
  - coluna "Plano" na lista de organizações da plataforma e plano e renovação na ficha;
  - sem transbordo a 375 px, sem erros na consola nem no servidor.

## Consequências
+ O período experimental passa a ter efeito, e a organização sabe exatamente o que acontece quando termina.
+ Os limites são aplicados no servidor, sem corridas, e nunca afetam bilhetes já vendidos.
+ Cada cobrança fica registada e auditada, e é repetível sem risco de cobrar duas vezes.
− Os preços em kwanzas e os limites do Starter são escolhas provisórias, a confirmar.
− Sem email, a organização só vê uma renovação recusada ou o fim do experimental na aplicação.
− Sem faturas certificadas nem provider real: em produção, o titular tem de decidir como cobrar até haver VN INVOICE e provider.
− A retenção da carteira e o mínimo de levantamento não variam por plano. (O Enterprise passou a atribuir-se na plataforma: ADR-0020.)

## Alternativas rejeitadas
- **Bloquear o check-in sem plano (como no protótipo).** O comprador já pagou; a entrada não pode depender da faturação da organização.
- **Guardar o estado do plano numa coluna atualizada pelo worker.** Uma falha ou um atraso do worker deixaria uma organização a vender depois do fim, ou fechada antes do tempo.
- **Despublicar eventos ao descer de plano.** Os eventos já vendidos seriam afetados; em vez disso, só se desce quando a organização cabe no plano.
- **Cobrar a subscrição a partir do saldo da carteira.** Misturaria o dinheiro dos compradores (ledger) com a faturação da plataforma.
