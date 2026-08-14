/**
 * extension.ts — Kiro Glass Effects entry point.
 *
 * Implements the activate() / deactivate() lifecycle by wiring all eleven
 * modules together in the order prescribed by the design's activation
 * sequence algorithm.
 *
 * Requirements: 1.1, 1.2, 1.3, 1.4, 1.5
 */

import * as vscode from 'vscode';
import { ConfigReader } from './configReader';
import { PlatformDetector } from './platformDetector';
import { WallpaperResolver } from './wallpaperResolver';
import { buildFilterSVGString, liquidSettingsToFilterSpec, svgFilterFactory } from './svgFilterFactory';
import { StyleComputationEngine } from './styleComputationEngine';
import { DOMInjector } from './domInjector';
import { AnimationLoop } from './animationLoop';
import { PerformanceMonitor } from './performanceMonitor';
import { HotReloadDispatcher, DispatchContext } from './hotReloadDispatcher';
import { SettingsWebViewImpl } from './settingsWebView';
import { CommandRegistrar } from './commandRegistrar';
import type { InjectionPayload } from './types';

// ---------------------------------------------------------------------------
// Frame budget lookup (from design.md Performance Tier thresholds)
// ---------------------------------------------------------------------------

const FRAME_BUDGETS: Record<string, number> = {
  HIGH: 16.6,
  MID: 33.3,
  LOW: 16.6,
};

// ---------------------------------------------------------------------------
// Module-level references so deactivate() can access them
// ---------------------------------------------------------------------------

let _domInjector: DOMInjector | undefined;
let _animLoop: AnimationLoop | undefined;

// ---------------------------------------------------------------------------
// activate
// ---------------------------------------------------------------------------

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // ── Step 1: Create output channel ────────────────────────────────────────
  const channel = vscode.window.createOutputChannel('Kiro Glass Effects');

  try {
    // ── Step 2: ConfigReader ─────────────────────────────────────────────────
    const configReader = new ConfigReader(channel);
    const watcherDisposable = configReader.startWatching();
    context.subscriptions.push(watcherDisposable);

    // ── Step 3: Initial config ────────────────────────────────────────────────
    const config = configReader.read();

    // ── Step 4: PlatformDetector ──────────────────────────────────────────────
    const platformDetector = new PlatformDetector();
    const platformCaps = await platformDetector.detect();

    // ── Step 5: WallpaperResolver ─────────────────────────────────────────────
    const wallpaperResolver = new WallpaperResolver(channel);

    // ── Step 6: Resolve wallpaper ─────────────────────────────────────────────
    let wallpaperURI: string | null = null;
    if (config.wallpaperPath !== '') {
      const resolution = await wallpaperResolver.resolve(config.wallpaperPath);
      wallpaperURI = resolution?.uri ?? null;
    }

    // ── Step 7: SVGFilterFactory (use the singleton) ──────────────────────────
    // svgFilterFactory is the exported singleton object; it satisfies ISVGFilterFactory.

    // ── Step 8: Build SVG filter string (liquid mode only) ────────────────────
    let svgFilterString: string | null = null;
    if (config.transparencyMode === 'liquid') {
      const spec = liquidSettingsToFilterSpec(config.liquidSettings);
      svgFilterString = buildFilterSVGString(spec);
    }

    // ── Step 9: StyleComputationEngine ────────────────────────────────────────
    const styleEngine = new StyleComputationEngine();
    const cssVarMap = styleEngine.compute(config);

    // ── Step 10: DOMInjector ──────────────────────────────────────────────────
    const domInjector = new DOMInjector(channel, context);
    _domInjector = domInjector;

    // ── Step 11: Inject ────────────────────────────────────────────────────────
    const payload: InjectionPayload = {
      config,
      platformCapabilities: platformCaps,
      wallpaperURI,
      svgFilterString,
      cssVarMap,
    };

    const injectionResult = await domInjector.inject(payload);

    if (!injectionResult.success) {
      // Log all errors
      for (const err of injectionResult.errors) {
        channel.appendLine(`[Kiro Glass] Injection failed: ${err}`);
      }
      // Inform the user but keep the extension active so repair commands work
      void vscode.window.showInformationMessage(
        "Kiro Glass Effects could not apply effects. Run 'Repair Workbench Files' to retry."
      );
      // Still fall through to register commands (user needs repairInstallation)
    }

    // ── Step 12: AnimationLoop ────────────────────────────────────────────────
    const animLoop = new AnimationLoop();
    _animLoop = animLoop;

    // ── Step 13: PerformanceMonitor ───────────────────────────────────────────
    const frameBudgetMs = FRAME_BUDGETS[platformCaps.performanceTier] ?? 16.6;
    const perfMonitor = new PerformanceMonitor(platformCaps.performanceTier, channel);

    // ── Step 14: Wire PerformanceMonitor → AnimationLoop ─────────────────────
    // When DISABLE_ANIMATION fires, stop the animation loop.
    const degradationDisposable = perfMonitor.onDegradationRequired((step) => {
      if (step === 'DISABLE_ANIMATION') {
        animLoop.stop();
      }
    });

    // ── Step 15: Octave advisory ──────────────────────────────────────────────
    perfMonitor.checkOctaveAdvisory(config.liquidSettings.turbulenceOctaves);

    // ── Step 16: Wire AnimationLoop → PerformanceMonitor ─────────────────────
    animLoop.setPerformanceMonitor(perfMonitor);

    // ── Step 17: Start AnimationLoop if applicable ────────────────────────────
    if (
      injectionResult.success &&
      config.transparencyMode === 'liquid' &&
      config.liquidSettings.fluidAnimationSpeed > 0
    ) {
      // In the file-patch model, getLiveSVGElement() returns null — the animation
      // will wire up on the next RAF tick once the injected script sets up the DOM.
      // We pass null as AnimElement; AnimationLoop is designed to handle this.
      animLoop.start(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        null as any,
        config.liquidSettings,
        frameBudgetMs
      );
    }

    // ── Step 18: HotReloadDispatcher ──────────────────────────────────────────
    const hotReloadDispatcher = new HotReloadDispatcher();

    // ── Step 19: Build DispatchContext ────────────────────────────────────────
    const dispatchContext: DispatchContext = {
      platformCapabilities: platformCaps,
      wallpaperResolver,
      wallpaperURI,
      liveSvgElement: null,   // file-patch model; SVG lives in renderer process
      frameBudgetMs,
    };

    // ── Step 20: Register HotReloadDispatcher ─────────────────────────────────
    const hotReloadDisposable = hotReloadDispatcher.register(
      configReader,
      domInjector,
      svgFilterFactory,
      styleEngine,
      animLoop,
      dispatchContext
    );
    context.subscriptions.push(hotReloadDisposable);

    // ── Step 21: SettingsWebView ──────────────────────────────────────────────
    const settingsWebView = new SettingsWebViewImpl(channel, configReader, perfMonitor);

    // ── Step 22: CommandRegistrar ─────────────────────────────────────────────
    const commandRegistrar = new CommandRegistrar(channel);

    // ── Step 23: Register all commands ───────────────────────────────────────
    commandRegistrar.registerAll(context, domInjector, settingsWebView);

    // ── Step 24: Push all remaining disposables ───────────────────────────────
    context.subscriptions.push(
      // Output channel
      { dispose: () => channel.dispose() },
      // Performance monitor degradation handler
      degradationDisposable,
      // AnimationLoop cleanup
      { dispose: () => animLoop.dispose() },
      // PerformanceMonitor cleanup
      { dispose: () => perfMonitor.dispose() },
      // SettingsWebView cleanup
      { dispose: () => settingsWebView.dispose() }
    );

    channel.appendLine('[Kiro Glass] Extension activated successfully.');

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    channel.appendLine(`[Kiro Glass] Activation error: ${message}`);
    void vscode.window.showErrorMessage(
      `Kiro Glass Effects failed to activate: ${message}`
    );
    // The extension host process must not crash — we swallow the error here.
    // All disposables already pushed to context.subscriptions will be cleaned
    // up by VS Code when the extension is deactivated.
  }
}

// ---------------------------------------------------------------------------
// deactivate
// ---------------------------------------------------------------------------

export function deactivate(): void {
  // eject() is async but deactivate() must be synchronous — fire and forget.
  // VS Code gives approximately 5 seconds before force-killing the host.
  _domInjector?.eject().catch(() => { /* ignore */ });
  _animLoop?.dispose();
}
