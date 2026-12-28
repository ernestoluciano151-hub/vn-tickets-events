import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashOrigin, maxPendingPerIp } from "@/modules/ticketing/application/hold-quota";
import { buyerSessionCookieName, issueBuyerSession, readBuyerSession } from "@/modules/ticketing/domain/buyer-session";
import { proxy } from "@/proxy";
import { networkOf } from "@/shared/domain/ip";

const SECRET = "segredo-de-teste-0123456789abcdef0123456789";

describe("networkOf", () => {
  it("IPv4 e o marcador local ficam como estão", () => {
    expect(networkOf("203.0.113.7")).toBe("203.0.113.7");
    expect(networkOf("local")).toBe("local");
    expect(networkOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("IPv6 conta por /64, qualquer que seja a escrita", () => {
    const expected = "2001:db8:0:1::/64";
    for (const ip of ["2001:db8:0:1::5", "2001:0DB8:0000:0001:a:b:c:d", "2001:db8:0:1:ffff::"]) expect(networkOf(ip)).toBe(expected);
    expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(networkOf("2001:db8:0:2::5")).not.toBe(expected);
    expect(networkOf("::1")).toBe("0:0:0:0::/64");
  });
});

describe("sessão de compra", () => {
  it("aceita a que emitiu; recusa forjadas, alteradas e com mais de 24 h", () => {
    const now = new Date("2026-12-24T10:00:00Z");
    const token = issueBuyerSession(SECRET, now);
    const id = readBuyerSession(SECRET, token, now);
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(readBuyerSession(`${SECRET}x`, token, now)).toBeNull();
    expect(readBuyerSession(SECRET, `A${token.slice(1)}`, now)).toBe(token.startsWith("A") ? id : null);
    expect(readBuyerSession(SECRET, token, new Date(now.getTime() + 24 * 3600_000))).toBeNull();
    for (const bad of [undefined, null, "", "x", token.slice(0, -1)]) expect(readBuyerSession(SECRET, bad, now)).toBeNull();
  });

  describe("emissão no proxy", () => {
    afterEach(() => vi.unstubAllEnvs());
    const open = (path: string, cookie?: string) =>
      proxy(new NextRequest(`https://bilhetes.exemplo.test${path}`, { headers: cookie ? { cookie } : {} })).cookies.get(buyerSessionCookieName());

    it("só nas páginas de evento, e só quando falta uma válida", () => {
      vi.stubEnv("ORDER_ACCESS_SECRET", SECRET);
      const issued = open("/e/evento");
      expect(issued).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
      expect(readBuyerSession(SECRET, issued?.value)).not.toBeNull();
      expect(open("/e/evento", `${buyerSessionCookieName()}=${issued?.value}`)).toBeUndefined();
      expect(open("/e/evento", `${buyerSessionCookieName()}=forjada`)).toBeDefined();
      expect(open("/entrar")).toBeUndefined();
    });

    it("sem segredo configurado a página continua a abrir", () => {
      vi.stubEnv("ORDER_ACCESS_SECRET", "");
      expect(open("/e/evento")).toBeUndefined();
    });
  });
});

describe("reservas por pagar", () => {
  it("quota por IP: um quarto do lote, 40 nos médios, nunca mais de metade", () => {
    expect([1, 10, 79, 80, 160, 161, 1000, 20_000].map(maxPendingPerIp)).toEqual([1, 5, 40, 40, 40, 41, 250, 5000]);
  });

  it("a origem guardada não se cruza entre eventos nem mostra o IP", () => {
    const origin = { ip: "203.0.113.7", sessionId: "abc" };
    const a = hashOrigin(SECRET, "evento-a", origin);
    expect(a).toEqual(hashOrigin(SECRET, "evento-a", origin));
    expect(a.originIpHash).not.toBe(hashOrigin(SECRET, "evento-b", origin).originIpHash);
    expect(JSON.stringify(a)).not.toContain("203.0.113");
    expect(hashOrigin(SECRET, "evento-a", { ...origin, sessionId: null }).originSessionHash).toBeNull();
    expect(hashOrigin(SECRET, "evento-a", null)).toEqual({ originIpHash: null, originSessionHash: null });
  });
});
