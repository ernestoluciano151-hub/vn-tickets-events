# ADR-0021 — Avisos antes do fim do contrato Enterprise

**Estado:** aceite · **Data:** 2026-12-23 · Completa o ADR-0020 (Enterprise na plataforma) e o ADR-0018 (emails transacionais).

## Contexto
O contrato Enterprise não se renova sozinho (ADR-0020). Até aqui, ninguém era avisado antes de ele acabar. A organização só sabia quando entrava na tolerância de 7 dias, e só se abrisse a página Plano & Subscrição. A plataforma via "Enterprise até <data>" na lista de organizações, mas não tinha uma lista do que estava para renovar.

Sem aviso, um contrato que as duas partes querem manter pode fechar a bilheteira por esquecimento.

## Decisão

### Emails à organização
- Modelo novo `ENTERPRISE_CONTRACT_ENDING`, numa migração própria (só acrescenta o valor ao enum).
- **Quando:** 30, 7 e 1 dia antes do fim e, depois do fim, uma vez durante a tolerância. Fica a janela mais curta em que o contrato está, como no aviso do fim do experimental: um contrato atribuído a 5 dias do fim recebe logo o aviso dos 7 dias, e não o dos 30.
- **Quem:** organizadores e responsáveis financeiros ativos, os mesmos que recebem "Subscrição terminada". Uma organização suspensa não recebe avisos.
- **Quem põe na fila:** o worker, no mesmo ciclo das subscrições e dos avisos do experimental (`queueEnterpriseContractNotices`).
- **Uma vez por janela:** a chave é `enterprise-ending:<subscrição>:<validade>:<janela>`. Renovar o contrato muda a validade e volta a armar os avisos para a nova data.
- **Um aviso desatualizado não sai:** os parâmetros guardam a validade. Se, quando o email vai sair, o contrato foi renovado, alterado para outra data, terminado ou trocado por outro plano, o email é saltado com o motivo.
- **Conteúdo:**
  - antes do fim: "O contrato Enterprise é válido até <dia>", inclusive, e não se renova sozinho;
  - na tolerância: "O contrato Enterprise expirou", com o último dia de vendas;
  - os dois dizem o que fecha e o que continua, levam a referência do contrato e o link para Plano & Subscrição;
  - não inventam contactos: mandam falar com a equipa VN TICKETS.

### Ecrãs
- **Plataforma:** na visão geral, o cartão "Contratos a terminar" lista os contratos que acabam nos próximos 30 dias ou estão na tolerância, os mais urgentes primeiro. Cada linha mostra a validade e os dias que faltam, ou "Expirado · vendas até <dia>", com o link para a ficha da organização, onde se renova. O cartão só aparece quando há contratos na lista.
- **Organização:** em Plano & Subscrição, nos últimos 30 dias, um aviso "Contrato válido até <dia>, inclusive" diz que não se renova sozinho e até quando a bilheteira fica aberta sem renovação. O aviso da tolerância passa a mostrar o último dia de vendas, inclusive, como os emails.
- As datas mostram sempre o último dia do prazo, na hora da organização: o fim é guardado como 00:00 do dia seguinte.

## Verificação
- **Testes unitários (2 novos):**
  - a janela de cada momento: nada a mais de 30 dias; 30, 7 e 1 dia; expirado até ao fim da tolerância; nada depois;
  - o email escapa a referência e o nome da organização no HTML e não mostra a linha do contrato quando a referência falta.
- **Testes de integração (3 novos):**
  - avisos:
    - a 30, 7 e 1 dia e na tolerância;
    - uma vez por janela;
    - nada longe do fim, entre janelas ou depois da tolerância;
    - só organizadores e financeiros (a portaria fica de fora);
    - conteúdo de cada um;
  - renovação e paragem:
    - renovar para outra data salta o aviso pendente e arma um novo;
    - terminar o contrato salta o pendente e pára os avisos;
    - uma organização suspensa não é avisada;
  - lista da plataforma: só o que termina em 30 dias ou está na tolerância, por urgência, com a data do fim das vendas.
- **No browser (build de produção), com uma organização de teste em Luanda:**
  - a 21 dias do fim:
    - o aviso aparece em Plano & Subscrição, sem transbordo a 375 px;
    - a visão geral da plataforma mostra o contrato com os dias que faltam;
    - o email está na caixa simulada com o texto certo;
  - já na tolerância:
    - a lista mostra "Expirado · vendas até 27/12/2026";
    - o email "expirou" está na caixa simulada;
    - o aviso anterior aparece como saltado, porque a validade mudou;
  - sem erros na consola nem no servidor.

## Consequências
+ A organização e a plataforma sabem com um mês de antecedência que o contrato tem de ser renovado.
+ Avisos desatualizados não chegam a sair, e renovar volta a armar os avisos sem configuração.
− Os avisos dependem do worker: sem worker, não saem (como os restantes emails).
− As janelas (30, 7 e 1 dia) são fixas no código e iguais para todos os contratos.
− Continua a não haver email quando o contrato é atribuído ou alterado.

## Alternativas rejeitadas
- **Avisar só no ecrã.** O organizador pode não abrir Plano & Subscrição no último mês. O email chega a quem trata do contrato.
- **Pôr os avisos na fila quando o contrato é atribuído ou alterado.** Seria preciso apagar os avisos antigos a cada renovação. Com a validade na chave e a verificação ao enviar, o worker trata tudo sem estado extra.
- **Avisar também a plataforma por email.** Não há uma caixa de correio da equipa configurada. A lista na visão geral cobre isto sem inventar destinatários.
