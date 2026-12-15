import { describe, expect, it } from "vitest";
import { computeWallet, eventReleaseAt, isEventReleased, maskIban, parseIban, PAYOUT_HOLD_DAYS } from "@/modules/payments/domain/payouts";

const DAY = 86_400_000;

describe("IBAN", () => {
  it("aceita IBAN português e angolano válidos e devolve só a versão mascarada", () => {
    expect(parseIban("PT50 0002 0123 1234 5678 9015 4", "EUR")).toEqual({ ok: true, country: "PT", masked: "PT50 •••• 0154" });
    expect(parseIban("ao06004400006729503010102", "AOA")).toEqual({ ok: true, country: "AO", masked: "AO06 •••• 0102" });
  });

  it("recusa dígitos de controlo errados, comprimento errado e país errado para kwanzas", () => {
    expect(parseIban("PT50000201231234567890155", "EUR").ok).toBe(false);
    expect(parseIban("PT5000020123123456789015", "EUR")).toMatchObject({ ok: false, error: expect.stringContaining("25 caracteres") });
    expect(parseIban("PT50000201231234567890154", "AOA")).toMatchObject({ ok: false, error: expect.stringContaining("angolano") });
    expect(parseIban("não é um iban", "EUR").ok).toBe(false);
  });

  it("aceita IBAN de outro país SEPA em euros", () => {
    expect(parseIban("DE89 3704 0044 0532 0130 00", "EUR")).toMatchObject({ ok: true, country: "DE" });
  });

  it("mascara mantendo país, controlo e últimos 4", () => {
    expect(maskIban("PT50000201231234567890154")).toBe("PT50 •••• 0154");
  });
});

describe("retenção por evento", () => {
  const now = new Date("2026-12-20T12:00:00Z");

  it(`liberta a receita ${PAYOUT_HOLD_DAYS} dias depois do fim do evento`, () => {
    const endsAt = new Date(now.getTime() - PAYOUT_HOLD_DAYS * DAY);
    expect(eventReleaseAt({ status: "ENDED", endsAt })?.getTime()).toBe(now.getTime());
    expect(isEventReleased({ status: "PUBLISHED", endsAt }, now)).toBe(true);
    expect(isEventReleased({ status: "PUBLISHED", endsAt: new Date(endsAt.getTime() + 1) }, now)).toBe(false);
  });

  it("evento cancelado fica retido", () => {
    expect(eventReleaseAt({ status: "CANCELLED", endsAt: new Date(0) })).toBeNull();
    expect(isEventReleased({ status: "CANCELLED", endsAt: new Date(0) }, now)).toBe(false);
  });

  it("disponível = ledger − retido − reembolsos em curso − levantamentos em aberto", () => {
    const old = new Date(now.getTime() - 30 * DAY);
    const future = new Date(now.getTime() + DAY);
    const w = computeWallet(
      {
        ledgerMinor: 100_000n,
        events: [
          { eventId: "a", status: "ENDED", endsAt: old, netMinor: 60_000n },
          { eventId: "b", status: "PUBLISHED", endsAt: future, netMinor: 30_000n },
          { eventId: "c", status: "CANCELLED", endsAt: old, netMinor: 10_000n },
          { eventId: "d", status: "PUBLISHED", endsAt: future, netMinor: -5_000n },
        ],
        pendingRefundsReleasedMinor: 2_000n,
        openPayoutsMinor: 8_000n,
      },
      now,
    );
    expect(w.heldMinor).toBe(40_000n);
    expect(w.availableMinor).toBe(100_000n - 40_000n - 2_000n - 8_000n);
  });
});
