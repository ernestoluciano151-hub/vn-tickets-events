"use client";

import { clsx } from "clsx";
import { Banknote, Building2, LayoutGrid, Mail, ScrollText } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/admin", label: "Visão geral", Icon: LayoutGrid },
  { href: "/admin/organizacoes", label: "Organizações", Icon: Building2 },
  { href: "/admin/levantamentos", label: "Levantamentos", Icon: Banknote },
  { href: "/admin/emails", label: "Emails", Icon: Mail },
  { href: "/admin/auditoria", label: "Auditoria", Icon: ScrollText },
];

export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Plataforma">
      <ul className="flex gap-1 overflow-x-auto">
        {ITEMS.map(({ href, label, Icon }) => {
          const active = href === "/admin" ? pathname === "/admin" : pathname.startsWith(href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={clsx(
                  "flex items-center gap-2 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition-colors",
                  active ? "bg-white text-navy shadow-sm" : "text-white/75 hover:bg-white/10 hover:text-white",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden /> {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
