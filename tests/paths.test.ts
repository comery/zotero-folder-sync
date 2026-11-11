import { describe, expect, it } from 'vitest';
import { collectionPathKey, buildMirrorPath, normalizeRelPath, sanitizeCollectionName } from '../src/core/paths';

describe('paths', () => {
  it('normalizes separators and redundant segments', () => {
    expect(normalizeRelPath('a\\b//c/./d/../e.pdf')).toBe('a/b/c/e.pdf');
    expect(normalizeRelPath('/a/b/')).toBe('a/b');
    expect(normalizeRelPath('')).toBe('');
  });

  it('sanitizes collection names', () => {
    expect(sanitizeCollectionName('  My   Folder  ')).toBe('My Folder');
    expect(sanitizeCollectionName('bad\u0000name')).toBe('bad name');
    expect(sanitizeCollectionName('   ')).toBe('Untitled');
    expect(sanitizeCollectionName('x'.repeat(500)).length).toBe(200);
  });

  it('builds mirror paths from folder segments', () => {
    expect(buildMirrorPath('Imported', ['Books', 'Physics'])).toEqual(['Imported', 'Books', 'Physics']);
    expect(buildMirrorPath('', [])).toEqual(['Folder Sync']);
  });

  it('compares collection paths case-insensitively', () => {
    expect(collectionPathKey(['Imported', 'Books'])).toBe(collectionPathKey(['imported', 'books']));
    expect(collectionPathKey(['A'])).not.toBe(collectionPathKey(['B']));
  });
});
