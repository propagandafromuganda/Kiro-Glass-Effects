/**
 * Module 6: PlatformDetector
 *
 * Detects OS, GPU capabilities, and available native transparency APIs.
 * All detection is performed via Node.js built-ins available in the VS Code
 * extension host; no renderer-process access is required.
 *
 * Requirements: 9.1, 9.2, 9.3, 9.4, 9.5
 */

import * as os from 'os';
import type { PlatformCapabilities, PerformanceTier } from './types';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Parse `os.release()` into its numeric components.
 * On Windows the kernel version string is `major.minor.build` (e.g. "10.0.22621").
 * On Darwin it follows the same three-part pattern (e.g. "22.6.0").
 */
function parseOsRelease(release: string): { major: number; minor: number; build: number } {
  const parts = release.split('.').map(p => parseInt(p, 10));
  return {
    major: parts[0] ?? 0,
    minor: parts[1] ?? 0,
    build: parts[2] ?? 0,
  };
}

/**
 * Determine whether a headless / software-rendering environment is in use.
 *
 * Heuristics (all accessible from the extension host):
 *  - `LIBGL_ALWAYS_SOFTWARE=1`     → Mesa software renderer on Linux
 *  - `GALLIUM_DRIVER=softpipe|llvmpipe` → another Mesa software path
 *  - `CI=true`                     → typical CI/headless environment
 *  - Linux without `DISPLAY` and without `WAYLAND_DISPLAY` → no display server
 *
 * Returns `true` when software rendering is detected (i.e. NOT GPU accelerated).
 */
function isSoftwareRendering(platform: string): boolean {
  const env = process.env;

  if (env['LIBGL_ALWAYS_SOFTWARE'] === '1') {
    return true;
  }

  const gallium = (env['GALLIUM_DRIVER'] ?? '').toLowerCase();
  if (gallium === 'softpipe' || gallium === 'llvmpipe') {
    return true;
  }

  // CI flag — covers GitHub Actions, Azure Pipelines, CircleCI, etc.
  if (env['CI'] === 'true' || env['CI'] === '1') {
    return true;
  }

  // Linux without any display server → headless / no GPU compositing
  if (platform === 'linux') {
    const hasDisplay = Boolean(env['DISPLAY'] || env['WAYLAND_DISPLAY']);
    if (!hasDisplay) {
      return true;
    }
  }

  return false;
}

/**
 * Assign a `PerformanceTier` based on GPU acceleration status and OS.
 *
 * Conservative heuristics (VRAM detection is not accessible from Node.js):
 *  - LOW  : software rendering (no GPU)
 *  - MID  : GPU present but running on Linux (integrated GPU assumed)
 *  - HIGH : GPU present on Windows or macOS (discrete / capable integrated assumed)
 */
function assignPerformanceTier(
  gpuAccelerated: boolean,
  normalizedOs: 'windows' | 'macos' | 'linux',
): PerformanceTier {
  if (!gpuAccelerated) {
    return 'LOW';
  }
  if (normalizedOs === 'linux') {
    return 'MID';
  }
  return 'HIGH';
}

// ---------------------------------------------------------------------------
// PlatformDetector class
// ---------------------------------------------------------------------------

export class PlatformDetector {
  /**
   * Detect the current platform capabilities.
   * Pure async function — no side effects; returns a new object on every call.
   */
  async detect(): Promise<PlatformCapabilities> {
    const rawPlatform = process.platform;

    // -----------------------------------------------------------------------
    // 1. OS normalisation
    // -----------------------------------------------------------------------
    let normalizedOs: 'windows' | 'macos' | 'linux';
    if (rawPlatform === 'win32') {
      normalizedOs = 'windows';
    } else if (rawPlatform === 'darwin') {
      normalizedOs = 'macos';
    } else {
      normalizedOs = 'linux';
    }

    // -----------------------------------------------------------------------
    // 2. Windows version (Mica / Acrylic support)
    //    os.release() on Windows returns the NT kernel version: major.minor.build
    //    e.g. "10.0.22621" for Windows 11 22H2
    // -----------------------------------------------------------------------
    let windowsVersion: { major: number; build: number } | undefined;
    let supportsMica = false;
    let supportsAcrylic = false;
    let supportsTransparent = false;
    let supportsVibrancy = false;

    if (normalizedOs === 'windows') {
      const parsed = parseOsRelease(os.release());
      windowsVersion = { major: parsed.major, build: parsed.build };

      // Windows 11 22H2 (build 22621) or later → Mica available
      // Requirements 9.1
      if (parsed.build >= 22621) {
        supportsMica = true;
      }

      // Windows 10 1803 (build 17134) or later → Acrylic available
      // Requirements 9.2
      if (parsed.build >= 17134) {
        supportsAcrylic = true;
        supportsTransparent = true;
      }
    }

    // -----------------------------------------------------------------------
    // 3. macOS vibrancy support
    //    Darwin kernel 18.0.0+ corresponds to macOS 10.14 (Mojave), which
    //    introduced the NSVisualEffectView vibrancy API used by Electron.
    //    Requirements 9.3
    // -----------------------------------------------------------------------
    if (normalizedOs === 'macos') {
      const parsed = parseOsRelease(os.release());
      if (parsed.major >= 18) {
        supportsVibrancy = true;
      }
      // macOS supports BrowserWindow transparent unconditionally
      supportsTransparent = true;
    }

    // -----------------------------------------------------------------------
    // 4. Linux: transparent attempt is always true; all other flags false
    //    Requirements 9.4
    // -----------------------------------------------------------------------
    if (normalizedOs === 'linux') {
      supportsTransparent = true;
    }

    // -----------------------------------------------------------------------
    // 5. GPU acceleration detection
    //    True GPU VRAM detection requires renderer-process access which is not
    //    available in the extension host, so we use conservative env heuristics.
    //    Requirements 9.5
    // -----------------------------------------------------------------------
    const gpuAccelerated = !isSoftwareRendering(rawPlatform);

    // -----------------------------------------------------------------------
    // 6. Performance tier
    //    Requirements 9.5
    // -----------------------------------------------------------------------
    const performanceTier = assignPerformanceTier(gpuAccelerated, normalizedOs);

    // -----------------------------------------------------------------------
    // 7. Electron version
    // -----------------------------------------------------------------------
    const electronVersion = process.versions['electron'] ?? 'unknown';

    return {
      os: normalizedOs,
      windowsVersion,
      electronVersion,
      gpuAccelerated,
      performanceTier,
      supportsVibrancy,
      supportsMica,
      supportsAcrylic,
      supportsTransparent,
    };
  }
}

// ---------------------------------------------------------------------------
// Convenience standalone function
// ---------------------------------------------------------------------------

/**
 * Standalone convenience wrapper around `PlatformDetector.detect()`.
 * Useful for one-shot calls from extension.ts without instantiating the class.
 */
export async function detectPlatform(): Promise<PlatformCapabilities> {
  return new PlatformDetector().detect();
}
