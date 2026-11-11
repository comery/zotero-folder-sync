import { describe, expect, it } from 'vitest';
import { createReport, finalizeReport, reportToMarkdown, summarize } from '../src/core/report';
import { createEmptyState } from '../src/core/ledger';
import { DEFAULT_SETTINGS, fakeT } from './fakes';
import type { RunReport } from '../src/core/types';

function makeReport(overrides: Partial<RunReport> = {}): RunReport {
  const report = createReport({
    trigger: 'manual',
    settings: { ...DEFAULT_SETTINGS },
    libraryID: 1,
    startedAt: 1_700_000_000_000,
    dryRun: false,
  });
  report.counts.created = 2;
  report.counts.skippedDuplicates = 1;
  report.actions = [
    { kind: 'create', status: 'done', relPath: 'A/paper.pdf', title: 'Paper', collectionPath: ['Imported', 'A'] },
  ];
  report.conflicts = [
    { id: 'c1', type: 'file_modified', relPath: 'A/paper.pdf', state: 'pending', resolution: 'keepBoth' },
  ];
  report.warnings = ['warning one'];
  report.errors = ['error one'];
  finalizeReport(report, 1_700_000_001_000, false);
  return Object.assign(report, overrides);
}

describe('report', () => {
  it('exports Markdown with summary, actions, conflicts and warnings', () => {
    const markdown = reportToMarkdown(makeReport(), fakeT);
    expect(markdown).toContain('# report.title');
    expect(markdown).toContain('| counts.created | 2 |');
    expect(markdown).toContain('action.kind.create');
    expect(markdown).toContain('conflict.type.file_modified');
    expect(markdown).toContain('warning one');
    expect(markdown).toContain('error one');
  });

  it('marks dry runs and cancellations', () => {
    const markdown = reportToMarkdown(makeReport({ dryRun: true, cancelled: true }), fakeT);
    expect(markdown).toContain('report.dryRun');
    expect(markdown).toContain('report.cancelled');
  });

  it('summarizes counts for notifications', () => {
    const text = summarize(makeReport(), fakeT);
    expect(text).toContain('notify.summary');
    expect(text).toContain('"created":2');
  });

  it('builds an empty state suitable for a fresh install', () => {
    const state = createEmptyState('/library', 1);
    expect(state.entries).toEqual({});
    expect(state.pendingConflicts).toEqual([]);
    expect(state.history).toEqual([]);
  });
});
