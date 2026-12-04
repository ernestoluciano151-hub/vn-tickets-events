import { LogOut, ShieldHalf, UserCog } from "lucide-react";
import Link from "next/link";
import { logoutAction } from "@/app/(auth)/actions";
import { BrandMark } from "@/shared/ui/primitives";
import { AdminNav } from "../admin-nav";
import { requirePlatform } from "../platform-session";

export const metadata = { robots: { index: false } };

/** Área de plataforma: visualmente distinta do backoffice das organizações. */
export default async function PlatformLayout({ children }: { children: React.ReactNode }) {
  const { account } = await requirePlatform();
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 bg-navy text-white shadow-lg">
        <div className="mx-auto flex h-16 max-w-[1400px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Link href="/admin">
              <BrandMark inverted />
            </Link>
            <span className="hidden items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold sm:flex">
              <ShieldHalf className="h-3.5 w-3.5" aria-hidden /> Plataforma
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden text-right text-sm md:block">
              <span className="block font-semibold leading-tight">{account.userName}</span>
              <span className="block text-xs text-white/70">Super-admin</span>
            </span>
            <Link href="/conta/seguranca" aria-label="Segurança da conta" className="flex h-10 items-center gap-2 rounded-xl bg-white/10 px-3 text-sm hover:bg-white/20">
              <UserCog className="h-4 w-4" aria-hidden />
            </Link>
            <form action={logoutAction}>
              <button type="submit" aria-label="Sair" className="flex h-10 items-center gap-2 rounded-xl bg-white/10 px-3 text-sm hover:bg-white/20">
                <LogOut className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Sair</span>
              </button>
            </form>
          </div>
        </div>
        <div className="mx-auto max-w-[1400px] px-2 pb-2 sm:px-4 lg:px-6">
          <AdminNav />
        </div>
      </header>
      <main id="conteudo" className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {children}
      </main>
    </div>
  );
}
