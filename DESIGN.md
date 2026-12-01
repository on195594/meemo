---
name: Meemo Design System
description: Atelier Index visual system for Meemo (stone-mist paper, cobalt ink, and archival stationery sheets)
colors:
  primary: "#1d4ed8"
  on-primary: "#ffffff"
  primary-container: "#e0e9fe"
  on-primary-container: "#102a72"
  secondary: "#475569"
  on-secondary: "#ffffff"
  surface: "#f6f7f9"
  on-surface: "#141923"
  on-surface-variant: "#505a6b"
  surface-container-low: "#edf0f5"
  surface-container: "#ffffff"
  surface-container-high: "#e8ecf2"
  outline: "#737f93"
  outline-variant: "#dce2ea"
  error: "#c42b2b"
  error-container: "#fdecec"
  keep-accent: "#93c5fd"
  keep-nav-active: "#e3ecfe"
  keep-snackbar: "#141923"
  note-coral: "#fce0dc"
  note-peach: "#fce7d2"
  note-sand: "#fbf3cc"
  note-mint: "#ddf3e4"
  note-sage: "#d3eceb"
  note-fog: "#dcebf7"
  note-storm: "#d3dff2"
  note-dusk: "#e8dff5"
  note-blossom: "#f7e1ea"
  note-clay: "#ece6dc"
  note-chalk: "#e9edf2"
typography:
  body:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
  heading:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 600
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Monaco, Consolas, monospace"
    fontSize: "0.8125rem"
rounded:
  none: "0px"
  xs: "6px"
  sm: "8px"
  control: "10px"
  md: "12px"
  lg: "16px"
  modal: "20px"
  full: "9999px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.control}"
    padding: "10px 20px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.control}"
    padding: "8px 18px"
  note-card:
    backgroundColor: "{colors.surface-container}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: "16px 18px"
  search-pill:
    backgroundColor: "{colors.surface-container-high}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: "0 6px 0 4px"
---

# Design System

## Overview

Meemo uses the **Atelier Index** visual system: cool stone-mist workspace paper (`#f6f7f9`) paired with crisp white and tinted archival stationery sheets (`#ffffff` + 11 subtle fills), cobalt ink (`#1d4ed8` in light mode, `#7fb0ff` in dark mode), architectural 1px hairlines, and typographic clarity without decorative clutter.

## Colors

Light and dark themes are declared on `:root[data-theme="dark"]` and `@media (prefers-color-scheme: dark)`. Custom background images apply `.has-custom-bg` canvas tinting for readable contrast.

### Structural tokens
- `primary`: `#1d4ed8` (Light) / `#7fb0ff` (Dark): primary actions, links, focus rings, active accents, and user monogram avatar.
- `keep-accent`: `#93c5fd` (Light) / `#1d4ed8` (Dark): snackbar Undo accent.
- `keep-nav-active`: `#e3ecfe` (Light) / `#1a2b4c` (Dark): active inset sidebar item.
- `keep-snackbar`: `#141923` (Light) / `#ecf0f6` (Dark): high-contrast snackbar surface.
- `surface`: `#f6f7f9` (Light) / `#0e1117` (Dark): stone-mist workspace canvas.
- `surface-container`: `#ffffff` (Light) / `#161b24` (Dark): default cards, dialogs, and popovers.
- `surface-container-low`: `#edf0f5` (Light) / `#1b222e` (Dark): recessed inputs and segmented tabs.
- `surface-container-high`: `#e8ecf2` (Light) / `#1f2735` (Dark): search field, hover fills, and elevated chrome surfaces.
- `on-surface`: `#141923` (Light) / `#ecf0f6` (Dark): primary reading text.
- `on-surface-variant`: `#505a6b` (Light) / `#94a0b4` (Dark): secondary metadata, placeholders, and rest-state icons; overridden on tinted cards for >= 4.6:1 contrast.
- `outline`: `#737f93` (Light) / `#66748c` (Dark): form input borders, blockquote borders, and default color swatch ring.
- `outline-variant` / `note-border-color`: `#dce2ea` (Light) / `#293242` (Dark): 1px card hairlines and dividers; `--note-border-hover` (`#b6c1d1` Light / `#404e66` Dark) on resting card/composer hover. Tinted notes use `--note-tinted-border` (`9%` / `11%` translucent edge).

### 12-Color Note Palette
Note fills are read with `--md-sys-color-on-surface` (Light / Dark hexes):
Default (`#ffffff` / `#161b24`), Coral (`#fce0dc` / `#3f1c24`), Peach (`#fce7d2` / `#3d2419`), Sand (`#fbf3cc` / `#393017`), Mint (`#ddf3e4` / `#183328`), Sage (`#d3eceb` / `#153336`), Fog (`#dcebf7` / `#192f42`), Storm (`#d3dff2` / `#1e2942`), Dusk (`#e8dff5` / `#2d2240`), Blossom (`#f7e1ea` / `#3b2030`), Clay (`#ece6dc` / `#2e2a25`), Chalk (`#e9edf2` / `#202632`).

## Typography

Two type families across the interface with zero external CDN requests: system sans (`--md-sys-typescale-font`, with CJK fallbacks) for UI and reading prose, and system monospace (`--md-sys-typescale-font-mono`) reserved strictly for inline code, `<pre>` blocks, and technical endpoints. Numeric counters and timestamps use `font-variant-numeric: tabular-nums`.

Body sizes use three steps with a `13px` minimum floor:
- Headings (`--text-heading`): `1.0625rem` (`17px`, weight 600)
- Body & Controls (`--text-body`): `0.9375rem` (`15px`, weight 400/500)
- Editable Inputs (`--text-input`): `var(--text-body)` (`15px`) on desktop, bumped to `1rem` (`16px`) under `<= 767px` or `pointer: coarse` to prevent iOS Safari focus zoom
- Secondary metadata, inline code & tags (`--text-sm`): `0.8125rem` (`13px`)
- Exempt scales: navbar wordmark (`--text-brand`: `1.25rem` / `20px`) and guest hero display (`--text-display`: `clamp(2.75rem, 6vw, 4.75rem)`)

## Layout

- **Header bar**: `64px` full width. Translucent mist surface (`backdrop-filter: blur(14px)`, or `blur(16px)` with custom background) with a `1px` bottom hairline in signed-in workspace mode; transparent borderless header on guest root (`/`) transitioning smoothly when scrolled (`.is-scrolled`). Includes hamburger, architectural brand mark + wordmark, search box (max `640px`, `12px` radius, subtle border + focus ring), grid/list toggle, theme toggle, and user menu.
- **Sidebar**: Notes, Archive, Trash (`tag` / `archived` / `deleted` route queries). Desktop: `72px` icon rail (hover peek) or remembered `248px` expanded sidebar with `10px` inset nav rows; `< 768px`: modal overlay drawer with focus trap and Escape/scrim dismissal.
- **Masonry grid**: `268px` cards with `20px` gaps (switching to flexible `>= 160px` columns / `10px` gaps when stream `< 600px`), placing items into the shortest column using measured card heights with bounded `estimateItemHeight` fallback (`web/src/utils/masonry.ts`); ties break left-to-right. List view uses a centered `640px` column (`760px` in wide mode).
- **Composer**: `620px` centered; collapsed quick actions or expanded title/body/toolbar with cobalt focus border; saves non-empty drafts on Close/Escape/outside click (retains draft on error and across tab switches).
- **Modals & snackbar**: Note dialog `min(660px, 100%)` (`16px` corner radius, full screen `< 600px`), and utility dialogs — auth `440px`, import `480px`, settings `500px`, cheatsheet `560px` (`20px` corner radius) — sharing `--keep-shadow-dialog`. Bottom-left snackbar auto-dismisses (`6s` with Undo, `3s` otherwise).

## Elevation & shapes

- **Elevation**: Resting default cards use `--note-border-color` + `--keep-shadow-rest`; `--keep-shadow-hover` lifts hovered/focused cards (`translateY(-2px)`) and active composer; `--keep-shadow-raised` for focused composer and peeking rail; `--keep-shadow-dialog` for dialogs, action panels, popovers, batch bar, and mobile drawer.
- **Shapes**: `--keep-card-radius` (`12px` / `--md-sys-shape-corner-md`) for cards, composer, search field, action menus, and color popovers; `10px` for buttons, inputs, user avatars, and sidebar nav items; `16px` (`--md-sys-shape-corner-lg`) for the note detail dialog; `20px` (`--md-sys-shape-corner-xl` / modal cards) for utility dialogs; `9999px` (`full`) for color swatches, selection checks, and attachment chips.

## Components

- **Note Card**: Edge-to-edge top image banners, file attachments, interactive inline `#tag` links and `.wikilink` pills, checklists toggleable in place, title (`# Heading`, `17px`/600) reserving pin space, `400px` CSS body fade clip, hover/focus pin + cobalt selection check + color/More toolbar (always visible on touch devices; long-press starts multi-select). Footer status metadata (`Public`, `Shared`, `Assistant edited`) and timestamps render as plain `13px` typographic metadata.
- **Note Dialog**: Opens directly in Markdown editor mode (read-only rendered view for Trash/public). Close, Escape, or backdrop click saves with CAS; Escape inside open color/More popovers closes only that popover and restores trigger focus.
- **Action Menus & Popovers**: Shared `ActionMenu.vue` (WAI-ARIA menu keyboard nav + focus restoration) and `usePopoverPosition.ts` (viewport-clamped positioning tracking scroll/resize); `40px`/`44px` touch targets with `28px` color circles; active swatch marked `aria-pressed`.

## Do's and Don'ts

### Do
- Use CSS token variables (`var(--md-sys-color-*)`, `var(--note-color-*)`, `var(--text-*)`) across components and modals.
- Animate only explicit GPU-friendly properties (`transform`, `opacity`, `background-color`, `border-color`, `box-shadow`) with `cubic-bezier(0.22, 1, 0.36, 1)` and respect `prefers-reduced-motion`.
- Maintain WCAG AA text contrast (`>= 4.5:1`), `UiIcon` vectors, keyboard accessibility, and Escape dismissal on overlays.

### Don't
- Don't use `transition: all`, uppercase eyebrow labels, decorative non-interactive status pills, or emoji as UI icons.
- Don't render UI or metadata text smaller than `13px` (`0.8125rem`).
- Don't trap keyboard focus without Escape handling.
