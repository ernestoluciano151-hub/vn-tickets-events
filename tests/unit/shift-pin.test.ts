import { describe, expect, it } from "vitest";
import {
  attributeScan,
  failedPinMessage,
  formatShiftPin,
  normalizeShiftPin,
  SHIFT_PIN_MAX_ATTEMPTS,
  shiftPinState,
} from "@/modules/checkin/domain/shift-pin";

describe("PIN de turno — regras puras", () => {
  it("normaliza o que se escreve e exige exatamente 6 dígitos", () => {
    expect(normalizeShiftPin("849210")).toBe("849210");
    expect(normalizeShiftPin("849-210")).toBe("849210");
    expect(normalizeShiftPin(" 849 210 ")).toBe("849210");
    expect(normalizeShiftPin("012345")).toBe("012345");
    for (const bad of ["", "84921", "8492100", "84921a", "849.210", "８４９２１０"]) expect(normalizeShiftPin(bad)).toBeNull();
  });

  it("formata em dois grupos para ditar", () => {
    expect(formatShiftPin("849210")).toBe("849-210");
    expect(formatShiftPin("000007")).toBe("000-007");
  });

  it("estado: revogado > bloqueado > expirado > ativo", () => {
    const now = new Date("2026-12-08T12:00:00Z");
    const future = new Date("2026-12-09T00:00:00Z");
    const past = new Date("2026-12-08T11:00:00Z");
    expect(shiftPinState({ revokedAt: null, lockedAt: null, expiresAt: future }, now)).toBe("active");
    expect(shiftPinState({ revokedAt: null, lockedAt: null, expiresAt: past }, now)).toBe("expired");
    expect(shiftPinState({ revokedAt: null, lockedAt: past, expiresAt: past }, now)).toBe("locked");
    expect(shiftPinState({ revokedAt: past, lockedAt: past, expiresAt: future }, now)).toBe("revoked");
    // Expira exatamente agora: já não serve.
    expect(shiftPinState({ revokedAt: null, lockedAt: null, expiresAt: now }, now)).toBe("expired");
  });

  it("mensagem de PIN errado indica as tentativas restantes e o bloqueio", () => {
    expect(failedPinMessage(1)).toContain("Restam 4");
    expect(failedPinMessage(SHIFT_PIN_MAX_ATTEMPTS - 1)).toContain("Resta 1 tentativa");
    expect(failedPinMessage(SHIFT_PIN_MAX_ATTEMPTS)).toContain("bloqueado");
  });
});

describe("atribuição de leituras offline ao operador", () => {
  const t = (h: number) => new Date(Date.UTC(2026, 11, 8, h));
  const shifts = [
    { userId: "ana", startedAt: t(10), endedAt: t(12) },
    { userId: "rui", startedAt: t(12), endedAt: t(14) },
    { userId: "eva", startedAt: t(14), endedAt: null },
  ];

  it("aceita o operador indicado pelo terminal se teve turno neste terminal", () => {
    expect(attributeScan(shifts, "rui", t(11), "preparou")).toBe("rui");
  });

  it("operador desconhecido: usa o turno registado no servidor à hora da leitura", () => {
    expect(attributeScan(shifts, "intruso", t(13), "preparou")).toBe("rui");
    expect(attributeScan(shifts, undefined, t(12), "preparou")).toBe("rui");
    expect(attributeScan(shifts, undefined, t(20), "preparou")).toBe("eva");
  });

  it("sem turno que cubra a hora: quem preparou o terminal", () => {
    expect(attributeScan(shifts, undefined, t(9), "preparou")).toBe("preparou");
    expect(attributeScan([], "intruso", t(9), "preparou")).toBe("preparou");
  });
});
