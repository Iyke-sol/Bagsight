# DESIGN.md — Bagsight

Direction: **precise data terminal**. Dark, quiet surfaces; one emerald accent; numbers in a
monospace face; motion only where data arrives or changes. Lean like a portfolio tracker
(DeBank), explainable like a research tool (every claim has a receipt).

Not used, on purpose: purple/blue gradients, glassmorphism, gradient text, bouncy or playful
motion, emoji icons.

## Color (dark only)

| Token | Value | Role |
|---|---|---|
| canvas | `#090B0E` | Page background |
| panel | `#0E1217` | Cards and panels |
| elevated | `#141920` | Hover rows, active nav |
| border | `#1C232D` | Panel and card borders |
| text | `#E6EAEF` / `#EEF2F6` | Body / key figures |
| text-secondary | `#94A0B2` | Labels, nav |
| text-muted | `#6E7B8F` | Captions, meta |
| emerald-400 `#34D399` / 500 `#10B981` | Primary accent: actions, links, "live", healthy |
| amber-300/400 | Warning: moderate liquidity gap, possible impostor |
| red-300/400 | Error and critical gap; negative change |

Rules: one accent (emerald). Amber and red only carry meaning (risk), never decoration.
Text contrast at least 4.5:1 on `panel`.

## Typography

- **Inter** for text (400/500/600/700). **IBM Plex Mono** for every number, address and ID
  (`font-mono tabular-nums`), so figures align and don't jitter when they update.
- Scale: 10 / 11 / 12 (UI labels, mono captions), 14 / 16 (body), 20 (metric values),
  24 (page title, headline sentence).
- Labels: 11px uppercase, `tracking-wider`, `text-secondary`.

## Spacing, shape, depth

- 4px base scale (Tailwind). Panels `p-4`, page gutters `p-4` / `lg:p-6`, sections `space-y-5`.
- Radius: `rounded` (4px) controls, `rounded-md` (6px) cards and panels, `rounded-full` pills/bars.
- Depth: borders, not shadows. The only glow is the emerald hover edge on cards.

## Components

- **Panel**: title row (wraps on phones), body, "Data by CoinGecko API" footer (hackathon rule).
- **MetricCard**: label, mono value (decodes in), optional delta, optional meter bar.
- **ExitHeadline**: the product in one sentence: "Worth $X on paper. Realistically sellable for $Y."
- **Evidence pill / drawer**: emerald `EV-…` pills open the receipts drawer.
- **Badges**: risk tiers and "Possible impostor" (amber).
- Icons: lucide-react only.

## Motion

Bold but disciplined: ease-out (`cubic-bezier(0.16, 1, 0.3, 1)`), no bounce. Durations: 200ms
(hover), 750ms (enter, 110ms stagger step), 1.2–1.9s (number decode), 1.3s (meters). Classes
live in `web/src/index.css` (prefix `bs-`).

| Motion | Where | Meaning |
|---|---|---|
| Enter: rise 22px out of an 8px blur, staggered | Page sections, metric-card rows, cited statements | New data arrived |
| Edge run: emerald light travels along the top edge once | Every card and panel as it appears | Surface is live |
| Decode: digits flicker (glowing emerald), lock left to right | Metric values, headline numbers | A figure was computed |
| Sweep: a light band crosses the surface once | Paper-vs-exit headline | The key result |
| Fill: bar grows from 0 with a glow in its own color | Exit meter, sellable bar | Share of paper value that can exit |
| Scanline: bright emerald sweep, looping | Loading steps | Fetching live data |
| Shimmer | Skeletons | Placeholder |
| Live ping + glow | Status dots | Connected feed |
| Grid drift: slow continuous pan | Background behind page top | Ambient "terminal" feel |
| Rail glow | Active nav item | You are here |
| Hover lift (2px) + emerald edge | Cards, panels | Interactive |
| Drawer slide + 3x pulse | Receipts drawer, selected receipt | Here is the evidence |

Everything is disabled under `prefers-reduced-motion: reduce` (iOS: Settings › Accessibility ›
Motion › Reduce Motion). Effects never paint outside their card, so they cannot widen the page.
