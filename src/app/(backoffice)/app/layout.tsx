import { LogOut, ShieldCheck, UserCog } from "lucide-react";
import Link from "next/link";
import { logoutAction } from "@/app/(auth)/actions";
import { can } from "@/modules/identity/domain/auth-context";
import { ROLE_LABELS } from "@/modules/identity/domain/permissions";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { BrandMark } from "@/shared/ui/primitives";
import { NavLinks, type NavItem } from "./nav-links";

export default async function BackofficeLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireAuth();

  const items: NavItem[] = [
    { href: "/app", label: "Visão Geral", icon: "grid", show: can(ctx, "event.read") },
    { href: "/app/eventos", label: "Gestão de Eventos", icon: "calendar", show: can(ctx, "event.read") },
    { href: "/app/checkin", label: "Validação & Check-in", icon: "scan", show: can(ctx, "checkin.perform") },
    { href: "/app/checkin/turnos", label: "PINs de turno", icon: "key", show: can(ctx, "gate.manage") },
    { href: "/app/reembolsos", label: "Reembolsos", icon: "refund", show: can(ctx, "finance.refund") },
    { href: "/app/carteira", label: "Carteira", icon: "wallet", show: can(ctx, "finance.read") },
    { href: "/app/plano", label: "Plano & Subscrição", icon: "plan", show: can(ctx, "finance.read") },
    { href: "/app/equipa", label: "Equipa & Permissões", icon: "team", show: can(ctx, "member.manage") },
  ].filter((i) => i.show) as NavItem[];

  return (
    <div className="min-h-dvh lg:pl-72">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-72 flex-col justify-between border-r border-white/60 bg-surface-lowest/80 px-4 pb-4 pt-5 backdrop-blur-2xl lg:flex">
        <div className="space-y-6">
          <Link href="/app" className="block px-2">
            <BrandMark />
          </Link>
          <div className="rounded-xl bg-surface-low/80 p-3">
            <p className="label-caps">Organização</p>
            <p className="truncate text-sm font-semibold">{ctx.organizationName}</p>
            <p className="text-xs text-muted">{ROLE_LABELS[ctx.role]}</p>
          </div>
          <div>
            <p className="label-caps mb-2 px-3">Operações &amp; Bilhética</p>
            <NavLinks items={items} />
          </div>
        </div>
        <div className="space-y-2">
          <Link
            href="/conta/seguranca"
            className="flex items-center gap-2 rounded-xl bg-surface-low/80 px-3 py-2 text-xs text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
          >
            <ShieldCheck className="h-4 w-4 text-success" aria-hidden /> Segurança da conta
          </Link>
        </div>
      </aside>

      <header className="sticky top-0 z-30 border-b border-white/60 bg-surface-lowest/80 backdrop-blur-2xl">
        <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6">
          <div className="lg:hidden">
            <BrandMark />
          </div>
          <div className="hidden text-sm text-on-surface-variant lg:block">
            <span className="font-semibold text-on-surface">{ctx.organizationName}</span>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-semibold leading-tight">{ctx.userName}</p>
              <p className="text-xs text-muted">{ROLE_LABELS[ctx.role]}</p>
            </div>
            <Link
              href="/conta/seguranca"
              aria-label="Segurança da conta"
              className="flex h-10 items-center gap-2 rounded-xl bg-surface-low px-3 text-sm font-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
            >
              <UserCog className="h-4 w-4" aria-hidden /> <span className="hidden md:inline">Conta</span>
            </Link>
            <form action={logoutAction}>
              <button
                type="submit"
                className="flex h-10 items-center gap-2 rounded-xl bg-surface-low px-3 text-sm font-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
              >
                <LogOut className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Sair</span>
              </button>
            </form>
          </div>
        </div>
        <div className="border-t border-divider px-2 py-1.5 lg:hidden">
          <NavLinks items={items} horizontal />
        </div>
      </header>

      <main id="conteudo" className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {children}
      </main>
    </div>
  );
}
