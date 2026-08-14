/**
 * Shared TypeScript interfaces and types for kiro-glass-effects.
 * All modules import from this single barrel.
 */

// ---------------------------------------------------------------------------
// Module 1: ConfigReader
// ---------------------------------------------------------------------------

export interface LiquidSettings {
  readonly refractionScale: number;       // [0.0, 120.0], default 55.0
  readonly waveDistortion: {
    readonly baseFrequencyX: number;      // [0.001, 0.1]
    readonly baseFrequencyY: number;      // [0.001, 0.1]
  };
  readonly turbulenceOctaves: number;     // [1, 6], default 2
  readonly turbulenceSeed: number;        // [0, 9999], default 8
  readonly fluidAnimationSpeed: number;   // [0.0, 5.0] seconds/cycle, default 0.0
  readonly ambientLightAngle: number;     // [0, 360] degrees, default 135
  readonly dynamicTinting: boolean;
  readonly specularIntensity: number;     // [0.0, 1.0], default 0.87
  readonly blendMode: 'screen' | 'normal' | 'overlay' | 'soft-light' | 'multiply';
}

export interface EffectConfiguration {
  readonly transparencyMode: 'none' | 'pure' | 'frosted' | 'liquid';
  readonly wallpaperPath: string;
  readonly applyEffectsToWallpaper: boolean;
  readonly opacityLevel: number;          // [0.0, 1.0], default 0.85
  readonly blurIntensity: number;         // [0, 30] px, default 8
  readonly tintColor: string;             // CSS color, default 'rgba(255,255,255,0.03)'
  readonly noiseGranularity: number;      // [0.0, 1.0], default 0.15
  readonly textShadow: 'auto' | 'on' | 'off';
  readonly enforceContrast: boolean;
  readonly respectReducedMotion: boolean;
  readonly windowsBackend: 'auto' | 'mica' | 'acrylic' | 'transparent' | 'none';
  readonly liquidSettings: LiquidSettings;
}

// ---------------------------------------------------------------------------
// Module 2: StyleComputationEngine
// ---------------------------------------------------------------------------

export interface CSSVarMap {
  '--kg-opacity': string;
  '--kg-blur': string;
  '--kg-tint': string;
  '--kg-noise-opacity': string;
  '--kg-specular-alpha': string;
  '--kg-shadow-offset-x': string;
  '--kg-shadow-offset-y': string;
  [key: string]: string;
}

// ---------------------------------------------------------------------------
// Module 3: SVGFilterFactory
// ---------------------------------------------------------------------------

export interface SVGFilterSpec {
  readonly filterId: string;
  readonly blendMode: string;
  readonly baseFrequencyX: number;
  readonly baseFrequencyY: number;
  readonly numOctaves: number;
  readonly seed: number;
  readonly scale: number;
}

// ---------------------------------------------------------------------------
// Module 5: AnimationLoop
// ---------------------------------------------------------------------------

export type AnimationState = 'IDLE' | 'RUNNING' | 'PAUSED';

// ---------------------------------------------------------------------------
// Module 6: PlatformDetector
// ---------------------------------------------------------------------------

export type PerformanceTier = 'HIGH' | 'MID' | 'LOW';

export interface PlatformCapabilities {
  readonly os: 'windows' | 'macos' | 'linux';
  readonly windowsVersion?: { readonly major: number; readonly build: number };
  readonly electronVersion: string;
  readonly gpuAccelerated: boolean;
  readonly performanceTier: PerformanceTier;
  readonly supportsVibrancy: boolean;     // macOS only
  readonly supportsMica: boolean;         // Windows 11 22H2+
  readonly supportsAcrylic: boolean;      // Windows 10 1803+
  readonly supportsTransparent: boolean;  // general BrowserWindow transparent
}

// ---------------------------------------------------------------------------
// Module 4: DOMInjector
// ---------------------------------------------------------------------------

export interface InjectionPayload {
  readonly config: EffectConfiguration;
  readonly platformCapabilities: PlatformCapabilities;
  readonly wallpaperURI: string | null;
  readonly svgFilterString: string | null;  // null when mode !== 'liquid'
  readonly cssVarMap: CSSVarMap;
}

export interface InjectionResult {
  readonly success: boolean;
  readonly injectedTargets: readonly string[];
  readonly errors: readonly string[];
}

// ---------------------------------------------------------------------------
// Module 7: WallpaperResolver
// ---------------------------------------------------------------------------

export interface WallpaperResolution {
  readonly uri: string;             // vscode-file:// or data: URI
  readonly mimeType: string;        // e.g., 'image/png'
  readonly fileSizeBytes: number;
  readonly strategy: 'vscode-file' | 'data-uri';
}

// ---------------------------------------------------------------------------
// Module 8: HotReloadDispatcher
// ---------------------------------------------------------------------------

export type ConfigChangeCategory =
  | 'MODE_CHANGE'
  | 'CSS_VAR_CHANGE'
  | 'SVG_ATTR_CHANGE'
  | 'WALLPAPER_CHANGE'
  | 'ANIMATION_CHANGE';

export interface ConfigDiff {
  readonly categories: Set<ConfigChangeCategory>;
  readonly changedKeys: Set<string>;
  readonly prev: EffectConfiguration;
  readonly next: EffectConfiguration;
}

// ---------------------------------------------------------------------------
// Module 10: PerformanceMonitor
// ---------------------------------------------------------------------------

export interface FrameMetrics {
  readonly lastFrameMs: number;
  readonly rollingAverageMs: number;    // 30-frame window
  readonly sustainedHighCount: number;  // frames with avg > 50ms
}

export type DegradationStep =
  | 'REDUCE_FRAME_RATE'
  | 'DISABLE_ANIMATION'
  | 'REDUCE_OCTAVES'
  | 'DEMOTE_PANEL_TO_FROSTED'
  | 'DEMOTE_ALL_TO_FROSTED';
