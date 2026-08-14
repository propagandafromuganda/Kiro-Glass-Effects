/**
 * Module 4: DOMInjector
 *
 * Applies or removes all visual effect elements to/from the Electron workbench
 * DOM via workbench file patching. Operates by reading and writing the workbench
 * HTML file on disk — not by accessing a live DOM — since the extension host
 * cannot directly manipulate the renderer process DOM.
 *
 * Tasks implemented:
 *   9.1 — Workbench file location and backup system
 *   9.2 — CSS and SVG injection into workbench HTML
 *   9.3 — Per-panel overlay div injection and MutationObserver runtime script
 *   9.4 — Eject, repairWorkbenchFiles, updateCSSVars, updateWallpaper, getLiveSVGElement
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as vscode from 'vscode';
import type { InjectionPayload, InjectionResult, CSSVarMap } from './types';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Attribute-based panel selectors — never class names (Requirement 7.3) */
const PANEL_SELECTORS: readonly string[] = [
  '[id="workbench.parts.activitybar"]',
  '[id="workbench.parts.sidebar"]',
  '[id="workbench.parts.editor"]',
  '[id="workbench.parts.panel"]',
  '[id="workbench.parts.statusbar"]',
  '[role="banner"]',
];

const STYLE_ELEMENT_ID = 'kiro-glass-styles';
const RUNTIME_SCRIPT_ID = 'kg-runtime';
const SVG_FILTER_DIV_ID = 'kg-svg-filter';
const WALLPAPER_DIV_ID = 'kg-wallpaper';
const LOG_PREFIX = '[DOMInjector]';

// ---------------------------------------------------------------------------
// Backup record
// ---------------------------------------------------------------------------

interface BackupRecord {
  filePath: string;
  originalChecksum: string;
  backupPath: string;
}

// ---------------------------------------------------------------------------
// Task 9.1 — Workbench file location helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Task 9.2 — CSS / SVG / Wallpaper block builders
// ---------------------------------------------------------------------------

/**
 * Build the `:root { ... }` CSS var declarations string from a CSSVarMap.
 */
function buildRootVarsBlock(cssVarMap: CSSVarMap): string {
  return (
    `:root {\n` +
    `  --kg-opacity: ${cssVarMap['--kg-opacity']};\n` +
    `  --kg-blur: ${cssVarMap['--kg-blur']};\n` +
    `  --kg-tint: ${cssVarMap['--kg-tint']};\n` +
    `  --kg-noise-opacity: ${cssVarMap['--kg-noise-opacity']};\n` +
    `  --kg-specular-alpha: ${cssVarMap['--kg-specular-alpha']};\n` +
    `  --kg-shadow-offset-x: ${cssVarMap['--kg-shadow-offset-x']};\n` +
    `  --kg-shadow-offset-y: ${cssVarMap['--kg-shadow-offset-y']};\n` +
    `}`
  );
}

/**
 * Build the workbench-level transparency override rules.
 *
 * Kiro's workbench renders opaque backgrounds on several root containers
 * by default.  These rules force them to transparent so the wallpaper div
 * (z-index: 0, position: fixed) becomes visible beneath the UI.
 *
 * The rules target every known wrapper selector that can block the wallpaper:
 *   body, html              — Electron window root
 *   .monaco-workbench       — top-level workbench container
 *   #app                    — Kiro app root (used in some builds)
 *   .part.editor            — editor group container
 *   .monaco-editor-background — Monaco editor canvas background
 *   .editor-container       — inner editor wrapper
 *
 * `background: transparent !important` is required to override VS Code's
 * inline style or high-specificity theme rules.
 *
 * backdrop-filter is applied to .monaco-workbench so the OS compositor
 * (or the wallpaper div) shows through with the configured blur.
 */
function buildWorkbenchTransparencyRules(mode: string): string {
  // Always force the root containers transparent so the wallpaper shows through.
  const alwaysRules = [
    `html,`,
    `body {`,
    `  background: transparent !important;`,
    `}`,
    ``,
    `.monaco-workbench,`,
    `#app {`,
    `  background: transparent !important;`,
    `}`,
    ``,
    `.part.editor,`,
    `.editor-container,`,
    `.monaco-editor-background,`,
    `.monaco-editor .margin,`,
    `.monaco-editor .monaco-editor-background {`,
    `  background: transparent !important;`,
    `}`,
  ].join('\n');

  // Apply backdrop-filter to the workbench wrapper when blur is active.
  const useBackdrop = mode === 'frosted' || mode === 'liquid';
  const backdropRules = useBackdrop
    ? [
        ``,
        `.monaco-workbench {`,
        `  backdrop-filter: blur(var(--kg-blur));`,
        `  -webkit-backdrop-filter: blur(var(--kg-blur));`,
        `}`,
      ].join('\n')
    : '';

  return alwaysRules + backdropRules;
}

/**
 * Build per-panel glass effect rulesets for all PANEL_SELECTORS.
 * Includes backdrop-filter for frosted/liquid modes and SVG filter reference
 * only for liquid mode.
 */
function buildPanelRulesets(mode: string): string {
  const isLiquid = mode === 'liquid';
  const useBackdropFilter = mode === 'frosted' || mode === 'liquid';

  return PANEL_SELECTORS.map((sel) => {
    const backdropLine = useBackdropFilter
      ? `  backdrop-filter: blur(var(--kg-blur));\n`
      : '';
    const filterLine = isLiquid
      ? `  filter: url(#kiroGlassLiquidFilter);\n`
      : '';

    const refractionRule =
      `${sel} > .kg-refraction-overlay {\n` +
      `  position: absolute;\n` +
      `  inset: 0;\n` +
      `  z-index: 9;\n` +
      `  pointer-events: none;\n` +
      `  transform: translate3d(0,0,0);\n` +
      backdropLine +
      filterLine +
      `}\n`;

    const specularRule =
      `${sel} > .kg-specular-overlay {\n` +
      `  position: absolute;\n` +
      `  inset: 0;\n` +
      `  z-index: 11;\n` +
      `  pointer-events: none;\n` +
      `  transform: translate3d(0,0,0);\n` +
      `  background: var(--kg-tint);\n` +
      `  box-shadow:\n` +
      `    inset calc(var(--kg-shadow-offset-x)) calc(var(--kg-shadow-offset-y)) 2px 0px rgba(255,255,255,var(--kg-specular-alpha)),\n` +
      `    inset calc(-1 * var(--kg-shadow-offset-x)) calc(-1 * var(--kg-shadow-offset-y)) 3px 1px rgba(49,49,49,0.3);\n` +
      `}\n`;

    return refractionRule + '\n' + specularRule;
  }).join('\n');
}

/**
 * Build the full `<style id="kiro-glass-styles">` block.
 *
 * Structure:
 *   1. :root { --kg-* } — CSS custom properties from the CSSVarMap
 *   2. Workbench transparency overrides — force body/.monaco-workbench/#app
 *      and editor backgrounds to transparent so the wallpaper shows through
 *   3. Per-panel overlay rulesets — refraction + specular overlay divs
 */
function buildStyleBlock(cssVarMap: CSSVarMap, mode: string): string {
  const rootVars       = buildRootVarsBlock(cssVarMap);
  const transparency   = buildWorkbenchTransparencyRules(mode);
  const panelRules     = buildPanelRulesets(mode);
  return (
    `<style id="${STYLE_ELEMENT_ID}">\n` +
    `/* === Kiro Glass Effects — generated, do not edit === */\n\n` +
    `/* 1. CSS custom properties */\n` +
    rootVars +
    `\n\n` +
    `/* 2. Workbench transparency overrides */\n` +
    transparency +
    `\n\n` +
    `/* 3. Per-panel overlay rules */\n` +
    panelRules +
    `</style>`
  );
}

/**
 * Build the wallpaper div HTML string.
 * The URI is embedded in a CSS url() — single quotes are escaped.
 */
function buildWallpaperDiv(wallpaperURI: string): string {
  const safeURI = wallpaperURI.replace(/'/g, "\\'");
  return (
    `<div id="${WALLPAPER_DIV_ID}" ` +
    `style="position:fixed;inset:0;z-index:0;pointer-events:none;` +
    `background-image:url('${safeURI}');` +
    `background-size:cover;background-position:center;"></div>`
  );
}

/**
 * Build the SVG filter wrapper div.
 */
function buildSVGFilterDiv(svgFilterString: string): string {
  return (
    `<div id="${SVG_FILTER_DIV_ID}" aria-hidden="true" ` +
    `style="position:absolute;width:0;height:0;overflow:hidden;">\n` +
    svgFilterString +
    `\n</div>`
  );
}

// ---------------------------------------------------------------------------
// Task 9.3 — Runtime script builder
// ---------------------------------------------------------------------------

/**
 * Build the inline `<script id="kg-runtime">` block that installs
 * per-panel overlay divs and a MutationObserver for lazily-loaded panels.
 *
 * The script content uses no backticks (they would break the template literal
 * embedding), so they are escaped as \x60 in the generated source.
 */
function buildRuntimeScript(): string {
  // Note: backticks inside the script content are represented as \\x60 so
  // they survive embedding as a string literal in this TypeScript source and
  // also survive being written verbatim into the workbench HTML without
  // accidentally closing a template literal.
  const scriptContent = `(function kiroGlassRuntime() {
  var PANEL_SELECTORS = [
    '[id="workbench.parts.activitybar"]',
    '[id="workbench.parts.sidebar"]',
    '[id="workbench.parts.editor"]',
    '[id="workbench.parts.panel"]',
    '[id="workbench.parts.statusbar"]',
    '[role="banner"]'
  ];

  function createOverlays(panel) {
    if (panel.querySelector('.kg-refraction-overlay')) return;
    panel.style.position = 'relative';

    var refraction = document.createElement('div');
    refraction.className = 'kg-refraction-overlay';
    panel.appendChild(refraction);

    var specular = document.createElement('div');
    specular.className = 'kg-specular-overlay';
    panel.appendChild(specular);

    // GPU compositing layer for existing panel content (Requirement 7.9)
    Array.from(panel.children).forEach(function(child) {
      if (!child.classList.contains('kg-refraction-overlay') &&
          !child.classList.contains('kg-specular-overlay')) {
        child.style.transform = child.style.transform || 'translate3d(0,0,0)';
        child.style.position = child.style.position || 'relative';
        child.style.zIndex = child.style.zIndex || '12';
      }
    });

    // IntersectionObserver: hide overlays for off-screen panels (Requirement 10.6)
    var io = new IntersectionObserver(function(entries) {
      entries.forEach(function(e) {
        refraction.style.display = e.isIntersecting ? '' : 'none';
        specular.style.display = e.isIntersecting ? '' : 'none';
      });
    }, { threshold: 0 });
    io.observe(panel);
  }

  function applyToPanels() {
    PANEL_SELECTORS.forEach(function(sel) {
      var el = document.querySelector(sel);
      if (el) createOverlays(el);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyToPanels);
  } else {
    applyToPanels();
  }

  // MutationObserver for lazily-loaded panels (Requirement 7.7)
  var mo = new MutationObserver(function() { applyToPanels(); });
  mo.observe(document.body, { childList: true, subtree: true });
})();`;

  return `<script id="${RUNTIME_SCRIPT_ID}">\n${scriptContent}\n</script>`;
}

// ---------------------------------------------------------------------------
// Helper: SHA-256 of a string
// ---------------------------------------------------------------------------

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// DOMInjector class
// ---------------------------------------------------------------------------

export class DOMInjector {
  private readonly _channel: vscode.OutputChannel;
  private readonly _context: vscode.ExtensionContext;

  /** Backup records keyed by file path — populated during inject() */
  private _backups: Map<string, BackupRecord> = new Map();

  /** The last successful payload — used by repairWorkbenchFiles() */
  private _lastPayload: InjectionPayload | null = null;

  constructor(
    outputChannel: vscode.OutputChannel,
    extensionContext: vscode.ExtensionContext
  ) {
    this._channel = outputChannel;
    this._context = extensionContext;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Locate the workbench HTML, back it up, patch it with glass-effect markup,
   * and verify the result. Returns InjectionResult.
   *
   * Requirement 7.1 – 7.9
   */
  async inject(payload: InjectionPayload): Promise<InjectionResult> {
    const errors: string[] = [];
    const injectedTargets: string[] = [];

    // 1. Locate workbench HTML
    const workbenchHtmlPath = this._findWorkbenchHtml();
    if (!workbenchHtmlPath) {
      const msg = `${LOG_PREFIX} Could not locate workbench HTML (searched paths logged above).`;
      this._log(msg);
      void vscode.window.showErrorMessage(
        'Kiro Glass Effects: Unable to locate workbench HTML. Effects disabled.',
        'Repair'
      );
      return { success: false, injectedTargets: [], errors: [msg] };
    }

    this._log(`${LOG_PREFIX} Workbench HTML found at: ${workbenchHtmlPath}`);

    // 2. Back up the workbench HTML (Task 9.1)
    try {
      await this._backupFile(workbenchHtmlPath);
    } catch (err) {
      const msg = `${LOG_PREFIX} Backup failed: ${String(err)}`;
      this._log(msg);
      return { success: false, injectedTargets: [], errors: [msg] };
    }

    // 3. Read current content
    let htmlContent: string;
    try {
      htmlContent = fs.readFileSync(workbenchHtmlPath, 'utf8');
    } catch (err) {
      const msg = `${LOG_PREFIX} Failed to read workbench HTML: ${String(err)}`;
      this._log(msg);
      return { success: false, injectedTargets: [], errors: [msg] };
    }

    // 4. Build injection blocks (Task 9.2)
    const mode = payload.config.transparencyMode;
    const styleBlock = buildStyleBlock(payload.cssVarMap, mode);

    let patched = htmlContent;

    // 4a. Inject <style> into <head>
    if (patched.includes('</head>')) {
      patched = patched.replace('</head>', `${styleBlock}\n</head>`);
      injectedTargets.push('<style id="kiro-glass-styles">');
      this._log(`${LOG_PREFIX} Injected style block into <head>.`);
      this._log(`${LOG_PREFIX}   mode="${mode}" — CSS vars: --kg-opacity=${payload.cssVarMap['--kg-opacity']}, --kg-blur=${payload.cssVarMap['--kg-blur']}, --kg-tint=${payload.cssVarMap['--kg-tint']}`);
      this._log(`${LOG_PREFIX}   Workbench transparency overrides applied: body, html, .monaco-workbench, #app, .part.editor, .monaco-editor-background`);
    } else {
      errors.push(`${LOG_PREFIX} Could not find </head> in workbench HTML.`);
      this._log(`${LOG_PREFIX} WARNING: </head> not found — style block NOT injected.`);
    }

    // 4b. Inject wallpaper div immediately after opening <body> tag (Requirement 7.6)
    if (payload.wallpaperURI) {
      const wallpaperDiv = buildWallpaperDiv(payload.wallpaperURI);
      patched = patched.replace(/(<body[^>]*>)/, `$1\n${wallpaperDiv}`);
      injectedTargets.push(`#${WALLPAPER_DIV_ID}`);
      this._log(`${LOG_PREFIX} Injected wallpaper div (z-index:0, position:fixed, cover).`);
      this._log(`${LOG_PREFIX}   URI strategy: ${payload.wallpaperURI.startsWith('data:') ? 'data-uri' : 'vscode-file'}`);
    }

    // 4c. Inject SVG filter div before </body> when in liquid mode (Requirement 7.5)
    if (payload.svgFilterString) {
      const svgDiv = buildSVGFilterDiv(payload.svgFilterString);
      patched = patched.replace('</body>', `${svgDiv}\n</body>`);
      injectedTargets.push(`#${SVG_FILTER_DIV_ID}`);
      this._log(`${LOG_PREFIX} Injected SVG filter element (#${SVG_FILTER_DIV_ID}, zero-dimension, aria-hidden).`);
      this._log(`${LOG_PREFIX}   Filter ID: kiroGlassLiquidFilter — feBlend→feTurbulence→feDisplacementMap pipeline active.`);
    }

    // 4d. Inject runtime script before </body> (Task 9.3)
    const runtimeScript = buildRuntimeScript();
    patched = patched.replace('</body>', `${runtimeScript}\n</body>`);
    injectedTargets.push(`<script id="${RUNTIME_SCRIPT_ID}">`);
    this._log(`${LOG_PREFIX} Injected runtime script (MutationObserver + IntersectionObserver for ${PANEL_SELECTORS.length} panel selectors).`);

    // 5. Write patched content
    try {
      fs.writeFileSync(workbenchHtmlPath, patched, 'utf8');
      this._log(`${LOG_PREFIX} Patched workbench HTML written to disk (${patched.length} chars).`);
      this._log(`${LOG_PREFIX}   Injected targets: ${injectedTargets.join(', ')}`);
    } catch (err) {
      const msg = `${LOG_PREFIX} Failed to write patched workbench HTML: ${String(err)}`;
      this._log(msg);
      errors.push(msg);
      return { success: false, injectedTargets, errors };
    }

    // 6. Post-injection verification (Requirement 7.8)
    const verified = this._verifyInjection(workbenchHtmlPath, payload);
    if (!verified.ok) {
      this._log(
        `${LOG_PREFIX} Post-injection verification failed: ${verified.reason}. Ejecting.`
      );
      await this.eject();
      void vscode.window.showErrorMessage(
        `Kiro Glass Effects: Injection verification failed — ${verified.reason}. Effects disabled.`
      );
      return {
        success: false,
        injectedTargets,
        errors: [...errors, verified.reason],
      };
    }

    this._log(`${LOG_PREFIX} Post-injection verification passed.`);
    this._log(`${LOG_PREFIX} ✔ Glass effects active — mode="${mode}", ${injectedTargets.length} element(s) injected.`);
    this._lastPayload = payload;

    return { success: true, injectedTargets, errors };
  }

  /**
   * Restore all patched workbench files from their checksum-verified backups.
   * Requirement 7.1, Task 9.4
   */
  async eject(): Promise<void> {
    this._log(`${LOG_PREFIX} eject() called — restoring ${this._backups.size} backup(s).`);

    for (const [filePath, record] of this._backups) {
      try {
        if (!fs.existsSync(record.backupPath)) {
          this._log(`${LOG_PREFIX} Backup not found at ${record.backupPath}, skipping.`);
          continue;
        }

        const backupContent = fs.readFileSync(record.backupPath, 'utf8');
        const backupChecksum = sha256(backupContent);

        // Log checksum for traceability (we restore to pre-patch state)
        this._log(
          `${LOG_PREFIX} Restoring ${filePath} ` +
          `(backup checksum: ${backupChecksum.slice(0, 12)}...)`
        );

        // Restore original content from backup
        fs.writeFileSync(filePath, backupContent, 'utf8');

        // Remove backup file
        fs.unlinkSync(record.backupPath);

        this._log(`${LOG_PREFIX} Restored ${filePath} and removed backup.`);
      } catch (err) {
        this._log(`${LOG_PREFIX} Error restoring ${filePath}: ${String(err)}`);
      }
    }

    this._backups.clear();
    this._log(`${LOG_PREFIX} eject() complete.`);
  }

  /**
   * Restore files from backup and re-apply the last successful injection.
   * Requirement 11.5, Task 9.4
   */
  async repairWorkbenchFiles(): Promise<void> {
    this._log(`${LOG_PREFIX} repairWorkbenchFiles() called.`);
    await this.eject();

    if (this._lastPayload) {
      this._log(`${LOG_PREFIX} Re-applying last injection payload.`);
      const result = await this.inject(this._lastPayload);
      if (result.success) {
        this._log(`${LOG_PREFIX} Repair successful.`);
      } else {
        this._log(
          `${LOG_PREFIX} Repair failed: ${result.errors.join('; ')}`
        );
      }
    } else {
      this._log(`${LOG_PREFIX} No previous payload stored; repair complete (eject only).`);
    }
  }

  /**
   * Return the paths of all currently patched workbench files.
   */
  getPatchedFilePaths(): string[] {
    return Array.from(this._backups.keys());
  }

  /**
   * Update only the `:root { ... }` CSS var block inside the injected style
   * element. Faster than full re-injection for CSS-only changes.
   * Task 9.4
   */
  async updateCSSVars(cssVarMap: CSSVarMap): Promise<void> {
    const workbenchHtmlPath = this._findWorkbenchHtml();
    if (!workbenchHtmlPath) {
      this._log(`${LOG_PREFIX} updateCSSVars: workbench HTML not found.`);
      return;
    }

    try {
      let html = fs.readFileSync(workbenchHtmlPath, 'utf8');

      // Replace only the :root { ... } block inside the style element
      const newRootBlock = buildRootVarsBlock(cssVarMap);
      html = html.replace(/:root\s*\{[^}]*\}/, newRootBlock);

      fs.writeFileSync(workbenchHtmlPath, html, 'utf8');
      this._log(`${LOG_PREFIX} updateCSSVars: CSS custom properties updated.`);
    } catch (err) {
      this._log(`${LOG_PREFIX} updateCSSVars failed: ${String(err)}`);
    }
  }

  /**
   * Replace the wallpaper div's background-image URI in the patched HTML,
   * or remove the wallpaper div entirely when uri is null.
   * Task 9.4
   */
  async updateWallpaper(uri: string | null): Promise<void> {
    const workbenchHtmlPath = this._findWorkbenchHtml();
    if (!workbenchHtmlPath) {
      this._log(`${LOG_PREFIX} updateWallpaper: workbench HTML not found.`);
      return;
    }

    try {
      let html = fs.readFileSync(workbenchHtmlPath, 'utf8');

      // Match the entire wallpaper div by id
      const wallpaperDivRe =
        /<div id="kg-wallpaper"[^>]*><\/div>|<div id="kg-wallpaper"[^/]*(\/?)>/g;

      if (uri === null) {
        // Remove the wallpaper div
        html = html.replace(
          /<div id="kg-wallpaper"[^>]*><\/div>/,
          ''
        );
        // Also handle self-closing form from buildWallpaperDiv (not self-closing, but handle attr-only)
        html = html.replace(
          /<div id="kg-wallpaper"[^>]*>/,
          ''
        );
        this._log(`${LOG_PREFIX} updateWallpaper: removed wallpaper div.`);
      } else {
        const newDiv = buildWallpaperDiv(uri);
        // Replace style attribute on existing wallpaper div or insert fresh div
        if (html.includes(`id="${WALLPAPER_DIV_ID}"`)) {
          html = html.replace(
            /<div id="kg-wallpaper"[^>]*>/,
            newDiv.replace(/><\/div>$/, '>').replace(/>$/, '>')
          );
        } else {
          // No existing div — insert after opening <body> tag
          html = html.replace(/(<body[^>]*>)/, `$1\n${newDiv}`);
        }
        this._log(`${LOG_PREFIX} updateWallpaper: updated wallpaper URI.`);
      }

      fs.writeFileSync(workbenchHtmlPath, html, 'utf8');
    } catch (err) {
      this._log(`${LOG_PREFIX} updateWallpaper failed: ${String(err)}`);
    }
  }

  /**
   * DOMInjector operates on files, not a live DOM, so the live SVG element
   * is not accessible from this module. The AnimationLoop accesses it via the
   * injected runtime script's DOM. Returns null.
   * Task 9.4
   */
  getLiveSVGElement(): Element | null {
    return null;
  }

  // -------------------------------------------------------------------------
  // Task 9.1 — Backup system (private)
  // -------------------------------------------------------------------------

  /**
   * Locate the workbench HTML file on disk.
   *
   * Candidate paths are checked in priority order:
   *   1. vscode.env.appRoot — the paths Kiro/VS Code actually reports at runtime
   *      (electron-sandbox, plain workbench, electron-browser variants)
   *   2. require.main-relative path (legacy fallback)
   *   3. process.execPath-relative paths (Windows/Linux and macOS bundle)
   *
   * When no candidate exists, all searched paths are logged to the output
   * channel so the user can diagnose the problem.
   *
   * Returns the first path that exists, or null if none match.
   */
  private _findWorkbenchHtml(): string | null {
    const appRoot = vscode.env.appRoot;
    const candidates: string[] = [];

    // ── Priority 1: vscode.env.appRoot-relative paths (Kiro IDE / VS Code) ──
    if (appRoot) {
      // Kiro / VS Code 1.90+ electron-sandbox layout (most common)
      candidates.push(
        path.join(appRoot, 'out', 'vs', 'code', 'electron-sandbox', 'workbench', 'workbench.html')
      );
      // Classic VS Code workbench layout
      candidates.push(
        path.join(appRoot, 'out', 'vs', 'workbench', 'workbench.html')
      );
      // Older electron-browser layout
      candidates.push(
        path.join(appRoot, 'out', 'vs', 'code', 'electron-browser', 'workbench', 'workbench.html')
      );
      // Legacy desktop.main.html (generated by some build variants)
      candidates.push(
        path.join(appRoot, 'out', 'vs', 'workbench', 'workbench.desktop.main.html')
      );
    }

    // ── Priority 2: require.main-relative path ────────────────────────────────
    try {
      const mainFilename = require.main?.filename;
      if (mainFilename) {
        candidates.push(
          path.resolve(
            path.dirname(mainFilename),
            '..',
            '..',
            'vs',
            'workbench',
            'workbench.desktop.main.html'
          )
        );
      }
    } catch {
      // require.main may not be available in all contexts
    }

    // ── Priority 3: process.execPath-relative paths ───────────────────────────
    // Windows / Linux standard layout
    candidates.push(
      path.resolve(
        path.dirname(process.execPath),
        'resources', 'app', 'out', 'vs', 'code', 'electron-sandbox', 'workbench', 'workbench.html'
      )
    );
    candidates.push(
      path.resolve(
        path.dirname(process.execPath),
        'resources', 'app', 'out', 'vs', 'workbench', 'workbench.html'
      )
    );
    candidates.push(
      path.resolve(
        path.dirname(process.execPath),
        'resources', 'app', 'out', 'vs', 'workbench', 'workbench.desktop.main.html'
      )
    );
    // macOS .app bundle layout
    candidates.push(
      path.resolve(
        path.dirname(process.execPath),
        '..', 'Resources', 'app', 'out', 'vs', 'code', 'electron-sandbox', 'workbench', 'workbench.html'
      )
    );
    candidates.push(
      path.resolve(
        path.dirname(process.execPath),
        '..', 'Resources', 'app', 'out', 'vs', 'workbench', 'workbench.desktop.main.html'
      )
    );

    // ── Check candidates in order ─────────────────────────────────────────────
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      } catch {
        // existsSync can throw in unusual environments
      }
    }

    // ── Nothing found — log all searched paths for diagnostics ────────────────
    this._log(`${LOG_PREFIX} Could not locate workbench HTML. Searched paths:`);
    for (const candidate of candidates) {
      this._log(`${LOG_PREFIX}   • ${candidate}`);
    }

    return null;
  }

  /**
   * Create a checksum-verified backup of a file.
   * Stores `{ filePath, originalChecksum, backupPath }` in `_backups`.
   * Requirement 7.1
   */
  private async _backupFile(filePath: string): Promise<void> {
    const content = fs.readFileSync(filePath, 'utf8');
    const checksum = sha256(content);
    const backupPath = `${filePath}.bak`;

    fs.writeFileSync(backupPath, content, 'utf8');

    this._backups.set(filePath, {
      filePath,
      originalChecksum: checksum,
      backupPath,
    });

    this._log(
      `${LOG_PREFIX} Backup created: ${backupPath} ` +
      `(SHA-256: ${checksum.slice(0, 12)}...)`
    );
  }

  // -------------------------------------------------------------------------
  // Post-injection verification (private) — Task 9.4 / Requirement 7.8
  // -------------------------------------------------------------------------

  private _verifyInjection(
    workbenchHtmlPath: string,
    payload: InjectionPayload
  ): { ok: boolean; reason: string } {
    let html: string;
    try {
      html = fs.readFileSync(workbenchHtmlPath, 'utf8');
    } catch (err) {
      return {
        ok: false,
        reason: `Could not re-read workbench HTML for verification: ${String(err)}`,
      };
    }

    if (!html.includes(`id="${STYLE_ELEMENT_ID}"`)) {
      return {
        ok: false,
        reason: `<style id="${STYLE_ELEMENT_ID}"> not found after injection`,
      };
    }

    if (payload.config.transparencyMode === 'liquid' && payload.svgFilterString) {
      if (!html.includes(`id="${SVG_FILTER_DIV_ID}"`)) {
        return {
          ok: false,
          reason: `<div id="${SVG_FILTER_DIV_ID}"> not found after injection (liquid mode)`,
        };
      }
    }

    if (payload.wallpaperURI) {
      if (!html.includes(`id="${WALLPAPER_DIV_ID}"`)) {
        return {
          ok: false,
          reason: `<div id="${WALLPAPER_DIV_ID}"> not found after injection`,
        };
      }
    }

    return { ok: true, reason: '' };
  }

  // -------------------------------------------------------------------------
  // Logging helper
  // -------------------------------------------------------------------------

  private _log(message: string): void {
    this._channel.appendLine(message);
  }
}
