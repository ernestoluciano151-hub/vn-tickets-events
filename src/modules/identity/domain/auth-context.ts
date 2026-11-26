import { AppError } from "@/shared/domain/errors";
import { type OrgRole, type Permission, roleHasPermission } from "./permissions";

/**
 * Contexto autenticado. O `organizationId` vem SEMPRE da sessão validada no servidor,
 * nunca de dados enviados pelo browser.
 */
export interface AuthContext {
  readonly userId: string;
  readonly userName: string;
  readonly userEmail: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly role: OrgRole;
  /** Portaria atribuída ao membro (null = todas as portarias da organização). */
  readonly assignedGateId: string | null;
  readonly sessionId: string;
}

export function can(ctx: AuthContext, permission: Permission): boolean {
  return roleHasPermission(ctx.role, permission);
}

export function assertCan(ctx: AuthContext, permission: Permission): void {
  if (!can(ctx, permission)) {
    throw new AppError("FORBIDDEN", "Não tem permissão para executar esta ação.");
  }
}
