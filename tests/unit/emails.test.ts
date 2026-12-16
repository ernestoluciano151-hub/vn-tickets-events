import { describe, expect, it } from "vitest";
import { parsePasswordResetToken, passwordResetToken } from "@/modules/identity/domain/password-reset-token";
import { EMAIL_MAX_ATTEMPTS, EMAIL_RETRY_DELAYS_MS, retryDelayMs } from "@/modules/notifications/application/emails";
import { escapeHtml, orderTicketsEmail, refundRejectedEmail } from "@/modules/notifications/domain/templates";

const SECRET = "s".repeat(40);
const ID = "3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b";

describe("token de recuperação de password", () => {
  it("é verificável e devolve o id", () => {
    const token = passwordResetToken(SECRET, ID);
    expect(token.startsWith(`${ID}.`)).toBe(true);
    expect(parsePasswordResetToken(SECRET, token)).toBe(ID);
  });

  it("recusa assinatura adulterada, outro segredo, outro id e formatos inválidos", () => {
    const token = passwordResetToken(SECRET, ID);
    const other = "0f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b";
    expect(parsePasswordResetToken(SECRET, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeNull();
    expect(parsePasswordResetToken("t".repeat(40), token)).toBeNull();
    expect(parsePasswordResetToken(SECRET, `${other}${token.slice(ID.length)}`)).toBeNull();
    for (const bad of ["", "abc", `${ID}`, `nao-uuid.${token.split(".")[1]}`, "x".repeat(200), null, undefined]) {
      expect(parsePasswordResetToken(SECRET, bad)).toBeNull();
    }
  });

  it("é diferente do link de acesso ao pedido com o mesmo segredo", async () => {
    const { orderAccessToken } = await import("@/modules/ticketing/application/order-access");
    expect(passwordResetToken(SECRET, ID).split(".")[1]).not.toBe(orderAccessToken(SECRET, ID));
  });
});

describe("conteúdo dos emails", () => {
  it("escapa no HTML o texto vindo de utilizadores; o texto simples mantém-se legível", () => {
    const email = orderTicketsEmail({
      buyerName: '<img src=x onerror="alert(1)">',
      eventTitle: "Gala & <b>Prémios</b>",
      when: "1 de janeiro",
      venue: "Luanda",
      orderCode: "VN-AAAA-BBBB",
      total: "10,00 €",
      tickets: 2,
      url: "https://app.exemplo.test/pedido/VN-AAAA-BBBB?k=a\"b",
    });
    expect(email.html).not.toContain("<img");
    expect(email.html).not.toContain("<b>Prémios");
    expect(email.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(email.html).toContain('href="https://app.exemplo.test/pedido/VN-AAAA-BBBB?k=a&quot;b"');
    expect(email.subject).toBe("Os seus bilhetes: Gala & <b>Prémios</b>");
    expect(email.text).toContain("Ver bilhetes e códigos QR: https://app.exemplo.test/pedido/VN-AAAA-BBBB");
    expect(email.text).toContain("Bilhetes: 2");
  });

  it("inclui o motivo da recusa", () => {
    const email = refundRejectedEmail({ buyerName: "Ana", eventTitle: "Gala", orderCode: "VN-1", reason: "Fora do prazo", url: "https://x.test/p" });
    expect(email.text).toContain("Motivo: Fora do prazo");
    expect(escapeHtml(`a&b<'">`)).toBe("a&amp;b&lt;&#39;&quot;&gt;");
  });
});

describe("novas tentativas", () => {
  it("espera cada vez mais e cobre todas as tentativas antes de desistir", () => {
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(2)).toBe(5 * 60_000);
    expect(retryDelayMs(EMAIL_MAX_ATTEMPTS - 1)).toBe(EMAIL_RETRY_DELAYS_MS.at(-1));
    expect(EMAIL_RETRY_DELAYS_MS).toHaveLength(EMAIL_MAX_ATTEMPTS - 1);
    expect([...EMAIL_RETRY_DELAYS_MS]).toEqual([...EMAIL_RETRY_DELAYS_MS].sort((a, b) => a - b));
  });
});
