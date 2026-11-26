# Cosmic Gas Studio — Brand Tokens & Vector Suite

All brand assets in `assets/brand/`, `assets/icons/`, and `assets/diagrams/` are zero-dependency offline SVGs derived directly from the native app icon palette in [`scripts/generate_icons.py`](../../scripts/generate_icons.py).

## Color Tokens

| Token | Hex | Role |
| :--- | :--- | :--- |
| Obsidian Base | `#0e0e11` | Primary matte dark background plate |
| Obsidian Elevated | `#15151a` | Panel, card, and badge fill |
| Graphite Rim | `#2a2a30` | Crisp 1 px architectural hairline border |
| Warm Alabaster | `#f5efe6` | Primary text, bright halo filament, spectral curves |
| Muted Stone | `#a1a1aa` | Secondary annotations and metadata |
| Pale Gold | `#d9a441` | Scientific highlights, sightline accents, calipers |
| Deep Gold | `#9c6d24` | Outer halo corona and soft gradient transitions |
| Sightline Beam | `#f4f4f5` | Precision quasar sightline and absorption notches |

## Typography & Accessibility Rules

- **Native OS Typography:** `-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', Helvetica, Arial, sans-serif` and `ui-monospace, 'SF Mono', Menlo, Consolas, monospace`. Zero external web-font fetches.
- **Zero Middle Dots:** Use `|` separators or 1 px hairline dividers; never use `·` (`U+00B7`) or `•`.
- **Dual-Theme Legibility:** All SVGs sit on self-contained Obsidian plates with `#2a2a30` borders so they render cleanly in both GitHub Dark and Light themes without inversion artifacts.
- **Reduced Motion:** `hero.svg` wraps every CSS animation inside `@media (prefers-reduced-motion: reduce)` and carries `role="img"`, `<title>`, and `<desc>`.

## Asset Inventory

- `assets/brand/logo-lockup.svg` — `560×120` horizontal emblem + wordmark
- `assets/brand/hero.svg` — `1200×340` scientific schematic (3D halo + Voronoi ray + 16-ion Voigt stack)
- `assets/brand/badges.svg` — `820×30` offline capability badge strip
- `assets/icons/*.svg` — 10 uniform `24×24` (`stroke-width="1.5"`) icons for documentation tables
- `assets/diagrams/*.{mmd,svg}` — Paired Mermaid sources and hand-authored vector diagrams
