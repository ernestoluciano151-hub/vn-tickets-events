import { describe, expect, it } from "vitest";
import {
  addMoney,
  formatMoney,
  money,
  MoneyError,
  multiplyMoney,
  parseMajorToMinor,
  toDecimalString,
} from "@/shared/domain/money";

describe("money", () => {
  it("converte decimais para unidades mínimas sem float", () => {
    expect(parseMajorToMinor("95", "EUR")).toBe(9500n);
    expect(parseMajorToMinor("95,5", "EUR")).toBe(9550n);
    expect(parseMajorToMinor("1 250,05", "EUR")).toBe(125005n);
    expect(parseMajorToMinor("0.10", "AOA")).toBe(10n);
    // 0.1 + 0.2 em float daria 0.30000000000000004
    expect(addMoney(money(parseMajorToMinor("0.1", "EUR"), "EUR"), money(parseMajorToMinor("0.2", "EUR"), "EUR")).amountMinor).toBe(30n);
  });

  it("rejeita entradas inválidas e casas decimais a mais", () => {
    expect(() => parseMajorToMinor("9.999", "EUR")).toThrow(MoneyError);
    expect(() => parseMajorToMinor("-5", "EUR")).toThrow(MoneyError);
    expect(() => parseMajorToMinor("1e5", "EUR")).toThrow(MoneyError);
    expect(() => parseMajorToMinor("", "EUR")).toThrow(MoneyError);
  });

  it("proíbe operações entre moedas diferentes", () => {
    expect(() => addMoney(money(100n, "EUR"), money(100n, "AOA"))).toThrow(/Moedas diferentes/);
  });

  it("multiplica por quantidades inteiras", () => {
    expect(multiplyMoney(money(9500n, "EUR"), 3).amountMinor).toBe(28500n);
    expect(() => multiplyMoney(money(1n, "EUR"), 1.5)).toThrow(MoneyError);
  });

  it("formata com precisão exata, inclusive valores grandes", () => {
    expect(toDecimalString(money(900719925474099312n, "AOA"))).toBe("9007199254740993.12");
    expect(toDecimalString(money(-5n, "EUR"))).toBe("-0.05");
    expect(formatMoney(money(9500n, "EUR"))).toMatch(/95,00\s?€/);
    expect(formatMoney(money(8500000n, "AOA"))).toMatch(/85[\s.  ]?000,00/);
  });
});
