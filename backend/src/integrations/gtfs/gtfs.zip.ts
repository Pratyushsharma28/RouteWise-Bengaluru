import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

export interface GtfsZipSafetyLimits {
  maxEntries: number;
  maxEntryUncompressedBytes: number;
  maxTotalUncompressedBytes: number;
  maxCompressionRatio: number;
}

export const DEFAULT_GTFS_ZIP_LIMITS: GtfsZipSafetyLimits = {
  maxEntries: 64,
  // Large GTFS stop_times.txt / shapes.txt can expand significantly on city-wide bus feeds
  maxEntryUncompressedBytes: 1024 * 1024 * 1024, // 1 GB per entry
  maxTotalUncompressedBytes: 2 * 1024 * 1024 * 1024, // 2 GB total
  maxCompressionRatio: 120,
};

export interface SafeZipEntry {
  rawFileName: string;
  gtfsFileName: string; // normalized lowercase basename (e.g. 'stops.txt')
  compressedSize: number;
  uncompressedSize: number;
  entry: Entry;
}

export class UnsafeGtfsArchiveError extends Error {
  public readonly code: string;

  constructor(message: string, code = 'UNSAFE_ARCHIVE') {
    super(message);
    this.name = 'UnsafeGtfsArchiveError';
    this.code = code;
  }
}

/**
 * Validates that a local ZIP path is safe, non-URL, and points to an existing regular file.
 */
export function validateLocalArchivePath(filePath: string): {
  resolvedPath: string;
  sizeBytes: number;
  filename: string;
} {
  const trimmed = filePath.trim();
  if (!trimmed) {
    throw new UnsafeGtfsArchiveError('Archive file path is required.', 'INVALID_PATH');
  }

  if (/^(https?|ftp|file):\/\//i.test(trimmed)) {
    throw new UnsafeGtfsArchiveError(
      'Remote URLs are not permitted. Provide a local downloaded ZIP file path.',
      'REMOTE_URL_FORBIDDEN',
    );
  }

  if (trimmed.includes('\0')) {
    throw new UnsafeGtfsArchiveError('Archive path contains invalid null byte.', 'INVALID_PATH');
  }

  const resolvedPath = path.resolve(trimmed);
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(resolvedPath);
  } catch {
    throw new UnsafeGtfsArchiveError(
      `Archive file not found: ${path.basename(resolvedPath)}`,
      'FILE_NOT_FOUND',
    );
  }

  if (stats.isSymbolicLink()) {
    throw new UnsafeGtfsArchiveError(
      'Symlink archive paths are rejected for safety.',
      'SYMLINK_REJECTED',
    );
  }

  if (!stats.isFile()) {
    throw new UnsafeGtfsArchiveError(
      'Provided archive path must be a regular file.',
      'NOT_A_FILE',
    );
  }

  if (path.extname(resolvedPath).toLowerCase() !== '.zip') {
    throw new UnsafeGtfsArchiveError(
      'GTFS archive must be a .zip file.',
      'INVALID_EXTENSION',
    );
  }

  return {
    resolvedPath,
    sizeBytes: stats.size,
    filename: path.basename(resolvedPath),
  };
}

/**
 * Computes a streaming SHA-256 checksum without buffering the archive in memory.
 */
export async function computeFileSha256(resolvedPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(resolvedPath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function isSymlinkEntry(entry: Entry): boolean {
  // High 16 bits of externalFileAttributes hold POSIX mode when created on Unix
  const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
  return unixMode === 0o120000;
}

/**
 * Strictly validates an archive entry name against path traversal, absolute paths,
 * drive letters, backslashes, null bytes, and excessively deep nesting.
 */
export function validateSafeZipEntryName(rawName: string): {
  isDirectory: boolean;
  normalizedGtfsFileName: string;
} {
  if (!rawName || rawName.includes('\0')) {
    throw new UnsafeGtfsArchiveError(
      'ZIP archive contains an empty or null-byte entry name.',
      'UNSAFE_ENTRY',
    );
  }

  if (rawName.includes('\\')) {
    throw new UnsafeGtfsArchiveError(
      `ZIP archive contains unsafe backslash path: ${rawName}`,
      'PATH_TRAVERSAL',
    );
  }

  if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName)) {
    throw new UnsafeGtfsArchiveError(
      `ZIP archive contains absolute path entry: ${rawName}`,
      'PATH_TRAVERSAL',
    );
  }

  const segments = rawName.split('/').filter((seg) => seg.length > 0);
  if (segments.some((seg) => seg === '..' || seg === '.')) {
    throw new UnsafeGtfsArchiveError(
      `ZIP archive contains path traversal entry: ${rawName}`,
      'PATH_TRAVERSAL',
    );
  }

  if (rawName.endsWith('/')) {
    if (segments.length > 1) {
      throw new UnsafeGtfsArchiveError(
        `ZIP archive contains unexpectedly nested directory: ${rawName}`,
        'UNSAFE_ENTRY',
      );
    }
    return { isDirectory: true, normalizedGtfsFileName: '' };
  }

  // Permit root-level GTFS files or a single wrapping folder (e.g., feed/stops.txt)
  if (segments.length > 2) {
    throw new UnsafeGtfsArchiveError(
      `ZIP archive contains unexpectedly nested path: ${rawName}`,
      'UNSAFE_ENTRY',
    );
  }

  const baseName = segments[segments.length - 1];
  const lowerBase = baseName.toLowerCase();

  // Reject executable/hidden or unexpected non-GTFS text files except harmless macOS metadata
  if (rawName.startsWith('__MACOSX/')) {
    return { isDirectory: true, normalizedGtfsFileName: '' };
  }

  if (!lowerBase.endsWith('.txt')) {
    throw new UnsafeGtfsArchiveError(
      `ZIP archive contains unexpected non-.txt entry: ${rawName}`,
      'UNEXPECTED_ENTRY',
    );
  }

  return {
    isDirectory: false,
    normalizedGtfsFileName: lowerBase,
  };
}

/**
 * Opens a GTFS ZIP archive lazily using yauzl (no full-file memory buffering,
 * no disk extraction), validates all entries against traversal and zip-bomb limits,
 * and allows streaming individual .txt entries cleanly.
 */
export class StreamingGtfsZip {
  private readonly zipFile: ZipFile;
  public readonly entriesByName: Map<string, SafeZipEntry>;

  private constructor(zipFile: ZipFile, entriesByName: Map<string, SafeZipEntry>) {
    this.zipFile = zipFile;
    this.entriesByName = entriesByName;
  }

  static async open(
    resolvedPath: string,
    limits: GtfsZipSafetyLimits = DEFAULT_GTFS_ZIP_LIMITS,
  ): Promise<StreamingGtfsZip> {
    const zipFile = await new Promise<ZipFile>((resolve, reject) => {
      yauzl.open(
        resolvedPath,
        { lazyEntries: true, autoClose: false, validateEntrySizes: true },
        (err, opened) => {
          if (err || !opened) {
            reject(
              new UnsafeGtfsArchiveError(
                'Invalid or corrupt ZIP archive.',
                'INVALID_ZIP',
              ),
            );
            return;
          }
          resolve(opened);
        },
      );
    });

    try {
      const entriesByName = await StreamingGtfsZip.indexEntries(zipFile, limits);
      return new StreamingGtfsZip(zipFile, entriesByName);
    } catch (err) {
      zipFile.close();
      throw err;
    }
  }

  private static indexEntries(
    zipFile: ZipFile,
    limits: GtfsZipSafetyLimits,
  ): Promise<Map<string, SafeZipEntry>> {
    return new Promise((resolve, reject) => {
      const entries = new Map<string, SafeZipEntry>();
      let entryCount = 0;
      let totalUncompressed = 0;
      let failed = false;

      const fail = (err: unknown) => {
        if (failed) return;
        failed = true;
        if (err instanceof UnsafeGtfsArchiveError) {
          reject(err);
          return;
        }
        const msg = err instanceof Error ? err.message : '';
        if (/relative path|absolute path|invalid.*file name/i.test(msg)) {
          reject(
            new UnsafeGtfsArchiveError(
              `ZIP archive contains unsafe path entry: ${msg}`,
              'PATH_TRAVERSAL',
            ),
          );
          return;
        }
        reject(
          new UnsafeGtfsArchiveError(
            'Invalid or corrupt ZIP archive structure.',
            'INVALID_ZIP',
          ),
        );
      };

      zipFile.on('error', fail);

      zipFile.on('entry', (entry: Entry) => {
        if (failed) return;

        try {
          entryCount += 1;
          if (entryCount > limits.maxEntries) {
            throw new UnsafeGtfsArchiveError(
              `ZIP archive exceeds maximum entry limit (${limits.maxEntries}).`,
              'ZIP_LIMIT_EXCEEDED',
            );
          }

          if (isSymlinkEntry(entry)) {
            throw new UnsafeGtfsArchiveError(
              `ZIP archive contains forbidden symlink entry: ${entry.fileName}`,
              'SYMLINK_REJECTED',
            );
          }

          const { isDirectory, normalizedGtfsFileName } = validateSafeZipEntryName(
            entry.fileName,
          );

          if (isDirectory) {
            zipFile.readEntry();
            return;
          }

          if (entry.uncompressedSize > limits.maxEntryUncompressedBytes) {
            throw new UnsafeGtfsArchiveError(
              `Archive entry ${entry.fileName} exceeds maximum uncompressed size.`,
              'ZIP_BOMB_SUSPECTED',
            );
          }

          totalUncompressed += entry.uncompressedSize;
          if (totalUncompressed > limits.maxTotalUncompressedBytes) {
            throw new UnsafeGtfsArchiveError(
              'ZIP archive exceeds maximum total uncompressed size.',
              'ZIP_BOMB_SUSPECTED',
            );
          }

          if (
            entry.compressedSize > 0 &&
            entry.uncompressedSize > 1024 * 1024 &&
            entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio
          ) {
            throw new UnsafeGtfsArchiveError(
              `Archive entry ${entry.fileName} exceeds safe compression ratio.`,
              'ZIP_BOMB_SUSPECTED',
            );
          }

          if (entries.has(normalizedGtfsFileName)) {
            throw new UnsafeGtfsArchiveError(
              `ZIP archive contains duplicate GTFS file entry: ${normalizedGtfsFileName}`,
              'DUPLICATE_ENTRY',
            );
          }

          entries.set(normalizedGtfsFileName, {
            rawFileName: entry.fileName,
            gtfsFileName: normalizedGtfsFileName,
            compressedSize: entry.compressedSize,
            uncompressedSize: entry.uncompressedSize,
            entry,
          });

          zipFile.readEntry();
        } catch (err) {
          fail(err);
        }
      });

      zipFile.on('end', () => {
        if (!failed) resolve(entries);
      });

      zipFile.readEntry();
    });
  }

  has(gtfsFileName: string): boolean {
    return this.entriesByName.has(gtfsFileName.toLowerCase());
  }

  listFileNames(): string[] {
    return [...this.entriesByName.keys()].sort();
  }

  openStream(gtfsFileName: string): Promise<Readable> {
    const info = this.entriesByName.get(gtfsFileName.toLowerCase());
    if (!info) {
      throw new UnsafeGtfsArchiveError(
        `Entry not found in archive: ${gtfsFileName}`,
        'ENTRY_NOT_FOUND',
      );
    }

    return new Promise((resolve, reject) => {
      this.zipFile.openReadStream(info.entry, (err, stream) => {
        if (err || !stream) {
          reject(
            new UnsafeGtfsArchiveError(
              `Failed to stream ZIP entry: ${gtfsFileName}`,
              'STREAM_ERROR',
            ),
          );
          return;
        }
        resolve(stream);
      });
    });
  }

  close(): void {
    try {
      this.zipFile.close();
    } catch {
      // Safe close
    }
  }
}
