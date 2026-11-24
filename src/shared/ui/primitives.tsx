import { clsx } from "clsx";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/* ----------------------------------------------------------------- Botões */

type Variant = "primary" | "accent" | "secondary" | "ghost" | "danger";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-navy text-white hover:bg-navy-2 shadow-sm",
  accent: "bg-brand text-white hover:bg-brand-dark shadow-sm",
  secondary: "bg-surface-lowest text-navy-2 border border-divider hover:bg-surface hover:border-outline-variant",
  ghost: "text-on-surface-variant hover:bg-surface-low hover:text-on-surface",
  danger: "bg-surface-lowest text-danger-ink border border-danger-line hover:bg-danger hover:text-white",
};

const BASE_BTN =
  "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60";

export function Button({ variant = "primary", className, ...props }: ComponentProps<"button"> & { variant?: Variant }) {
  return <button className={clsx(BASE_BTN, VARIANTS[variant], className)} {...props} />;
}

export function ButtonLink({
  variant = "primary",
  className,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant }) {
  return <Link className={clsx(BASE_BTN, VARIANTS[variant], className)} {...props} />;
}

/* ----------------------------------------------------------------- Superfícies */

export function Card({ className, ...props }: ComponentProps<"section">) {
  return <section className={clsx("glass p-5 sm:p-6", className)} {...props} />;
}

export function CardHeader({ eyebrow, title, actions }: { eyebrow?: string; title: string; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        {eyebrow && <p className="label-caps mb-1">{eyebrow}</p>}
        <h2 className="text-lg font-semibold text-on-surface">{title}</h2>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="mb-1 text-xs font-bold uppercase tracking-wider text-brand">{eyebrow}</p>}
        <h1 className="text-2xl font-bold text-on-surface sm:text-3xl">{title}</h1>
        {description && <div className="mt-1.5 max-w-2xl text-sm text-on-surface-variant">{description}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  icon,
  progress,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  progress?: number;
}) {
  return (
    <div className="glass flex flex-col justify-between gap-3 p-5">
      <div className="flex items-start justify-between gap-2">
        <span className="label-caps">{label}</span>
        {icon && (
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-low text-brand" aria-hidden>
            {icon}
          </span>
        )}
      </div>
      <div className="tabular font-display text-3xl font-bold tracking-tight text-on-surface">{value}</div>
      {progress !== undefined && <ProgressBar value={progress} label={label} />}
      {hint && <div className="text-xs text-on-surface-variant">{hint}</div>}
    </div>
  );
}

export function ProgressBar({ value, label, tone = "brand" }: { value: number; label: string; tone?: "brand" | "danger" | "vip" }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  const color = tone === "danger" ? "bg-danger" : tone === "vip" ? "bg-vip" : "bg-brand";
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-surface-container"
      role="progressbar"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className={clsx("h-full rounded-full transition-all", color)} style={{ width: `${pct}%` }} />
    </div>
  );
}

/* ----------------------------------------------------------------- Estados */

type Tone = "success" | "warning" | "danger" | "neutral" | "brand" | "vip";

const PILL: Record<Tone, string> = {
  success: "bg-success-bg text-success-ink border-success-line",
  warning: "bg-warning-bg text-warning-ink border-warning-line",
  danger: "bg-danger-bg text-danger-ink border-danger-line",
  neutral: "bg-slate-100 text-slate-600 border-divider",
  brand: "bg-brand-soft text-brand-dark border-brand-soft",
  vip: "bg-amber-50 text-vip-ink border-amber-200",
};
const DOT: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  neutral: "bg-slate-400",
  brand: "bg-brand",
  vip: "bg-vip",
};

export function StatusPill({ tone, children, dot = true }: { tone: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={clsx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold", PILL[tone])}>
      {dot && <span className={clsx("h-1.5 w-1.5 rounded-full", DOT[tone])} aria-hidden />}
      {children}
    </span>
  );
}

export function Alert({ tone = "danger", title, children }: { tone?: Tone; title?: string; children?: ReactNode }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={clsx("rounded-xl border px-4 py-3 text-sm", PILL[tone])}>
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={clsx(title && "mt-0.5")}>{children}</div>}
    </div>
  );
}

export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-outline-variant bg-surface-lowest/60 px-6 py-12 text-center">
      {icon && <div className="mb-3 text-brand" aria-hidden>{icon}</div>}
      <p className="font-display text-base font-semibold text-on-surface">{title}</p>
      {description && <p className="mt-1 max-w-md text-sm text-on-surface-variant">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/* ----------------------------------------------------------------- Formulários */

export function Field({
  label,
  name,
  error,
  hint,
  children,
}: {
  label: string;
  name: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={name} className="text-sm font-medium text-on-surface">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-muted">{hint}</p>}
      {error && (
        <p id={`${name}-error`} className="text-xs font-medium text-danger-ink">
          {error}
        </p>
      )}
    </div>
  );
}

export const inputClass = (invalid?: boolean) =>
  clsx(
    "w-full rounded-xl border bg-surface-lowest px-3.5 py-2.5 text-sm text-navy placeholder:text-slate-400 transition-shadow focus:outline-none focus:shadow-[var(--shadow-focus)]",
    invalid ? "border-danger focus:border-danger" : "border-slate-300 focus:border-brand",
  );

export function Input({ invalid, className, ...props }: ComponentProps<"input"> & { invalid?: boolean }) {
  return (
    <input
      className={clsx(inputClass(invalid), className)}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid && props.name ? `${props.name}-error` : undefined}
      {...props}
    />
  );
}

export function Select({ invalid, className, ...props }: ComponentProps<"select"> & { invalid?: boolean }) {
  return <select className={clsx(inputClass(invalid), "pr-8", className)} aria-invalid={invalid || undefined} {...props} />;
}

export function Textarea({ invalid, className, ...props }: ComponentProps<"textarea"> & { invalid?: boolean }) {
  return <textarea className={clsx(inputClass(invalid), "min-h-24", className)} aria-invalid={invalid || undefined} {...props} />;
}

/* ----------------------------------------------------------------- Marca */

export function BrandMark({ inverted = false }: { inverted?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <span
        className={clsx(
          "flex h-9 w-9 items-center justify-center rounded-xl font-display text-sm font-bold shadow-sm",
          inverted ? "bg-white text-navy" : "bg-navy text-white",
        )}
        aria-hidden
      >
        VN
      </span>
      <span className="flex flex-col leading-tight">
        <span className={clsx("font-display text-sm font-bold tracking-tight", inverted ? "text-white" : "text-on-surface")}>
          VN TICKETS
        </span>
        <span className={clsx("text-[11px]", inverted ? "text-slate-300" : "text-muted")}>Negócios &amp; Eventos</span>
      </span>
    </span>
  );
}
