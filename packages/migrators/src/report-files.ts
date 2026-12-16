import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join, basename } from 'node:path';
import { RUN_ITEM_STATUSES } from '@clothed-stability/core';
import type { RunReport } from './report.js';

/**
 * Human- and spreadsheet-readable renderings of a run report.
 *
 * The JSON report stays the complete record. These are the same figures laid out
 * so an operator can read the outcome of a dry run on the network where it ran,
 * without a JSON viewer or a way to copy files off the host first.
 */

const MAX_FAILURES_LISTED = 25;
const MAX_DEGRADATIONS_LISTED = 25;

/** RFC 4180 quoting; also defuses spreadsheet formula injection from item titles. */
export function csvField(value: string | number | undefined): string {
  if (value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(fields: readonly (string | number | undefined)[]): string {
  return fields.map(csvField).join(',');
}

/** One row per domain and source type: the metrics of what a run would migrate. */
export function renderInventoryCsv(report: RunReport): string {
  const header = [
    'domain',
    'type',
    'items',
    ...RUN_ITEM_STATUSES,
    'comments',
    'attachments',
    'links',
  ];
  const rows = [csvRow(header)];
  for (const domain of report.domains) {
    for (const [type, bucket] of Object.entries(domain.inventory.byType)) {
      rows.push(
        csvRow([
          domain.domain,
          type,
          bucket.items,
          ...RUN_ITEM_STATUSES.map((status) => bucket.counts[status]),
          bucket.comments,
          bucket.attachments,
          bucket.links,
        ]),
      );
    }
  }
  return `${rows.join('\n')}\n`;
}

/** One row per item, in the order it completed. */
export function renderItemsCsv(report: RunReport): string {
  const rows = [
    csvRow([
      'domain',
      'sourceId',
      'sourceType',
      'sourceState',
      'sourceTitle',
      'status',
      'targetId',
      'comments',
      'attachments',
      'links',
      'warnings',
      'error',
      'skipReason',
    ]),
  ];
  for (const domain of report.domains) {
    for (const item of domain.items) {
      rows.push(
        csvRow([
          domain.domain,
          item.sourceId,
          item.sourceType,
          item.sourceState,
          item.sourceTitle,
          item.status,
          item.targetId,
          item.commentCount,
          item.attachmentCount,
          item.linkCount,
          item.warnings?.join(' | '),
          item.error,
          item.skipReason,
        ]),
      );
    }
  }
  return `${rows.join('\n')}\n`;
}

function table(rows: readonly (readonly string[])[]): string[] {
  if (rows.length === 0) return [];
  const widths = rows[0]?.map((_, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  return rows.map((row) =>
    row
      .map((cell, column) =>
        column === 0 ? cell.padEnd(widths?.[column] ?? 0) : cell.padStart(widths?.[column] ?? 0),
      )
      .join('  ')
      .trimEnd(),
  );
}

/** Plain-text summary: what was found, what would be written, and what is lost. */
export function renderSummaryText(report: RunReport): string {
  const out: string[] = [];
  const mode = report.dryRun ? 'DRY RUN (nothing was written to any target)' : 'LIVE RUN';

  out.push(`Migration report: ${mode}`);
  out.push(`Config:    ${report.configPath} (version ${String(report.configVersion)})`);
  out.push(`Started:   ${report.startedAt}`);
  out.push(`Duration:  ${(report.durationMs / 1000).toFixed(1)}s`);
  if (report.limit !== undefined) {
    out.push(
      `Sample:    capped at ${String(report.limit)} item(s) per domain with --limit; ` +
        'counts below describe the sample, not the whole source.',
    );
  }
  out.push('');

  out.push('Systems reached (preflight passed)');
  for (const system of report.systems) {
    out.push(
      `  ${system.name} [${system.kind}] ${system.baseUrl}` +
        (system.detectedVersion !== undefined ? ` - ${system.detectedVersion}` : '') +
        ` - credential ${system.authSource}`,
    );
  }

  for (const domain of report.domains) {
    out.push('');
    out.push(`Domain "${domain.domain}": ${domain.source} -> ${domain.target}`);
    out.push(`  Items found in source: ${String(domain.inventory.totalItems)}`);
    if (domain.inventory.totalItems === 0) {
      out.push(
        '  WARNING: the source returned no items. Connectivity worked, but check the project ' +
          'name and that the credential can read its work items.',
      );
    }

    const outcome = RUN_ITEM_STATUSES.filter((status) => domain.counts[status] > 0).map(
      (status) => `${status}: ${String(domain.counts[status])}`,
    );
    if (outcome.length > 0) out.push(`  Outcome: ${outcome.join(', ')}`);
    out.push(
      `  Content carried: ${String(domain.inventory.comments)} comment(s), ` +
        `${String(domain.inventory.attachments)} attachment(s), ` +
        `${String(domain.inventory.links)} link(s)`,
    );

    const types = Object.entries(domain.inventory.byType);
    if (types.length > 0) {
      out.push('');
      out.push('  By type');
      const rows: string[][] = [['Type', 'Items', 'Comments', 'Attachments', 'Links']];
      for (const [type, bucket] of types) {
        rows.push([
          type,
          String(bucket.items),
          String(bucket.comments),
          String(bucket.attachments),
          String(bucket.links),
        ]);
      }
      out.push(...table(rows).map((line) => `    ${line}`));
    }

    const states = Object.entries(domain.inventory.byState);
    if (states.length > 0) {
      out.push('');
      out.push('  By state');
      out.push(...table(states.map(([state, n]) => [state, String(n)])).map((l) => `    ${l}`));
    }

    if (domain.capabilityGaps.length > 0) {
      out.push('');
      out.push(`  Target cannot represent: ${domain.capabilityGaps.join(', ')}`);
    }

    if (domain.degradations.length > 0) {
      out.push('');
      out.push(
        `  Content that will be lost or changed (${String(domain.degradations.length)} kinds)`,
      );
      for (const note of domain.degradations.slice(0, MAX_DEGRADATIONS_LISTED)) {
        out.push(`    - ${note}`);
      }
      if (domain.degradations.length > MAX_DEGRADATIONS_LISTED) {
        out.push(
          `    ... and ${String(domain.degradations.length - MAX_DEGRADATIONS_LISTED)} more (see the JSON report)`,
        );
      }
    }

    const failures = domain.items.filter((item) => item.status === 'failed');
    if (failures.length > 0) {
      out.push('');
      out.push(`  Failed items (${String(failures.length)})`);
      for (const item of failures.slice(0, MAX_FAILURES_LISTED)) {
        out.push(`    - ${item.sourceId}: ${item.error ?? 'unknown error'}`);
      }
      if (failures.length > MAX_FAILURES_LISTED) {
        out.push(
          `    ... and ${String(failures.length - MAX_FAILURES_LISTED)} more (see the items CSV)`,
        );
      }
    }

    for (const followUp of domain.manualFollowUp) {
      out.push(`  Manual follow-up: ${followUp}`);
    }
  }

  out.push('');
  out.push(
    `Total: ${String(report.summary.totalItems)} item(s) across ${String(report.summary.domainsRun)} domain(s); ` +
      `${String(report.summary.failed)} failed.`,
  );
  return `${out.join('\n')}\n`;
}

export interface RunArtifactPaths {
  readonly json: string;
  readonly summary: string;
  readonly inventoryCsv: string;
  readonly itemsCsv: string;
}

/** Sibling file names derived from the JSON report path: run.json -> run.summary.txt, etc. */
export function artifactPathsFor(jsonPath: string): RunArtifactPaths {
  const ext = extname(jsonPath);
  const stem = basename(jsonPath, ext === '' ? undefined : ext);
  const dir = dirname(jsonPath);
  return {
    json: jsonPath,
    summary: join(dir, `${stem}.summary.txt`),
    inventoryCsv: join(dir, `${stem}.inventory.csv`),
    itemsCsv: join(dir, `${stem}.items.csv`),
  };
}

/** Writes the summary and both CSVs beside the JSON report. Returns every path. */
export async function writeRunArtifacts(
  report: RunReport,
  jsonPath: string,
): Promise<RunArtifactPaths> {
  const paths = artifactPathsFor(jsonPath);
  await mkdir(dirname(jsonPath), { recursive: true });
  await Promise.all([
    writeFile(paths.json, `${JSON.stringify(report, null, 2)}\n`, 'utf-8'),
    writeFile(paths.summary, renderSummaryText(report), 'utf-8'),
    writeFile(paths.inventoryCsv, renderInventoryCsv(report), 'utf-8'),
    writeFile(paths.itemsCsv, renderItemsCsv(report), 'utf-8'),
  ]);
  return paths;
}
