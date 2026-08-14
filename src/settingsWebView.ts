/**
 * Module 11: SettingsWebView
 *
 * Provides a visual WebView settings panel with sliders, color pickers,
 * dropdowns, and toggles for all `kiroGlass.*` settings. Writes changes
 * directly to VS Code user settings in real time, triggering the hot-reload
 * pipeline. Displays the current PerformanceTier and a GPU load estimate.
 *
 * Satisfies: Requirements 12.1 – 12.5
 */

import * as vscode from 'vscode';
import * as path from 'path';
import type { EffectConfiguration, PerformanceTier } from './types';

// ---------------------------------------------------------------------------
// Exported interface
// ---------------------------------------------------------------------------

export interface SettingsWebView {
  show(context: vscode.ExtensionContext): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// deepSet helper (extension-host side)
// ---------------------------------------------------------------------------

/**
 * Returns a new object with a deeply-nested value set at the given dot-path.
 * Does not mutate the original object.
 *
 * Example: deepSet({ a: { b: 1 } }, 'a.b', 2) → { a: { b: 2 } }
 */
function deepSet(obj: Record<string, unknown>, dotPath: string, value: unknown): Record<string, unknown> {
  const keys = dotPath.split('.');
  const result: Record<string, unknown> = { ...obj };
  let cursor: Record<string, unknown> = result;

  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i];
    const existing = cursor[key];
    const next: Record<string, unknown> =
      existing !== null && typeof existing === 'object' && !Array.isArray(existing)
        ? { ...(existing as Record<string, unknown>) }
        : {};
    cursor[key] = next;
    cursor = next;
  }

  cursor[keys[keys.length - 1]] = value;
  return result;
}

// ---------------------------------------------------------------------------
// SettingsWebViewImpl class
// ---------------------------------------------------------------------------

export class SettingsWebViewImpl implements SettingsWebView {
  private _panel: vscode.WebviewPanel | undefined;
  private _disposables: vscode.Disposable[] = [];

  constructor(
    private readonly _outputChannel: vscode.OutputChannel,
    private readonly _configReader: { read(): EffectConfiguration },
    private readonly _performanceMonitor: { getTier(): PerformanceTier }
  ) {}

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  show(context: vscode.ExtensionContext): void {
    // Reuse existing panel if already open
    if (this._panel) {
      this._panel.reveal();
      return;
    }

    this._panel = vscode.window.createWebviewPanel(
      'kiroGlassSettings',
      'Kiro Glass Effects Settings',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    this._panel.webview.html = this._buildHTML();

    // Push initial state to the webview once it is ready
    const config = this._configReader.read();
    const tier = this._performanceMonitor.getTier();
    void this._panel.webview.postMessage({ command: 'setConfig', config });
    void this._panel.webview.postMessage({ command: 'setTier', tier });

    // Handle messages from the webview
    const msgDisposable = this._panel.webview.onDidReceiveMessage(
      async (message: { command: string; key?: string; value?: unknown }) => {
        await this._handleMessage(message);
      },
      undefined,
      this._disposables
    );
    this._disposables.push(msgDisposable);

    // Clean up when the panel is closed
    const disposeDisposable = this._panel.onDidDispose(
      () => {
        this._panel = undefined;
        for (const d of this._disposables) {
          d.dispose();
        }
        this._disposables = [];
      },
      undefined,
      this._disposables
    );
    this._disposables.push(disposeDisposable);
  }

  dispose(): void {
    this._panel?.dispose();
    for (const d of this._disposables) {
      d.dispose();
    }
    this._disposables = [];
    this._panel = undefined;
  }

  // ---------------------------------------------------------------------------
  // Message handling
  // ---------------------------------------------------------------------------

  private async _handleMessage(message: { command: string; key?: string; value?: unknown }): Promise<void> {
    switch (message.command) {
      case 'updateSetting': {
        const key = message.key;
        const value = message.value;
        if (typeof key !== 'string') return;

        const cfg = vscode.workspace.getConfiguration('kiroGlass');

        if (key.startsWith('liquidSettings.')) {
          // Nested setting under liquidSettings
          const subPath = key.slice('liquidSettings.'.length); // e.g. 'refractionScale' or 'waveDistortion.baseFrequencyX'
          const currentLiquid = (cfg.get<object>('liquidSettings') ?? {}) as Record<string, unknown>;
          const updated = deepSet(currentLiquid, subPath, value);
          try {
            await cfg.update('liquidSettings', updated, vscode.ConfigurationTarget.Global);
          } catch (err) {
            this._outputChannel.appendLine(
              `[Kiro Glass] SettingsWebView: failed to update liquidSettings.${subPath}: ${String(err)}`
            );
          }
        } else {
          // Top-level setting
          try {
            await cfg.update(key, value, vscode.ConfigurationTarget.Global);
          } catch (err) {
            this._outputChannel.appendLine(
              `[Kiro Glass] SettingsWebView: failed to update ${key}: ${String(err)}`
            );
          }
        }
        break;
      }

      case 'browseWallpaper': {
        const uris = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: true,
          canSelectFolders: false,
          filters: {
            Images: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'],
          },
          openLabel: 'Select Wallpaper',
        });

        if (uris && uris.length > 0) {
          const selectedPath = uris[0].fsPath;
          const cfg = vscode.workspace.getConfiguration('kiroGlass');
          try {
            await cfg.update('wallpaperPath', selectedPath, vscode.ConfigurationTarget.Global);
          } catch (err) {
            this._outputChannel.appendLine(
              `[Kiro Glass] SettingsWebView: failed to update wallpaperPath: ${String(err)}`
            );
          }

          // Reflect new path in the webview
          if (this._panel) {
            void this._panel.webview.postMessage({
              command: 'updateSetting',
              key: 'wallpaperPath',
              value: selectedPath,
            });
          }
        }
        break;
      }

      default:
        this._outputChannel.appendLine(
          `[Kiro Glass] SettingsWebView: unknown message command: ${String(message.command)}`
        );
    }
  }

  // ---------------------------------------------------------------------------
  // HTML generation
  // ---------------------------------------------------------------------------

  private _buildHTML(): string {
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <title>Kiro Glass Effects Settings</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }

    body {
      font-family: var(--vscode-font-family, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      margin: 0;
      padding: 16px;
    }

    h1 {
      font-size: 1.2em;
      font-weight: 600;
      margin: 0 0 12px 0;
      color: var(--vscode-foreground);
    }

    #perf-header {
      display: flex;
      gap: 24px;
      align-items: center;
      padding: 8px 12px;
      background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-editor-background));
      border: 1px solid var(--vscode-panel-border, transparent);
      border-radius: 4px;
      margin-bottom: 12px;
      font-size: 0.9em;
    }

    #perf-header strong {
      color: var(--vscode-textLink-foreground);
    }

    #reduced-motion-notice {
      display: none;
      padding: 8px 12px;
      background: var(--vscode-inputValidation-warningBackground, #fffbc0);
      border: 1px solid var(--vscode-inputValidation-warningBorder, #e2c000);
      border-radius: 4px;
      margin-bottom: 12px;
      font-size: 0.9em;
      color: var(--vscode-foreground);
    }

    form {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .field {
      display: grid;
      grid-template-columns: 220px 1fr auto;
      align-items: center;
      gap: 8px;
    }

    .field label {
      font-size: 0.9em;
      color: var(--vscode-foreground);
      user-select: none;
    }

    .field .value-display {
      font-size: 0.8em;
      color: var(--vscode-descriptionForeground);
      min-width: 48px;
      text-align: right;
    }

    input[type="range"] {
      width: 100%;
      accent-color: var(--vscode-focusBorder);
      cursor: pointer;
    }

    input[type="range"]:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    input[type="color"] {
      width: 48px;
      height: 28px;
      padding: 2px;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 3px;
      background: var(--vscode-input-background);
      cursor: pointer;
    }

    input[type="text"] {
      flex: 1;
      padding: 4px 8px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 3px;
      font-size: 0.9em;
      font-family: var(--vscode-editor-font-family, monospace);
    }

    input[type="text"]:focus {
      outline: 1px solid var(--vscode-focusBorder);
      border-color: var(--vscode-focusBorder);
    }

    input[type="checkbox"] {
      width: 16px;
      height: 16px;
      accent-color: var(--vscode-focusBorder);
      cursor: pointer;
    }

    select {
      padding: 4px 8px;
      background: var(--vscode-dropdown-background, var(--vscode-input-background));
      color: var(--vscode-dropdown-foreground, var(--vscode-foreground));
      border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, transparent));
      border-radius: 3px;
      font-size: 0.9em;
      font-family: var(--vscode-font-family, sans-serif);
      cursor: pointer;
    }

    select:focus {
      outline: 1px solid var(--vscode-focusBorder);
    }

    button {
      padding: 4px 10px;
      background: var(--vscode-button-secondaryBackground, var(--vscode-button-background));
      color: var(--vscode-button-secondaryForeground, var(--vscode-button-foreground));
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 3px;
      font-size: 0.9em;
      cursor: pointer;
      white-space: nowrap;
    }

    button:hover {
      background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground));
    }

    .wallpaper-row {
      display: grid;
      grid-template-columns: 220px 1fr auto;
      gap: 8px;
      align-items: center;
    }

    .checkbox-row {
      display: grid;
      grid-template-columns: 220px auto 1fr;
      align-items: center;
      gap: 8px;
    }

    details {
      border: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
      border-radius: 4px;
      padding: 0;
    }

    summary {
      padding: 8px 12px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
      background: var(--vscode-editorGroupHeader-tabsBackground, transparent);
      border-radius: 4px;
      list-style: none;
    }

    summary::-webkit-details-marker { display: none; }
    summary::before {
      content: '▶ ';
      font-size: 0.7em;
      vertical-align: middle;
    }
    details[open] summary::before { content: '▼ '; }

    .details-body {
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    hr {
      border: none;
      border-top: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
      margin: 4px 0;
    }

    .section-title {
      font-weight: 600;
      font-size: 0.95em;
      padding: 4px 0 2px 0;
      color: var(--vscode-foreground);
    }
  </style>
</head>
<body>
  <h1>Kiro Glass Effects Settings</h1>

  <div id="perf-header">
    <span>Performance Tier: <strong id="tier-badge">HIGH</strong></span>
    <span>GPU Load Estimate: <strong id="gpu-load">0</strong></span>
  </div>

  <div id="reduced-motion-notice">
    ⚠️ prefers-reduced-motion is active. Fluid animation is disabled.
  </div>

  <form id="settings-form">

    <div class="section-title">Transparency</div>

    <!-- transparencyMode -->
    <div class="field">
      <label for="transparencyMode">Transparency Mode</label>
      <select id="transparencyMode" data-key="transparencyMode" data-type="string">
        <option value="none">none</option>
        <option value="pure">pure</option>
        <option value="frosted">frosted</option>
        <option value="liquid">liquid</option>
      </select>
      <span class="value-display"></span>
    </div>

    <!-- opacityLevel -->
    <div class="field">
      <label for="opacityLevel">Opacity Level</label>
      <input type="range" id="opacityLevel" data-key="opacityLevel" data-type="float"
             min="0" max="1" step="0.01">
      <span class="value-display" id="opacityLevel-display">0.85</span>
    </div>

    <!-- blurIntensity -->
    <div class="field">
      <label for="blurIntensity">Blur Intensity (px)</label>
      <input type="range" id="blurIntensity" data-key="blurIntensity" data-type="int"
             min="0" max="30" step="1">
      <span class="value-display" id="blurIntensity-display">8</span>
    </div>

    <!-- tintColor -->
    <div class="field">
      <label for="tintColor">Tint Color (hex approx.)</label>
      <input type="color" id="tintColor" data-key="tintColor" data-type="color">
      <span class="value-display" id="tintColor-display"></span>
    </div>

    <!-- noiseGranularity -->
    <div class="field">
      <label for="noiseGranularity">Noise Granularity</label>
      <input type="range" id="noiseGranularity" data-key="noiseGranularity" data-type="float"
             min="0" max="1" step="0.01">
      <span class="value-display" id="noiseGranularity-display">0.15</span>
    </div>

    <hr>
    <div class="section-title">Wallpaper</div>

    <!-- wallpaperPath -->
    <div class="wallpaper-row">
      <label for="wallpaperPath">Wallpaper Path</label>
      <input type="text" id="wallpaperPath" data-key="wallpaperPath" data-type="string"
             placeholder="Paste an image path…">
      <button type="button" id="browseWallpaper">Browse…</button>
    </div>

    <!-- applyEffectsToWallpaper -->
    <div class="checkbox-row">
      <label for="applyEffectsToWallpaper">Apply Effects to Wallpaper</label>
      <input type="checkbox" id="applyEffectsToWallpaper" data-key="applyEffectsToWallpaper" data-type="bool">
      <span></span>
    </div>

    <hr>
    <div class="section-title">Text &amp; Accessibility</div>

    <!-- textShadow -->
    <div class="field">
      <label for="textShadow">Text Shadow</label>
      <select id="textShadow" data-key="textShadow" data-type="string">
        <option value="auto">auto</option>
        <option value="on">on</option>
        <option value="off">off</option>
      </select>
      <span class="value-display"></span>
    </div>

    <!-- enforceContrast -->
    <div class="checkbox-row">
      <label for="enforceContrast">Enforce Contrast (WCAG AA)</label>
      <input type="checkbox" id="enforceContrast" data-key="enforceContrast" data-type="bool">
      <span></span>
    </div>

    <!-- respectReducedMotion -->
    <div class="checkbox-row">
      <label for="respectReducedMotion">Respect Reduced Motion</label>
      <input type="checkbox" id="respectReducedMotion" data-key="respectReducedMotion" data-type="bool">
      <span></span>
    </div>

    <hr>
    <div class="section-title">Platform</div>

    <!-- windowsBackend -->
    <div class="field">
      <label for="windowsBackend">Windows Backend</label>
      <select id="windowsBackend" data-key="windowsBackend" data-type="string">
        <option value="auto">auto</option>
        <option value="mica">mica</option>
        <option value="acrylic">acrylic</option>
        <option value="transparent">transparent</option>
        <option value="none">none</option>
      </select>
      <span class="value-display"></span>
    </div>

    <hr>

    <!-- Liquid settings collapsible section -->
    <details>
      <summary>Liquid Mode Settings</summary>
      <div class="details-body">

        <!-- refractionScale -->
        <div class="field">
          <label for="refractionScale">Refraction Scale</label>
          <input type="range" id="refractionScale"
                 data-key="liquidSettings.refractionScale" data-type="float"
                 min="0" max="120" step="0.5">
          <span class="value-display" id="refractionScale-display">55</span>
        </div>

        <!-- baseFrequencyX -->
        <div class="field">
          <label for="baseFrequencyX">Wave Distortion X</label>
          <input type="range" id="baseFrequencyX"
                 data-key="liquidSettings.waveDistortion.baseFrequencyX" data-type="float"
                 min="0.001" max="0.1" step="0.001">
          <span class="value-display" id="baseFrequencyX-display">0.009</span>
        </div>

        <!-- baseFrequencyY -->
        <div class="field">
          <label for="baseFrequencyY">Wave Distortion Y</label>
          <input type="range" id="baseFrequencyY"
                 data-key="liquidSettings.waveDistortion.baseFrequencyY" data-type="float"
                 min="0.001" max="0.1" step="0.001">
          <span class="value-display" id="baseFrequencyY-display">0.011</span>
        </div>

        <!-- turbulenceOctaves -->
        <div class="field">
          <label for="turbulenceOctaves">Turbulence Octaves</label>
          <input type="range" id="turbulenceOctaves"
                 data-key="liquidSettings.turbulenceOctaves" data-type="int"
                 min="1" max="6" step="1">
          <span class="value-display" id="turbulenceOctaves-display">2</span>
        </div>

        <!-- turbulenceSeed -->
        <div class="field">
          <label for="turbulenceSeed">Turbulence Seed</label>
          <input type="range" id="turbulenceSeed"
                 data-key="liquidSettings.turbulenceSeed" data-type="int"
                 min="0" max="9999" step="1">
          <span class="value-display" id="turbulenceSeed-display">8</span>
        </div>

        <!-- fluidAnimationSpeed -->
        <div class="field">
          <label for="fluidAnimationSpeed">Fluid Animation Speed (s/cycle)</label>
          <input type="range" id="fluidAnimationSpeed"
                 data-key="liquidSettings.fluidAnimationSpeed" data-type="float"
                 min="0" max="5" step="0.1">
          <span class="value-display" id="fluidAnimationSpeed-display">0</span>
        </div>

        <!-- ambientLightAngle -->
        <div class="field">
          <label for="ambientLightAngle">Ambient Light Angle (°)</label>
          <input type="range" id="ambientLightAngle"
                 data-key="liquidSettings.ambientLightAngle" data-type="int"
                 min="0" max="360" step="1">
          <span class="value-display" id="ambientLightAngle-display">135</span>
        </div>

        <!-- dynamicTinting -->
        <div class="checkbox-row">
          <label for="dynamicTinting">Dynamic Tinting</label>
          <input type="checkbox" id="dynamicTinting"
                 data-key="liquidSettings.dynamicTinting" data-type="bool">
          <span></span>
        </div>

        <!-- specularIntensity -->
        <div class="field">
          <label for="specularIntensity">Specular Intensity</label>
          <input type="range" id="specularIntensity"
                 data-key="liquidSettings.specularIntensity" data-type="float"
                 min="0" max="1" step="0.01">
          <span class="value-display" id="specularIntensity-display">0.87</span>
        </div>

        <!-- blendMode -->
        <div class="field">
          <label for="blendMode">Blend Mode</label>
          <select id="blendMode"
                  data-key="liquidSettings.blendMode" data-type="string">
            <option value="screen">screen</option>
            <option value="normal">normal</option>
            <option value="overlay">overlay</option>
            <option value="soft-light">soft-light</option>
            <option value="multiply">multiply</option>
          </select>
          <span class="value-display"></span>
        </div>

      </div>
    </details>

  </form>

  <script>
    (function () {
      'use strict';

      const vscode = acquireVsCodeApi();

      // -----------------------------------------------------------------------
      // State
      // -----------------------------------------------------------------------
      let currentConfig = null;

      // -----------------------------------------------------------------------
      // prefers-reduced-motion detection (Requirement 12.5)
      // -----------------------------------------------------------------------
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (prefersReducedMotion) {
        document.getElementById('reduced-motion-notice').style.display = 'block';
        const animSlider = document.getElementById('fluidAnimationSpeed');
        if (animSlider) {
          animSlider.disabled = true;
        }
      }

      // -----------------------------------------------------------------------
      // GPU load estimate (Requirement 12.4)
      // -----------------------------------------------------------------------
      function updateGpuLoadEstimate() {
        if (!currentConfig) return;
        const ls = currentConfig.liquidSettings || {};
        const octaves = ls.turbulenceOctaves || 2;
        const scale = ls.refractionScale || 55;
        const speed = ls.fluidAnimationSpeed || 0;
        const estimate = octaves * scale * (speed > 0 ? 2 : 1);
        const el = document.getElementById('gpu-load');
        if (el) el.textContent = String(Math.round(estimate));
      }

      // -----------------------------------------------------------------------
      // Apply config to all controls
      // -----------------------------------------------------------------------
      function applyConfig(config) {
        currentConfig = config;

        // Helper: safely get nested value from config by dot-path
        function getByPath(obj, path) {
          return path.split('.').reduce(function (cur, key) {
            return cur != null ? cur[key] : undefined;
          }, obj);
        }

        // Map setting key → config path (same key unless it starts with 'liquidSettings.')
        // We use data-key on each element directly.

        document.querySelectorAll('[data-key]').forEach(function (el) {
          const key = el.getAttribute('data-key');
          const type = el.getAttribute('data-type');

          // Build the value path: top-level keys map directly, nested ones use the full path
          // The config object has liquidSettings nested, so we convert 'liquidSettings.foo' → ['liquidSettings', 'foo']
          const configPath = key;
          let value = getByPath(config, configPath);

          // For waveDistortion sub-keys, the path in config is liquidSettings.waveDistortion.baseFrequencyX
          // data-key is 'liquidSettings.waveDistortion.baseFrequencyX' so it maps directly.

          if (value === undefined) return;

          if (el.tagName === 'INPUT' && el.type === 'range') {
            el.value = String(value);
            const display = document.getElementById(el.id + '-display');
            if (display) {
              display.textContent = type === 'int' ? String(value) : Number(value).toFixed(
                el.getAttribute('step') && el.getAttribute('step').includes('.') ?
                  el.getAttribute('step').split('.')[1].length : 0
              );
            }
          } else if (el.tagName === 'INPUT' && el.type === 'checkbox') {
            el.checked = Boolean(value);
          } else if (el.tagName === 'INPUT' && el.type === 'color') {
            // type="color" only handles hex — convert the tintColor to hex approximation
            el.value = cssColorToHex(String(value));
          } else if (el.tagName === 'INPUT' && el.type === 'text') {
            el.value = String(value);
          } else if (el.tagName === 'SELECT') {
            el.value = String(value);
          }
        });

        updateGpuLoadEstimate();

        // Re-apply reduced-motion disable state after config load
        if (prefersReducedMotion) {
          const animSlider = document.getElementById('fluidAnimationSpeed');
          if (animSlider) animSlider.disabled = true;
        }
      }

      // -----------------------------------------------------------------------
      // CSS color → hex approximation for <input type="color">
      // -----------------------------------------------------------------------
      function cssColorToHex(color) {
        // Quick heuristic: if already hex, return it
        if (/^#[0-9a-fA-F]{6}$/.test(color)) return color;
        if (/^#[0-9a-fA-F]{3}$/.test(color)) {
          // Expand #RGB to #RRGGBB
          return '#' + color[1] + color[1] + color[2] + color[2] + color[3] + color[3];
        }
        // For rgba(...) — extract RGB components and convert to hex, ignoring alpha
        const rgbaMatch = color.match(/rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)/i);
        if (rgbaMatch) {
          const r = Math.round(Number(rgbaMatch[1]));
          const g = Math.round(Number(rgbaMatch[2]));
          const b = Math.round(Number(rgbaMatch[3]));
          return '#' + byteToHex(r) + byteToHex(g) + byteToHex(b);
        }
        // Fallback: white
        return '#ffffff';
      }

      function byteToHex(n) {
        return n.toString(16).padStart(2, '0');
      }

      // -----------------------------------------------------------------------
      // Coerce input value to correct type
      // -----------------------------------------------------------------------
      function coerceValue(el) {
        const type = el.getAttribute('data-type');
        if (el.type === 'checkbox') return el.checked;
        if (type === 'int') return parseInt(el.value, 10);
        if (type === 'float') return parseFloat(el.value);
        if (type === 'color') {
          // Return the hex string as-is for tintColor
          return el.value;
        }
        return el.value; // string
      }

      // -----------------------------------------------------------------------
      // Wire up all controls
      // -----------------------------------------------------------------------
      document.querySelectorAll('[data-key]').forEach(function (el) {
        const key = el.getAttribute('data-key');
        const eventName = (el.type === 'text' || el.tagName === 'SELECT') ? 'change' : 'input';

        el.addEventListener(eventName, function () {
          // Skip disabled animation slider (reduced-motion)
          if (el.id === 'fluidAnimationSpeed' && prefersReducedMotion) return;

          const value = coerceValue(el);

          // Update display label for range inputs
          if (el.type === 'range') {
            const display = document.getElementById(el.id + '-display');
            if (display) {
              const step = el.getAttribute('step') || '1';
              const decimals = step.includes('.') ? step.split('.')[1].length : 0;
              display.textContent = decimals > 0 ? Number(value).toFixed(decimals) : String(value);
            }
          }

          // Patch local config for GPU estimate re-computation
          if (currentConfig) {
            if (key.startsWith('liquidSettings.')) {
              const subPath = key.slice('liquidSettings.'.length);
              const ls = Object.assign({}, currentConfig.liquidSettings || {});
              if (subPath.startsWith('waveDistortion.')) {
                const wdKey = subPath.slice('waveDistortion.'.length);
                ls.waveDistortion = Object.assign({}, ls.waveDistortion || {});
                ls.waveDistortion[wdKey] = value;
              } else {
                ls[subPath] = value;
              }
              currentConfig = Object.assign({}, currentConfig, { liquidSettings: ls });
            } else {
              currentConfig = Object.assign({}, currentConfig, { [key]: value });
            }
            updateGpuLoadEstimate();
          }

          vscode.postMessage({ command: 'updateSetting', key: key, value: value });
        });
      });

      // Browse button
      document.getElementById('browseWallpaper').addEventListener('click', function () {
        vscode.postMessage({ command: 'browseWallpaper' });
      });

      // -----------------------------------------------------------------------
      // Handle messages from extension host
      // -----------------------------------------------------------------------
      window.addEventListener('message', function (event) {
        const message = event.data;
        switch (message.command) {
          case 'setConfig':
            applyConfig(message.config);
            break;

          case 'setTier': {
            const badge = document.getElementById('tier-badge');
            if (badge) badge.textContent = message.tier;
            break;
          }

          // The extension host may also echo back a wallpaper path after browse
          case 'updateSetting': {
            if (message.key === 'wallpaperPath') {
              const el = document.getElementById('wallpaperPath');
              if (el) el.value = String(message.value);
            }
            break;
          }
        }
      });

    })();
  </script>
</body>
</html>`;
  }
}
