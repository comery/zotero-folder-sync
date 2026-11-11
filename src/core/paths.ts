/** Path helpers shared by the scanner, planner and adapters. */

const MAX_NAME_LENGTH = 200;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export function nfc(value: string): string {
  return value.normalize ? value.normalize('NFC') : value;
}

/** Normalize a relative path to POSIX separators and clean redundant segments. */
export function normalizeRelPath(input: string): string {
  const normalized = nfc(input).replace(/\\/g, '/');
  const parts = normalized
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== '.');
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '..') {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.join('/');
}

export function dirnameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

export function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? relPath : relPath.slice(idx + 1);
}

/** Lowercase extension without the dot. */
export function extnameOf(name: string): string {
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
}

export function stripExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx <= 0 ? name : name.slice(0, idx);
}

export function splitDirSegments(dirRelPath: string): string[] {
  if (!dirRelPath) return [];
  return normalizeRelPath(dirRelPath).split('/').filter(Boolean);
}

/**
 * Make a folder name safe to use as a Zotero collection name.
 * Zotero allows most characters, but we sanitize control characters,
 * whitespace and over-long names so the mapping stays deterministic.
 */
export function sanitizeCollectionName(raw: string, fallback = 'Untitled'): string {
  let name = nfc(raw ?? '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (name.length > MAX_NAME_LENGTH) {
    name = name.slice(0, MAX_NAME_LENGTH).trim();
  }
  return name || fallback;
}

/** Build the collection path for a folder, given the configured root collection name. */
export function buildMirrorPath(rootCollectionName: string, dirSegments: string[]): string[] {
  const root = sanitizeCollectionName(rootCollectionName, 'Folder Sync');
  return [root, ...dirSegments.map((segment) => sanitizeCollectionName(segment))];
}

/** Stable key for a collection path (case-insensitive, used for planning). */
export function collectionPathKey(pathSegments: string[]): string {
  return pathSegments.map((segment) => sanitizeCollectionName(segment).toLowerCase()).join('\u0000');
}

export function sameCollectionPath(a: string[], b: string[]): boolean {
  return collectionPathKey(a) === collectionPathKey(b);
}

/** Human readable label for logs and reports. */
export function displayCollectionPath(pathSegments: string[]): string {
  return pathSegments.join(' / ');
}
