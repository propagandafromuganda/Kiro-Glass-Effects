/**
 * Registry of all --kg-* CSS custom property names used by kiro-glass-effects.
 *
 * CSS_VAR_KEYS  — ordered array for iteration and serialization.
 * CSS_VAR_KEYS_SET — O(1) membership check (use to validate unknown keys).
 */

export const CSS_VAR_KEYS: readonly string[] = Object.freeze([
  '--kg-opacity',
  '--kg-blur',
  '--kg-tint',
  '--kg-noise-opacity',
  '--kg-specular-alpha',
  '--kg-shadow-offset-x',
  '--kg-shadow-offset-y',
]);

export const CSS_VAR_KEYS_SET: ReadonlySet<string> = new Set(CSS_VAR_KEYS);
