import { describe, expect, it } from "vitest";
import { clampScannedAt, decideOffline, type OfflineTicket, parseScanInput } from "@/modules/checkin/domain/offline";

const EVENT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function ticket(s: OfflineTicket["s"]): OfflineTicket {
  return { id: "t", q: "q", c: "c", n: "Ana", b: "Geral", s };
}

function qr(eventId: string): string {
  const body = Buffer.from(JSON.stringify({ t: "x", e: eventId, v: 1 })).toString("base64url");
  return `VN1.${body}.assinatura`;
}

describe("decisão offline", () => {
  it("aceita só bilhetes VALID da lista; restantes estados são recusados", () => {
    expect(decideOffline(ticket("VALID"), null, EVENT)).toBe("ACCEPTED");
    expect(decideOffline(ticket("CHECKED_IN"), null, EVENT)).toBe("DUPLICATE");
    expect(decideOffline(ticket("REFUNDED"), null, EVENT)).toBe("REFUNDED");
    expect(decideOffline(ticket("CANCELLED"), null, EVENT)).toBe("CANCELLED");
  });

  it("fora da lista: inválido, ou 'outro evento' quando o QR indica outro evento", () => {
    expect(decideOffline(undefined, null, EVENT)).toBe("INVALID");
    expect(decideOffline(undefined, EVENT, EVENT)).toBe("INVALID");
    expect(decideOffline(undefined, OTHER, EVENT)).toBe("WRONG_EVENT");
  });
});

describe("leitura", () => {
  it("identifica QR (com evento do payload), código público e entradas desconhecidas", () => {
    expect(parseScanInput(qr(OTHER))).toEqual({ kind: "qr", value: qr(OTHER), eventId: OTHER });
    expect(parseScanInput("  tk-ab12-cd34 ")).toEqual({ kind: "code", value: "TK-AB12-CD34" });
    expect(parseScanInput("qualquer coisa")).toEqual({ kind: "unknown" });
    expect(parseScanInput("VN1.@@@.x")).toEqual({ kind: "qr", value: "VN1.@@@.x", eventId: null });
  });
});

describe("hora do terminal", () => {
  it("é limitada ao intervalo [criação do dispositivo, agora]", () => {
    const min = new Date("2026-11-26T10:00:00Z");
    const now = new Date("2026-11-26T12:00:00Z");
    expect(clampScannedAt(new Date("2026-11-26T11:00:00Z"), min, now).toISOString()).toBe("2026-11-26T11:00:00.000Z");
    expect(clampScannedAt(new Date("2030-01-01T00:00:00Z"), min, now)).toEqual(now);
    expect(clampScannedAt(new Date("2020-01-01T00:00:00Z"), min, now)).toEqual(min);
    expect(clampScannedAt(new Date("inválida"), min, now)).toEqual(now);
  });
});
