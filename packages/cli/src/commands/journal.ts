import type { Command } from 'commander';
import { MigrationJournal } from '@clothed-stability/core';
import type { MappingRecord } from '@clothed-stability/core';

/**
 * `ado-migrate journal inspect`.
 *
 * Ported from the `journal-reference` tag, with `--domain` and `--source-system`
 * filters that the original could not offer: its key was a bare source id, so
 * there was nothing to filter on.
 *
 * Output goes to stdout rather than the log stream because it is the command's
 * product, not a diagnostic.
 */

export interface JournalFilters {
  readonly domain?: string;
  readonly sourceSystem?: string;
}

export function filterRecords(
  records: readonly MappingRecord[],
  filters: JournalFilters,
): readonly MappingRecord[] {
  return records.filter(
    (record) =>
      (filters.domain === undefined || record.domain === filters.domain) &&
      (filters.sourceSystem === undefined || record.sourceSystem === filters.sourceSystem),
  );
}

function countBy(
  records: readonly MappingRecord[],
  pick: (record: MappingRecord) => string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const record of records) {
    const key = pick(record);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function renderCounts(label: string, counts: Record<string, number>): string[] {
  const keys = Object.keys(counts).sort((a, b) => a.localeCompare(b));
  if (keys.length === 0) return [];
  return [`\n${label}:`, ...keys.map((k) => `  ${k}: ${String(counts[k] ?? 0)}`)];
}

export function renderJournalSummary(
  path: string,
  records: readonly MappingRecord[],
  filters: JournalFilters,
  list: boolean,
): string {
  const lines = ['', 'Migration journal', `  File:  ${path}`, `  Total: ${String(records.length)}`];

  if (filters.domain !== undefined) lines.push(`  Domain filter: ${filters.domain}`);
  if (filters.sourceSystem !== undefined) {
    lines.push(`  Source system filter: ${filters.sourceSystem}`);
  }

  if (records.length === 0) {
    lines.push(
      '',
      'No mappings recorded yet. A journal is written during a live run; a dry',
      'run deliberately writes nothing to it.',
    );
    return lines.join('\n');
  }

  lines.push(
    ...renderCounts(
      'By status',
      countBy(records, (r) => r.status),
    ),
  );
  lines.push(
    ...renderCounts(
      'By domain',
      countBy(records, (r) => r.domain),
    ),
  );
  lines.push(
    ...renderCounts(
      'By source system',
      countBy(records, (r) => r.sourceSystem),
    ),
  );

  if (list) {
    lines.push('', 'Mappings:');
    for (const record of records) {
      lines.push(
        `  ${record.sourceSystem} ${record.domain} ${record.sourceId.padStart(8)} ` +
          `-> ${record.targetSystem} ${record.targetId.padEnd(10)} ` +
          `${record.status}  ${record.recordedAt}`,
      );
    }
  }

  return lines.join('\n');
}

export function registerJournalCommand(program: Command): void {
  const journalCmd = program
    .command('journal')
    .description(
      'Inspect the source-to-target ID mapping journal that live runs append to. ' +
        'A dry run never writes to it.',
    );

  journalCmd
    .command('inspect')
    .description('Print a summary of the migration journal')
    .option('-f, --file <path>', 'Journal file path', './output/migration-journal.jsonl')
    .option('--domain <name>', 'Only mappings for this domain')
    .option('--source-system <name>', 'Only mappings from this source system')
    .option('--list', 'List every mapping, not just the counts', false)
    .addHelpText(
      'after',
      `
Examples:
  ado-migrate journal inspect
  ado-migrate journal inspect --domain workItems --list
  ado-migrate journal inspect --source-system "Azure DevOps Cloud"
  ado-migrate journal inspect -f /data/run1/migration-journal.jsonl`,
    )
    .action((options: { file: string; domain?: string; sourceSystem?: string; list: boolean }) => {
      const journal = new MigrationJournal(options.file);
      journal.load();

      const filters: JournalFilters = {
        ...(options.domain !== undefined ? { domain: options.domain } : {}),
        ...(options.sourceSystem !== undefined ? { sourceSystem: options.sourceSystem } : {}),
      };

      const records = filterRecords(journal.all(), filters);
      process.stdout.write(
        `${renderJournalSummary(journal.path, records, filters, options.list)}\n`,
      );
    });
}
