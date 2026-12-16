import { checkPasswordResetToken } from "@/modules/identity/application/password-reset";
import { isAppError } from "@/shared/domain/errors";
import { db } from "@/shared/infrastructure/db";
import { getEnv } from "@/shared/infrastructure/env";
import { ButtonLink, EmptyState } from "@/shared/ui/primitives";
import { ResetPasswordForm } from "../../forms";

// O token está no caminho: não o enviar a terceiros nem guardar a página em cache.
export const metadata = { title: "Nova password", referrer: "no-referrer", robots: { index: false } };

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const raw = decodeURIComponent(token);
  let email: string | null = null;
  try {
    ({ email } = await checkPasswordResetToken(db, getEnv().ORDER_ACCESS_SECRET, raw));
  } catch (error) {
    if (!isAppError(error)) throw error;
  }
  if (email) return <ResetPasswordForm token={raw} email={email} />;
  return (
    <div className="glass space-y-4 p-6">
      <EmptyState title="Link inválido ou expirado" description="Os links de recuperação funcionam uma vez e expiram em 60 minutos." />
      <ButtonLink href="/recuperar" className="w-full">
        Pedir um novo link
      </ButtonLink>
    </div>
  );
}
