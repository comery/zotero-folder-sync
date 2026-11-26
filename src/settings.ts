/** Typed access to the plugin preferences plus settings validation. */
import type { Issue, Settings } from './core/types';

const PREF_BRANCH = 'folderSync.';

export const DEFAULTS: Settings = {
  rootDir: '',
  libraryID: 0,
  targetMode: 'mirror',
  rootCollectionName: './',
  targetCollectionKey: '',
  attachmentMode: 'copy',
  extensions: ['pdf'],
  recursive: true,
  maxDepth: 12,
  ignoreExtensions: [],
  onDuplicate: 'skip',
  onModified: 'keepBoth',
  conflictPolicy: 'ask',
  fetchMetadata: true,
  dryRun: false,
  autoSyncEnabled: false,
  autoSyncIntervalMinutes: 60,
  autoSyncOnStartup: true,
  verifyLibraryItems: true,
  removeEmptyCollections: false,
};

function get<T>(key: string, fallback: T): T {
  try {
    const value = Zotero.Prefs.get(PREF_BRANCH + key);
    return value === undefined || value === null ? fallback : (value as T);
  } catch {
    return fallback;
  }
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function splitList(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((part) => part.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean);
}

export function readSettings(): Settings {
  return {
    rootDir: get('rootDir', DEFAULTS.rootDir),
    libraryID: Number(get('libraryID', DEFAULTS.libraryID)) || 0,
    targetMode: oneOf(get('targetMode', DEFAULTS.targetMode), ['mirror', 'single'] as const, 'mirror'),
    rootCollectionName: get('rootCollectionName', DEFAULTS.rootCollectionName),
    targetCollectionKey: get('targetCollectionKey', DEFAULTS.targetCollectionKey),
    attachmentMode: oneOf(
      get('attachmentMode', DEFAULTS.attachmentMode),
      ['copy', 'link'] as const,
      'copy',
    ),
    extensions: splitList(get('extensions', DEFAULTS.extensions.join(', '))),
    recursive: !!get('recursive', DEFAULTS.recursive),
    maxDepth: Number(get('maxDepth', DEFAULTS.maxDepth)) || DEFAULTS.maxDepth,
    ignoreExtensions: splitList(get('ignoreExtensions', '')),
    onDuplicate: oneOf(
      get('onDuplicate', DEFAULTS.onDuplicate),
      ['skip', 'attach', 'createNew'] as const,
      'skip',
    ),
    onModified: oneOf(
      get('onModified', DEFAULTS.onModified),
      ['keepBoth', 'replace', 'skip', 'ask'] as const,
      'keepBoth',
    ),
    conflictPolicy: oneOf(
      get('conflictPolicy', DEFAULTS.conflictPolicy),
      ['ask', 'auto'] as const,
      'ask',
    ),
    fetchMetadata: !!get('fetchMetadata', DEFAULTS.fetchMetadata),
    dryRun: !!get('dryRun', DEFAULTS.dryRun),
    autoSyncEnabled: !!get('autoSyncEnabled', DEFAULTS.autoSyncEnabled),
    autoSyncIntervalMinutes: Number(get('autoSyncIntervalMinutes', DEFAULTS.autoSyncIntervalMinutes)) || 60,
    autoSyncOnStartup: !!get('autoSyncOnStartup', DEFAULTS.autoSyncOnStartup),
    verifyLibraryItems: !!get('verifyLibraryItems', DEFAULTS.verifyLibraryItems),
    removeEmptyCollections: !!get('removeEmptyCollections', DEFAULTS.removeEmptyCollections),
  };
}

export function resolveLibraryID(settings: Settings): number {
  return settings.libraryID > 0 ? settings.libraryID : Zotero.Libraries.userLibraryID;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = readSettings();
  const next: Settings = { ...current, ...patch };
  const set = (key: string, value: unknown): void => {
    try {
      Zotero.Prefs.set(PREF_BRANCH + key, value as any);
    } catch (error) {
      Zotero.logError(`Folder Sync: could not save preference ${key}: ${error}`);
    }
  };
  (
    [
      'rootDir',
      'libraryID',
      'targetMode',
      'rootCollectionName',
      'targetCollectionKey',
      'attachmentMode',
      'recursive',
      'maxDepth',
      'onDuplicate',
      'onModified',
      'conflictPolicy',
      'fetchMetadata',
      'dryRun',
      'autoSyncEnabled',
      'autoSyncIntervalMinutes',
      'autoSyncOnStartup',
      'verifyLibraryItems',
      'removeEmptyCollections',
    ] as const
  ).forEach((key) => {
    if (patch[key] !== undefined) set(key, next[key]);
  });
  if (patch.extensions !== undefined) set('extensions', next.extensions.join(', '));
  if (patch.ignoreExtensions !== undefined) {
    set('ignoreExtensions', next.ignoreExtensions.join(', '));
  }
  return next;
}

/** Validate settings against the current Zotero state. Returns i18n-keyed issues. */
export async function validateSettings(settings: Settings): Promise<Issue[]> {
  const issues: Issue[] = [];

  if (!settings.rootDir) {
    issues.push({ code: 'validation.rootDirMissing' });
  } else {
    let stat: any = null;
    try {
      stat = await IOUtils.stat(settings.rootDir);
    } catch {
      stat = null;
    }
    if (!stat || stat.type !== 'directory') {
      issues.push({ code: 'validation.rootDirNotFound', args: { path: settings.rootDir } });
    }
  }

  if (!settings.libraryID) {
    issues.push({ code: 'validation.libraryMissing' });
  } else {
    const library = Zotero.Libraries.get(settings.libraryID);
    if (!library) issues.push({ code: 'validation.libraryNotFound' });
    else if (!library.editable) issues.push({ code: 'validation.libraryNotEditable' });
  }

  if (!settings.extensions.length) {
    issues.push({ code: 'validation.extensionsEmpty' });
  }

  if (settings.autoSyncIntervalMinutes < 5) {
    issues.push({ code: 'validation.interval' });
  }
  if (settings.maxDepth < 1 || settings.maxDepth > 50) {
    issues.push({ code: 'validation.maxDepth' });
  }

  if (settings.targetMode === 'mirror') {
    // Any value is valid, including the default "./" which maps directly onto the
    // library root and therefore creates no top-level collection.
  } else if (!settings.targetCollectionKey) {
    issues.push({ code: 'validation.targetCollectionMissing' });
  } else if (settings.libraryID) {
    let collection: any = null;
    try {
      collection = Zotero.Collections.getByLibraryAndKey(settings.libraryID, settings.targetCollectionKey);
    } catch {
      collection = null;
    }
    if (!collection) issues.push({ code: 'validation.targetCollectionMissing' });
  }

  return issues;
}

/** PREF keys exposed for the preferences pane's `preference=` attributes. */
export const PREF_NAMES = {
  autoSyncEnabled: `extensions.zotero.${PREF_BRANCH}autoSyncEnabled`,
  autoSyncOnStartup: `extensions.zotero.${PREF_BRANCH}autoSyncOnStartup`,
  dryRun: `extensions.zotero.${PREF_BRANCH}dryRun`,
  fetchMetadata: `extensions.zotero.${PREF_BRANCH}fetchMetadata`,
  recursive: `extensions.zotero.${PREF_BRANCH}recursive`,
  verifyLibraryItems: `extensions.zotero.${PREF_BRANCH}verifyLibraryItems`,
} as const;
