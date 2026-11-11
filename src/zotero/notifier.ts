/** Progress-window based notifications. */
import type { NotifierPort } from '../core/ports';
import type { RunReport } from '../core/types';
import { summarize } from '../core/report';
import { t } from '../i18n';

const ICON_TICK = 'chrome://zotero/skin/16/universal/tick.svg';
const ICON_ERROR = 'chrome://zotero/skin/16/universal/cross.svg';
const PROGRESS_THROTTLE_MS = 250;

export class ZoteroNotifier implements NotifierPort {
  private window: any = null;
  private lastUpdate = 0;
  private lastText = '';

  start(_total: number): void {
    try {
      const win = new Zotero.ProgressWindow({ closeOnClick: false });
      win.changeHeadline(t('notify.running'));
      win.show();
      this.window = win;
      this.lastUpdate = 0;
      this.lastText = '';
    } catch (error) {
      Zotero.debug(`Folder Sync: could not open progress window: ${error}`);
      this.window = null;
    }
  }

  progress(done: number, total: number, message?: string): void {
    if (!this.window) return;
    const now = Date.now();
    if (now - this.lastUpdate < PROGRESS_THROTTLE_MS) return;
    this.lastUpdate = now;
    const text = total > 0 ? `${done}/${total}${message ? ' — ' + message : ''}` : String(done);
    if (text === this.lastText) return;
    this.lastText = text;
    try {
      this.window.changeHeadline(`${t('notify.running')}  ${text}`);
    } catch {
      // Ignore transient window errors.
    }
  }

  finish(report: RunReport): void {
    const win = this.window;
    this.window = null;
    if (!win) return;
    try {
      const hasErrors = report.errors.length > 0;
      win.changeHeadline(t(hasErrors ? 'notify.failed' : 'notify.finished', {
        created: report.counts.created + report.counts.recreated,
        attached: report.counts.attached,
        skipped: report.counts.skippedDuplicates + report.counts.skippedIgnored,
        conflicts: report.counts.conflicts,
        errors: report.errors.length,
        error: report.errors[0] || '',
      }));
      const icon = hasErrors ? ICON_ERROR : ICON_TICK;
      win.addLines(summarize(report, t), icon);
      if (report.counts.conflicts > 0) {
        win.addDescription(t('notify.dashboardHint'));
      }
      win.startCloseTimer(hasErrors ? 15000 : 6000);
    } catch (error) {
      Zotero.debug(`Folder Sync: could not finish progress window: ${error}`);
    }
  }

  error(message: string): void {
    try {
      const win = new Zotero.ProgressWindow({ closeOnClick: true });
      win.changeHeadline(t('notify.running'));
      win.addLines(message, ICON_ERROR);
      win.show();
      win.startCloseTimer(12000);
    } catch (error) {
      Zotero.debug(`Folder Sync: could not show error: ${error}`);
    }
  }
}
