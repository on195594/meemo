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

**Paper Journal** pairs a warm paper canvas with cream or watercolor notes, ink text, pine-green accents, fine borders and soft shadows. Use warm charcoal in dark mode. Let the writing dominate the interface.

## Color and typography

- [CSS tokens](web/src/styles/tokens.css) define runtime colors, type scales, radii and elevation for light, dark and system themes. [Shared note colors](shared/note-colors.ts) define the 12 stored keys and their order. Use tokens, not component-local copies of the palette.
- Maintain WCAG AA text contrast (at least 4.5:1) on every sheet, including metadata and completed items. Test both themes and wallpaper over black and white. Do not dim secondary text with opacity.
- Use system serif headings, sans-serif UI and prose, CJK fallbacks, and monospace for code and endpoints. Use tabular numerals for counts and times. Metadata must stay at least 13px; editable inputs reach 16px on small or coarse-pointer screens to avoid focus zoom.

## Layout and interaction

- **Navigation:** Keep search prominent in the signed-in header. The guest header stays transparent until scrolling. Desktop navigation switches between an icon rail and an expanded sidebar; on mobile, move theme controls to the drawer and trap focus until dismissal.
- **Stream:** Keep anchored cards mounted when the grid changes. Place each card in the shortest column, breaking ties left to right. Use compact spacing on narrow streams and a centered column in list mode.
- **Cards:** Lead with images, then Markdown, checklists and file links. Reserve space beside the pin only while it is present. Keep status and timestamps plain. Reveal actions on hover and focus; keep them visible on touch. Long press starts selection.
- **Editing:** Keep the composer centered. Save non-empty drafts on dismissal and retain them on failure. The note dialog opens in Markdown edit mode; Trash and public views are read-only. Prefer a full-screen dialog on small screens.
- **Overlays:** Use the shared [action menu](web/src/components/ActionMenu.vue) and [popover positioning](web/src/composables/usePopoverPosition.ts). Keep touch targets at least 40px, expose selected colors with `aria-pressed`, and restore focus to the trigger. Escape closes the innermost overlay first, never the editor underneath it.
- **Feedback:** Give Undo notifications more time than ordinary confirmations. Use `UiIcon` vectors, not emoji or decorative status pills. Animate only named properties and respect reduced motion.
