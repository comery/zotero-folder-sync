/**
 * Plugin controller: owns the public `Zotero.FolderSync` API used by the
 * preferences pane, the Tools menu and the automatic sync timer.
 */
import { SyncEngine } from './core/engine';
import { PlanError } from './core/errors';
import {
  actionKindLabelKey,
  createReport,
  finalizeReport,
  issueToMessage,
  reportToMarkdown,
  summarize,
} from './core/report';
import type {
  ConflictAction,
  ConflictResolution,
  Issue,
  LibraryInfo,
  Progress,
  RunReport,
  Settings,
} from './core/types';
import { getLocale, setLocale, t } from './i18n';
import { readSettings, resolveLibraryID, saveSettings, validateSettings } from './settings';
import { ZoteroFs } from './zotero/fs';
import { ZoteroLibrary } from './zotero/library';
import { ZoteroMetadata } from './zotero/metadata';
import { ZoteroNotifier } from './zotero/notifier';
import { ZoteroState } from './zotero/state';

export const PLUGIN_ID = 'zotero-folder-sync@carpe.local';
export const PANE_ID = 'foldersync-pane';
const AUTO_TICK_MS = 60_000;
const STARTUP_DELAY_MS = 20_000;

export interface PluginEvent {
  type: 'run-started' | 'run-finished' | 'progress' | 'state-changed' | 'settings-changed';
  progress?: Progress | null;
  report?: RunReport;
}

export interface CollectionOption {
  key: string;
  name: string;
  path: string[];
  depth: number;
  label: string;
}

export interface ViewState {
  version: string;
  locale: string;
  settings: Settings;
  libraryID: number;
  libraries: LibraryInfo[];
  collections: CollectionOption[];
  ledgerCount: number;
  pendingConflicts: number;
  pendingConflictList: import('./core/types').PendingConflict[];
  lastReport: RunReport | null;
  lastAttemptAt: number;
  lastSuccessAt: number;
  running: boolean;
  progress: Progress | null;
  dataDir: string;
  nextSyncAt: number;
  issues: Issue[];
}

export interface StartupInfo {
  id: string;
  version: string;
  rootURI: string;
}

type MenuElements = { item: any; separator: any };

export class FolderSyncPlugin {
  version = __PLUGIN_VERSION__;
  private rootURI = '';
  private started = false;
  private startedAt = 0;
  private timer: any = null;
  private startupTimer: any = null;
  private skippedStartupAuto = false;
  private running = false;
  private cancelRequested = false;
  private progress: Progress | null = null;
  private listeners = new Set<(event: PluginEvent) => void>();
  private stateAdapter = new ZoteroState();
  private menus = new Map<any, MenuElements>();

  // ---------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------

  async startup({ id, version, rootURI }: StartupInfo): Promise<void> {
    this.rootURI = rootURI;
    this.version = version || this.version;
    setLocale(Zotero.locale);
    await Zotero.initializationPromise;

    try {
      await Zotero.PreferencePanes.register({
        pluginID: id || PLUGIN_ID,
        src: `${rootURI}content/preferences.xhtml`,
        id: PANE_ID,
        label: t('pane.label'),
        image: `${rootURI}content/icons/foldersync-small.svg`,
        scripts: [`${rootURI}content/scripts/foldersync-prefs.js`],
        stylesheets: [`${rootURI}content/preferences.css`],
      });
    } catch (error) {
      Zotero.logError(`Folder Sync: could not register preference pane: ${error}`);
    }

    this.started = true;
    this.startedAt = Date.now();
    this.startAutoSyncTimer();

    // During app startup the main window may already exist before the plugin is
    // initialised, in which case onMainWindowLoad is not called for it.
    for (const window of Zotero.getMainWindows()) {
      this.onMainWindowLoad(window);
    }
    Zotero.debug(`Folder Sync ${this.version} started (locale ${getLocale()})`);

    // Hidden diagnostic pref: open the dashboard automatically. Used by the
    // integration smoke test and handy when developing the pane.
    try {
      if (Zotero.Prefs.get('folderSync.debugOpenPane')) {
        setTimeout(() => this.openDashboard(), 8000);
      }
    } catch {
      // Ignore.
    }
  }

  shutdown(): void {
    this.started = false;
    this.cancelRequested = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    for (const window of Zotero.getMainWindows()) {
      this.removeMenu(window);
    }
    this.menus.clear();
    this.listeners.clear();
  }

  onMainWindowLoad(window: any): void {
    try {
      this.injectMenu(window);
    } catch (error) {
      Zotero.logError(`Folder Sync: could not add Tools menu: ${error}`);
    }
  }

  onMainWindowUnload(window: any): void {
    this.removeMenu(window);
  }

  // ---------------------------------------------------------------------
  // Public API used by the preferences pane
  // ---------------------------------------------------------------------

  t = (key: string, args?: Record<string, string | number>): string => t(key, args);

  subscribe(listener: (event: PluginEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSettings(): Settings {
    return readSettings();
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    const settings = await saveSettings(patch);
    this.emit({ type: 'settings-changed' });
    return settings;
  }

  isRunning(): boolean {
    return this.running;
  }

  async getViewState(): Promise<ViewState> {
    const settings = readSettings();
    const libraryID = resolveLibraryID(settings);
    let libraries: LibraryInfo[] = [];
    let collections: CollectionOption[] = [];
    try {
      const adapter = new ZoteroLibrary(libraryID);
      libraries = await adapter.listLibraries();
      const rawCollections = await adapter.listCollections(libraryID);
      collections = rawCollections
        .map((collection) => ({
          key: collection.key,
          name: collection.name,
          path: collection.path,
          depth: Math.max(0, collection.path.length - 1),
          label: collection.path.join(' / '),
        }))
        .sort((a, b) => a.label.localeCompare(b.label));
    } catch (error) {
      Zotero.logError(`Folder Sync: could not read library state: ${error}`);
    }

    let state;
    try {
      state = await this.stateAdapter.load();
    } catch {
      state = null;
    }

    const issues = await validateSettings({ ...settings, libraryID });
    const interval = Math.max(5, settings.autoSyncIntervalMinutes) * 60_000;
    return {
      version: this.version,
      locale: getLocale(),
      settings: { ...settings, libraryID },
      libraryID,
      libraries,
      collections,
      ledgerCount: state ? Object.keys(state.entries).length : 0,
      pendingConflicts: state ? state.pendingConflicts.length : 0,
      pendingConflictList: state ? state.pendingConflicts.map((conflict) => ({ ...conflict })) : [],
      lastReport: state?.lastReport ?? null,
      lastAttemptAt: state?.lastAttemptAt ?? 0,
      lastSuccessAt: state?.lastSuccessAt ?? 0,
      running: this.running,
      progress: this.progress,
      dataDir: this.stateAdapter.getDataDir(),
      nextSyncAt:
        settings.autoSyncEnabled && state?.lastAttemptAt ? state.lastAttemptAt + interval : 0,
      issues,
    };
  }

  async validate(): Promise<Issue[]> {
    const settings = readSettings();
    return validateSettings({ ...settings, libraryID: resolveLibraryID(settings) });
  }

  async runSync(options: { trigger: 'manual' | 'auto'; dryRun?: boolean }): Promise<RunReport> {
    if (this.running) throw new Error(t('ui.error.busy'));
    const baseSettings = readSettings();
    const libraryID = resolveLibraryID(baseSettings);
    const settings: Settings = { ...baseSettings, libraryID };
    const dryRun = options.dryRun ?? settings.dryRun;
    const startedAt = Date.now();
    const report = createReport({
      trigger: options.trigger,
      settings,
      libraryID,
      startedAt,
      dryRun,
    });

    const issues = await validateSettings(settings);
    if (issues.length) {
      report.errors.push(...issues.map((issue) => issueToMessage(issue, t)));
      finalizeReport(report, Date.now(), false);
      this.emit({ type: 'run-finished', report });
      return report;
    }
    if (this.running) throw new Error(t('ui.error.busy'));

    this.running = true;
    this.cancelRequested = false;
    this.progress = { phase: 'scan', done: 0, total: 0 };
    this.emit({ type: 'run-started' });
    this.updateMenus();

    const notifier = new ZoteroNotifier();
    const engine = this.createEngine(settings, libraryID, notifier);
    let finalReport = report;
    try {
      const result = await engine.run({
        settings,
        trigger: options.trigger,
        dryRun,
        shouldCancel: () => this.cancelRequested,
        onProgress: (progress) => {
          this.progress = progress;
          this.emit({ type: 'progress', progress });
        },
      });
      finalReport = result;
      return result;
    } catch (error) {
      if (error instanceof PlanError) {
        report.errors.push(issueToMessage({ code: error.code, args: error.args }, t));
      } else {
        report.errors.push(t('error.unexpected', { error: String((error as Error)?.message || error) }));
        Zotero.logError(error as any);
      }
      finalizeReport(report, Date.now(), false);
      return report;
    } finally {
      this.running = false;
      this.progress = null;
      this.emit({ type: 'run-finished', report: finalReport });
      this.updateMenus();
    }
  }

  cancelSync(): void {
    if (this.running) {
      this.cancelRequested = true;
      this.emit({ type: 'progress', progress: this.progress });
    }
  }

  async resolveConflicts(resolutions: ConflictResolution[]): Promise<RunReport> {
    if (this.running) throw new Error(t('ui.error.busy'));
    if (!resolutions.length) throw new Error(t('ui.conflicts.empty'));
    const baseSettings = readSettings();
    const libraryID = resolveLibraryID(baseSettings);
    const settings: Settings = { ...baseSettings, libraryID };
    const report = createReport({
      trigger: 'resolve',
      settings,
      libraryID,
      startedAt: Date.now(),
      dryRun: false,
    });
    const issues = await validateSettings(settings);
    if (issues.length) {
      report.errors.push(...issues.map((issue) => issueToMessage(issue, t)));
      finalizeReport(report, Date.now(), false);
      this.emit({ type: 'run-finished', report });
      return report;
    }
    if (this.running) throw new Error(t('ui.error.busy'));

    this.running = true;
    this.cancelRequested = false;
    this.progress = { phase: 'apply', done: 0, total: resolutions.length };
    this.emit({ type: 'run-started' });
    this.updateMenus();
    const notifier = new ZoteroNotifier();
    const engine = this.createEngine(settings, libraryID, notifier);
    let finalReport = report;
    try {
      const result = await engine.resolve({
        settings,
        resolutions,
        shouldCancel: () => this.cancelRequested,
        onProgress: (progress) => {
          this.progress = progress;
          this.emit({ type: 'progress', progress });
        },
      });
      finalReport = result;
      return result;
    } catch (error) {
      report.errors.push(t('error.unexpected', { error: String((error as Error)?.message || error) }));
      Zotero.logError(error as any);
      finalizeReport(report, Date.now(), false);
      return report;
    } finally {
      this.running = false;
      this.progress = null;
      this.emit({ type: 'run-finished', report: finalReport });
      this.updateMenus();
    }
  }

  async resetLedger(): Promise<void> {
    await this.stateAdapter.resetLedger();
    this.emit({ type: 'state-changed' });
  }

  async openDataDir(): Promise<void> {
    try {
      // Make sure the folder exists before revealing it.
      await this.stateAdapter.save(await this.stateAdapter.load());
      Zotero.File.reveal(this.stateAdapter.getDataDir());
    } catch (error) {
      Zotero.logError(`Folder Sync: could not open data folder: ${error}`);
    }
  }

  async pickFolder(parentWindow: any): Promise<string | null> {
    try {
      const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
      const picker = new FilePicker();
      const window = parentWindow || Zotero.getMainWindow();
      picker.init(window, t('ui.field.rootDir'), picker.modeGetFolder);
      const current = readSettings().rootDir;
      if (current) {
        try {
          picker.displayDirectory = current;
        } catch {
          // Ignore an inaccessible previous folder.
        }
      }
      const result = await picker.show();
      if (result !== picker.returnOK) return null;
      try {
        return picker.file || null;
      } catch {
        return null;
      }
    } catch (error) {
      Zotero.logError(`Folder Sync: folder picker failed: ${error}`);
      return null;
    }
  }

  async exportReport(parentWindow: any): Promise<string | null> {
    let report: RunReport | null = null;
    try {
      const state = await this.stateAdapter.load();
      report = state.lastReport;
    } catch {
      report = null;
    }
    if (!report) throw new Error(t('ui.error.noReport'));

    const markdown = reportToMarkdown(report, t);
    try {
      const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
      const picker = new FilePicker();
      const window = parentWindow || Zotero.getMainWindow();
      picker.init(window, t('ui.button.exportReport'), picker.modeSave);
      picker.defaultExtension = 'md';
      picker.appendFilter('Markdown', '*.md');
      const date = new Date(report.startedAt);
      const pad = (value: number): string => String(value).padStart(2, '0');
      picker.defaultString =
        `folder-sync-report-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
        `${pad(date.getHours())}${pad(date.getMinutes())}.md`;
      const result = await picker.show();
      if (result !== picker.returnOK && result !== picker.returnReplace) return null;
      let path = picker.file;
      if (path && !path.toLowerCase().endsWith('.md')) path += '.md';
      if (!path) return null;
      await IOUtils.writeUTF8(path, markdown);
      return path;
    } catch (error) {
      Zotero.logError(`Folder Sync: could not export report: ${error}`);
      throw error;
    }
  }

  openDashboard(): void {
    try {
      Zotero.Utilities.Internal.openPreferences(PANE_ID);
    } catch (error) {
      Zotero.logError(`Folder Sync: could not open preferences: ${error}`);
    }
  }

  /** Used by the pane to render labels consistently. */
  labelForActionKind(kind: string): string {
    return t(actionKindLabelKey(kind as any));
  }

  summarize(report: RunReport): string {
    return summarize(report, t);
  }

  // ---------------------------------------------------------------------
  // Engine wiring
  // ---------------------------------------------------------------------

  private createEngine(settings: Settings, libraryID: number, notifier: ZoteroNotifier): SyncEngine {
    const fs = new ZoteroFs();
    const library = new ZoteroLibrary(libraryID);
    const metadata = new ZoteroMetadata(libraryID);
    return new SyncEngine({
      fs,
      library,
      metadata,
      state: this.stateAdapter,
      clock: { now: () => Date.now() },
      t,
      notifier,
      log: (message: string) => Zotero.debug(`Folder Sync: ${message}`),
    });
  }

  private emit(event: PluginEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        Zotero.logError(`Folder Sync: listener failed: ${error}`);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Automatic sync
  // ---------------------------------------------------------------------

  private startAutoSyncTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      this.autoSyncTick().catch((error) => Zotero.logError(error as any));
    }, AUTO_TICK_MS);
    this.startupTimer = setTimeout(() => {
      this.autoSyncTick().catch((error) => Zotero.logError(error as any));
    }, STARTUP_DELAY_MS);
  }

  private async autoSyncTick(): Promise<void> {
    if (!this.started || this.running) return;
    const settings = readSettings();
    if (!settings.autoSyncEnabled || !settings.rootDir) return;

    let state;
    try {
      state = await this.stateAdapter.load();
    } catch {
      return;
    }

    if (!this.skippedStartupAuto) {
      this.skippedStartupAuto = true;
      if (!settings.autoSyncOnStartup) return;
    }

    const interval = Math.max(5, settings.autoSyncIntervalMinutes) * 60_000;
    const due = !state.lastAttemptAt || Date.now() >= state.lastAttemptAt + interval;
    if (!due) return;

    const libraryID = resolveLibraryID(settings);
    const issues = await validateSettings({ ...settings, libraryID });
    if (issues.length) {
      Zotero.debug(
        `Folder Sync: skipping automatic sync because settings are invalid: ${issues
          .map((issue) => issue.code)
          .join(', ')}`,
      );
      return;
    }

    try {
      await this.runSync({ trigger: 'auto' });
    } catch (error) {
      Zotero.logError(`Folder Sync: automatic sync failed: ${error}`);
    }
  }

  // ---------------------------------------------------------------------
  // Main window menus
  // ---------------------------------------------------------------------

  private injectMenu(window: any): void {
    const doc = window.document;
    if (!doc || doc.getElementById('foldersync-menu-sync')) return;
    const popup = doc.getElementById('menu_ToolsPopup');
    if (!popup) return;

    const separator = doc.createXULElement('menuitem');
    separator.id = 'foldersync-menu-separator';
    separator.setAttribute('class', 'menuitem-iconic');
    separator.setAttribute('label', t('pane.label'));
    separator.setAttribute('disabled', 'true');

    const syncItem = this.createMenuItem(doc, 'foldersync-menu-sync', t('menu.syncNow'), () => {
      this.runSync({ trigger: 'manual' }).catch((error) => Zotero.logError(error as any));
    });
    const previewItem = this.createMenuItem(doc, 'foldersync-menu-preview', t('menu.preview'), () => {
      this.runSync({ trigger: 'manual', dryRun: true }).catch((error) => Zotero.logError(error as any));
    });
    const dashboardItem = this.createMenuItem(doc, 'foldersync-menu-dashboard', t('menu.dashboard'), () => {
      this.openDashboard();
    });
    const cancelItem = this.createMenuItem(doc, 'foldersync-menu-cancel', t('menu.cancel'), () => {
      this.cancelSync();
    });

    const items = [separator, syncItem, previewItem, dashboardItem, cancelItem];
    for (const item of items) popup.appendChild(item);
    this.menus.set(window, { item: syncItem, separator });
    this.applyMenuState(window);
    Zotero.debug('Folder Sync: Tools menu added');
  }

  private createMenuItem(
    doc: any,
    id: string,
    label: string,
    handler: () => void,
  ): any {
    const item = doc.createXULElement('menuitem');
    item.id = id;
    item.setAttribute('label', label);
    item.addEventListener('command', handler);
    return item;
  }

  private removeMenu(window: any): void {
    try {
      const doc = window?.document;
      if (!doc) return;
      for (const id of [
        'foldersync-menu-separator',
        'foldersync-menu-sync',
        'foldersync-menu-preview',
        'foldersync-menu-dashboard',
        'foldersync-menu-cancel',
      ]) {
        doc.getElementById(id)?.remove();
      }
    } catch {
      // Window may already be gone.
    }
    this.menus.delete(window);
  }

  private updateMenus(): void {
    for (const window of Zotero.getMainWindows()) {
      this.applyMenuState(window);
    }
  }

  private applyMenuState(window: any): void {
    try {
      const doc = window?.document;
      const syncItem = doc?.getElementById('foldersync-menu-sync');
      const previewItem = doc?.getElementById('foldersync-menu-preview');
      const cancelItem = doc?.getElementById('foldersync-menu-cancel');
      if (syncItem) syncItem.disabled = this.running;
      if (previewItem) previewItem.disabled = this.running;
      if (cancelItem) cancelItem.hidden = !this.running;
    } catch {
      // Ignore windows that are being torn down.
    }
  }
}

