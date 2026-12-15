import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MappingConflictError, MigrationJournal, contentHashOf, mappingKeyOf } from '../journal.js';
import type { MappingKey } from '../journal.js';

/**
 * Ported from the `journal-reference` tag, extended for the composite key and
 * string ids, plus the durability behaviour that tag lacked.
 */

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'journal-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function journalPath(name = 'journal.jsonl'): string {
  return join(dir, name);
}

function openJournal(name?: string): MigrationJournal {
  const journal = new MigrationJournal(journalPath(name));
  journal.load();
  return journal;
}

const ADO = 'Azure DevOps Cloud';
const JIRA = 'Jira';

function key(sourceId: string, overrides: Partial<MappingKey> = {}): MappingKey {
  return { sourceSystem: ADO, domain: 'workItems', sourceId, ...overrides };
}

function target(targetId: string): { targetSystem: string; targetId: string } {
  return { targetSystem: JIRA, targetId };
}

describe('mappingKeyOf', () => {
  it('separates the same id across domains', () => {
    expect(mappingKeyOf(key('42'))).not.toBe(mappingKeyOf(key('42', { domain: 'wiki' })));
  });

  it('separates the same id across source systems', () => {
    expect(mappingKeyOf(key('42'))).not.toBe(
      mappingKeyOf(key('42', { sourceSystem: 'ADO Target' })),
    );
  });

  it('is stable for the same key', () => {
    expect(mappingKeyOf(key('42'))).toBe(mappingKeyOf(key('42')));
  });
});

describe('record', () => {
  it('records a mapping and returns it', () => {
    const journal = openJournal();
    const record = journal.record(key('1'), target('AIE-1'), { status: 'created' });

    expect(record.sourceId).toBe('1');
    expect(record.targetId).toBe('AIE-1');
    expect(record.targetSystem).toBe(JIRA);
    expect(record.status).toBe('created');
    expect(record.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('keeps string target ids intact', () => {
    const journal = openJournal();
    // The reason the reference implementation could not be merged as it stood.
    const record = journal.record(key('4821'), target('AIE-123'), { status: 'created' });
    expect(record.targetId).toBe('AIE-123');
    expect(journal.getTargetId(key('4821'))).toBe('AIE-123');
  });

  it('is idempotent for an identical re-record', () => {
    const journal = openJournal();
    const first = journal.record(key('1'), target('AIE-1'), {
      status: 'created',
      contentHash: 'abc',
    });
    const second = journal.record(key('1'), target('AIE-1'), {
      status: 'created',
      contentHash: 'abc',
    });

    expect(second).toBe(first);
    expect(journal.all()).toHaveLength(1);
  });

  it('throws on a conflicting target id rather than overwriting', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });

    expect(() => journal.record(key('1'), target('AIE-999'), { status: 'created' })).toThrow(
      MappingConflictError,
    );
    expect(journal.getTargetId(key('1'))).toBe('AIE-1');
  });

  it('names both target ids in the conflict message', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    expect(() => journal.record(key('1'), target('AIE-999'), { status: 'created' })).toThrow(
      /existing targetId="AIE-1", new targetId="AIE-999"/,
    );
  });

  // The collision the flat key allowed.
  it('does not collide across domains', () => {
    const journal = openJournal();
    journal.record(key('42'), target('AIE-1'), { status: 'created' });
    journal.record(key('42', { domain: 'wiki' }), target('PAGE-7'), { status: 'created' });

    expect(journal.getTargetId(key('42'))).toBe('AIE-1');
    expect(journal.getTargetId(key('42', { domain: 'wiki' }))).toBe('PAGE-7');
    expect(journal.all()).toHaveLength(2);
  });

  it('does not collide across source systems with overlapping id spaces', () => {
    const journal = openJournal();
    journal.record(key('42'), target('AIE-1'), { status: 'created' });
    journal.record(key('42', { sourceSystem: 'ADO Target' }), target('AIE-2'), {
      status: 'created',
    });
    expect(journal.all()).toHaveLength(2);
  });

  it('requires load() before use', () => {
    const journal = new MigrationJournal(journalPath());
    expect(() => journal.record(key('1'), target('AIE-1'))).toThrow(/load\(\) must be called/);
  });
});

describe('lookups', () => {
  it('returns the target id for a known key, and undefined otherwise', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });

    expect(journal.getTargetId(key('1'))).toBe('AIE-1');
    expect(journal.getTargetId(key('2'))).toBeUndefined();
  });

  it('reports presence', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    expect(journal.has(key('1'))).toBe(true);
    expect(journal.has(key('2'))).toBe(false);
  });

  it('returns the full record', () => {
    const journal = openJournal();
    journal.record(
      key('1'),
      { ...target('AIE-1'), targetUrl: 'https://j/AIE-1' },
      {
        status: 'created',
      },
    );
    expect(journal.get(key('1'))?.targetUrl).toBe('https://j/AIE-1');
  });

  it('orders all() deterministically, numerically within a domain', () => {
    const journal = openJournal();
    for (const id of ['10', '2', '1']) {
      journal.record(key(id), target(`AIE-${id}`), { status: 'created' });
    }
    expect(journal.all().map((r) => r.sourceId)).toEqual(['1', '2', '10']);
  });

  it('returns an empty list when nothing is recorded', () => {
    expect(openJournal().all()).toEqual([]);
  });
});

describe('persistence', () => {
  it('round-trips through disk', () => {
    const first = openJournal();
    first.record(key('1'), target('AIE-1'), { status: 'created' });
    first.record(key('2'), target('AIE-2'), { status: 'created' });

    const second = openJournal();
    expect(second.all().map((r) => [r.sourceId, r.targetId])).toEqual([
      ['1', 'AIE-1'],
      ['2', 'AIE-2'],
    ]);
  });

  // The change that makes resume possible: each record is on disk immediately.
  it('appends each record immediately rather than at the end', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });

    // No save() call, no close: the mapping is already durable.
    const reread = openJournal();
    expect(reread.getTargetId(key('1'))).toBe('AIE-1');
  });

  it('writes a version header as the first line', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });

    const [header] = readFileSync(journalPath(), 'utf-8').split('\n');
    expect(JSON.parse(header ?? '{}')).toEqual({ journal: 'clothed-stability', version: 2 });
  });

  it('starts empty when the file does not exist', () => {
    const journal = new MigrationJournal(journalPath('absent.jsonl'));
    journal.load();
    expect(journal.all()).toEqual([]);
  });

  it('creates the output directory', () => {
    const nested = join(dir, 'deep', 'nested', 'journal.jsonl');
    const journal = new MigrationJournal(nested);
    journal.load();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    expect(readFileSync(nested, 'utf-8')).toContain('AIE-1');
  });

  it('lets a later line supersede an earlier one for the same key', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created', contentHash: 'v1' });
    journal.record(key('1'), target('AIE-1'), { status: 'updated', contentHash: 'v2' });

    const reread = openJournal();
    expect(reread.get(key('1'))?.status).toBe('updated');
    expect(reread.get(key('1'))?.contentHash).toBe('v2');
  });
});

describe('corrupted input', () => {
  // Exactly what a killed process leaves behind. Refusing to load it would make
  // resume impossible, which is the whole point of the journal.
  it('skips a truncated final line', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    writeFileSync(
      journalPath(),
      `${readFileSync(journalPath(), 'utf-8')}{"sourceSystem":"Azu`,
      'utf-8',
    );

    const reread = openJournal();
    expect(reread.all()).toHaveLength(1);
    expect(reread.getTargetId(key('1'))).toBe('AIE-1');
  });

  it('throws on invalid JSON in the middle of the file', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    journal.record(key('2'), target('AIE-2'), { status: 'created' });

    const lines = readFileSync(journalPath(), 'utf-8').split('\n');
    lines[1] = '{ not json';
    writeFileSync(journalPath(), lines.join('\n'), 'utf-8');

    expect(() => openJournal()).toThrow(/invalid JSON on line 2/);
  });

  it('throws when a mid-file record has the wrong shape', () => {
    const header = JSON.stringify({ journal: 'clothed-stability', version: 2 });
    const bad = JSON.stringify({ sourceSystem: ADO, domain: 'workItems', sourceId: 1 });
    const good = JSON.stringify({
      sourceSystem: ADO,
      domain: 'workItems',
      sourceId: '2',
      targetSystem: JIRA,
      targetId: 'AIE-2',
      recordedAt: '2026-01-01T00:00:00.000Z',
      status: 'created',
    });
    writeFileSync(journalPath(), `${header}\n${bad}\n${good}\n`, 'utf-8');

    expect(() => openJournal()).toThrow(/unexpected record on line 2/);
  });

  it('throws when the header is missing', () => {
    writeFileSync(journalPath(), `${JSON.stringify({ nope: true })}\n`, 'utf-8');
    expect(() => openJournal()).toThrow(/missing its header line/);
  });

  // A numeric sourceId is what the previous format wrote.
  it('rejects a v1-shaped numeric id rather than silently coercing it', () => {
    const header = JSON.stringify({ journal: 'clothed-stability', version: 2 });
    const v1ish = JSON.stringify({
      sourceSystem: ADO,
      domain: 'workItems',
      sourceId: 42,
      targetSystem: JIRA,
      targetId: 99,
      recordedAt: '2026-01-01T00:00:00.000Z',
      status: 'created',
    });
    writeFileSync(journalPath(), `${header}\n${v1ish}\n${v1ish}\n`, 'utf-8');
    expect(() => openJournal()).toThrow(/unexpected record on line 2/);
  });
});

describe('compaction', () => {
  it('rewrites one line per surviving mapping', () => {
    const journal = openJournal();
    for (let i = 0; i < 5; i += 1) {
      journal.record(key('1'), target('AIE-1'), {
        status: 'created',
        contentHash: `v${String(i)}`,
      });
    }
    expect(journal.needsCompaction()).toBe(true);

    journal.compact();

    const lines = readFileSync(journalPath(), 'utf-8').trim().split('\n');
    expect(lines).toHaveLength(2); // header + one mapping
    expect(journal.needsCompaction()).toBe(false);
  });

  it('preserves every mapping through compaction', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    journal.record(key('2', { domain: 'wiki' }), target('PAGE-2'), { status: 'created' });
    journal.compact();

    const reread = openJournal();
    expect(reread.all()).toHaveLength(2);
    expect(reread.getTargetId(key('1'))).toBe('AIE-1');
    expect(reread.getTargetId(key('2', { domain: 'wiki' }))).toBe('PAGE-2');
  });

  it('leaves no temp file behind', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    journal.compact();
    expect(() => readFileSync(`${journalPath()}.tmp`, 'utf-8')).toThrow();
  });
});

describe('stats', () => {
  it('counts by status, domain and source system', () => {
    const journal = openJournal();
    journal.record(key('1'), target('AIE-1'), { status: 'created' });
    journal.record(key('2'), target('AIE-2'), { status: 'created' });
    journal.record(key('3', { domain: 'wiki' }), target('PAGE-3'), { status: 'updated' });

    const stats = journal.stats();
    expect(stats.total).toBe(3);
    expect(stats.byStatus).toEqual({ created: 2, updated: 1 });
    expect(stats.byDomain).toEqual({ workItems: 2, wiki: 1 });
    expect(stats.bySourceSystem).toEqual({ [ADO]: 3 });
  });
});

describe('contentHashOf', () => {
  it('is stable regardless of property order', () => {
    expect(contentHashOf({ a: 1, b: 2 })).toBe(contentHashOf({ b: 2, a: 1 }));
  });

  it('changes when a value changes', () => {
    expect(contentHashOf({ a: 1 })).not.toBe(contentHashOf({ a: 2 }));
  });

  it('treats an absent field and an undefined field alike', () => {
    expect(contentHashOf({ a: 1 })).toBe(contentHashOf({ a: 1, b: undefined }));
  });

  it('hashes dates by their instant, not their object identity', () => {
    expect(contentHashOf({ d: new Date('2026-01-01T00:00:00Z') })).toBe(
      contentHashOf({ d: new Date('2026-01-01T00:00:00Z') }),
    );
  });

  it('distinguishes nested differences', () => {
    expect(contentHashOf({ a: { b: [1, 2] } })).not.toBe(contentHashOf({ a: { b: [2, 1] } }));
  });
});
