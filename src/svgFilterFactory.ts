/**
 * Module 3: SVGFilterFactory
 *
 * Constructs and mutates the inline SVG element that holds the
 * `kiroGlassLiquidFilter` filter definition used by liquid mode.
 *
 * `buildFilterSVGString` is a pure function — no DOM, no side effects.
 * `updateFilterAttributes` mutates the live SVG DOM element for hot-reload.
 */

import type { SVGFilterSpec, LiquidSettings } from './types';

// ---------------------------------------------------------------------------
// Minimal DOM surface used by updateFilterAttributes
// (The extension host targets ES2022 without the DOM lib; we declare only the
//  subset of the Element interface that this module actually calls.)
// ---------------------------------------------------------------------------

/** Minimal subset of DOM Element needed for SVG attribute mutation. */
export interface DomElement {
  querySelector(selector: string): DomElement | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

// ---------------------------------------------------------------------------
// Public interface (matches design.md Module 3)
// ---------------------------------------------------------------------------

export interface SVGFilterFactory {
  buildFilterSVGString(spec: SVGFilterSpec): string;
  updateFilterAttributes(svgEl: DomElement, spec: Partial<SVGFilterSpec>): void;
}

// ---------------------------------------------------------------------------
// Helper: escape XML attribute values
// ---------------------------------------------------------------------------

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// buildFilterSVGString
// ---------------------------------------------------------------------------

/**
 * Build the zero-dimension SVG string containing the liquid glass filter.
 *
 * SVG pipeline:
 *   feBlend(mode, SourceGraphic ⊕ SourceGraphic) → result="blend"    [omitted when blendMode === 'normal']
 *   feTurbulence(fractalNoise, baseFrequency, numOctaves, seed, stitchTiles="stitch") → result="turbulence"
 *   feDisplacementMap(in=blend|SourceGraphic, in2=turbulence, scale, xChannel=R, yChannel=B)
 */
export function buildFilterSVGString(spec: SVGFilterSpec): string {
  const {
    filterId,
    blendMode,
    baseFrequencyX,
    baseFrequencyY,
    numOctaves,
    seed,
    scale,
  } = spec;

  const safeId = escapeXmlAttr(filterId);
  const safeBlendMode = escapeXmlAttr(blendMode);
  const baseFrequency = `${baseFrequencyX} ${baseFrequencyY}`;

  // When blendMode is 'normal' we skip feBlend and feed SourceGraphic directly
  // into feDisplacementMap — this is a perf optimization documented in the design.
  const useBlend = blendMode !== 'normal';
  const dispIn = useBlend ? 'blend' : 'SourceGraphic';

  const feBlendEl = useBlend
    ? `    <feBlend mode="${safeBlendMode}" in="SourceGraphic" in2="SourceGraphic" result="blend" />\n`
    : '';

  const feTurbulenceEl =
    `    <feTurbulence` +
    ` type="fractalNoise"` +
    ` baseFrequency="${escapeXmlAttr(baseFrequency)}"` +
    ` numOctaves="${numOctaves}"` +
    ` seed="${seed}"` +
    ` stitchTiles="stitch"` +
    ` result="turbulence" />\n`;

  const feDisplacementMapEl =
    `    <feDisplacementMap` +
    ` in="${dispIn}"` +
    ` in2="turbulence"` +
    ` scale="${scale}"` +
    ` xChannelSelector="R"` +
    ` yChannelSelector="B" />\n`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" height="0" width="0" style="display:none" aria-hidden="true">\n` +
    `  <defs>\n` +
    `    <filter id="${safeId}" color-interpolation-filters="sRGB" x="0%" y="0%" width="100%" height="100%">\n` +
    feBlendEl +
    feTurbulenceEl +
    feDisplacementMapEl +
    `    </filter>\n` +
    `  </defs>\n` +
    `</svg>`
  );
}

// ---------------------------------------------------------------------------
// updateFilterAttributes
// ---------------------------------------------------------------------------

/**
 * Mutate only the provided attributes on the live SVG DOM element.
 * Only keys that are present in the partial spec (checked with `'key' in spec`)
 * are written — unchanged attributes are left alone.
 */
export function updateFilterAttributes(
  svgEl: DomElement,
  spec: Partial<SVGFilterSpec>
): void {
  if ('blendMode' in spec && spec.blendMode !== undefined) {
    svgEl.querySelector('feBlend')?.setAttribute('mode', spec.blendMode);
  }

  // baseFrequency requires both X and Y when either is present so we can
  // produce a consistent "X Y" string. Read the current value as fallback.
  if ('baseFrequencyX' in spec || 'baseFrequencyY' in spec) {
    const turbEl = svgEl.querySelector('feTurbulence');
    if (turbEl) {
      // Parse current baseFrequency (format: "x y") to provide fallback values
      const currentBF = turbEl.getAttribute('baseFrequency') ?? '0 0';
      const parts = currentBF.trim().split(/\s+/);
      const currentX = parts[0] ?? '0';
      const currentY = parts[1] ?? parts[0] ?? '0';

      const newX =
        'baseFrequencyX' in spec && spec.baseFrequencyX !== undefined
          ? String(spec.baseFrequencyX)
          : currentX;
      const newY =
        'baseFrequencyY' in spec && spec.baseFrequencyY !== undefined
          ? String(spec.baseFrequencyY)
          : currentY;

      turbEl.setAttribute('baseFrequency', `${newX} ${newY}`);
    }
  }

  if ('numOctaves' in spec && spec.numOctaves !== undefined) {
    svgEl
      .querySelector('feTurbulence')
      ?.setAttribute('numOctaves', String(spec.numOctaves));
  }

  if ('seed' in spec && spec.seed !== undefined) {
    svgEl
      .querySelector('feTurbulence')
      ?.setAttribute('seed', String(spec.seed));
  }

  if ('scale' in spec && spec.scale !== undefined) {
    svgEl
      .querySelector('feDisplacementMap')
      ?.setAttribute('scale', String(spec.scale));
  }
}

// ---------------------------------------------------------------------------
// Convenience factory object (implements SVGFilterFactory interface)
// ---------------------------------------------------------------------------

export const svgFilterFactory: SVGFilterFactory = {
  buildFilterSVGString,
  updateFilterAttributes,
};

// ---------------------------------------------------------------------------
// liquidSettingsToFilterSpec
// ---------------------------------------------------------------------------

/**
 * Map a `LiquidSettings` object to an `SVGFilterSpec`.
 * `filterId` defaults to `'kiroGlassLiquidFilter'`.
 */
export function liquidSettingsToFilterSpec(
  settings: LiquidSettings,
  filterId = 'kiroGlassLiquidFilter'
): SVGFilterSpec {
  return {
    filterId,
    blendMode: settings.blendMode,
    baseFrequencyX: settings.waveDistortion.baseFrequencyX,
    baseFrequencyY: settings.waveDistortion.baseFrequencyY,
    numOctaves: settings.turbulenceOctaves,
    seed: settings.turbulenceSeed,
    scale: settings.refractionScale,
  };
}
