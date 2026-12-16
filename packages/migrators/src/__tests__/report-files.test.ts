import { describe, expect, it } from 'vitest';
import { artifactPathsFor, csvField, renderItemsCsv, renderSummaryText } from '../report-files.js';
import { buildInventory, buildRunReport, countStatuses, describeEntity } from '../report.js';
import type { RunItemResult } from '../report.js';

describe('csvField', () => {
  it('leaves plain text alone and quotes commas, quotes and newlines', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
  });

  it('defuses spreadsheet formulas in item titles', () => {
    expect(csvField('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvField('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('renders numbers and blanks', () => {
    expect(csvField(7)).toBe('7');
    expect(csvField(undefined)).toBe('');
  });
});

describe('artifactPathsFor', () => {
  it('derives sibling files from the JSON report path', () => {
    expect(artifactPathsFor('out/dry-run-report.json')).toEqual({
      json: 'out/dry-run-report.json',
      summary: 'out/dry-run-report.summary.txt',
      inventoryCsv: 'out/dry-run-report.inventory.csv',
      itemsCsv: 'out/dry-run-report.items.csv',
    });
  });

  it('copes with a report path that has no extension', () => {
    expect(artifactPathsFor('out/report').summary).toBe('out/report.summary.txt');
  });
});

describe('describeEntity and buildInventory', () => {
  it('reads type, state and content counts when present, and tolerates their absence', () => {
    expect(
      describeEntity({ type: 'Bug', state: 'New', comments: [1, 2], attachments: [], links: [1] }),
    ).toEqual({
      sourceType: 'Bug',
      sourceState: 'New',
      commentCount: 2,
      attachmentCount: 0,
      linkCount: 1,
    });
    expect(describeEntity({ title: 'a wiki page' })).toEqual({});
  });

  it('groups untyped items under (unknown) rather than dropping them', () => {
    const items: RunItemResult[] = [{ sourceId: '1', status: 'would-create' }];
    expect(buildInventory(items).byType['(unknown)']?.items).toBe(1);
  });
});

describe('renderSummaryText', () => {
  const items: RunItemResult[] = [
    { sourceId: '1', sourceType: 'Bug', sourceState: 'New', status: 'would-create' },
    { sourceId: '2', sourceType: 'Bug', status: 'failed', error: 'mapping missing, "x"' },
  ];
  const report = buildRunReport({
    configPath: 'c.json',
    configVersion: 2,
    dryRun: true,
    startedAt: new Date('2026-12-15T00:00:00Z'),
    completedAt: new Date('2026-12-15T00:00:02Z'),
    systems: [],
    domains: [
      {
        domain: 'workItems',
        source: 'A',
        target: 'B',
        capabilityGaps: ['history'],
        counts: countStatuses(items),
        inventory: buildInventory(items),
        items,
        degradations: ['dropped 3 revision(s)'],
        manualFollowUp: [],
      },
    ],
  });

  it('states plainly that nothing was written, and lists counts, losses and failures', () => {
    const text = renderSummaryText(report);
    expect(text).toContain('DRY RUN (nothing was written to any target)');
    expect(text).toContain('Items found in source: 2');
    expect(text).toContain('Outcome: would-create: 1, failed: 1');
    expect(text).toContain('Target cannot represent: history');
    expect(text).toContain('dropped 3 revision(s)');
    expect(text).toContain('2: mapping missing, "x"');
  });

  it('warns when the source returned nothing, since that is a silent connectivity symptom', () => {
    const empty = buildRunReport({
      configPath: 'c.json',
      configVersion: 1,
      dryRun: true,
      startedAt: new Date(),
      completedAt: new Date(),
      systems: [],
      domains: [
        {
          domain: 'workItems',
          source: 'A',
          target: 'B',
          capabilityGaps: [],
          counts: countStatuses([]),
          inventory: buildInventory([]),
          items: [],
          degradations: [],
          manualFollowUp: [],
        },
      ],
    });
    expect(renderSummaryText(empty)).toContain('the source returned no items');
  });

  it('writes one items.csv row per item plus a header', () => {
    expect(renderItemsCsv(report).trim().split('\n')).toHaveLength(3);
  });
});
