import { describe, expect, it } from "vitest";
import { channelFor, parseSignal } from "@/shared/infrastructure/realtime";

describe("sinais de tempo real", () => {
  it("extrai apenas tópico e evento (sem dados pessoais)", () => {
    const msg = JSON.stringify({
      id: "x",
      topic: "order.paid",
      payload: { orderId: "o1", eventId: "e1", tickets: [{ holderEmail: "a@b.test" }] },
    });
    expect(parseSignal(msg)).toEqual({ topic: "order.paid", eventId: "e1" });
  });

  it("ignora mensagens inválidas", () => {
    expect(parseSignal("não é json")).toBeNull();
    expect(parseSignal(JSON.stringify({ payload: {} }))).toBeNull();
    expect(parseSignal(JSON.stringify({ topic: "x", payload: { eventId: 42 } }))).toEqual({ topic: "x", eventId: null });
  });

  it("canal por organização", () => {
    expect(channelFor("org-1")).toBe("vn:events:org-1");
  });
});
