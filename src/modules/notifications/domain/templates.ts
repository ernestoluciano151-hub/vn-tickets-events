/**
 * Conteúdo dos emails transacionais (ADR-0018). Funções puras: recebem os dados já carregados e
 * devolvem assunto, texto simples e HTML. Todo o texto vindo de utilizadores (nomes de
 * organizações, eventos, compradores, motivos) é escapado no HTML.
 */
export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Um bloco do corpo: parágrafo, botão com link, lista de pares ou nota pequena. */
type Block =
  | { p: string }
  | { button: { label: string; url: string } }
  | { rows: Array<[string, string]> }
  | { note: string };

function compose(subject: string, preheader: string, blocks: Block[]): EmailContent {
  const text: string[] = [];
  const html: string[] = [];
  for (const b of blocks) {
    if ("p" in b) {
      text.push(b.p);
      html.push(`<p style="margin:0 0 16px">${escapeHtml(b.p)}</p>`);
    } else if ("button" in b) {
      text.push(`${b.button.label}: ${b.button.url}`);
      html.push(
        `<p style="margin:24px 0"><a href="${escapeHtml(b.button.url)}" style="background:#1d4ed8;color:#ffffff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600;display:inline-block">${escapeHtml(b.button.label)}</a></p>` +
          `<p style="margin:0 0 16px;font-size:12px;color:#5b6475;word-break:break-all">${escapeHtml(b.button.url)}</p>`,
      );
    } else if ("rows" in b) {
      text.push(b.rows.map(([k, v]) => `${k}: ${v}`).join("\n"));
      html.push(
        `<table role="presentation" style="border-collapse:collapse;margin:0 0 16px;width:100%">${b.rows
          .map(
            ([k, v]) =>
              `<tr><td style="padding:6px 12px 6px 0;color:#5b6475;vertical-align:top;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:6px 0;font-weight:600">${escapeHtml(v)}</td></tr>`,
          )
          .join("")}</table>`,
      );
    } else {
      text.push(b.note);
      html.push(`<p style="margin:16px 0 0;font-size:12px;color:#5b6475">${escapeHtml(b.note)}</p>`);
    }
  }
  const footer = "VN TICKETS & EVENTS · Mensagem automática, não responda a este email.";
  return {
    subject,
    text: `${text.join("\n\n")}\n\n--\n${footer}\n`,
    html:
      `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>` +
      `<body style="margin:0;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#0b1a33;line-height:1.5">` +
      `<span style="display:none;max-height:0;overflow:hidden">${escapeHtml(preheader)}</span>` +
      `<div style="max-width:560px;margin:0 auto;padding:24px 16px">` +
      `<p style="margin:0 0 16px;font-weight:800;letter-spacing:.02em">VN TICKETS</p>` +
      `<div style="background:#ffffff;border-radius:16px;padding:24px">${html.join("")}</div>` +
      `<p style="margin:16px 0 0;font-size:12px;color:#5b6475">${escapeHtml(footer)}</p>` +
      `</div></body></html>`,
  };
}

export const PASSWORD_RESET_TTL_MINUTES = 60;

export function passwordResetEmail(d: { name: string; url: string }): EmailContent {
  return compose("Recuperar a password", "Link para definir uma nova password.", [
    { p: `Olá ${d.name},` },
    { p: "Recebemos um pedido para definir uma nova password da sua conta VN TICKETS." },
    { button: { label: "Definir nova password", url: d.url } },
    { p: `O link funciona uma vez e expira em ${PASSWORD_RESET_TTL_MINUTES} minutos.` },
    { note: "Se não fez este pedido, ignore este email: a sua password não muda." },
  ]);
}

export function teamInvitationEmail(d: {
  name: string;
  organization: string;
  invitedBy: string | null;
  role: string;
  gate: string | null;
  expires: string;
  url: string;
}): EmailContent {
  const intro = d.invitedBy
    ? `${d.invitedBy} enviou-lhe um convite para a equipa de ${d.organization} na VN TICKETS.`
    : `Recebeu um convite para a equipa de ${d.organization} na VN TICKETS.`;
  return compose(`Convite para a equipa de ${d.organization}`, `Convite para a equipa de ${d.organization} na VN TICKETS.`, [
    { p: `Olá ${d.name},` },
    { p: intro },
    { rows: [["Função", d.role], ...(d.gate ? ([["Portaria", d.gate]] as [string, string][]) : []), ["Válido até", d.expires]] },
    { button: { label: "Aceitar convite", url: d.url } },
    { p: "O link funciona uma vez. Ao aceitar, define a sua própria password (ou entra com a conta que já tem)." },
    { note: "Se não esperava este convite, ignore este email: sem aceitar, não é criada nenhuma conta." },
  ]);
}

export function passwordChangedEmail(d: { name: string; when: string; loginUrl: string }): EmailContent {
  return compose("A sua password foi alterada", "A password da sua conta foi alterada.", [
    { p: `Olá ${d.name},` },
    { p: `A password da sua conta VN TICKETS foi alterada a ${d.when}. Todas as sessões abertas foram terminadas.` },
    { button: { label: "Entrar", url: d.loginUrl } },
    { note: "Se não foi você, recupere já a password e contacte o organizador ou o suporte da plataforma." },
  ]);
}

export function orderTicketsEmail(d: {
  buyerName: string;
  eventTitle: string;
  when: string;
  venue: string;
  orderCode: string;
  total: string;
  tickets: number;
  url: string;
}): EmailContent {
  return compose(`Os seus bilhetes: ${d.eventTitle}`, `Pedido ${d.orderCode} confirmado.`, [
    { p: `Olá ${d.buyerName},` },
    { p: "O pagamento foi confirmado e os bilhetes estão emitidos." },
    {
      rows: [
        ["Evento", d.eventTitle],
        ["Data", d.when],
        ["Local", d.venue],
        ["Pedido", d.orderCode],
        ["Bilhetes", String(d.tickets)],
        ["Total pago", d.total],
      ],
    },
    { button: { label: "Ver bilhetes e códigos QR", url: d.url } },
    { p: "Apresente o código QR de cada bilhete na entrada, no telemóvel ou impresso." },
    { note: "Quem tiver este link vê os bilhetes: não o partilhe. O pedido não é uma fatura." },
  ]);
}

export function refundSucceededEmail(d: { buyerName: string; eventTitle: string; orderCode: string; amount: string; url: string }): EmailContent {
  return compose(`Reembolso concluído: ${d.eventTitle}`, `Reembolso de ${d.amount} concluído.`, [
    { p: `Olá ${d.buyerName},` },
    { p: `O reembolso de ${d.amount} do pedido ${d.orderCode} foi concluído. Os bilhetes reembolsados deixaram de ser válidos.` },
    { p: "O prazo até o valor aparecer na sua conta depende do meio de pagamento." },
    { button: { label: "Ver o pedido", url: d.url } },
  ]);
}

export function refundRejectedEmail(d: { buyerName: string; eventTitle: string; orderCode: string; reason: string; url: string }): EmailContent {
  return compose(`Pedido de reembolso recusado: ${d.eventTitle}`, "O organizador recusou o pedido de reembolso.", [
    { p: `Olá ${d.buyerName},` },
    { p: `O organizador recusou o pedido de reembolso do pedido ${d.orderCode}. Os bilhetes continuam válidos.` },
    { rows: [["Motivo", d.reason]] },
    { button: { label: "Ver o pedido", url: d.url } },
  ]);
}

export function trialEndingEmail(d: { name: string; organization: string; endsOn: string; daysLeft: number; url: string }): EmailContent {
  const left = d.daysLeft <= 1 ? "termina amanhã" : `termina dentro de ${d.daysLeft} dias`;
  return compose(`O período experimental ${left}`, `${d.organization}: escolha um plano.`, [
    { p: `Olá ${d.name},` },
    { p: `O período experimental de ${d.organization} ${left} (${d.endsOn}).` },
    { p: "Sem plano, a bilheteira pública fecha e deixa de ser possível publicar eventos. O check-in dos bilhetes vendidos, os reembolsos e os levantamentos continuam." },
    { button: { label: "Escolher plano", url: d.url } },
  ]);
}

export function subscriptionRenewalFailedEmail(d: { name: string; organization: string; reason: string; graceUntil: string; url: string }): EmailContent {
  return compose("Não foi possível renovar a subscrição", `${d.organization}: pagamento da renovação recusado.`, [
    { p: `Olá ${d.name},` },
    { p: `O pagamento da renovação de ${d.organization} foi recusado. O plano mantém-se até ${d.graceUntil}; depois, a bilheteira pública fecha.` },
    { rows: [["Motivo", d.reason]] },
    { button: { label: "Pagar agora", url: d.url } },
  ]);
}

const SUBSCRIPTION_ENDED_TEXT: Record<"cancelled" | "unpaid" | "contract_expired" | "contract_terminated", (org: string) => string> = {
  cancelled: (org) => `A subscrição de ${org} terminou, como pedido.`,
  unpaid: (org) => `A subscrição de ${org} terminou por falta de pagamento.`,
  contract_expired: (org) => `O contrato Enterprise de ${org} chegou ao fim e não foi renovado.`,
  contract_terminated: (org) => `A equipa VN TICKETS terminou o contrato Enterprise de ${org}.`,
};

export function subscriptionEndedEmail(d: {
  name: string;
  organization: string;
  reason: keyof typeof SUBSCRIPTION_ENDED_TEXT;
  url: string;
}): EmailContent {
  const contract = d.reason === "contract_expired" || d.reason === "contract_terminated";
  return compose(contract ? "O contrato Enterprise terminou" : "A subscrição terminou", `${d.organization}: a bilheteira pública fechou.`, [
    { p: `Olá ${d.name},` },
    { p: SUBSCRIPTION_ENDED_TEXT[d.reason](d.organization) },
    { p: "A bilheteira pública está fechada e não é possível publicar eventos. O check-in dos bilhetes vendidos, os reembolsos e os levantamentos continuam." },
    { button: { label: "Escolher plano", url: d.url } },
  ]);
}

export function enterpriseContractEndingEmail(d: {
  name: string;
  organization: string;
  reference: string;
  expired: boolean;
  validUntil: string;
  graceUntil: string;
  url: string;
}): EmailContent {
  const after = "Depois, a bilheteira pública fecha e deixa de ser possível publicar eventos. O check-in dos bilhetes vendidos, os reembolsos e os levantamentos continuam.";
  const blocks: Block[] = d.expired
    ? [
        { p: `Olá ${d.name},` },
        { p: `O contrato Enterprise de ${d.organization} terminou a ${d.validUntil} e ainda não foi renovado.` },
        { p: `A bilheteira continua aberta até ${d.graceUntil}, inclusive. Fale com a equipa VN TICKETS para renovar o contrato. ${after}` },
      ]
    : [
        { p: `Olá ${d.name},` },
        { p: `O contrato Enterprise de ${d.organization} é válido até ${d.validUntil}, inclusive, e não se renova sozinho.` },
        { p: `Para continuar sem interrupção, fale com a equipa VN TICKETS para o renovar. Sem renovação, a bilheteira fica aberta até ${d.graceUntil}. ${after}` },
      ];
  return compose(
    d.expired ? "O contrato Enterprise expirou" : `O contrato Enterprise é válido até ${d.validUntil}`,
    `${d.organization}: fale com a equipa VN TICKETS para renovar o contrato.`,
    [...blocks, ...(d.reference ? [{ rows: [["Contrato", d.reference]] as Array<[string, string]> }] : []), { button: { label: "Ver contrato", url: d.url } }],
  );
}

export function payoutPaidEmail(d: { name: string; organization: string; amount: string; account: string; simulated: boolean; url: string }): EmailContent {
  return compose(`Levantamento pago: ${d.amount}`, `${d.organization}: levantamento transferido.`, [
    { p: `Olá ${d.name},` },
    { p: `O levantamento de ${d.amount} de ${d.organization} foi pago para ${d.account}.` },
    ...(d.simulated ? [{ p: "Modo simulado: nenhum dinheiro foi transferido." }] : []),
    { button: { label: "Ver carteira", url: d.url } },
  ]);
}

export function payoutRejectedEmail(d: { name: string; organization: string; amount: string; reason: string; url: string }): EmailContent {
  return compose(`Levantamento recusado: ${d.amount}`, `${d.organization}: levantamento recusado pela plataforma.`, [
    { p: `Olá ${d.name},` },
    { p: `A plataforma recusou o levantamento de ${d.amount} de ${d.organization}. O valor volta a estar disponível na carteira.` },
    { rows: [["Motivo", d.reason]] },
    { button: { label: "Ver carteira", url: d.url } },
  ]);
}
