# ADR-0020 — Plano Enterprise atribuído pela plataforma

**Estado:** aceite · **Data:** 2026-12-19 · Completa o ADR-0017 (subscrições) e o ADR-0011 (área de plataforma).

## Contexto
O ADR-0017 mostra o Enterprise como "sob proposta", mas deixou a atribuição para depois: uma organização com contrato assinado não tinha forma de o ter na aplicação. Ficava presa aos limites do Starter ou do Business Pro e à cobrança na aplicação.

O Enterprise é negociado e assinado fora da aplicação. O prompt mestre proíbe simular conformidade fiscal e cobranças reais sem provider e autorização. Por isso, a aplicação não pode cobrar nem faturar o contrato.

## Decisão

### O que o contrato guarda
- O Enterprise é mais um valor de `SubscriptionPlan` (`ENTERPRISE`), na mesma linha de `subscriptions`. O estado do plano continua calculado por `computeEntitlement`.
- Campos novos, só usados pelo Enterprise:
  - `contract_reference` (obrigatória);
  - `max_active_events` e `max_gate_team` (limites do contrato; nulo = sem limite).
- A validade é `current_period_end`: o administrador escolhe o último dia ("válido até, inclusive"), que termina às 00:00 do dia seguinte, na hora da organização (Luanda ou Lisboa). Máximo de 5 anos.
- O valor acordado e a periodicidade (por mês ou por ano) ficam em `price_minor` e `interval`, na moeda base da organização. **São informativos:** nunca são cobrados na aplicação.
- O Enterprise não aparece em `subscription_charges` e não é simulado (`is_simulated = false`).
- CHECKs na base de dados:
  - referência obrigatória no Enterprise e só no Enterprise;
  - limites próprios só no Enterprise, e sempre maiores do que zero;
  - o Enterprise não tem mudanças marcadas nem cancelamento no fim do período;
  - `scheduled_plan` e `subscription_charges.plan` nunca são `ENTERPRISE`.
- Duas migrações: o valor novo do enum só pode ser usado depois de confirmado.

### Quem faz o quê
- **Só a plataforma** atribui, altera e termina, em `/admin/organizacoes/<id>`, com os controlos do ADR-0011: super-admin, 2FA e reconfirmação há menos de 60 minutos, relidos da base de dados em cada operação, com a organização bloqueada.
- Cada ação pede um motivo e fica auditada com o autor e os valores: `platform.enterprise_assigned`, `platform.enterprise_updated` (antes e depois) e `platform.enterprise_ended`.
- **Atribuir:**
  - recusado se a organização estiver suspensa, se houver um pagamento da subscrição por confirmar, se já houver um contrato em vigor, ou se os limites não couberem na utilização atual (a mesma regra da descida de plano no ADR-0017);
  - uma organização em período experimental passa a ativa;
  - **uma subscrição Starter ou Business Pro em curso é substituída já.** O valor do período por usar não é devolvido automaticamente: acerta-se no contrato. O ecrã avisa e pede confirmação; a auditoria guarda a subscrição substituída.
- **Alterar:** referência, validade, valor e limites, também durante a tolerância depois de expirar (é assim que se renova).
- **Terminar já:** a bilheteira pública fecha de imediato e a organização pode depois subscrever um plano na aplicação.
- **O organizador** vê o contrato em Plano & Subscrição: validade, referência e limites. Não o muda, não o cancela, não o paga e não subscreve outro plano por cima; o servidor recusa com "gerido por contrato".

### Fim do contrato
- Não há renovação automática nem cobrança. O worker nunca pede uma cobrança para um Enterprise.
- Depois da validade, a organização tem os **mesmos 7 dias de tolerância** do ADR-0017 para a plataforma renovar o contrato. Continua a vender, e a página avisa "Contrato por renovar".
- No fim da tolerância, o worker termina a subscrição. Só então o contrato lhe interessa: os contratos ainda na tolerância ficam fora da consulta, para não ocuparem o lote.
- O email "Subscrição terminada" passa a levar o motivo: cancelada, sem pagamento, contrato expirado ou contrato terminado pela plataforma.
  - A chave de deduplicação inclui a hora do fim: a linha da subscrição é reutilizada, e cada fim tem o seu email.
  - Emails antigos sem motivo continuam a ser gerados como antes.
- Ao subscrever de novo na aplicação, a linha perde a referência e os limites do contrato.

### Ecrãs
- **Plataforma:**
  - a coluna "Plano" mostra "Enterprise até <data>" ou "Enterprise · contrato expirado";
  - a ficha da organização mostra o contrato e os limites, com os formulários atribuir, alterar e terminar;
  - o histórico mostra as três ações com o motivo.
- **Organização:**
  - estado "Contrato em vigor" ou "Contrato expirado", com a validade e a referência;
  - o cartão Enterprise fica marcado como plano atual, com os limites do contrato;
  - os outros cartões mostram "Gerido pelo contrato Enterprise";
  - sem cancelar nem "Pagar agora".
- As mensagens dos limites dizem "O contrato Enterprise permite…" e mandam falar com a equipa VN TICKETS.

## Verificação
- **Testes unitários (1 novo):** limites do contrato (nulo = sem limite, ignorados fora do Enterprise), tolerância e fim, nome do plano.
- **Testes de integração (7 novos):**
  - atribuição:
    - o experimental passa a ativa, a validade fica às 00:00 do dia seguinte, sem cobranças;
    - limites de eventos e de equipa com a mensagem própria;
    - auditoria, sinal na outbox;
    - um segundo contrato é recusado;
  - acesso:
    - utilizador comum e super-admin sem reconfirmação recusados;
    - validações de data (passado, mais de 5 anos, 30 de fevereiro), valor, limites, referência e motivo;
    - "hoje" é válido;
  - substituição e recusas:
    - substituição de uma subscrição Starter com mudança marcada;
    - recusa com pagamento por confirmar, organização suspensa ou limites abaixo da utilização;
    - organização inexistente;
  - organizador: não muda, não cancela, não paga e não subscreve; sem próxima renovação;
  - fim do contrato:
    - tolerância sem cobrança;
    - renovação pela plataforma (com antes e depois na auditoria);
    - fim pelo worker com o email "contrato expirado";
    - nova subscrição Starter limpa os dados do contrato;
  - terminar já: vendas fechadas, auditoria e email "contrato terminado", novo contrato e um segundo email no segundo fim;
  - CHECKs da base de dados.
- **No browser (build de produção):**
  - super-admin com 2FA ativada na interface;
  - erro de validação junto ao campo;
  - atribuição a uma organização em experimental (passou a ativa, "Enterprise até 31/12/27", histórico) e alteração do limite de portaria;
  - a página Plano & Subscrição do organizador com o contrato e os botões bloqueados, sem transbordo a 375 px;
  - terminar o contrato com confirmação (vendas fechadas, histórico com as três ações, email "O contrato Enterprise terminou" na caixa simulada);
  - sem erros na consola nem no servidor.
  - Encontrou e corrigiu: as etiquetas do formulário não estavam ligadas aos campos.

## Consequências
+ Uma organização com contrato assinado tem o Enterprise na aplicação, com os limites acordados, sem cobranças inventadas.
+ Todas as mudanças do contrato ficam auditadas com o autor e os valores antes e depois.
+ O fim do contrato segue as mesmas regras do resto das subscrições: tolerância, email e nada afeta os bilhetes já vendidos.
− O valor acordado é só informativo: a cobrança e a fatura do contrato continuam fora da aplicação até haver VN INVOICE e provider.
− Substituir uma subscrição paga não devolve nada automaticamente; o acerto fica no contrato.
− Não há aviso antes de o contrato expirar, nem email quando é atribuído ou alterado. A plataforma vê "Enterprise até <data>" na lista de organizações.
− A retenção da carteira e o mínimo de levantamento continuam iguais para todos os planos.

## Alternativas rejeitadas
- **Tabela própria de contratos.** Duplicaria o estado do plano e a lógica de fim, tolerância e limites, e abriria a porta a uma organização com subscrição e contrato ao mesmo tempo.
- **Cobrar o Enterprise pela porta de cobrança, com o valor acordado.** Seria uma cobrança na aplicação sem provider nem fatura certificada, e o contrato pode ter condições que a aplicação não modela.
- **Renovação automática do contrato.** Um contrato acaba quando acaba; prolongá-lo sem decisão da plataforma daria acesso sem contrato.
- **Recusar a atribuição se houver uma subscrição paga.** Obrigaria o cliente a cancelar e esperar pelo fim do período. A substituição imediata, com aviso e auditoria, é mais simples e o acerto faz-se no contrato.
