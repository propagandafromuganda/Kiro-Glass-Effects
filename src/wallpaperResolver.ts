/**
 * Module 7: WallpaperResolver
 *
 * Validates, canonicalizes, and converts a wallpaper filesystem path into a
 * CSP-safe URI for injection into the Electron workbench.
 */

import * as fs from 'fs';
import * as path from 'path';
import type * as vscode from 'vscode';
import type { WallpaperResolution } from './types';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Maximum allowed wallpaper file size: 25 MB. */
export const MAX_FILE_SIZE_BYTES = 26_214_400;

/** MIME types supported for wallpaper images. */
export const SUPPORTED_MIME_TYPES: readonly string[] = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Extension → MIME type mapping.
 * Keys are lower-cased extensions including the leading dot.
 */
const EXT_TO_MIME: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
});

/**
 * Attempt to detect MIME type from the first 12 magic bytes of a file.
 * Returns `null` if no known signature matches.
 */
function detectMimeFromMagicBytes(buffer: Buffer): string | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: 47 49 46 38 ("GIF8")
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return 'image/gif';
  }

  // WEBP: bytes 8-11 = 57 45 42 50 ("WEBP")
  if (
    buffer.length >= 12 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  // SVG: starts with "<?xml" (3C 3F 78 6D 6C) or "<svg" (3C 73 76 67)
  if (buffer.length >= 4) {
    // "<svg"
    if (
      buffer[0] === 0x3c &&
      buffer[1] === 0x73 &&
      buffer[2] === 0x76 &&
      buffer[3] === 0x67
    ) {
      return 'image/svg+xml';
    }
    // "<?xml" (5 bytes)
    if (
      buffer.length >= 5 &&
      buffer[0] === 0x3c &&
      buffer[1] === 0x3f &&
      buffer[2] === 0x78 &&
      buffer[3] === 0x6d &&
      buffer[4] === 0x6c
    ) {
      return 'image/svg+xml';
    }
  }

  return null;
}

/**
 * Read at most `byteCount` bytes from the beginning of a file.
 * Returns an empty Buffer on any error.
 */
async function readLeadingBytes(filePath: string, byteCount: number): Promise<Buffer> {
  let fh: fs.promises.FileHandle | undefined;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const buf = Buffer.alloc(byteCount);
    const { bytesRead } = await fh.read(buf, 0, byteCount, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return Buffer.alloc(0);
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/**
 * Normalize a filesystem path to use forward slashes (for URI construction).
 */
function toForwardSlashes(fsPath: string): string {
  return fsPath.split(path.sep).join('/');
}

// ---------------------------------------------------------------------------
// WallpaperResolver class
// ---------------------------------------------------------------------------

/**
 * Validates, canonicalizes, and converts a wallpaper filesystem path to a
 * CSP-safe URI.
 *
 * All `fs` operations are wrapped in try/catch — this class never throws.
 */
export class WallpaperResolver {
  public readonly MAX_FILE_SIZE_BYTES: number = MAX_FILE_SIZE_BYTES;
  public readonly SUPPORTED_MIME_TYPES: readonly string[] = SUPPORTED_MIME_TYPES;

  private readonly outputChannel: vscode.OutputChannel;

  constructor(outputChannel: vscode.OutputChannel) {
    this.outputChannel = outputChannel;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Resolve a raw wallpaper path to a `WallpaperResolution`, or `null` if the
   * path is empty/invalid/unsupported.
   *
   * Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6
   */
  async resolve(rawPath: string): Promise<WallpaperResolution | null> {
    // Req 5.1 — empty or whitespace-only path: silent null (no diagnostic)
    if (rawPath.trim() === '') {
      return null;
    }

    // Req 5.5 — canonicalize path (resolve relative segments and symlinks)
    const canonicalPath = await this._canonicalize(rawPath);
    if (canonicalPath === null) {
      return null;
    }

    // Req 5.3 — stat the file; reject if it doesn't exist
    const stat = await this._stat(canonicalPath);
    if (stat === null) {
      return null;
    }

    // Req 5.2 — reject files exceeding the size limit
    if (stat.size > this.MAX_FILE_SIZE_BYTES) {
      this._log(
        `File exceeds maximum size of ${this.MAX_FILE_SIZE_BYTES} bytes (${stat.size} bytes)`,
        canonicalPath,
      );
      return null;
    }

    // Req 5.6 — detect MIME type; reject unsupported types
    const mimeType = await this._detectMimeType(canonicalPath);
    if (mimeType === null) {
      this._log('Could not determine MIME type', canonicalPath);
      return null;
    }

    if (!(this.SUPPORTED_MIME_TYPES as string[]).includes(mimeType)) {
      this._log(`Unsupported MIME type "${mimeType}"`, canonicalPath);
      return null;
    }

    // Req 5.4 — construct a CSP-safe URI, preferring vscode-file://
    const { uri, strategy } = this._buildUri(canonicalPath, mimeType, stat.size);

    return {
      uri,
      mimeType,
      fileSizeBytes: stat.size,
      strategy,
    };
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /**
   * Canonicalize the path, resolving relative segments and symlinks.
   * Emits a diagnostic and returns `null` on failure.
   */
  private async _canonicalize(rawPath: string): Promise<string | null> {
    try {
      // First make the path absolute (handles relative paths)
      const absolutePath = path.resolve(rawPath);
      // Then resolve symlinks
      return await fs.promises.realpath(absolutePath);
    } catch (err) {
      this._log(
        `Path does not exist or cannot be resolved: ${(err as NodeJS.ErrnoException).message}`,
        rawPath,
      );
      return null;
    }
  }

  /**
   * Stat a canonicalized file path.
   * Emits a diagnostic and returns `null` on failure.
   */
  private async _stat(canonicalPath: string): Promise<fs.Stats | null> {
    try {
      return await fs.promises.stat(canonicalPath);
    } catch (err) {
      this._log(
        `File not found or inaccessible: ${(err as NodeJS.ErrnoException).message}`,
        canonicalPath,
      );
      return null;
    }
  }

  /**
   * Detect MIME type: first by file extension, then by magic bytes.
   * Returns `null` if the type cannot be determined.
   */
  private async _detectMimeType(canonicalPath: string): Promise<string | null> {
    const ext = path.extname(canonicalPath).toLowerCase();

    if (ext && ext in EXT_TO_MIME) {
      return EXT_TO_MIME[ext];
    }

    // Extension not recognized — fall back to magic bytes
    const bytes = await readLeadingBytes(canonicalPath, 12);
    if (bytes.length === 0) {
      return null;
    }

    return detectMimeFromMagicBytes(bytes);
  }

  /**
   * Construct a CSP-safe URI for the given canonical path.
   * Prefers `vscode-file://vscode-app/` and falls back to a base64 data URI.
   */
  private _buildUri(
    canonicalPath: string,
    mimeType: string,
    _fileSizeBytes: number,
  ): { uri: string; strategy: WallpaperResolution['strategy'] } {
    // Prefer vscode-file:// URI — normalize path separators to forward slashes
    const normalizedPath = toForwardSlashes(canonicalPath);

    // Ensure the path starts with a '/' for the authority-relative URI form.
    // On Windows, canonicalPath looks like "C:/Users/..." after normalization.
    const pathSegment = normalizedPath.startsWith('/')
      ? normalizedPath
      : `/${normalizedPath}`;

    const uri = `vscode-file://vscode-app${pathSegment}`;

    return { uri, strategy: 'vscode-file' };
  }

  /**
   * Build a base64 data URI fallback. Only used when explicitly requested.
   * (Kept as an internal utility; the public resolve() always prefers vscode-file.)
   */
  async buildDataUri(canonicalPath: string, mimeType: string): Promise<string | null> {
    try {
      const data = await fs.promises.readFile(canonicalPath);
      const base64 = data.toString('base64');
      return `data:${mimeType};base64,${base64}`;
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // Diagnostic logging
  // -------------------------------------------------------------------------

  private _log(reason: string, filePath: string): void {
    this.outputChannel.appendLine(`[WallpaperResolver] ${reason}: ${filePath}`);
  }
}
