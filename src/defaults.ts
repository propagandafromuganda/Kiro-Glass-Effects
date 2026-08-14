/**
 * Frozen default configuration for kiro-glass-effects.
 * All modules that need fallback values should import from here.
 */

import type { EffectConfiguration } from './types';

export const DEFAULTS: EffectConfiguration = Object.freeze({
  transparencyMode: 'none',
  wallpaperPath: '',
  applyEffectsToWallpaper: true,
  opacityLevel: 0.85,
  blurIntensity: 8,
  tintColor: 'rgba(255, 255, 255, 0.03)',
  noiseGranularity: 0.15,
  textShadow: 'auto',
  enforceContrast: true,
  respectReducedMotion: true,
  windowsBackend: 'auto',
  liquidSettings: Object.freeze({
    refractionScale: 55.0,
    waveDistortion: Object.freeze({
      baseFrequencyX: 0.009,
      baseFrequencyY: 0.011,
    }),
    turbulenceOctaves: 2,
    turbulenceSeed: 8,
    fluidAnimationSpeed: 0.0,
    ambientLightAngle: 135,
    dynamicTinting: true,
    specularIntensity: 0.87,
    blendMode: 'screen',
  }),
} as const) satisfies EffectConfiguration;
