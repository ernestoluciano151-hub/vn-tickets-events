import { LayoutGrid, LogOut, ShieldHalf } from "lucide-react";
import Link from "next/link";
import { logoutAction } from "@/app/(auth)/actions";
import { requireAccount } from "@/modules/identity/infrastructure/next-session";
import { BrandMark } from "@/shared/ui/primitives";

const LINK =
  "flex h-10 items-center gap-2 rounded-xl bg-surface-low px-3 text-sm font-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface";

/** Área da conta (independente de organização): segurança, 2FA e sessões. */
export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const account = await requireAccount();
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b border-white/60 bg-surface-lowest/80 backdrop-blur-2xl">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link href={account.hasOrganization ? "/app" : account.isSuperAdmin ? "/admin" : "/conta/seguranca"}>
            <BrandMark />
          </Link>
          <nav className="flex items-center gap-2" aria-label="Conta">
            {account.hasOrganization && (
              <Link href="/app" className={LINK} aria-label="Backoffice">
                <LayoutGrid className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Backoffice</span>
              </Link>
            )}
            {account.isSuperAdmin && (
              <Link href="/admin" className={LINK} aria-label="Plataforma">
                <ShieldHalf className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Plataforma</span>
              </Link>
            )}
            <form action={logoutAction}>
              <button type="submit" className={LINK} aria-label="Sair">
                <LogOut className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Sair</span>
              </button>
            </form>
          </nav>
        </div>
      </header>
      <main id="conteudo" className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 lg:py-8">
        {children}
      </main>
    </div>
  );
}
