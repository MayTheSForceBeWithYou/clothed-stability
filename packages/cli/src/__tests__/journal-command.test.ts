import { describe, expect, it } from 'vitest';
import type { MappingRecord } from '@clothed-stability/core';
import { filterRecords, renderJournalSummary } from '../commands/journal.js';

function record(overrides: Partial<MappingRecord> = {}): MappingRecord {
  return {
    sourceSystem: 'Azure DevOps Cloud',
    domain: 'workItems',
    sourceId: '1',
    targetSystem: 'Jira',
    targetId: 'AIE-1',
    recordedAt: '2026-12-15T00:00:00.000Z',
    status: 'created',
    ...overrides,
  };
}

const RECORDS: readonly MappingRecord[] = [
  record({ sourceId: '1', targetId: 'AIE-1' }),
  record({ sourceId: '2', targetId: 'AIE-2', status: 'updated' }),
  record({ domain: 'wiki', sourceId: '3', targetId: 'PAGE-3', targetSystem: 'Confluence' }),
  record({ sourceSystem: 'ADO Target', sourceId: '4', targetId: 'AIE-4' }),
];

describe('filterRecords', () => {
  // The original journal keyed on a bare source id, so there was nothing to
  // filter on; these only became possible with the composite key.
  it('filters by domain', () => {
    expect(filterRecords(RECORDS, { domain: 'wiki' }).map((r) => r.sourceId)).toEqual(['3']);
  });

  it('filters by source system', () => {
    expect(filterRecords(RECORDS, { sourceSystem: 'ADO Target' }).map((r) => r.sourceId)).toEqual([
      '4',
    ]);
  });

  it('combines both filters', () => {
    expect(
      filterRecords(RECORDS, { domain: 'workItems', sourceSystem: 'Azure DevOps Cloud' }).map(
        (r) => r.sourceId,
      ),
    ).toEqual(['1', '2']);
  });

  it('returns everything with no filters', () => {
    expect(filterRecords(RECORDS, {})).toHaveLength(4);
  });

  it('returns nothing when a filter matches nothing', () => {
    expect(filterRecords(RECORDS, { domain: 'repos' })).toEqual([]);
  });
});

describe('renderJournalSummary', () => {
  it('reports the total and counts by status, domain and source system', () => {
    const out = renderJournalSummary('/j.jsonl', RECORDS, {}, false);
    expect(out).toContain('Total: 4');
    expect(out).toContain('created: 3');
    expect(out).toContain('updated: 1');
    expect(out).toContain('workItems: 3');
    expect(out).toContain('wiki: 1');
    expect(out).toContain('ADO Target: 1');
  });

  it('names any active filters, so a small total is not mistaken for an empty journal', () => {
    const out = renderJournalSummary('/j.jsonl', RECORDS, { domain: 'wiki' }, false);
    expect(out).toContain('Domain filter: wiki');
  });

  it('omits the mapping list unless asked', () => {
    expect(renderJournalSummary('/j.jsonl', RECORDS, {}, false)).not.toContain('Mappings:');
    expect(renderJournalSummary('/j.jsonl', RECORDS, {}, true)).toContain('Mappings:');
  });

  it('lists each mapping with both ends', () => {
    const out = renderJournalSummary('/j.jsonl', RECORDS, {}, true);
    expect(out).toContain('Azure DevOps Cloud workItems');
    expect(out).toContain('-> Jira AIE-1');
  });

  // An empty journal is normal after a dry run, and must not read as a fault.
  it('explains an empty journal rather than printing bare zeros', () => {
    const out = renderJournalSummary('/j.jsonl', [], {}, false);
    expect(out).toContain('No mappings recorded yet');
    expect(out).toContain('a dry');
    expect(out).not.toContain('By status');
  });
});
