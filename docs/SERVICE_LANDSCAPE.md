# Panorama de serviços externos (inicial)

**Estado:** levantamento inicial, sem contactos com fornecedores, sem contas criadas e **sem preços** — tarifas e condições têm de ser obtidas diretamente junto de cada fornecedor e confirmadas por escrito antes de qualquer decisão.

| Necessidade | Mercado | Opções a avaliar | Estado | Notas |
|---|---|---|---|---|
| Pagamentos móveis | Angola | Multicaixa Express (via EMIS / banco ou agregador autorizado) | Por avaliar | Requer contrato; confirmar API, webhooks e ambiente de testes. |
| Pagamento por referência | Angola | Referência Multicaixa (via banco/agregador) | Por avaliar | Confirmar prazos de confirmação e reconciliação. |
| Pagamentos móveis | Portugal | MB WAY (via PSP/agregador) | Por avaliar | |
| Referência | Portugal | Multibanco (via PSP/agregador) | Por avaliar | |
| Cartões | PT / internacional | PSPs com 3-D Secure | Por avaliar | Preferir checkout alojado para reduzir o âmbito PCI DSS. |
| Email transacional | Ambos | Fornecedores SMTP/API com SPF, DKIM e DMARC | Por avaliar | Necessário para bilhetes e recuperação de password. |
| SMS / WhatsApp | Ambos | Agregadores com cobertura AO/PT | Por avaliar | Opcional (OTP, avisos). |
| Faturação certificada | Angola | Software certificado pela AGT ou integração com fornecedor certificado | Por avaliar | **Nenhuma conformidade declarada.** |
| Faturação certificada | Portugal | Software certificado pela AT / SAF-T (PT) | Por avaliar | **Nenhuma conformidade declarada.** |
| Alojamento | — | VPS Contabo que já serve o VN INVOICE | Escolhido em 2026-12-24, por instalar | Servidor partilhado (ADR-0024); passar a um VPS próprio se o teste de carga o pedir. |
| Backups off-site | — | Armazenamento de objetos compatível S3, cifrado | Por avaliar | |
| Monitorização | — | Uptime externo + métricas/logs | Por avaliar | |

Critérios de avaliação em `SERVICE_EVALUATION.md`.
