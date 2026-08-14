/**
 * Module 8: HotReloadDispatcher
 *
 * Listens for configuration changes from ConfigReader and dispatches
 * minimum-cost differential updates to the other modules.
 *
 * Two tasks are implemented here:
 *   8.1 — `diffConfigs`: pure function that computes a ConfigDiff between two
 *          EffectConfiguration objects, classifying each changed key into one
 *          of the five ConfigChangeCategory values.
 *   8.2 — `HotReloadDispatcher.register()`: subscribes to ConfigReader.onChange,
 *          diffs incoming configs, and routes each category to the appropriate
 *          downstream module with correct debouncing behaviour.
 */

import type * as vscode from 'vscode';
import type {
  EffectConfiguration,
  ConfigDiff,
  ConfigChangeCategory,
  InjectionPayload,
  InjectionResult,
  CSSVarMap,
  LiquidSettings,
  AnimationState,
  SVGFilterSpec,
  PlatformCapabilities,
} from './types';
import type { ConfigReader } from './configReader';
import type { StyleComputationEngine } from './styleComputationEngine';
import type { DomElement } from './svgFilterFactory';
import type { WallpaperResolver } from './wallpaperResolver';

// ---------------------------------------------------------------------------
// Dependency interfaces (stubs for modules not yet fully implemented)
// ---------------------------------------------------------------------------

/**
 * Minimal interface for the DOMInjector that HotReloadDispatcher depends on.
 * The full DOMInjector (task 9.x) will implement this.
 */
export interface IDOMInjector {
  inject(payload: InjectionPayload): Promise<InjectionResult>;
  eject(): Promise<void>;
  /** Rewrite only the `:root { }` block in the injected `<style>` element. */
  updateCSSVars(cssVarMap: CSSVarMap): Promise<void>;
  /** Update only the wallpaper div's `background-image` style. */
  updateWallpaper(uri: string | null): Promise<void>;
  /** Return the live SVG DOM element, or null if not injected. */
  getLiveSVGElement(): DomElement | null;
}

/**
 * Minimal interface for the AnimationLoop that HotReloadDispatcher depends on.
 * The full AnimationLoop (task 10.x) will implement this.
 */
export interface IAnimationLoop {
  start(svgEl: DomElement, config: LiquidSettings, frameBudgetMs: number): void;
  stop(): void;
  setSpeed(secondsPerCycle: number): void;
  getState(): AnimationState;
}

/**
 * Minimal interface for SVGFilterFactory operations needed by the dispatcher.
 */
export interface ISVGFilterFactory {
  updateFilterAttributes(svgEl: DomElement, spec: Partial<SVGFilterSpec>): void;
}

// ---------------------------------------------------------------------------
// Change category classification table (from design.md Module 8)
// ---------------------------------------------------------------------------

/**
 * Flat key → category mapping.
 * Keys that reference nested liquidSettings fields are represented with
 * dot-notation strings (e.g. 'liquidSettings.refractionScale').
 */
const KEY_CATEGORY_MAP: Readonly<Record<string, ConfigChangeCategory>> = Object.freeze({
  // Transparency mode — always MODE_CHANGE
  transparencyMode: 'MODE_CHANGE',

  // Top-level CSS-driving fields
  opacityLevel: 'CSS_VAR_CHANGE',
  blurIntensity: 'CSS_VAR_CHANGE',
  tintColor: 'CSS_VAR_CHANGE',
  noiseGranularity: 'CSS_VAR_CHANGE',

  // Wallpaper fields
  wallpaperPath: 'WALLPAPER_CHANGE',
  applyEffectsToWallpaper: 'WALLPAPER_CHANGE',

  // liquidSettings — CSS-driving sub-fields
  'liquidSettings.specularIntensity': 'CSS_VAR_CHANGE',
  'liquidSettings.ambientLightAngle': 'CSS_VAR_CHANGE',

  // liquidSettings — SVG filter sub-fields
  'liquidSettings.refractionScale': 'SVG_ATTR_CHANGE',
  'liquidSettings.waveDistortion.baseFrequencyX': 'SVG_ATTR_CHANGE',
  'liquidSettings.waveDistortion.baseFrequencyY': 'SVG_ATTR_CHANGE',
  'liquidSettings.turbulenceOctaves': 'SVG_ATTR_CHANGE',
  'liquidSettings.turbulenceSeed': 'SVG_ATTR_CHANGE',
  'liquidSettings.blendMode': 'SVG_ATTR_CHANGE',

  // liquidSettings — animation
  'liquidSettings.fluidAnimationSpeed': 'ANIMATION_CHANGE',

  // All remaining keys — safest fallback is a full MODE_CHANGE rebuild
  textShadow: 'MODE_CHANGE',
  enforceContrast: 'MODE_CHANGE',
  respectReducedMotion: 'MODE_CHANGE',
  windowsBackend: 'MODE_CHANGE',
  'liquidSettings.dynamicTinting': 'MODE_CHANGE',
});

// ---------------------------------------------------------------------------
// Task 8.1 — diffConfigs (pure function)
// ---------------------------------------------------------------------------

/**
 * Compare two fully-normalized `EffectConfiguration` objects and return a
 * `ConfigDiff` that records every changed key and its change category.
 *
 * Comparison strategy:
 *   1. Iterate all declared top-level scalar fields.
 *   2. Drill into `liquidSettings` for all sub-fields, including the nested
 *      `waveDistortion` object.
 *   3. Classify each changed key via `KEY_CATEGORY_MAP`.
 *   4. If `MODE_CHANGE` is among the categories it always remains in the set;
 *      it does NOT suppress the other categories (the dispatch logic uses the
 *      full set to decide what to do, but returns early after MODE_CHANGE).
 *
 * @param prev  Previous fully-normalized configuration.
 * @param next  New fully-normalized configuration.
 * @returns     ConfigDiff with categories, changedKeys, prev, and next.
 */
export function diffConfigs(
  prev: EffectConfiguration,
  next: EffectConfiguration
): ConfigDiff {
  const changedKeys = new Set<string>();
  const categories = new Set<ConfigChangeCategory>();

  function recordChange(key: string): void {
    changedKeys.add(key);
    const cat = KEY_CATEGORY_MAP[key];
    if (cat !== undefined) {
      categories.add(cat);
    } else {
      // Unknown key — safest default
      categories.add('MODE_CHANGE');
    }
  }

  // --- Top-level scalar fields ---
  const topLevelScalars: Array<keyof EffectConfiguration> = [
    'transparencyMode',
    'wallpaperPath',
    'applyEffectsToWallpaper',
    'opacityLevel',
    'blurIntensity',
    'tintColor',
    'noiseGranularity',
    'textShadow',
    'enforceContrast',
    'respectReducedMotion',
    'windowsBackend',
  ];

  for (const key of topLevelScalars) {
    if (prev[key] !== next[key]) {
      recordChange(key);
    }
  }

  // --- liquidSettings scalar fields ---
  const liquidScalars: Array<keyof LiquidSettings> = [
    'refractionScale',
    'turbulenceOctaves',
    'turbulenceSeed',
    'fluidAnimationSpeed',
    'ambientLightAngle',
    'dynamicTinting',
    'specularIntensity',
    'blendMode',
  ];

  for (const key of liquidScalars) {
    if ((prev.liquidSettings[key] as unknown) !== (next.liquidSettings[key] as unknown)) {
      recordChange(`liquidSettings.${key}`);
    }
  }

  // --- liquidSettings.waveDistortion (nested object) ---
  if (prev.liquidSettings.waveDistortion.baseFrequencyX !== next.liquidSettings.waveDistortion.baseFrequencyX) {
    recordChange('liquidSettings.waveDistortion.baseFrequencyX');
  }
  if (prev.liquidSettings.waveDistortion.baseFrequencyY !== next.liquidSettings.waveDistortion.baseFrequencyY) {
    recordChange('liquidSettings.waveDistortion.baseFrequencyY');
  }

  return { categories, changedKeys, prev, next };
}

// ---------------------------------------------------------------------------
// BuildPayload helper type — used by dispatch to reconstruct an InjectionPayload
// ---------------------------------------------------------------------------

/** Context captured at register() time and needed to build a full InjectionPayload. */
export interface DispatchContext {
  platformCapabilities: PlatformCapabilities;
  wallpaperResolver: WallpaperResolver;
  /** Current wallpaper URI — updated after each WALLPAPER_CHANGE dispatch. */
  wallpaperURI: string | null;
  /** Current live SVG element — updated after MODE_CHANGE rebuild. */
  liveSvgElement: DomElement | null;
  /** Frame budget in milliseconds for the animation loop (from performance tier). */
  frameBudgetMs: number;
}

// ---------------------------------------------------------------------------
// Task 8.2 — HotReloadDispatcher class
// ---------------------------------------------------------------------------

/**
 * HotReloadDispatcher subscribes to `ConfigReader.onChange`, diffs each new
 * configuration against the previous one, and dispatches targeted updates to
 * the appropriate modules — avoiding full teardown/rebuild when only a small
 * subset of the configuration changed.
 *
 * Debounce windows:
 *   - ConfigReader already debounces at 50ms (Req 2.7).  No additional debounce
 *     is applied to CSS_VAR_CHANGE, WALLPAPER_CHANGE, or ANIMATION_CHANGE here.
 *   - SVG_ATTR_CHANGE is additionally debounced at 100ms trailing-edge (Req 6.4).
 */
export class HotReloadDispatcher {
  /** Timer handle for the 100ms SVG_ATTR_CHANGE debounce. */
  private _svgDebounceTimer: ReturnType<typeof setTimeout> | undefined;

  /** Pending partial SVG spec accumulated during the debounce window. */
  private _pendingSvgSpec: Partial<SVGFilterSpec> | undefined;

  /** Disposable from the ConfigReader onChange subscription. */
  private _subscription: vscode.Disposable | undefined;

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Compute the diff between two EffectConfiguration objects.
   * Delegates to the exported `diffConfigs` pure function.
   */
  diff(prev: EffectConfiguration, next: EffectConfiguration): ConfigDiff {
    return diffConfigs(prev, next);
  }

  /**
   * Subscribe to `configReader.onChange`, diff each incoming config, and
   * dispatch targeted updates to the supplied modules.
   *
   * @param configReader    The ConfigReader to subscribe to.
   * @param injector        DOM injector (IDOMInjector interface).
   * @param svgFactory      SVG filter factory (ISVGFilterFactory interface).
   * @param styleEngine     Style computation engine.
   * @param animLoop        Animation loop (IAnimationLoop interface).
   * @param context         Stable context values (platform caps, resolver, etc.).
   * @returns               A vscode.Disposable that cancels the subscription.
   */
  register(
    configReader: ConfigReader,
    injector: IDOMInjector,
    svgFactory: ISVGFilterFactory,
    styleEngine: StyleComputationEngine,
    animLoop: IAnimationLoop,
    context: DispatchContext
  ): vscode.Disposable {
    let prevConfig = configReader.read();

    this._subscription = configReader.onChange(async (nextConfig) => {
      const configDiff = diffConfigs(prevConfig, nextConfig);
      prevConfig = nextConfig;

      if (configDiff.changedKeys.size === 0) {
        return;
      }

      await this._dispatch(configDiff, injector, svgFactory, styleEngine, animLoop, context, nextConfig);
    });

    return {
      dispose: () => this.dispose(),
    };
  }

  /**
   * Cancel the ConfigReader subscription and clear any pending debounce timer.
   */
  dispose(): void {
    this._subscription?.dispose();
    this._subscription = undefined;

    if (this._svgDebounceTimer !== undefined) {
      clearTimeout(this._svgDebounceTimer);
      this._svgDebounceTimer = undefined;
    }

    this._pendingSvgSpec = undefined;
  }

  // -------------------------------------------------------------------------
  // Private dispatch logic
  // -------------------------------------------------------------------------

  private async _dispatch(
    configDiff: ConfigDiff,
    injector: IDOMInjector,
    svgFactory: ISVGFilterFactory,
    styleEngine: StyleComputationEngine,
    animLoop: IAnimationLoop,
    ctx: DispatchContext,
    next: EffectConfiguration
  ): Promise<void> {
    const { categories, prev } = configDiff;

    // --- Req 6.2: MODE_CHANGE takes precedence — full teardown + rebuild ---
    if (categories.has('MODE_CHANGE')) {
      await this._handleModeChange(injector, animLoop, ctx, next);
      // Return early; the full rebuild subsumes all other categories.
      return;
    }

    // --- Process remaining categories (order does not matter; they are independent) ---

    // Req 6.3: CSS_VAR_CHANGE — update only CSS custom properties on :root
    if (categories.has('CSS_VAR_CHANGE')) {
      await this._handleCSSVarChange(injector, styleEngine, next);
    }

    // Req 6.4: SVG_ATTR_CHANGE — debounced 100ms, mutate live SVG attributes
    if (categories.has('SVG_ATTR_CHANGE')) {
      this._schedulesvgAttrChange(injector, svgFactory, next);
    }

    // Req 6.5: WALLPAPER_CHANGE — re-resolve URI and update wallpaper div
    if (categories.has('WALLPAPER_CHANGE')) {
      await this._handleWallpaperChange(injector, ctx, next);
    }

    // Req 6.6: ANIMATION_CHANGE — start/stop/setSpeed the animation loop
    if (categories.has('ANIMATION_CHANGE')) {
      this._handleAnimationChange(injector, animLoop, ctx, prev, next);
    }
  }

  // -------------------------------------------------------------------------
  // Category handlers
  // -------------------------------------------------------------------------

  /**
   * MODE_CHANGE: eject all injected elements and rebuild with the new config.
   * Req 6.2
   */
  private async _handleModeChange(
    injector: IDOMInjector,
    animLoop: IAnimationLoop,
    ctx: DispatchContext,
    next: EffectConfiguration
  ): Promise<void> {
    // Stop any running animation before teardown
    if (animLoop.getState() !== 'IDLE') {
      animLoop.stop();
    }

    await injector.eject();

    // Rebuild the SVG filter string only when needed for liquid mode
    let svgFilterString: string | null = null;
    if (next.transparencyMode === 'liquid') {
      // Import lazily to avoid a circular dependency at module load time
      const { liquidSettingsToFilterSpec, buildFilterSVGString } = await import('./svgFilterFactory');
      const spec = liquidSettingsToFilterSpec(next.liquidSettings);
      svgFilterString = buildFilterSVGString(spec);
    }

    // Re-resolve the wallpaper URI
    let wallpaperURI: string | null = null;
    if (next.wallpaperPath !== '') {
      const resolution = await ctx.wallpaperResolver.resolve(next.wallpaperPath);
      wallpaperURI = resolution?.uri ?? null;
    }
    ctx.wallpaperURI = wallpaperURI;

    const payload: InjectionPayload = {
      config: next,
      platformCapabilities: ctx.platformCapabilities,
      wallpaperURI,
      svgFilterString,
      cssVarMap: _computeStyleEngine(next),
    };

    const result = await injector.inject(payload);

    // Update the live SVG element reference for subsequent SVG_ATTR_CHANGE dispatches
    ctx.liveSvgElement = injector.getLiveSVGElement();

    // Restart animation if configured and injection succeeded
    if (
      result.success &&
      next.transparencyMode === 'liquid' &&
      next.liquidSettings.fluidAnimationSpeed > 0 &&
      ctx.liveSvgElement !== null
    ) {
      animLoop.start(ctx.liveSvgElement, next.liquidSettings, ctx.frameBudgetMs);
    }
  }

  /**
   * CSS_VAR_CHANGE: recompute the CSSVarMap and push it to the injector.
   * Req 6.3
   */
  private async _handleCSSVarChange(
    injector: IDOMInjector,
    styleEngine: StyleComputationEngine,
    next: EffectConfiguration
  ): Promise<void> {
    const cssVarMap = styleEngine.compute(next);
    await injector.updateCSSVars(cssVarMap);
  }

  /**
   * SVG_ATTR_CHANGE: accumulate the partial SVG spec and flush after 100ms
   * trailing-edge debounce.
   * Req 6.4
   */
  private _schedulesvgAttrChange(
    injector: IDOMInjector,
    svgFactory: ISVGFilterFactory,
    next: EffectConfiguration
  ): void {
    // Build the full SVG spec from the new liquid settings so we always
    // flush the most up-to-date values even when multiple changes arrive
    // within the debounce window.
    this._pendingSvgSpec = {
      blendMode: next.liquidSettings.blendMode,
      baseFrequencyX: next.liquidSettings.waveDistortion.baseFrequencyX,
      baseFrequencyY: next.liquidSettings.waveDistortion.baseFrequencyY,
      numOctaves: next.liquidSettings.turbulenceOctaves,
      seed: next.liquidSettings.turbulenceSeed,
      scale: next.liquidSettings.refractionScale,
    };

    if (this._svgDebounceTimer !== undefined) {
      clearTimeout(this._svgDebounceTimer);
    }

    this._svgDebounceTimer = setTimeout(() => {
      this._svgDebounceTimer = undefined;
      const spec = this._pendingSvgSpec;
      this._pendingSvgSpec = undefined;

      if (spec === undefined) {
        return;
      }

      const svgEl = injector.getLiveSVGElement();
      if (svgEl !== null) {
        svgFactory.updateFilterAttributes(svgEl, spec);
      }
    }, 100);
  }

  /**
   * WALLPAPER_CHANGE: re-resolve the wallpaper URI and update the injected div.
   * Req 6.5
   */
  private async _handleWallpaperChange(
    injector: IDOMInjector,
    ctx: DispatchContext,
    next: EffectConfiguration
  ): Promise<void> {
    let newURI: string | null = null;

    if (next.wallpaperPath !== '' && next.applyEffectsToWallpaper !== false) {
      const resolution = await ctx.wallpaperResolver.resolve(next.wallpaperPath);
      newURI = resolution?.uri ?? null;
    }

    ctx.wallpaperURI = newURI;
    await injector.updateWallpaper(newURI);
  }

  /**
   * ANIMATION_CHANGE: start, stop, or update the animation loop speed.
   * Req 6.6
   */
  private _handleAnimationChange(
    injector: IDOMInjector,
    animLoop: IAnimationLoop,
    ctx: DispatchContext,
    prev: EffectConfiguration,
    next: EffectConfiguration
  ): void {
    const newSpeed = next.liquidSettings.fluidAnimationSpeed;
    const prevSpeed = prev.liquidSettings.fluidAnimationSpeed;

    if (newSpeed === 0) {
      animLoop.stop();
    } else if (prevSpeed === 0) {
      // Transitioning from stopped → running
      const svgEl = ctx.liveSvgElement ?? injector.getLiveSVGElement();
      if (svgEl !== null) {
        animLoop.start(svgEl, next.liquidSettings, ctx.frameBudgetMs);
      }
    } else {
      // Speed changed while already running
      animLoop.setSpeed(newSpeed);
    }
  }
}

// ---------------------------------------------------------------------------
// Private helper — lazy style computation to avoid circular imports
// ---------------------------------------------------------------------------

/**
 * Compute the CSSVarMap for a given config without importing StyleComputationEngine
 * directly (avoids any future circular-dependency risk and keeps the hot path
 * allocation-light when styleEngine is not available).
 *
 * Used only in the MODE_CHANGE rebuild path where we need a cssVarMap for the
 * InjectionPayload but the styleEngine instance is not threaded through.
 * In normal operation the register() caller supplies a StyleComputationEngine.
 */
function _computeStyleEngine(config: EffectConfiguration): CSSVarMap {
  // We import the pure function directly; the class is not needed here.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { computeCSSVars } = require('./styleComputationEngine') as { computeCSSVars: (c: EffectConfiguration) => CSSVarMap };
  return computeCSSVars(config);
}
