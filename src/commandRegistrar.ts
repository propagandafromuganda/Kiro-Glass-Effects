/**
 * Module 9: CommandRegistrar
 *
 * Registers all ten `kiroGlass.*` command palette entries and wires them to
 * their handlers. Uses minimal dependency interfaces to avoid circular imports.
 *
 * Task implemented: 13.1
 * Requirements: 11.1, 11.2, 11.3, 11.4, 11.5
 */

import * as vscode from 'vscode';
import { DEFAULTS } from './defaults';

// ---------------------------------------------------------------------------
// Minimal dependency interfaces (avoids circular imports)
// ---------------------------------------------------------------------------

/**
 * Minimal interface for DOMInjector consumed by CommandRegistrar.
 * The concrete `DOMInjector` class satisfies this interface.
 */
export interface ICommandInjector {
  repairWorkbenchFiles(): Promise<void>;
}

/**
 * Minimal interface for SettingsWebView consumed by CommandRegistrar.
 * The concrete `SettingsWebView` class must satisfy this interface.
 */
export interface ICommandSettingsWebView {
  show(context: vscode.ExtensionContext): void;
}

// ---------------------------------------------------------------------------
// Mode cycle (Requirement 11.2)
// ---------------------------------------------------------------------------

type TransparencyMode = 'none' | 'pure' | 'frosted' | 'liquid';

const MODE_CYCLE: readonly TransparencyMode[] = ['none', 'pure', 'frosted', 'liquid'];

function nextMode(current: string): TransparencyMode {
  const idx = MODE_CYCLE.indexOf(current as TransparencyMode);
  // If current value is somehow not in the cycle, start from 'pure'
  if (idx === -1) {
    return 'pure';
  }
  return MODE_CYCLE[(idx + 1) % MODE_CYCLE.length];
}

// ---------------------------------------------------------------------------
// Top-level DEFAULTS keys to clear on resetDefaults (Requirement 11.4)
// ---------------------------------------------------------------------------

const DEFAULTS_TOP_LEVEL_KEYS: ReadonlyArray<keyof typeof DEFAULTS> = [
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
  'liquidSettings',
];

// ---------------------------------------------------------------------------
// CommandRegistrar
// ---------------------------------------------------------------------------

export class CommandRegistrar {
  private readonly _channel: vscode.OutputChannel;

  constructor(outputChannel: vscode.OutputChannel) {
    this._channel = outputChannel;
  }

  /**
   * Register all ten commands and push their disposables to
   * `context.subscriptions` so they are cleaned up on deactivation.
   *
   * Requirement 11.1
   */
  registerAll(
    context: vscode.ExtensionContext,
    injector: ICommandInjector,
    settingsWebView: ICommandSettingsWebView
  ): void {
    const cfg = () => vscode.workspace.getConfiguration('kiroGlass');

    // ------------------------------------------------------------------
    // kiroGlass.toggleMode — cycle none → pure → frosted → liquid → none
    // Requirement 11.2
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.toggleMode', async () => {
        try {
          const current = cfg().get<string>('transparencyMode', 'none');
          const next = nextMode(current);
          await cfg().update(
            'transparencyMode',
            next,
            vscode.ConfigurationTarget.Global
          );
          this._log(`kiroGlass.toggleMode: ${current} → ${next}`);
        } catch (err) {
          this._handleError('kiroGlass.toggleMode', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.setMode.none
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.setMode.none', async () => {
        try {
          await cfg().update(
            'transparencyMode',
            'none',
            vscode.ConfigurationTarget.Global
          );
          this._log('kiroGlass.setMode.none: transparencyMode set to "none"');
        } catch (err) {
          this._handleError('kiroGlass.setMode.none', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.setMode.pure
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.setMode.pure', async () => {
        try {
          await cfg().update(
            'transparencyMode',
            'pure',
            vscode.ConfigurationTarget.Global
          );
          this._log('kiroGlass.setMode.pure: transparencyMode set to "pure"');
        } catch (err) {
          this._handleError('kiroGlass.setMode.pure', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.setMode.frosted
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.setMode.frosted', async () => {
        try {
          await cfg().update(
            'transparencyMode',
            'frosted',
            vscode.ConfigurationTarget.Global
          );
          this._log('kiroGlass.setMode.frosted: transparencyMode set to "frosted"');
        } catch (err) {
          this._handleError('kiroGlass.setMode.frosted', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.setMode.liquid
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.setMode.liquid', async () => {
        try {
          await cfg().update(
            'transparencyMode',
            'liquid',
            vscode.ConfigurationTarget.Global
          );
          this._log('kiroGlass.setMode.liquid: transparencyMode set to "liquid"');
        } catch (err) {
          this._handleError('kiroGlass.setMode.liquid', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.openSettings — open SettingsWebView panel
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.openSettings', () => {
        try {
          settingsWebView.show(context);
          this._log('kiroGlass.openSettings: settings panel opened');
        } catch (err) {
          this._handleError('kiroGlass.openSettings', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.resetDefaults — clear all kiroGlass.* settings to defaults
    // Requirement 11.4
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.resetDefaults', async () => {
        try {
          const config = cfg();
          await Promise.all(
            DEFAULTS_TOP_LEVEL_KEYS.map((key) =>
              config.update(key, undefined, vscode.ConfigurationTarget.Global)
            )
          );
          this._log(
            `kiroGlass.resetDefaults: cleared ${DEFAULTS_TOP_LEVEL_KEYS.length} settings to defaults`
          );
        } catch (err) {
          this._handleError('kiroGlass.resetDefaults', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.chooseWallpaper — native file dialog → write path
    // Requirement 11.3
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.chooseWallpaper', async () => {
        try {
          const result = await vscode.window.showOpenDialog({
            canSelectMany: false,
            canSelectFolders: false,
            filters: { 'Images': ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] },
            title: 'Select Wallpaper Image',
          });
          if (result && result[0]) {
            const fsPath = result[0].fsPath;
            await cfg().update(
              'wallpaperPath',
              fsPath,
              vscode.ConfigurationTarget.Global
            );
            this._log(`kiroGlass.chooseWallpaper: wallpaperPath set to "${fsPath}"`);
          } else {
            this._log('kiroGlass.chooseWallpaper: dialog cancelled, no path written');
          }
        } catch (err) {
          this._handleError('kiroGlass.chooseWallpaper', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.removeWallpaper — set wallpaperPath to empty string
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.removeWallpaper', async () => {
        try {
          await cfg().update(
            'wallpaperPath',
            '',
            vscode.ConfigurationTarget.Global
          );
          this._log('kiroGlass.removeWallpaper: wallpaperPath cleared');
        } catch (err) {
          this._handleError('kiroGlass.removeWallpaper', err);
        }
      })
    );

    // ------------------------------------------------------------------
    // kiroGlass.repairInstallation — eject + re-inject via DOMInjector
    // Requirement 11.5
    // ------------------------------------------------------------------
    context.subscriptions.push(
      vscode.commands.registerCommand('kiroGlass.repairInstallation', async () => {
        try {
          this._log('kiroGlass.repairInstallation: starting repair…');
          await injector.repairWorkbenchFiles();
          this._log('kiroGlass.repairInstallation: repair complete');
        } catch (err) {
          this._handleError('kiroGlass.repairInstallation', err);
        }
      })
    );
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  private _log(message: string): void {
    this._channel.appendLine(`[CommandRegistrar] ${message}`);
  }

  private _handleError(commandId: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this._log(`ERROR in ${commandId}: ${message}`);
    void vscode.window.showErrorMessage(
      `Kiro Glass Effects — ${commandId} failed: ${message}`
    );
  }
}
