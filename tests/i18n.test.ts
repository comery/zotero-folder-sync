import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectLocale, dictionaryFor, dictionaryKeys, setLocale, t } from '../src/i18n';

const DYNAMIC_KEYS = [
  ...['manual', 'auto', 'resolve'].map((value) => `trigger.${value}`),
  ...['done', 'skipped', 'failed', 'info'].map((value) => `status.${value}`),
  ...[
    'create',
    'attachExisting',
    'move',
    'addVersion',
    'replaceFile',
    'skipDuplicate',
    'skipUpToDate',
    'skipIgnored',
    'recreate',
    'touch',
    'conflict',
    'removeCollection',
    'ensureCollection',
  ].map((value) => `action.kind.${value}`),
  ...[
    'content_duplicate',
    'already_in_library',
    'library_duplicate',
    'modified_skipped',
  ].map((value) => `action.reason.${value}`),
  ...[
    'file_modified',
    'item_file_mismatch',
    'possible_duplicate',
  ].map((value) => `conflict.type.${value}`),
  ...['keepBoth', 'replace', 'skip', 'attachSecond', 'createNew'].map((value) => `conflict.action.${value}`),
  ...['pending', 'auto-resolved', 'resolved'].map((value) => `conflict.state.${value}`),
  ...[
    'scanned',
    'created',
    'attached',
    'moved',
    'versionsAdded',
    'replaced',
    'recreated',
    'removedCollections',
    'skippedDuplicates',
    'skippedIgnored',
    'upToDate',
    'conflicts',
    'errors',
  ].map((value) => `counts.${value}`),
];

function collectSourceKeys(): Set<string> {
  const keys = new Set<string>();
  const roots = ['src/core', 'src/zotero', 'src/ui', 'src'];
  const files: string[] = [];
  for (const root of roots) {
    try {
      for (const entry of readdirSync(root)) {
        const path = join(root, entry);
        if (statSync(path).isFile() && (path.endsWith('.ts') || path.endsWith('.tsx'))) files.push(path);
      }
    } catch {
      // directory may not exist yet
    }
  }
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\bt\(\s*'([^']+)'/g)) {
      if (!match[1].includes('${')) keys.add(match[1]);
    }
    for (const match of source.matchAll(/code:\s*'([^']+)'/g)) keys.add(match[1]);
  }
  return keys;
}

describe('i18n', () => {
  it('has complete English and Chinese dictionaries', () => {
    const en = dictionaryKeys('en-US');
    const zh = dictionaryKeys('zh-CN');
    expect(zh.sort()).toEqual(en.sort());
    expect(en.length).toBeGreaterThan(150);
  });

  it('defines every key referenced by the source code', () => {
    const keys = collectSourceKeys();
    const dictionary = dictionaryFor('en-US');
    const missing = [...keys, ...DYNAMIC_KEYS].filter((key) => !(key in dictionary));
    expect(missing).toEqual([]);
  });

  it('interpolates placeholders', () => {
    setLocale('en-US');
    expect(t('counts.created')).toBe('Created');
    expect(t('ui.version', { version: '1.2.3' })).toBe('Version 1.2.3');
    expect(t('does.not.exist')).toBe('does.not.exist');
  });

  it('detects Chinese locales', () => {
    expect(detectLocale('zh-CN')).toBe('zh-CN');
    expect(detectLocale('zh-TW')).toBe('zh-CN');
    expect(detectLocale('en-US')).toBe('en-US');
    expect(detectLocale(null)).toBe('en-US');
    setLocale('zh-CN');
    expect(t('ui.button.syncNow')).toBe('立即同步');
    setLocale('en-US');
  });
});
