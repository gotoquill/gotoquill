/** Fixed sRGB ink palette. PNG pixels remain authoritative. */
export const INK_PALETTE = {
  black: [17, 17, 17], blue: [21, 62, 117], navy: [11, 26, 74],
  green: [20, 83, 45], burgundy: [122, 31, 43],
} as const;
export type InkColor = keyof typeof INK_PALETTE;
export const PEN_THICKNESS = { thin: 0.55, medium: 1, bold: 1.6 } as const;
export type PenThickness = keyof typeof PEN_THICKNESS;
export const DEFAULT_THICKNESS: PenThickness = 'medium';
export type Appearance = { version: 1; ink_color: InkColor; pen_thickness?: PenThickness };
// Preserve the authenticated shape of legacy v1 payloads; default only at rendering.
export function penScale(appearance?: Appearance): number {
  return PEN_THICKNESS[appearance?.pen_thickness ?? DEFAULT_THICKNESS];
}
export const DEFAULT_INK: InkColor = 'black';
export const LEGACY_FONT_RGB = [0.05, 0.1, 0.3] as const;
export const LEGACY_STROKE_RGB = [20, 43, 86] as const;
export function readAppearance(value: unknown): Appearance | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid appearance');
  const a = value as Record<string, unknown>;
  if (a.version !== 1 || typeof a.ink_color !== 'string' || !Object.hasOwn(INK_PALETTE, a.ink_color) ||
      ('pen_thickness' in a && (typeof a.pen_thickness !== 'string' || !Object.hasOwn(PEN_THICKNESS, a.pen_thickness))) ||
      Object.keys(a).some(k => k !== 'version' && k !== 'ink_color' && k !== 'pen_thickness')) throw new Error('Invalid appearance');
  return a as Appearance;
}
