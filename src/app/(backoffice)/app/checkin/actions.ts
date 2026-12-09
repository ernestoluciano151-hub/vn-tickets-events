"use server";

import { redirect } from "next/navigation";
import { endSession } from "@/modules/identity/infrastructure/next-session";

/**
 * Entrega do terminal como terminal partilhado (ADR-0013): o turno de quem preparou já foi
 * fechado pelo terminal; aqui termina a sessão pessoal para ninguém validar em nome dela.
 */
export async function handOverToSharedTerminalAction(): Promise<void> {
  await endSession();
  redirect("/portaria");
}
