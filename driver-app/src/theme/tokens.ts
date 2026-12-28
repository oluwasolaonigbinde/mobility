/**
 * Theme tokens from the website's `frontend/src/app/globals.css` (`@theme` and the
 * `.driver-portal` overrides). `__tests__/theme-tokens.test.ts` reads that CSS and
 * fails if any colour here drifts from it.
 */
export const colors = {
  bg: "#ffffff",
  panel: "#ffffff",
  raised: "#f5f8f4",
  edge: "#e0e8dd",
  edgeStrong: "#9aa995",
  ink: "#0a1c09",
  muted: "#46543f",
  faint: "#5d6957",
  amber: "#256f1a",
  amberSoft: "#185311",
  cyan: "#286961",
  green: "#256f1a",
  coral: "#b02030",
  accentInk: "#ffffff",
  terraxGold: "#f2c94c",
  terraxGoldInk: "#7a5230",
  terraxMint: "#c8f6d0",
} as const;

/** CSS custom property each token comes from, for the drift test. */
export const cssVariableFor: Readonly<Record<keyof typeof colors, string>> = {
  bg: "--color-bg",
  panel: "--color-panel",
  raised: "--color-raised",
  edge: "--color-edge",
  edgeStrong: "--color-edge-strong",
  ink: "--color-ink",
  muted: "--color-muted",
  faint: "--color-faint",
  amber: "--color-amber",
  amberSoft: "--color-amber-soft",
  cyan: "--color-cyan",
  green: "--color-green",
  coral: "--color-coral",
  accentInk: "--color-accent-ink",
  terraxGold: "--color-terrax-gold",
  terraxGoldInk: "--color-terrax-gold-ink",
  terraxMint: "--color-terrax-mint",
};

/** Driver portal: `--radius-panel: 1.25rem`, Tailwind `rounded-lg` 0.5rem, 1rem = 16. */
export const radius = { panel: 20, lg: 8, full: 999 } as const;

/** Tailwind spacing (0.25rem steps) used by the driver pages. */
export const space = { 1: 4, 1.5: 6, 2: 8, 2.5: 10, 3: 12, 4: 16, 5: 20, 6: 24 } as const;

/** Tailwind text sizes in px with their default line heights. */
export const text = {
  xs: { fontSize: 12, lineHeight: 16 },
  sm: { fontSize: 14, lineHeight: 20 },
  base: { fontSize: 16, lineHeight: 24 },
  lg: { fontSize: 18, lineHeight: 28 },
  xl: { fontSize: 20, lineHeight: 25 },
  "2xl": { fontSize: 24, lineHeight: 30 },
  "3xl": { fontSize: 30, lineHeight: 36 },
} as const;

/** Driver portal: headings in Poppins (`--font-display`), body in Inter (`--font-sans`). */
export const fonts = {
  display: "Poppins_600SemiBold",
  sans: "Inter_400Regular",
  sansMedium: "Inter_500Medium",
  sansSemibold: "Inter_600SemiBold",
} as const;

/** Money, times and other figures: Inter with digits of one width, never broken over two lines. */
export const figure = { fontFamily: fonts.sans, fontVariant: ["tabular-nums"], flexShrink: 0 } as const;

/** `--shadow-panel: 0 2px 8px rgb(10 28 9 / 0.025)` as a native shadow. */
export const panelShadow = {
  shadowColor: colors.ink,
  shadowOffset: { width: 0, height: 2 },
  shadowOpacity: 0.025,
  shadowRadius: 8,
  elevation: 1,
} as const;
