/**
 * Module 5: AnimationLoop
 *
 * Drives the fluid animation for liquid mode by updating the SVG
 * `feTurbulence` `seed` attribute on each animation frame via
 * `requestAnimationFrame`.
 *
 * State machine: IDLE ↔ RUNNING ↔ PAUSED
 *
 * The loop runs in the Electron renderer process (injected script context),
 * where `window`, `document`, `requestAnimationFrame`, and `performance` are
 * all available. Module-level `typeof window` guards make the class safely
 * importable in Node.js test environments.
 *
 * Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 10.7, 13.4
 */

import type { LiquidSettings, AnimationState } from './types';

// ---------------------------------------------------------------------------
// Minimal DOM surface (matches the environment injected by DOMInjector)
// ---------------------------------------------------------------------------

/** The subset of Element used by AnimationLoop. */
export interface AnimElement {
  querySelector(selector: string): AnimElement | null;
  setAttribute(name: string, value: string): void;
}

// ---------------------------------------------------------------------------
// PerformanceMonitor integration (optional)
// ---------------------------------------------------------------------------

export interface FrameRecorder {
  recordFrame(frameMs: number): void;
}

// ---------------------------------------------------------------------------
// AnimationLoop interface (from design.md Module 5)
// ---------------------------------------------------------------------------

export interface IAnimationLoop {
  start(svgEl: AnimElement, config: LiquidSettings, frameBudgetMs: number): void;
  stop(): void;
  pause(): void;
  resume(): void;
  getState(): AnimationState;
  setFrameBudget(ms: number): void;
  setSpeed(secondsPerCycle: number): void;
  dispose(): void;
  setPerformanceMonitor(monitor: FrameRecorder | null): void;
}

// ---------------------------------------------------------------------------
// Rolling average circular buffer
// ---------------------------------------------------------------------------

const ROLLING_WINDOW = 30;

class RollingBuffer {
  private readonly buf: Float64Array = new Float64Array(ROLLING_WINDOW);
  private head = 0;
  private count = 0;
  private sum = 0;

  push(value: number): void {
    if (this.count === ROLLING_WINDOW) {
      // Evict oldest entry
      this.sum -= this.buf[this.head];
    } else {
      this.count++;
    }
    this.buf[this.head] = value;
    this.sum += value;
    this.head = (this.head + 1) % ROLLING_WINDOW;
  }

  average(): number {
    return this.count === 0 ? 0 : this.sum / this.count;
  }

  isFull(): boolean {
    return this.count === ROLLING_WINDOW;
  }
}

// ---------------------------------------------------------------------------
// AnimationLoop class
// ---------------------------------------------------------------------------

/**
 * Three-state RAF driver for liquid glass turbulence animation.
 *
 * State transitions:
 *   IDLE    → RUNNING : `start()` with speed > 0 and no prefers-reduced-motion
 *   RUNNING → IDLE    : `stop()` or `setSpeed(0)`
 *   RUNNING → PAUSED  : window blur / document.hidden
 *   PAUSED  → RUNNING : window focus / !document.hidden
 *   Any     → IDLE    : `stop()`
 */
export class AnimationLoop implements IAnimationLoop {
  // ---- State ----
  private _state: AnimationState = 'IDLE';

  // ---- DOM references ----
  private svgEl: AnimElement | null = null;
  private turbEl: AnimElement | null = null;

  // ---- Config ----
  private cycleMs = 0;          // fluidAnimationSpeed * 1000
  private frameBudgetMs = 16.6; // default 60 fps budget
  private config: LiquidSettings | null = null;

  // ---- RAF tracking ----
  private rafId: number | null = null;
  private cycleStartTime = 0;   // performance.now() at cycle start
  private pauseTimestamp = 0;   // performance.now() when PAUSED
  private elapsedAtPause = 0;   // accumulated elapsed ms at pause point

  // ---- Frame skipping ----
  private rollingBuffer = new RollingBuffer();
  private skipEvery = 1;        // 1 = no skip; 2 = every 2nd frame; max 4
  private skipCounter = 0;

  // ---- Optional PerformanceMonitor ----
  private monitor: FrameRecorder | null = null;

  // ---- Event listener references (for cleanup) ----
  private readonly _onBlur = (): void => this._handleBlur();
  private readonly _onFocus = (): void => this._handleFocus();
  private readonly _onVisibility = (): void => this._handleVisibility();

  // ---- Listeners-registered flag ----
  private listenersActive = false;

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Start the animation loop.
   *
   * Guards:
   * - If `config.fluidAnimationSpeed === 0`, stays IDLE.
   * - If `prefers-reduced-motion: reduce` is active, stays IDLE (req 10.7 / 13.4).
   */
  start(svgEl: AnimElement, config: LiquidSettings, frameBudgetMs: number): void {
    // Stop any currently-running loop first
    this._toIdle();

    if (config.fluidAnimationSpeed <= 0) {
      // Requirement 8.2: speed = 0 → remain IDLE
      return;
    }

    // Requirement 10.7 / 13.4: respect prefers-reduced-motion
    if (this._prefersReducedMotion()) {
      return;
    }

    // Cache references
    this.svgEl = svgEl;
    this.turbEl = svgEl.querySelector('feTurbulence');
    this.config = config;
    this.frameBudgetMs = frameBudgetMs;
    this.cycleMs = config.fluidAnimationSpeed * 1000;

    // Reset adaptive frame-skip state
    this.rollingBuffer = new RollingBuffer();
    this.skipEvery = 1;
    this.skipCounter = 0;

    // Reset cycle tracking
    this.cycleStartTime = this._now();
    this.elapsedAtPause = 0;

    this._registerListeners();
    this._setState('RUNNING');
    this.rafId = this._requestAnimationFrame(this._tick.bind(this));
  }

  stop(): void {
    this._toIdle();
  }

  pause(): void {
    if (this._state !== 'RUNNING') {
      return;
    }
    this._cancelRaf();
    this.pauseTimestamp = this._now();
    // Accumulate elapsed so resume continues from the right position
    this.elapsedAtPause = (this._now() - this.cycleStartTime + this.elapsedAtPause) % this.cycleMs;
    this._setState('PAUSED');
  }

  resume(): void {
    if (this._state !== 'PAUSED') {
      return;
    }
    // Adjust cycleStartTime so that elapsed at this moment == elapsedAtPause
    this.cycleStartTime = this._now() - this.elapsedAtPause;
    this._setState('RUNNING');
    this.rafId = this._requestAnimationFrame(this._tick.bind(this));
  }

  getState(): AnimationState {
    return this._state;
  }

  setFrameBudget(ms: number): void {
    this.frameBudgetMs = ms;
  }

  setSpeed(secondsPerCycle: number): void {
    if (secondsPerCycle <= 0) {
      // Requirement 8.2: speed → 0 means IDLE
      this._toIdle();
      return;
    }
    this.cycleMs = secondsPerCycle * 1000;
    if (this.config) {
      // Keep config in sync so that a future resume uses the new speed
      // LiquidSettings is readonly, so we reassign the reference with a spread
      this.config = { ...this.config, fluidAnimationSpeed: secondsPerCycle };
    }
  }

  setPerformanceMonitor(monitor: FrameRecorder | null): void {
    this.monitor = monitor;
  }

  dispose(): void {
    this._toIdle();
    this.svgEl = null;
    this.turbEl = null;
    this.config = null;
    this.monitor = null;
  }

  // ---------------------------------------------------------------------------
  // Internal: state helpers
  // ---------------------------------------------------------------------------

  private _setState(next: AnimationState): void {
    this._state = next;
  }

  private _toIdle(): void {
    this._cancelRaf();
    this._unregisterListeners();
    this._setState('IDLE');
  }

  // ---------------------------------------------------------------------------
  // Internal: RAF tick
  // ---------------------------------------------------------------------------

  /**
   * The named RAF callback. Exposed as `_tick` for testability.
   */
  _tick(): void {
    if (this._state !== 'RUNNING') {
      return;
    }

    // Schedule next frame immediately so timing is accurate
    this.rafId = this._requestAnimationFrame(this._tick.bind(this));

    // ---- Frame-skip logic ----
    this.skipCounter++;
    if (this.skipCounter < this.skipEvery) {
      // Skip this frame — don't update the DOM
      return;
    }
    this.skipCounter = 0;

    // ---- Compute cycle position ----
    const now = this._now();
    const totalElapsed = (now - this.cycleStartTime + this.elapsedAtPause) % this.cycleMs;
    const t = totalElapsed / this.cycleMs; // [0, 1)

    // ---- Interpolate seed (0–9999) ----
    const seed = Math.floor(t * 9999);

    // ---- Measure frame execution time ----
    const frameStart = this._now();
    if (this.turbEl) {
      this.turbEl.setAttribute('seed', String(seed));
    }
    const frameMs = this._now() - frameStart;

    // ---- Report to PerformanceMonitor ----
    this.monitor?.recordFrame(frameMs);

    // ---- Update rolling average ----
    this.rollingBuffer.push(frameMs);

    // ---- Adaptive frame-skip recalculation every 30 frames ----
    if (this.rollingBuffer.isFull()) {
      const avg = this.rollingBuffer.average();
      if (avg > this.frameBudgetMs * 1.2) {
        this.skipEvery = Math.min(4, this.skipEvery + 1);
      } else if (avg < this.frameBudgetMs * 0.8) {
        this.skipEvery = Math.max(1, this.skipEvery - 1);
      }
      // Reset the buffer so the next window is independent
      this.rollingBuffer = new RollingBuffer();
    }
  }

  // ---------------------------------------------------------------------------
  // Internal: window/document event handlers
  // ---------------------------------------------------------------------------

  private _handleBlur(): void {
    // Requirement 8.3: window loses focus → PAUSED
    if (this._state === 'RUNNING') {
      this.pause();
    }
  }

  private _handleFocus(): void {
    // Requirement 8.4: window regains focus → RUNNING
    if (this._state === 'PAUSED') {
      this.resume();
    }
  }

  private _handleVisibility(): void {
    if (this._isDocumentHidden()) {
      // Requirement 8.3: document hidden → PAUSED
      if (this._state === 'RUNNING') {
        this.pause();
      }
    } else {
      // Requirement 8.4: document visible → RUNNING
      if (this._state === 'PAUSED') {
        this.resume();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Internal: listener management
  // ---------------------------------------------------------------------------

  private _registerListeners(): void {
    if (this.listenersActive) {
      return;
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', this._onBlur);
      window.addEventListener('focus', this._onFocus);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._onVisibility);
    }
    this.listenersActive = true;
  }

  private _unregisterListeners(): void {
    if (!this.listenersActive) {
      return;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', this._onBlur);
      window.removeEventListener('focus', this._onFocus);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
    this.listenersActive = false;
  }

  // ---------------------------------------------------------------------------
  // Internal: RAF cancellation
  // ---------------------------------------------------------------------------

  private _cancelRaf(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Internal: thin wrappers — allows easy replacement in tests
  // ---------------------------------------------------------------------------

  /** Schedules a RAF callback. Returns the numeric request ID. */
  protected _requestAnimationFrame(cb: () => void): number {
    if (typeof requestAnimationFrame !== 'undefined') {
      return requestAnimationFrame(cb);
    }
    // Fallback for non-browser environments (e.g., unit-test stubs)
    return 0;
  }

  /** Returns the current high-resolution timestamp. */
  protected _now(): number {
    if (typeof performance !== 'undefined') {
      return performance.now();
    }
    return Date.now();
  }

  /** Returns true when the OS/browser has prefers-reduced-motion: reduce. */
  protected _prefersReducedMotion(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /** Returns true when the document is currently hidden. */
  protected _isDocumentHidden(): boolean {
    if (typeof document === 'undefined') {
      return false;
    }
    return document.hidden;
  }
}

// ---------------------------------------------------------------------------
// Default export and named export
// ---------------------------------------------------------------------------

export default AnimationLoop;
