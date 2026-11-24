import Link from "next/link";
import { BrandMark } from "@/shared/ui/primitives";

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b border-white/10 bg-navy/90 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/" aria-label="VN TICKETS — página inicial">
            <BrandMark inverted />
          </Link>
          <nav aria-label="Principal" className="flex items-center gap-1 text-sm">
            <Link href="/#eventos" className="rounded-lg px-3 py-2 font-medium text-slate-200 hover:bg-white/10 hover:text-white">
              Eventos
            </Link>
            <Link
              href="/entrar"
              className="rounded-lg bg-white px-3.5 py-2 font-semibold text-navy hover:bg-slate-100"
            >
              Área do organizador
            </Link>
          </nav>
        </div>
      </header>
      <main id="conteudo" className="flex-1">
        {children}
      </main>
      <footer className="border-t border-divider bg-surface-lowest">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-8 text-sm text-on-surface-variant sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <BrandMark />
          <p>© {new Date().getFullYear()} Versão de Negócios · VN TICKETS &amp; EVENTS</p>
        </div>
      </footer>
    </div>
  );
}
