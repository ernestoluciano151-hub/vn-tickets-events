---
name: FaturaFlow
colors:
  surface: '#f8f9ff'
  surface-dim: '#cbdbf5'
  surface-bright: '#f8f9ff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#eff4ff'
  surface-container: '#e5eeff'
  surface-container-high: '#dce9ff'
  surface-container-highest: '#d3e4fe'
  on-surface: '#0b1c30'
  on-surface-variant: '#45464d'
  inverse-surface: '#213145'
  inverse-on-surface: '#eaf1ff'
  outline: '#76777d'
  outline-variant: '#c6c6cd'
  surface-tint: '#565e74'
  primary: '#000000'
  on-primary: '#ffffff'
  primary-container: '#131b2e'
  on-primary-container: '#7c839b'
  inverse-primary: '#bec6e0'
  secondary: '#0051d5'
  on-secondary: '#ffffff'
  secondary-container: '#316bf3'
  on-secondary-container: '#fefcff'
  tertiary: '#000000'
  on-tertiary: '#ffffff'
  tertiary-container: '#002113'
  on-tertiary-container: '#009668'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#dae2fd'
  primary-fixed-dim: '#bec6e0'
  on-primary-fixed: '#131b2e'
  on-primary-fixed-variant: '#3f465c'
  secondary-fixed: '#dbe1ff'
  secondary-fixed-dim: '#b4c5ff'
  on-secondary-fixed: '#00174b'
  on-secondary-fixed-variant: '#003ea8'
  tertiary-fixed: '#6ffbbe'
  tertiary-fixed-dim: '#4edea3'
  on-tertiary-fixed: '#002113'
  on-tertiary-fixed-variant: '#005236'
  background: '#f8f9ff'
  on-background: '#0b1c30'
  surface-variant: '#d3e4fe'
typography:
  headline-xl:
    fontFamily: Plus Jakarta Sans
    fontSize: 2.25rem
    fontWeight: '700'
    lineHeight: 2.75rem
    letterSpacing: -0.025em
  headline-xl-mobile:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.75rem
    fontWeight: '700'
    lineHeight: 2.25rem
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.5rem
    fontWeight: '600'
    lineHeight: 2rem
    letterSpacing: -0.02em
  headline-md:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.25rem
    fontWeight: '600'
    lineHeight: 1.75rem
    letterSpacing: -0.015em
  headline-sm:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.125rem
    fontWeight: '600'
    lineHeight: 1.5rem
    letterSpacing: -0.01em
  body-lg:
    fontFamily: Inter
    fontSize: 1rem
    fontWeight: '400'
    lineHeight: 1.5rem
    letterSpacing: '0'
  body-md:
    fontFamily: Inter
    fontSize: 0.875rem
    fontWeight: '400'
    lineHeight: 1.25rem
    letterSpacing: '0'
  body-sm:
    fontFamily: Inter
    fontSize: 0.75rem
    fontWeight: '400'
    lineHeight: 1rem
    letterSpacing: 0.01em
  label-md:
    fontFamily: Inter
    fontSize: 0.875rem
    fontWeight: '500'
    lineHeight: 1.25rem
    letterSpacing: 0.005em
  label-sm:
    fontFamily: Inter
    fontSize: 0.75rem
    fontWeight: '600'
    lineHeight: 1rem
    letterSpacing: 0.02em
  currency-display:
    fontFamily: Inter
    fontSize: 1.875rem
    fontWeight: '700'
    lineHeight: 2.25rem
    letterSpacing: -0.03em
  currency-tabular:
    fontFamily: Inter
    fontSize: 0.875rem
    fontWeight: '500'
    lineHeight: 1.25rem
    letterSpacing: -0.01em
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  gutter: 1rem
  gutter-lg: 1.5rem
  margin: 1rem
  margin-md: 1.5rem
  margin-lg: 2rem
  space-2xs: 0.125rem
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 0.75rem
  space-base: 1rem
  space-lg: 1.5rem
  space-xl: 2rem
---

## Brand & Style

The design system embodies an authoritative, institutional, and frictionless financial intelligence platform. Designed for modern accounting teams, finance executives, and billing operations, it merges Swiss-inspired typographic discipline with modern SaaS utility. 

The aesthetic is precision-driven Corporate Modern: architectural balance, mathematical rhythm, ultra-crisp contrast, and purposeful data density. Interfaces evoke stability, fiscal integrity, and velocity without visual clutter or unnecessary ornament. The visual tone remains calm, clear, and focused on core metrics, cash flows, and lifecycle statuses.

## Colors

The palette establishes an unambiguous hierarchy between foundational structure, operational actions, and financial states.

- **Foundational & Brand Primary (`#0F172A`, `#1E293B`)**: Anchors structural navigation, high-contrast headings, and primary shell elements.
- **Action & Focus Accent (`#2563EB`, `#3B82F6`)**: Applied strictly to interactive focal points: primary submission buttons, active tabs, link interactions, and system focus rings.
- **Financial Status Semantics**:
  - *Paid / Reconciled / Success (`#10B981`, `#059669`)*: Crisp emerald tones for finalized settlements and positive balance movements.
  - *Pending / Processing / Warning (`#F59E0B`, `#D97706`)*: Rich amber tones for pending approvals, scheduled recurring batches, and awaiting escrows.
  - *Overdue / Failed / Critical (`#EF4444`, `#DC2626`)*: Explicit rose tones for defaulted invoices, webhook errors, and disputed transactions.
- **Surfaces & Neutral Foundations**: The application ground is a cool, crisp slate tint (`#F8FAFC`). Elevated containers and interactive rows use pure `#FFFFFF` bounded by strict low-contrast dividers (`#E2E8F0`). Secondary texts rely on muted slate (`#64748B`).

## Typography

The typography couples geometric character in headers with high-legibility tabular neutralism in body contexts.

- **Display & Headings**: Set in **Plus Jakarta Sans** with tight tracking and balanced vertical metrics, communicating executive-grade clarity and confidence.
- **Interface & Readability**: Set in **Inter**, optimized for small sizes, multi-column forms, metadata, and high-volume billing lists.
- **Tabular Numerics Rule**: All financial amounts, ledgers, invoice IDs, itemized rates, taxes, and timestamps must enable OpenType `font-feature-settings: "tnum" 1, "cv05" 1, "zero" 1` to guarantee vertical column alignment and eliminate reading errors across complex ledgers.

## Layout & Spacing

The layout philosophy follows a disciplined, high-density fluid grid constructed around an 8px base rhythm with 4px sub-increments for tighter data elements.

- **Desktop (1280px+)**: 12-column layout with 24px (`gutter-lg`) gutters and 32px (`margin-lg`) canvas padding. Optimized for wide financial summaries, split-screen PDF previewers, and dual-ledger inspection.
- **Tablet (768px - 1279px)**: 8-column layout with 16px (`gutter`) gutters and 24px (`margin-md`) outer padding. Data grids transition from expansive columns to collapsible priority lists.
- **Mobile (Below 768px)**: 4-column layout with 16px margins. Financial line items reflow from horizontal rows into compartmentalized vertical ledger cards. Sticky bottom action sheets replace nested modals.

## Elevation & Depth

Visual hierarchy relies on crisp borders and ambient micro-shadows rather than heavy drop-shadows.

- **Layer 0 (Canvas Base)**: `#F8FAFC`, flat, foundational surface.
- **Layer 1 (Card & Section Surfaces)**: Pure `#FFFFFF` resting on `#F8FAFC`. Outlined with a strict 1px border (`#E2E8F0`). Shadow is ultra-subtle: `0 1px 2px 0 rgba(15, 23, 42, 0.04)`.
- **Layer 2 (Dropdowns, Flyouts, Popovers)**: `#FFFFFF` with border `#CBD5E1` and ambient elevation: `0 4px 6px -1px rgba(15, 23, 42, 0.08), 0 2px 4px -2px rgba(15, 23, 42, 0.04)`.
- **Layer 3 (Modals & Sheet Drawers)**: `#FFFFFF` lifted over a 40% `#0F172A` backdrop blur overlay, with a defined depth shadow: `0 20px 25px -5px rgba(15, 23, 42, 0.12), 0 8px 10px -6px rgba(15, 23, 42, 0.06)`.
- **Focus Tiers**: Focused inputs and keyboard navigations cast an offset halo: `0 0 0 3px rgba(37, 99, 235, 0.18)` over a sharp border (`#2563EB`).

## Shapes

The design system maintains a **Soft (`1`)** shape language to reinforce precision, efficiency, and enterprise structure:

- **Core Elements (Inputs, Buttons, Cells)**: Base radius of `0.25rem` (4px) to preserve compact horizontal bounding boxes.
- **Content Cards & Containers (`rounded-lg`)**: `0.5rem` (8px) for cards, modular panels, and tables.
- **Dialogs & Overlay Drawers (`rounded-xl`)**: `0.75rem` (12px) for modals and drawers.
- **Status Pills & Indicators**: Fully circular (`rounded-full` / 9999px) to establish explicit contrast against square data blocks.

## Components

### Buttons
- **Primary**: Solid `#0F172A` background, white label, crisp 4px border radius. Hover: `#1E293B`. Focus: ring of `#2563EB` with 2px offset.
- **Accent Primary**: Solid `#2563EB` background with white label. Used exclusively for definitive conversion moments (e.g., "Send Invoice", "Authorize Payment").
- **Secondary / Outline**: `#FFFFFF` background, 1px border `#E2E8F0`, text `#1E293B`. Hover: `#F8FAFC` background and `#CBD5E1` border.
- **Ghost / Destructive**: Low-contrast rose-toned outlines with `#EF4444` hover fills for voiding or revoking transactions.

### Status Pills & Badges
Compact, semi-translucent pill-shaped elements for operational states:
- **Paid**: Background `#ECFDF5`, text `#059669`, 1px border `#A7F3D0`, leading 6px dot `#10B981`.
- **Pending**: Background `#FFFBEB`, text `#D97706`, 1px border `#FDE68A`, leading 6px dot `#F59E0B`.
- **Overdue**: Background `#FEF2F2`, text `#DC2626`, 1px border `#FECACA`, leading 6px dot `#EF4444`.
- **Draft**: Background `#F1F5F9`, text `#475569`, 1px border `#E2E8F0`.

### Data Tables & Ledgers
High-density data architecture optimized for line-by-line financial scanning:
- Header row fixed at 36px height, uppercase `label-sm` text, colored `#64748B`, background `#F8FAFC`, bottom border `#E2E8F0`.
- Data rows fixed at 44px height (compact mode) or 56px (standard mode). Row hover activates `#F8FAFC`.
- Right-aligned tabular numeric cells for quantities, tax rates, balances, and gross totals.

### Form Inputs & Monetary Selectors
- Background `#FFFFFF`, 1px border `#CBD5E1`, text `#0F172A`, placeholder `#94A3B8`.
- Left-addon containers for static currency symbols (`$`, `€`, `£`) in `#F1F5F9` with a dividing 1px border to prevent entry confusion.
- Error state: 1px border `#EF4444` and 3px halo `rgba(239, 68, 68, 0.15)`.

### Cards & KPI Metrics
- Modular white surface bordered by `#E2E8F0`.
- Metric blocks display primary value in `currency-display` with an associated status badge and sparkline trend indicator immediately adjacent.