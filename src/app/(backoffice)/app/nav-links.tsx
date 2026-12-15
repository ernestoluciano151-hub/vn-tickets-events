"use client";

import { clsx } from "clsx";
import { CalendarDays, Gem, KeyRound, LayoutGrid, ScanLine, ShieldCheck, Undo2, Wallet } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
  icon: "grid" | "calendar" | "scan" | "team" | "key" | "refund" | "wallet" | "plan";
}

const ICONS = { grid: LayoutGrid, calendar: CalendarDays, scan: ScanLine, team: ShieldCheck, key: KeyRound, refund: Undo2, wallet: Wallet, plan: Gem };

export function NavLinks({ items, horizontal = false }: { items: NavItem[]; horizontal?: boolean }) {
  const pathname = usePathname();
  const matches = (href: string) => pathname === href || (href !== "/app" && pathname.startsWith(`${href}/`));
  // Só o item mais específico fica ativo (ex.: /app/checkin/turnos não ativa /app/checkin).
  const activeHref = items.filter((i) => matches(i.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const isActive = (href: string) => href === activeHref;
  return (
    <nav aria-label="Backoffice">
      <ul className={clsx(horizontal ? "flex gap-1 overflow-x-auto" : "space-y-0.5")}>
        {items.map((item) => {
          const Icon = ICONS[item.icon];
          const active = isActive(item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={clsx(
                  "flex items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition-colors",
                  active
                    ? "bg-brand text-white shadow-sm"
                    : "text-on-surface-variant hover:bg-surface-low hover:text-on-surface",
                )}
              >
                <Icon className="h-[18px] w-[18px]" aria-hidden />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
