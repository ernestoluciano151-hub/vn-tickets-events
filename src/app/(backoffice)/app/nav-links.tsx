"use client";

import { clsx } from "clsx";
import { CalendarDays, LayoutGrid, ScanLine, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
  icon: "grid" | "calendar" | "scan" | "team";
}

const ICONS = { grid: LayoutGrid, calendar: CalendarDays, scan: ScanLine, team: ShieldCheck };

export function NavLinks({ items, horizontal = false }: { items: NavItem[]; horizontal?: boolean }) {
  const pathname = usePathname();
  const isActive = (href: string) => (href === "/app" ? pathname === "/app" : pathname.startsWith(href));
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
