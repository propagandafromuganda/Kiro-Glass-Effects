/**
 * Module 10: PerformanceMonitor
 *
 * Tracks frame timing via a 30-frame circular buffer, assigns/reports the
 * current PerformanceTier, and drives the graceful degradation cascade.
 *
 * All degradation steps are emitted in strict order:
 *   REDUCE_FRAME_RATE → DISABLE_ANIMATION → REDUCE_OCTAVES
 *   → DEMOTE_PANEL_TO_FROSTED → DEMOTE_ALL_TO_FROSTED
 *
 * The class is purely reactive — it has no internal timers and is driven
 * entirely by `recordFrame()` calls from the AnimationLoop.
 */

import * as vscode from 'vscode';
import type { FrameMetrics, PerformanceTier, DegradationStep } from './types';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BUFFER_SIZE = 30;

const FRAME_BUDGETS: Record<PerformanceTier, number> = {
  HIGH: 16.6,
  MID: 33.3,
  // LOW uses the same numeric budget as HIGH, but the cascade fires immediately
  // (there is no meaningful animation for LOW — AnimationLoop stays IDLE).
  LOW: 16.6,
};

/** Rolling-average threshold that triggers the sustained-high counter. */
const SUSTAINED_HIGH_THRESHOLD_MS = 50;

/**
 * Ordered list of degradation steps. The cascade must progress through these
 * in order; no step may be skipped.
 */
const DEGRADATION_CASCADE: DegradationStep[] = [
  'REDUCE_FRAME_RATE',
  'DISABLE_ANIMATION',
  'REDUCE_OCTAVES',
  'DEMOTE_PANEL_TO_FROSTED',
  'DEMOTE_ALL_TO_FROSTED',
];

// ---------------------------------------------------------------------------
// PerformanceMonitor class
// ---------------------------------------------------------------------------

export class PerformanceMonitor {
  // ---- Frame buffer --------------------------------------------------------
  private readonly _buffer = new Float64Array(BUFFER_SIZE);
  private _head = 0;
  private _frameCount = 0;

  // ---- Tier & budgets ------------------------------------------------------
  private readonly _tier: PerformanceTier;
  private readonly _frameBudgetMs: number;
  private readonly _channel: vscode.OutputChannel;

  // ---- Degradation state ---------------------------------------------------
  /**
   * Index into DEGRADATION_CASCADE pointing at the NEXT step to emit.
   * -1 means no step has been emitted yet.
   *  0 means REDUCE_FRAME_RATE is the next candidate, etc.
   * Once it equals DEGRADATION_CASCADE.length, the cascade is exhausted.
   */
  private _nextCascadeIndex = 0;
  /** Whether the initial REDUCE_FRAME_RATE step has already been emitted. */
  private _budgetExceededEmitted = false;
  /** Counter of consecutive frames where rolling average > SUSTAINED_HIGH_THRESHOLD_MS. */
  private _sustainedHighFrames = 0;

  // ---- Advisory state ------------------------------------------------------
  /** Ensures the octave advisory is shown at most once per session. */
  private _octaveAdvisoryShown = false;

  // ---- Handlers ------------------------------------------------------------
  private _degradationHandlers: Set<(step: DegradationStep) => void> = new Set();

  // ---------------------------------------------------------------------------
  // Constructor
  // ---------------------------------------------------------------------------

  constructor(tier: PerformanceTier, outputChannel: vscode.OutputChannel) {
    this._tier = tier;
    this._frameBudgetMs = FRAME_BUDGETS[tier];
    this._channel = outputChannel;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Record a single frame's execution time and update the rolling average.
   * Triggers degradation checks after each frame.
   *
   * @param frameMs  Time taken to render the frame, in milliseconds.
   */
  recordFrame(frameMs: number): void {
    // Write into circular buffer
    this._buffer[this._head] = frameMs;
    this._head = (this._head + 1) % BUFFER_SIZE;
    if (this._frameCount < BUFFER_SIZE) {
      this._frameCount++;
    }

    const avg = this._computeRollingAverage();

    // Track sustained-high counter
    if (avg > SUSTAINED_HIGH_THRESHOLD_MS) {
      this._sustainedHighFrames++;
    } else {
      this._sustainedHighFrames = 0;
    }

    this._checkDegradation(avg);
  }

  /**
   * Returns a snapshot of the current frame metrics.
   */
  getMetrics(): FrameMetrics {
    return {
      lastFrameMs: this._frameCount > 0 ? this._buffer[(this._head - 1 + BUFFER_SIZE) % BUFFER_SIZE] : 0,
      rollingAverageMs: this._computeRollingAverage(),
      sustainedHighCount: this._sustainedHighFrames,
    };
  }

  /**
   * Returns the performance tier this monitor was constructed with.
   */
  getTier(): PerformanceTier {
    return this._tier;
  }

  /**
   * Register a handler to be called when a degradation step is required.
   * Returns a `vscode.Disposable` that unregisters the handler when disposed.
   */
  onDegradationRequired(handler: (step: DegradationStep) => void): vscode.Disposable {
    this._degradationHandlers.add(handler);
    return new vscode.Disposable(() => {
      this._degradationHandlers.delete(handler);
    });
  }

  /**
   * Check whether the current turbulenceOctaves setting warrants an advisory
   * notification (> 4). Shows the message at most once per session.
   *
   * Satisfies: Requirement 10.1
   */
  checkOctaveAdvisory(turbulenceOctaves: number): void {
    if (turbulenceOctaves > 4 && !this._octaveAdvisoryShown) {
      this._octaveAdvisoryShown = true;
      vscode.window.showInformationMessage(
        'Kiro Glass: turbulenceOctaves > 4 may impact performance on this hardware.'
      );
    }
  }

  /**
   * Release all handler references. Since this class has no internal timers,
   * no async work is cancelled.
   */
  dispose(): void {
    this._degradationHandlers.clear();
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /**
   * Compute the rolling average over the filled portion of the circular buffer.
   */
  private _computeRollingAverage(): number {
    if (this._frameCount === 0) return 0;
    let sum = 0;
    const count = Math.min(this._frameCount, BUFFER_SIZE);
    for (let i = 0; i < count; i++) {
      sum += this._buffer[i];
    }
    return sum / count;
  }

  /**
   * Core degradation logic — called after every `recordFrame()`.
   *
   * Rules:
   * 1. First check: if rolling average > frameBudgetMs and the
   *    budget-exceeded step hasn't fired yet, emit REDUCE_FRAME_RATE.
   * 2. Sustained check: once the rolling average has been above
   *    SUSTAINED_HIGH_THRESHOLD_MS for > 5 seconds worth of frames
   *    (approximated as sustainedHighFrames > 5000 / frameBudgetMs),
   *    advance to the next cascade step.
   *
   * Steps are never skipped and the cascade stops at DEMOTE_ALL_TO_FROSTED.
   */
  private _checkDegradation(rollingAvg: number): void {
    // Cascade already exhausted — nothing more to emit.
    if (this._nextCascadeIndex >= DEGRADATION_CASCADE.length) return;

    const budgetExceeded = rollingAvg > this._frameBudgetMs;

    // First-response: emit REDUCE_FRAME_RATE once when budget is exceeded.
    if (budgetExceeded && !this._budgetExceededEmitted) {
      this._budgetExceededEmitted = true;
      this._emitDegradation('REDUCE_FRAME_RATE');
      // nextCascadeIndex is now 1 (DISABLE_ANIMATION is next).
      return;
    }

    // Sustained-high check: advance through the cascade when the rolling
    // average has been high for long enough.
    const sustainedThreshold = 5000 / this._frameBudgetMs;
    if (this._sustainedHighFrames > sustainedThreshold) {
      // Reset counter so we don't fire again until the next sustained period.
      this._sustainedHighFrames = 0;

      if (this._nextCascadeIndex < DEGRADATION_CASCADE.length) {
        const step = DEGRADATION_CASCADE[this._nextCascadeIndex];
        this._emitDegradation(step);
      }
    }
  }

  /**
   * Emit a degradation step: call all registered handlers, log to the output
   * channel, and show the user notification with Restore / Reduce Settings
   * action items.
   *
   * Satisfies: Requirement 10.4
   */
  private _emitDegradation(step: DegradationStep): void {
    // Advance the cascade pointer (capped at length so the exhausted guard
    // works correctly).
    this._nextCascadeIndex = Math.min(
      DEGRADATION_CASCADE.indexOf(step) + 1,
      DEGRADATION_CASCADE.length
    );

    this._channel.appendLine(`[Kiro Glass] Performance degradation step emitted: ${step}`);

    // Notify all registered handlers.
    for (const handler of this._degradationHandlers) {
      try {
        handler(step);
      } catch (err) {
        this._channel.appendLine(
          `[Kiro Glass] PerformanceMonitor degradation handler threw: ${String(err)}`
        );
      }
    }

    // Surface the notification to the user.
    vscode.window
      .showInformationMessage(
        `Kiro Glass: Performance degraded — ${step}`,
        'Restore',
        'Reduce Settings'
      )
      .then((selection) => {
        if (selection === 'Restore') {
          // Re-emit the first step as a reset signal so consumers know to
          // undo degradation back to the baseline.
          this._emitDegradation('REDUCE_FRAME_RATE');
        }
        // 'Reduce Settings' — user accepts the degradation; do nothing.
      });
  }
}
