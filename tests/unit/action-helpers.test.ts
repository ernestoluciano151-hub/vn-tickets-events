import { notFound, redirect } from "next/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toActionError } from "@/shared/application/action-helpers";
import { AppError } from "@/shared/domain/errors";
import { logger } from "@/shared/infrastructure/logger";

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("esperava uma exceção");
}

describe("toActionError", () => {
  afterEach(() => vi.restoreAllMocks());

  it("deixa seguir o redirect de uma sessão terminada, sem o registar como erro", () => {
    const log = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const error = thrownBy(() => redirect("/entrar"));
    expect(thrownBy(() => toActionError(error, { title: "x" }))).toBe(error);
    expect(log).not.toHaveBeenCalled();
  });

  it("deixa seguir o notFound", () => {
    const error = thrownBy(() => notFound());
    expect(thrownBy(() => toActionError(error))).toBe(error);
  });

  it("devolve os erros da aplicação com a mensagem e os valores", () => {
    const state = toActionError(new AppError("CONFLICT", "Já existe"), { title: "x" });
    expect(state).toMatchObject({ ok: false, message: "Já existe", values: { title: "x" } });
  });

  it("regista os erros inesperados e não mostra o detalhe", () => {
    const log = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const state = toActionError(new Error("detalhe interno"));
    expect(state.ok).toBe(false);
    expect(state.message).not.toContain("detalhe interno");
    expect(log).toHaveBeenCalledOnce();
  });
});
