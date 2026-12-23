---
name: Meemo Design System
description: Paper Journal visual system for Meemo (warm writing paper, ink text, pine-green accent, and watercolor stationery sheets)
colors:
  primary: "#3d5f52"
  on-primary: "#ffffff"
  primary-container: "#dde9e1"
  on-primary-container: "#1f3a30"
  secondary: "#5e6b63"
  on-secondary: "#ffffff"
  surface: "#f5f1e8"
  on-surface: "#2a2520"
  on-surface-variant: "#5e564c"
  surface-container-low: "#ede7da"
  surface-container: "#fffdf8"
  surface-container-high: "#ebe4d6"
  outline: "#8a8072"
  outline-variant: "#e2dacb"
  error: "#b3261e"
  error-container: "#fbe9e6"
  keep-accent: "#a9cbb9"
  keep-nav-active: "#e1ebe3"
  keep-snackbar: "#2a2520"
  note-coral: "#f8dcd3"
  note-peach: "#f9e3cc"
  note-sand: "#f6ecc4"
  note-mint: "#dcecd8"
  note-sage: "#d4e6df"
  note-fog: "#dbe6ec"
  note-storm: "#d6dcea"
  note-dusk: "#e5dcec"
  note-blossom: "#f3dde3"
  note-clay: "#ebe1d3"
  note-chalk: "#ebe8e1"
typography:
  body:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
  heading:
    fontFamily: "'Iowan Old Style', Charter, 'Palatino Linotype', Georgia, 'Songti SC', 'Noto Serif SC', 'Noto Serif CJK SC', 'Source Han Serif SC', serif"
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
    rounded: "{rounded.control}"
    padding: "16px 18px"
  search-pill:
    backgroundColor: "{colors.surface-container-high}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.control}"
    padding: "0 6px 0 4px"
---

# Design System

## Overview

Meemo uses the **Paper Journal** visual system: warm writing-paper workspace (`#f5f1e8`) with warm-white and watercolor-tinted stationery sheets (`#fffdf8` + 11 muted fills), ink text (`#2a2520`), a pine-green accent (`#3d5f52` in light mode, `#8fbfa8` in dark mode), serif headings over a sans body, 1px paper-edge hairlines, and soft warm shadows. Dark mode is warm charcoal (`#1b1916`), not blue-black.

## Colors

Light and dark themes are declared on `:root[data-theme="dark"]` and `@media (prefers-color-scheme: dark)`. Custom background images apply `.has-custom-bg` canvas tinting for readable contrast.

### Structural tokens
- `primary`: `#3d5f52` (Light) / `#8fbfa8` (Dark): primary actions, links, focus rings, active accents, and user monogram avatar.
- `keep-accent`: `#a9cbb9` (Light) / `#3d5f52` (Dark): snackbar Undo accent.
- `keep-nav-active`: `#e1ebe3` (Light) / `#2c3d34` (Dark): active inset sidebar item.
- `keep-snackbar`: `#2a2520` (Light) / `#ece6da` (Dark): high-contrast snackbar surface.
- `surface`: `#f5f1e8` (Light) / `#1b1916` (Dark): writing-paper workspace canvas.
- `surface-container`: `#fffdf8` (Light) / `#24211d` (Dark): default cards, dialogs, and popovers.
- `surface-container-low`: `#ede7da` (Light) / `#2a2622` (Dark): recessed inputs and segmented tabs.
- `surface-container-high`: `#ebe4d6` (Light) / `#312c27` (Dark): search field, hover fills, and elevated chrome surfaces.
- `on-surface`: `#2a2520` (Light) / `#ece6da` (Dark): primary reading text.
- `on-surface-variant`: `#5e564c` (Light) / `#a89f92` (Dark): secondary metadata, placeholders, completed checklist items, and rest-state icons; overridden on tinted cards for >= 4.6:1 contrast. Use it at full opacity: it is sized to keep >= 4.5:1 on every surface, note fill, and the 88% wallpaper overlay over black or white.
- `outline`: `#8a8072` (Light) / `#7a7166` (Dark): form input borders, blockquote borders, and default color swatch ring.
- `outline-variant` / `note-border-color`: `#e2dacb` / `#e6dfd0` (Light) / `#3a342d` / `#36302a` (Dark): 1px card hairlines and dividers; `--note-border-hover` (`#cbbfa9` Light / `#4d453c` Dark) on resting card/composer hover. Tinted notes use `--note-tinted-border` (`10%` / `11%` translucent edge).

### 12-Color Note Palette
Note fills are read with `--md-sys-color-on-surface` (Light / Dark hexes):
Default (`#fffdf8` / `#24211d`), Coral (`#f8dcd3` / `#3e2420`), Peach (`#f9e3cc` / `#3d2a1b`), Sand (`#f6ecc4` / `#39321a`), Mint (`#dcecd8` / `#22331f`), Sage (`#d4e6df` / `#1e332d`), Fog (`#dbe6ec` / `#1f2e36`), Storm (`#d6dcea` / `#252a3a`), Dusk (`#e5dcec` / `#2f253a`), Blossom (`#f3dde3` / `#3a2329`), Clay (`#ebe1d3` / `#322b23`), Chalk (`#ebe8e1` / `#2b2925`).

## Typography

Two reading families with zero external CDN requests: system serif (`--md-sys-typescale-font-serif`, with Songti / Noto Serif CJK fallbacks) for the wordmark, guest hero, Markdown headings, and title inputs; system sans (`--md-sys-typescale-font`, with CJK fallbacks) for UI and reading prose. System monospace (`--md-sys-typescale-font-mono`) is reserved strictly for inline code, `<pre>` blocks, and technical endpoints. Devices without a CJK serif fall back to sans for CJK glyphs. Numeric counters and timestamps use `font-variant-numeric: tabular-nums`.

Body sizes use three steps with a `13px` minimum floor:
- Headings (`--text-heading`): `1.0625rem` (`17px`, weight 600)
- Body & Controls (`--text-body`): `0.9375rem` (`15px`, weight 400/500)
- Editable Inputs (`--text-input`): `var(--text-body)` (`15px`) on desktop, bumped to `1rem` (`16px`) under `<= 767px` or `pointer: coarse` to prevent iOS Safari focus zoom
- Secondary metadata, inline code & tags (`--text-sm`): `0.8125rem` (`13px`)
- Exempt scales: navbar wordmark (`--text-brand`: `1.25rem` / `20px`) and guest hero display (`--text-display`: `clamp(2.75rem, 6vw, 4.75rem)`)

## Layout

- **Header bar**: `64px` full width. Translucent paper surface (`backdrop-filter: blur(14px)`, or `blur(16px)` with custom background) with a `1px` bottom hairline in signed-in workspace mode; transparent borderless header on guest root (`/`) transitioning smoothly when scrolled (`.is-scrolled`). Includes hamburger, architectural brand mark + wordmark, search box (max `640px`, `12px` radius, subtle border + focus ring), grid/list toggle, theme toggle, and user menu. Below `768px` the search placeholder shortens to `Search` and the theme toggle moves into the drawer as a labeled row.
- **Sidebar**: Notes, Archive, Trash (`tag` / `archived` / `deleted` route queries). Desktop: `72px` icon rail (hover peek) or remembered `248px` expanded sidebar with `10px` inset nav rows; `< 768px`: modal overlay drawer with focus trap and Escape/scrim dismissal.
- **Masonry grid**: `268px` cards with `20px` gaps (switching to flexible `>= 160px` columns / `8px` gaps and `12px` card insets when stream `< 600px`), placing items into the shortest column using measured card heights with bounded `estimateItemHeight` fallback (`web/src/utils/masonry.ts`); ties break left-to-right. List view uses a centered `640px` column (`760px` in wide mode).
- **Composer**: `620px` centered; collapsed quick actions or expanded title/body/toolbar with accent focus border; saves non-empty drafts on Close/Escape/outside click (retains draft on error and across tab switches).
- **Modals & snackbar**: Note dialog `min(660px, 100%)` (`16px` corner radius, full screen `<= 600px`), and utility dialogs — auth `440px`, import `480px`, settings `500px`, cheatsheet `560px` (`20px` corner radius) — sharing `--keep-shadow-dialog`. Bottom-left snackbar auto-dismisses (`6s` with Undo, `3s` otherwise).

## Elevation & shapes

- **Elevation**: Resting default cards use `--note-border-color` + `--keep-shadow-rest`; `--keep-shadow-hover` lifts hovered/focused cards (`translateY(-1px)`) and hovered collapsed composer; `--keep-shadow-raised` for expanded/focused composer and peeking rail; `--keep-shadow-dialog` for dialogs, action panels, popovers, batch bar, and mobile drawer.
- **Shapes**: `--keep-card-radius` (`10px`) for cards, composer, action menus, and color popovers; `--md-sys-shape-corner-md` (`12px`) for the search field; `10px` for buttons, inputs, user avatars, and sidebar nav items; `16px` (`--md-sys-shape-corner-lg`) for the note detail dialog; `20px` (`.modal-card`) for utility dialogs; `9999px` (`full`) for color swatches, selection checks, and attachment chips.

## Components

- **Note Card**: Edge-to-edge top image banners, file attachments, interactive inline `#tag` links and `.wikilink` pills, checklists toggleable in place, serif title (`# Heading`, `17px`/600); when the pin button renders, a right float the size of the button reserves space so only the lines beside it wrap early, `400px` CSS body fade clip, hover/focus pin + accent selection check + color/More toolbar (always visible on touch devices; long-press starts multi-select). Footer status metadata (`Public`, `Shared`, `Assistant edited`) and timestamps render as plain `13px` typographic metadata.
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
