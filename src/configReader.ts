/**
 * Module 1: ConfigReader
 *
 * Reads, normalizes, and exposes the full `kiroGlass.*` configuration namespace.
 * The `normalize` function is exported as a pure function with no VS Code dependency
 * so it can be unit-tested and property-tested in isolation.
 */

import * as vscode from 'vscode';
import type { EffectConfiguration, LiquidSettings } from './types';
import { DEFAULTS } from './defaults';

// ---------------------------------------------------------------------------
// CSS color validation — pure, no DOM required
// ---------------------------------------------------------------------------

/**
 * Accepted named CSS colors (subset of the full list; covers the most common
 * values users are likely to type). The validation is intentionally liberal —
 * we accept the token format and rely on the browser to render it correctly.
 */
const CSS_NAMED_COLOR_RE =
  /^(?:transparent|currentcolor|inherit|initial|unset|revert|aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgray|darkgreen|darkgrey|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategray|darkslategrey|darkturquoise|darkviolet|deeppink|deepskyblue|dimgray|dimgrey|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gray|green|greenyellow|grey|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgray|lightgreen|lightgrey|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategray|lightslategrey|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategray|slategrey|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen)$/i;

/** #RGB, #RRGGBB, #RGBA, #RRGGBBAA */
const CSS_HEX_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** rgb(...) / rgba(...) — allows integers and decimals, optional % */
const CSS_RGB_RE =
  /^rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?(?:\s*,\s*[\d.]+%?)?\s*\)$/i;

/** hsl(...) / hsla(...) */
const CSS_HSL_RE =
  /^hsla?\(\s*[\d.]+(?:deg|rad|grad|turn)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%(?:\s*,\s*[\d.]+%?)?\s*\)$/i;

/** Modern space-separated syntax: rgb(R G B / A) and hsl(H S% L% / A) */
const CSS_MODERN_RE =
  /^(?:rgba?|hsla?)\(\s*[\d.]+(?:deg|rad|grad|turn)?%?\s+[\d.]+%?\s+[\d.]+%?(?:\s*\/\s*[\d.]+%?)?\s*\)$/i;

export function isValidCSSColor(value: string): boolean {
  const s = value.trim();
  if (!s) return false;
  return (
    CSS_HEX_RE.test(s) ||
    CSS_RGB_RE.test(s) ||
    CSS_HSL_RE.test(s) ||
    CSS_MODERN_RE.test(s) ||
    CSS_NAMED_COLOR_RE.test(s)
  );
}

// ---------------------------------------------------------------------------
// Clamping helpers
// ---------------------------------------------------------------------------

function clamp(value: number, min: number, max: number): number {
  if (!isFinite(value) || isNaN(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function clampInt(value: number, min: number, max: number): number {
  return Math.floor(clamp(value, min, max));
}

// ---------------------------------------------------------------------------
// Enum-check helper
// ---------------------------------------------------------------------------

function enumCheck<T extends string>(
  value: unknown,
  allowed: readonly T[],
  defaultValue: T,
  log?: (corrected: T) => void
): T {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  if (log) log(defaultValue);
  return defaultValue;
}

// ---------------------------------------------------------------------------
// Pure normalize function (exported for testing)
// ---------------------------------------------------------------------------

/**
 * Normalization log entry — describes a single corrected value.
 */
export interface NormalizationCorrection {
  readonly field: string;
  readonly originalValue: unknown;
  readonly correctedValue: unknown;
}

/**
 * Normalizes an arbitrary raw configuration object into a complete, valid
 * `EffectConfiguration`. This function is pure: it has no side effects and
 * does not depend on any VS Code API.
 *
 * @param raw    - The raw object read from `vscode.workspace.getConfiguration`.
 *                 May be partial or contain invalid values.
 * @param defaults - The canonical defaults to merge missing/invalid values from.
 * @param corrections - Optional array to push correction records into (for logging).
 * @returns A fully normalized `EffectConfiguration`.
 */
export function normalize(
  raw: Record<string, unknown>,
  defaults: EffectConfiguration,
  corrections?: NormalizationCorrection[]
): EffectConfiguration {
  function record(field: string, originalValue: unknown, correctedValue: unknown): void {
    corrections?.push({ field, originalValue, correctedValue });
  }

  function getNum(key: string, fallback: number): number {
    const v = raw[key];
    return typeof v === 'number' ? v : fallback;
  }

  function getBool(key: string, fallback: boolean): boolean {
    const v = raw[key];
    return typeof v === 'boolean' ? v : fallback;
  }

  function getStr(key: string, fallback: string): string {
    const v = raw[key];
    return typeof v === 'string' ? v : fallback;
  }

  // --- Top-level numeric fields ---
  const rawOpacity = getNum('opacityLevel', defaults.opacityLevel);
  const opacityLevel = clamp(rawOpacity, 0.0, 1.0);
  if (opacityLevel !== rawOpacity) record('opacityLevel', rawOpacity, opacityLevel);

  const rawBlur = getNum('blurIntensity', defaults.blurIntensity);
  const blurIntensity = clampInt(rawBlur, 0, 30);
  if (blurIntensity !== rawBlur) record('blurIntensity', rawBlur, blurIntensity);

  const rawNoise = getNum('noiseGranularity', defaults.noiseGranularity);
  const noiseGranularity = clamp(rawNoise, 0.0, 1.0);
  if (noiseGranularity !== rawNoise) record('noiseGranularity', rawNoise, noiseGranularity);

  // --- Enum fields ---
  const TRANSPARENCY_MODES = ['none', 'pure', 'frosted', 'liquid'] as const;
  const rawTransparencyMode = getStr('transparencyMode', defaults.transparencyMode);
  const transparencyMode = enumCheck(
    rawTransparencyMode,
    TRANSPARENCY_MODES,
    defaults.transparencyMode,
    (v) => record('transparencyMode', rawTransparencyMode, v)
  );

  const TEXT_SHADOW_MODES = ['auto', 'on', 'off'] as const;
  const rawTextShadow = getStr('textShadow', defaults.textShadow);
  const textShadow = enumCheck(
    rawTextShadow,
    TEXT_SHADOW_MODES,
    defaults.textShadow,
    (v) => record('textShadow', rawTextShadow, v)
  );

  const WINDOWS_BACKENDS = ['auto', 'mica', 'acrylic', 'transparent', 'none'] as const;
  const rawWindowsBackend = getStr('windowsBackend', defaults.windowsBackend);
  const windowsBackend = enumCheck(
    rawWindowsBackend,
    WINDOWS_BACKENDS,
    defaults.windowsBackend,
    (v) => record('windowsBackend', rawWindowsBackend, v)
  );

  // --- CSS color field ---
  const rawTintColor = getStr('tintColor', defaults.tintColor);
  const tintColor = isValidCSSColor(rawTintColor)
    ? rawTintColor
    : (() => {
        record('tintColor', rawTintColor, defaults.tintColor);
        return defaults.tintColor;
      })();

  // --- Boolean fields ---
  const applyEffectsToWallpaper = getBool('applyEffectsToWallpaper', defaults.applyEffectsToWallpaper);
  const enforceContrast = getBool('enforceContrast', defaults.enforceContrast);
  const respectReducedMotion = getBool('respectReducedMotion', defaults.respectReducedMotion);

  // --- wallpaperPath ---
  const wallpaperPath = getStr('wallpaperPath', defaults.wallpaperPath);

  // --- liquidSettings: deep-merge partial object over defaults ---
  const rawLiquid: Record<string, unknown> =
    raw['liquidSettings'] !== null &&
    typeof raw['liquidSettings'] === 'object' &&
    !Array.isArray(raw['liquidSettings'])
      ? (raw['liquidSettings'] as Record<string, unknown>)
      : {};

  function getLiquidNum(key: string, fallback: number): number {
    const v = rawLiquid[key];
    return typeof v === 'number' ? v : fallback;
  }

  const rawLiquidWD: Record<string, unknown> =
    rawLiquid['waveDistortion'] !== null &&
    typeof rawLiquid['waveDistortion'] === 'object' &&
    !Array.isArray(rawLiquid['waveDistortion'])
      ? (rawLiquid['waveDistortion'] as Record<string, unknown>)
      : {};

  function getWDNum(key: string, fallback: number): number {
    const v = rawLiquidWD[key];
    return typeof v === 'number' ? v : fallback;
  }

  const rawRefraction = getLiquidNum('refractionScale', defaults.liquidSettings.refractionScale);
  const refractionScale = clamp(rawRefraction, 0.0, 120.0);
  if (refractionScale !== rawRefraction) record('liquidSettings.refractionScale', rawRefraction, refractionScale);

  const rawBFX = getWDNum('baseFrequencyX', defaults.liquidSettings.waveDistortion.baseFrequencyX);
  const baseFrequencyX = clamp(rawBFX, 0.001, 0.1);
  if (baseFrequencyX !== rawBFX) record('liquidSettings.waveDistortion.baseFrequencyX', rawBFX, baseFrequencyX);

  const rawBFY = getWDNum('baseFrequencyY', defaults.liquidSettings.waveDistortion.baseFrequencyY);
  const baseFrequencyY = clamp(rawBFY, 0.001, 0.1);
  if (baseFrequencyY !== rawBFY) record('liquidSettings.waveDistortion.baseFrequencyY', rawBFY, baseFrequencyY);

  const rawOctaves = getLiquidNum('turbulenceOctaves', defaults.liquidSettings.turbulenceOctaves);
  const turbulenceOctaves = clampInt(rawOctaves, 1, 6);
  if (turbulenceOctaves !== rawOctaves) record('liquidSettings.turbulenceOctaves', rawOctaves, turbulenceOctaves);

  const rawSeed = getLiquidNum('turbulenceSeed', defaults.liquidSettings.turbulenceSeed);
  const turbulenceSeed = clampInt(rawSeed, 0, 9999);
  if (turbulenceSeed !== rawSeed) record('liquidSettings.turbulenceSeed', rawSeed, turbulenceSeed);

  const rawAnimSpeed = getLiquidNum('fluidAnimationSpeed', defaults.liquidSettings.fluidAnimationSpeed);
  const fluidAnimationSpeed = clamp(rawAnimSpeed, 0.0, 5.0);
  if (fluidAnimationSpeed !== rawAnimSpeed) record('liquidSettings.fluidAnimationSpeed', rawAnimSpeed, fluidAnimationSpeed);

  const rawAngle = getLiquidNum('ambientLightAngle', defaults.liquidSettings.ambientLightAngle);
  const ambientLightAngle = clampInt(rawAngle, 0, 360);
  if (ambientLightAngle !== rawAngle) record('liquidSettings.ambientLightAngle', rawAngle, ambientLightAngle);

  const rawSpecular = getLiquidNum('specularIntensity', defaults.liquidSettings.specularIntensity);
  const specularIntensity = clamp(rawSpecular, 0.0, 1.0);
  if (specularIntensity !== rawSpecular) record('liquidSettings.specularIntensity', rawSpecular, specularIntensity);

  const rawDynamicTinting =
    typeof rawLiquid['dynamicTinting'] === 'boolean'
      ? rawLiquid['dynamicTinting']
      : defaults.liquidSettings.dynamicTinting;

  const BLEND_MODES = ['screen', 'normal', 'overlay', 'soft-light', 'multiply'] as const;
  const rawBlendMode = typeof rawLiquid['blendMode'] === 'string'
    ? rawLiquid['blendMode']
    : defaults.liquidSettings.blendMode;
  const blendMode = enumCheck(
    rawBlendMode,
    BLEND_MODES,
    defaults.liquidSettings.blendMode,
    (v) => record('liquidSettings.blendMode', rawBlendMode, v)
  );

  const liquidSettings: LiquidSettings = {
    refractionScale,
    waveDistortion: { baseFrequencyX, baseFrequencyY },
    turbulenceOctaves,
    turbulenceSeed,
    fluidAnimationSpeed,
    ambientLightAngle,
    dynamicTinting: rawDynamicTinting,
    specularIntensity,
    blendMode,
  };

  return {
    transparencyMode,
    wallpaperPath,
    applyEffectsToWallpaper,
    opacityLevel,
    blurIntensity,
    tintColor,
    noiseGranularity,
    textShadow,
    enforceContrast,
    respectReducedMotion,
    windowsBackend,
    liquidSettings,
  };
}

// ---------------------------------------------------------------------------
// ConfigReader class
// ---------------------------------------------------------------------------

export class ConfigReader {
  private readonly _channel: vscode.OutputChannel;
  private _current: EffectConfiguration;
  private _handlers: Set<(config: EffectConfiguration) => void> = new Set();
  private _debounceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(channel: vscode.OutputChannel) {
    this._channel = channel;
    this._current = this._readAndNormalize();
  }

  /**
   * Returns the current fully normalized `EffectConfiguration`.
   */
  read(): EffectConfiguration {
    return this._current;
  }

  /**
   * Registers a handler that is called (with 50ms trailing-edge debounce)
   * whenever any `kiroGlass.*` setting changes. Returns a `Disposable`.
   */
  onChange(handler: (config: EffectConfiguration) => void): vscode.Disposable {
    this._handlers.add(handler);
    return new vscode.Disposable(() => {
      this._handlers.delete(handler);
    });
  }

  /**
   * Subscribes to VS Code configuration change events and starts the
   * debounced emit pipeline. Call this once during extension activation
   * and push the returned `Disposable` to `context.subscriptions`.
   */
  startWatching(): vscode.Disposable {
    const subscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('kiroGlass')) return;
      this._scheduleEmit();
    });
    return subscription;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private _readAndNormalize(): EffectConfiguration {
    const cfg = vscode.workspace.getConfiguration('kiroGlass');

    // Flatten the vscode WorkspaceConfiguration into a plain Record
    const raw: Record<string, unknown> = {
      transparencyMode: cfg.get('transparencyMode'),
      wallpaperPath: cfg.get('wallpaperPath'),
      applyEffectsToWallpaper: cfg.get('applyEffectsToWallpaper'),
      opacityLevel: cfg.get('opacityLevel'),
      blurIntensity: cfg.get('blurIntensity'),
      tintColor: cfg.get('tintColor'),
      noiseGranularity: cfg.get('noiseGranularity'),
      textShadow: cfg.get('textShadow'),
      enforceContrast: cfg.get('enforceContrast'),
      respectReducedMotion: cfg.get('respectReducedMotion'),
      windowsBackend: cfg.get('windowsBackend'),
      liquidSettings: cfg.get('liquidSettings'),
    };

    const corrections: NormalizationCorrection[] = [];
    const result = normalize(raw, DEFAULTS, corrections);

    // Log any corrections
    for (const c of corrections) {
      this._channel.appendLine(
        `[Kiro Glass] Config correction — "${c.field}": ` +
          `${JSON.stringify(c.originalValue)} → ${JSON.stringify(c.correctedValue)}`
      );
    }

    return result;
  }

  private _scheduleEmit(): void {
    if (this._debounceTimer !== undefined) {
      clearTimeout(this._debounceTimer);
    }
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = undefined;
      this._current = this._readAndNormalize();
      for (const handler of this._handlers) {
        try {
          handler(this._current);
        } catch (err) {
          this._channel.appendLine(
            `[Kiro Glass] ConfigReader onChange handler threw: ${String(err)}`
          );
        }
      }
    }, 50);
  }
}
