/** Persistence adapter: ledger + reports under the Zotero data directory. */
import { createEmptyState, sanitizeState } from '../core/ledger';
import type { StatePort } from '../core/ports';
import type { RunReport, SyncState } from '../core/types';

const MAX_REPORT_FILES = 20;

export class ZoteroState implements StatePort {
  private root: string;
  private statePath: string;
  private reportsDir: string;

  constructor() {
    this.root = PathUtils.join(Zotero.DataDirectory.dir, 'folder-sync');
    this.statePath = PathUtils.join(this.root, 'state.json');
    this.reportsDir = PathUtils.join(this.root, 'reports');
  }

  getDataDir(): string {
    return this.root;
  }

  private async ensureDirs(): Promise<void> {
    await IOUtils.makeDirectory(this.root, { ignoreExisting: true, createAncestors: true });
    await IOUtils.makeDirectory(this.reportsDir, { ignoreExisting: true, createAncestors: true });
  }

  async load(): Promise<SyncState> {
    if (!(await IOUtils.exists(this.statePath))) {
      return createEmptyState();
    }
    try {
      const raw = await IOUtils.readJSON(this.statePath);
      return sanitizeState(raw);
    } catch (error) {
      Zotero.logError(`Folder Sync: could not read state file: ${error}`);
      // Corrupt state should not disable the plugin: back it up and start fresh.
      try {
        await IOUtils.move(this.statePath, `${this.statePath}.corrupt-${Date.now()}`);
      } catch {
        // Ignore.
      }
      return createEmptyState();
    }
  }

  async save(state: SyncState): Promise<void> {
    await this.ensureDirs();
    await IOUtils.writeJSON(this.statePath, state, { tmpPath: `${this.statePath}.tmp` });
  }

  async saveReport(report: RunReport): Promise<string> {
    await this.ensureDirs();
    const path = PathUtils.join(this.reportsDir, `${report.id}.json`);
    await IOUtils.writeJSON(path, report, { tmpPath: `${path}.tmp` });
    await this.pruneReports();
    return path;
  }

  private async pruneReports(): Promise<void> {
    try {
      const children = await IOUtils.getChildren(this.reportsDir);
      const reports = children.filter((path: string) => path.endsWith('.json')).sort();
      while (reports.length > MAX_REPORT_FILES) {
        const oldest = reports.shift();
        if (oldest) await IOUtils.remove(oldest, { ignoreAbsent: true });
      }
    } catch (error) {
      Zotero.debug(`Folder Sync: could not prune reports: ${error}`);
    }
  }

  async resetLedger(): Promise<SyncState> {
    const state = await this.load();
    state.entries = {};
    state.pendingConflicts = [];
    state.lastReport = null;
    await this.save(state);
    return state;
  }
}
