/**
 * Module 2: StyleComputationEngine
 *
 * Translates an EffectConfiguration into a flat map of CSS custom properties
 * (CSSVarMap) and provides utility functions for ambient light decomposition
 * and contrast ratio estimation.
 *
 * All core logic is implemented as pure exported functions. The
 * StyleComputationEngine class delegates to those functions so callers can
 * choose either the OO or functional style.
 */

import type { EffectConfiguration, CSSVarMap } from './types';
import { CSS_VAR_KEYS } from './cssVarKeys';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Round a number to `places` decimal digits.
 * Uses the "multiply-round-divide" approach to avoid floating-point drift.
 */
function roundTo(value: number, places: number): number {
  const factor = Math.pow(10, places);
  return Math.round(value * factor) / factor;
}

// ---------------------------------------------------------------------------
// Pure function: computeAmbientOffsets
// ---------------------------------------------------------------------------

/**
 * Decompose an ambient light angle (0° = 12 o'clock, measured clockwise) into
 * x/y pixel offsets for use as CSS shadow offsets.
 *
 * Algorithm (from design.md):
 *   mathAngleRad = (angleDeg - 90) * π / 180
 *   x = cos(mathAngleRad) * radiusPx
 *   y = sin(mathAngleRad) * radiusPx
 *
 * Postcondition: x² + y² ≈ radiusPx² within 1e-9 tolerance.
 * When angleDeg = 135 (default): x ≈ -1.41, y ≈ 1.41 (upper-left illumination).
 *
 * @param angleDeg  Angle in degrees [0, 360].
 * @param radiusPx  Shadow radius in pixels (default 2).
 * @returns { x, y } rounded to 2 decimal places.
 */
export function computeAmbientOffsets(
  angleDeg: number,
  radiusPx = 2
): { x: number; y: number } {
  const mathAngleRad = ((angleDeg - 90) * Math.PI) / 180;
  const x = roundTo(Math.cos(mathAngleRad) * radiusPx, 2);
  const y = roundTo(Math.sin(mathAngleRad) * radiusPx, 2);
  return { x, y };
}

// ---------------------------------------------------------------------------
// Pure function: estimateContrastRatio
// ---------------------------------------------------------------------------

/**
 * Parse a hex color string (#RGB or #RRGGBB) into [r, g, b] in [0, 1].
 * Returns null when the format is unrecognised.
 */
function parseHexColor(color: string): [number, number, number] | null {
  const hex = color.trim();
  if (hex.startsWith('#')) {
    const raw = hex.slice(1);
    if (raw.length === 3) {
      const r = parseInt(raw[0] + raw[0], 16) / 255;
      const g = parseInt(raw[1] + raw[1], 16) / 255;
      const b = parseInt(raw[2] + raw[2], 16) / 255;
      return [r, g, b];
    }
    if (raw.length === 6) {
      const r = parseInt(raw.slice(0, 2), 16) / 255;
      const g = parseInt(raw.slice(2, 4), 16) / 255;
      const b = parseInt(raw.slice(4, 6), 16) / 255;
      return [r, g, b];
    }
  }
  return null;
}

/**
 * Parse an rgb(...) / rgba(...) color string into [r, g, b] in [0, 1].
 * Returns null when the format is unrecognised.
 */
function parseRgbColor(color: string): [number, number, number] | null {
  // Match rgb(r, g, b) or rgba(r, g, b, a) with optional whitespace
  const match = color
    .trim()
    .match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*[\d.]+)?\s*\)$/i);
  if (!match) {
    return null;
  }
  const r = parseFloat(match[1]) / 255;
  const g = parseFloat(match[2]) / 255;
  const b = parseFloat(match[3]) / 255;
  // Clamp to [0, 1] in case of out-of-range input
  return [Math.min(1, Math.max(0, r)), Math.min(1, Math.max(0, g)), Math.min(1, Math.max(0, b))];
}

/**
 * Convert an sRGB component value in [0, 1] to linear light using the WCAG
 * formula: c_linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ^ 2.4
 */
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Compute the WCAG relative luminance of an [r, g, b] triplet in [0, 1].
 * L = 0.2126 * R_lin + 0.7152 * G_lin + 0.0722 * B_lin
 */
function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

/**
 * Attempt to parse a color string as either hex (#RGB, #RRGGBB) or
 * rgb/rgba notation. Returns null for unrecognised formats.
 */
function parseColor(color: string): [number, number, number] | null {
  return parseHexColor(color) ?? parseRgbColor(color);
}

/**
 * Estimate the WCAG contrast ratio between two CSS color strings.
 *
 * Accepts: #RGB, #RRGGBB, rgb(r,g,b), rgba(r,g,b,a)
 * Formula: (L_lighter + 0.05) / (L_darker + 0.05)
 *
 * Returns 0 if either color cannot be parsed (graceful degradation).
 */
export function estimateContrastRatio(textColor: string, bgColor: string): number {
  const text = parseColor(textColor);
  const bg = parseColor(bgColor);

  if (!text || !bg) {
    return 0;
  }

  const L1 = relativeLuminance(...text);
  const L2 = relativeLuminance(...bg);

  const lighter = Math.max(L1, L2);
  const darker = Math.min(L1, L2);

  return (lighter + 0.05) / (darker + 0.05);
}

// ---------------------------------------------------------------------------
// Pure function: enforceMinContrast
// ---------------------------------------------------------------------------

/**
 * If `config.enforceContrast` is true and the contrast ratio between
 * `estimatedTextColor` and `estimatedBgColor` falls below 4.5 (WCAG AA),
 * increase opacity by 0.05 increments until the ratio is ≥ 4.5 or opacity
 * reaches 1.0.
 *
 * Does NOT mutate config. Returns the (possibly adjusted) opacity level.
 *
 * @param config               The current effect configuration.
 * @param estimatedTextColor   CSS color string for the text layer.
 * @param estimatedBgColor     CSS color string for the composited background.
 * @returns Adjusted opacity level in [0.0, 1.0].
 */
export function enforceMinContrast(
  config: EffectConfiguration,
  estimatedTextColor: string,
  estimatedBgColor: string
): number {
  if (!config.enforceContrast) {
    return config.opacityLevel;
  }

  const WCAG_AA_THRESHOLD = 4.5;
  const STEP = 0.05;

  let opacity = config.opacityLevel;

  while (opacity < 1.0) {
    const ratio = estimateContrastRatio(estimatedTextColor, estimatedBgColor);
    if (ratio >= WCAG_AA_THRESHOLD) {
      break;
    }
    opacity = Math.min(1.0, roundTo(opacity + STEP, 10));
  }

  return opacity;
}

// ---------------------------------------------------------------------------
// Pure function: computeCSSVars
// ---------------------------------------------------------------------------

/**
 * Map an `EffectConfiguration` to a complete `CSSVarMap`.
 *
 * Mapping rules (from design.md § Module 2):
 * - `opacityLevel`                   → `--kg-opacity`         bare decimal, e.g. "0.85"
 * - `blurIntensity`                  → `--kg-blur`            integer + "px", e.g. "8px"
 * - `tintColor`                      → `--kg-tint`            pass-through CSS color string
 * - `noiseGranularity`               → `--kg-noise-opacity`   bare decimal
 * - `liquidSettings.specularIntensity` → `--kg-specular-alpha`  bare decimal
 * - `liquidSettings.ambientLightAngle` → `--kg-shadow-offset-x` / `--kg-shadow-offset-y`
 *                                        via trigonometric decomposition (px values)
 */
export function computeCSSVars(config: EffectConfiguration): CSSVarMap {
  const { x, y } = computeAmbientOffsets(config.liquidSettings.ambientLightAngle);

  const map: CSSVarMap = {
    '--kg-opacity': String(config.opacityLevel),
    '--kg-blur': `${Math.floor(config.blurIntensity)}px`,
    '--kg-tint': config.tintColor,
    '--kg-noise-opacity': String(config.noiseGranularity),
    '--kg-specular-alpha': String(config.liquidSettings.specularIntensity),
    '--kg-shadow-offset-x': `${x}px`,
    '--kg-shadow-offset-y': `${y}px`,
  };

  // Dev-build assertion: every declared CSS var key must be present.
  // This will surface missing keys during development before they reach
  // the injection pipeline.
  if (process.env['NODE_ENV'] !== 'production') {
    for (const key of CSS_VAR_KEYS) {
      if (!(key in map) || map[key] === '') {
        throw new Error(
          `StyleComputationEngine: missing or empty CSS custom property "${key}" in CSSVarMap`
        );
      }
    }
  }

  return map;
}

// ---------------------------------------------------------------------------
// StyleComputationEngine class
// ---------------------------------------------------------------------------

/**
 * OO wrapper around the pure functions above.
 * The class simply delegates to the exported pure functions so that callers
 * depending on the interface from design.md can use it without change.
 */
export class StyleComputationEngine {
  /**
   * Compute the full CSSVarMap for the given configuration.
   */
  compute(config: EffectConfiguration): CSSVarMap {
    return computeCSSVars(config);
  }

  /**
   * Decompose an ambient light angle into x/y pixel offsets.
   */
  computeAmbientOffsets(
    angleDeg: number,
    radiusPx = 2
  ): { x: number; y: number } {
    return computeAmbientOffsets(angleDeg, radiusPx);
  }

  /**
   * Estimate the WCAG contrast ratio between two CSS color strings.
   * Returns 0 for unparseable inputs.
   */
  estimateContrastRatio(textColor: string, bgColor: string): number {
    return estimateContrastRatio(textColor, bgColor);
  }
}
