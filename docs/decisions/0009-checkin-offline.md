# ADR-0009 — Check-in offline (terminal PWA com sincronização)

**Estado:** aceite · **Data:** 2026-11-26 · Completado pelo ADR-0013: o terminal pode ser entregue como terminal partilhado e o operador de turno muda com PIN; as leituras passam a ser atribuídas ao operador de turno.

## Contexto
Recintos em Angola e Portugal perdem rede com frequência. Hoje, sem ligação, o terminal recusa validar (ADR-0003: o PostgreSQL decide). Precisamos de continuar a deixar entrar pessoas com bilhete válido, sem abrir uma porta à fraude e sem fingir que a decisão offline é definitiva.

## Decisão

### 1. Dispositivo emparelhado (modelo `Device`)
- O operador, com sessão iniciada e permissão `checkin.perform`, **prepara o dispositivo** para um evento e uma portaria. A portaria atribuída (ADR-0007) é imposta.
- O servidor cria um `Device` ligado a operador, organização, evento e portaria, e devolve **uma vez** uma credencial aleatória de 32 bytes. Só o `sha256` é guardado.
- A credencial só serve para duas coisas: descarregar a lista offline do seu evento e enviar leituras.
- Validade:
  - descarga da lista até ao fim do evento + 12 h;
  - envio de leituras até mais 72 h, para sincronizar depois de um evento sem rede.
- Cada pedido com a credencial volta a verificar:
  - o dispositivo não está revogado e está dentro da validade;
  - a organização não está suspensa;
  - a membership do operador existe, não está suspensa e tem `checkin.perform`;
  - a portaria atribuída coincide com a do dispositivo.
- Suspender ou remover o operador inutiliza os dispositivos dele.
- Revogação: o organizador (ou um chefe de portaria com `gate.manage`) revoga em **Equipa & Permissões → Terminais offline**. O operador pode terminar o modo offline no próprio terminal.

### 2. Lista offline (manifesto)
- Por bilhete do evento: `id`, `sha256(token QR)` (já guardado como `qr_token_hash`), `sha256(código público)`, nome do titular, lote e estado.
- **Sem email, sem token QR, sem dados de pagamento.**
- A validação offline faz `sha256(QR lido)` e procura o hash na lista. Só um token atual (não rodado) coincide, por isso a revogação por `qrVersion` continua a funcionar offline.
- Os hashes não permitem forjar QR: o token tem 256 bits de assinatura.
- Descarga paginada (2 000 por página). Depois disso, atualização **incremental** por `updated_at` com janela de sobreposição de 30 s, para não perder transações que fecham fora de ordem. A atualização corre a cada 30 s enquanto há rede, para conhecer entradas noutras portarias.

### 3. Decisão offline = provisória
- Regras locais: bilhete na lista e `VALID` → **aceite provisoriamente** e marcado localmente como utilizado. `CHECKED_IN` → duplicado. `REFUNDED`/`CANCELLED` → recusado. Fora da lista → inválido, ou "outro evento" se o QR indicar outro evento.
- A UI mostra sempre **"OFFLINE — PROVISÓRIO"**.
- Cada leitura tem um `scanId` (UUID gerado no terminal) e fica numa fila local (IndexedDB) até o servidor a confirmar.

### 4. Sincronização (o servidor continua a decidir)
- `POST /api/checkin/offline/sync`, em lotes de até 200 leituras.
- Para cada leitura aceite localmente, o servidor aplica a mesma transição atómica `VALID → CHECKED_IN` (ADR-0003), com `checked_in_at` = hora da leitura limitada ao intervalo [criação do dispositivo, agora].
- Se o bilhete já tinha entrado (outra portaria offline, ou online), o registo fica `DUPLICATE` com `local_result = ACCEPTED`: um **conflito offline**. A pessoa entrou duas vezes, ou o bilhete foi partilhado. Os conflitos aparecem no dashboard do evento e no terminal.
- **Idempotência:** índice único `(organization_id, client_scan_id)`. Reenviar a mesma leitura devolve o resultado já registado.
- O terminal envia o mesmo `scanId` também no caminho online. Se a resposta online se perder por timeout e o terminal cair para a validação local, a sincronização reconhece a leitura e não gera um falso conflito.
- As recusas locais também são enviadas, para auditoria e deteção de tentativas.
- Leituras offline não entram na latência p50/p95 (`latency_ms` nulo).

### 5. Terminal que abre sem rede
- Service worker escrito à mão (`public/sw.js`, sem dependências), registado **só quando o modo offline está preparado**:
  - navegações para `/app/checkin`: rede primeiro, cópia em cache como recurso;
  - `/_next/static/*`: cache primeiro (ficheiros imutáveis com hash);
  - **nunca guarda respostas de `/api`**.
- Ao terminar o modo offline, o terminal apaga a lista, as caches e o registo do service worker, depois de sincronizar.

## Evidência
- **Testes de integração (14):**
  - emparelhamento;
  - revogação, suspensão e validade;
  - isolamento entre organizações;
  - conteúdo da lista (sem email nem token);
  - atualização incremental;
  - sincronização idempotente (5 envios simultâneos do mesmo `scanId` → 1 registo);
  - dupla entrada entre dois terminais → 1 aceite + 1 conflito;
  - reembolso após a descarga;
  - timeout online seguido de sincronização sem falso conflito;
  - limite da hora do terminal.
- **Chromium headless, build de produção, rede desligada pelo browser:**
  - aceite provisório, duplicado local e código desconhecido recusado;
  - página recarregada **sem rede** abre a partir do service worker e mantém as 3 leituras pendentes;
  - sincronização automática ao voltar a rede;
  - conflito real: o terminal aceita offline, outra portaria valida online, a sincronização marca "Conflito offline" no terminal e no dashboard;
  - "Terminar modo offline" remove service worker, caches e dados locais.
- **Modo dev:** a página recarregada offline não hidrata. O próprio guia do Next indica que o modo dev não é representativo para testes offline.

## Riscos aceites
- **Dupla entrada entre portarias offline:** inevitável sem rede. É reduzida pela atualização incremental a cada 30 s e tornada visível como conflito.
- **Bilhetes vendidos depois da última atualização** não estão na lista. O terminal recusa-os e indica que não constam da lista offline.
- **Terminal perdido ou roubado:** contém nomes de titulares do evento e uma credencial capaz de marcar entradas.
  - Mitigações: validade curta, revogação imediata, suspensão do operador, CSP estrita contra XSS, nenhum email ou token guardado.
  - Um dispositivo revogado **não** consegue sincronizar; as leituras pendentes nele perdem-se. É intencional: revogar significa deixar de confiar.
- **Hora do terminal:** pode estar errada. É limitada no servidor e serve só para o registo, nunca para decisões.
- **Credencial em IndexedDB:** acessível a JavaScript da origem. Depende da CSP com nonce (ADR-0005) e tem âmbito reduzido.

## Alternativas rejeitadas
- **Validar só a assinatura Ed25519 offline:** não deteta bilhetes reembolsados, rodados ou já usados.
- **Reutilizar o cookie de sessão para sincronizar:** a sessão pode expirar durante o turno, e a atribuição das leituras ficaria dependente de quem inicia sessão depois.
- **Biblioteca de service worker (Serwist):** acrescenta dependências e configuração de build. O caso de uso é pequeno e auditável à mão.
