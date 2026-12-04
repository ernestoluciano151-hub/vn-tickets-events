import { notFound, redirect } from "next/navigation";
import { requireAccount } from "@/modules/identity/infrastructure/next-session";
import { BrandMark } from "@/shared/ui/primitives";
import { StepUpForm } from "../forms";
import { safeAdminPath } from "../platform-session";

export const metadata = { title: "Confirmar identidade", robots: { index: false } };

export default async function StepUpPage({ searchParams }: { searchParams: Promise<{ voltar?: string }> }) {
  const account = await requireAccount();
  if (!account.isSuperAdmin) notFound();
  if (!account.mfaEnabled) redirect("/conta/seguranca?motivo=admin");
  const { voltar } = await searchParams;
  return (
    <div className="grid min-h-dvh place-items-center bg-surface px-4 py-10">
      <main id="conteudo" className="w-full max-w-md space-y-6">
        <BrandMark />
        <StepUpForm returnTo={safeAdminPath(voltar)} />
      </main>
    </div>
  );
}
