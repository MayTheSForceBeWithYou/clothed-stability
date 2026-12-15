import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { emptyStatusCounts } from '@clothed-stability/core';
import type { DomainName, RunItemStatus, SystemKind } from '@clothed-stability/core';
import type { Logger } from '@clothed-stability/utils';

/**
 * Run report.
 *
 * `migrate` previously printed a console summary and wrote nothing, so a
 * completed run left no record of what it did -- which for a one-way migration
 * is the only record there will ever be. The shape follows the proven
 * `bulk-updater` reporter: build, print, write.
 */

export interface RunItemResult {
  readonly sourceId: string;
  readonly sourceTitle?: string;
  readonly targetId?: string;
  readonly targetUrl?: string;
  readonly status: RunItemStatus;
  readonly skipReason?: string;
  readonly error?: string;
  readonly warnings?: readonly string[];
}

export interface SystemReport {
  readonly name: string;
  readonly kind: SystemKind;
  readonly baseUrl: string;
  readonly detectedVersion?: string;
  /** The credential's *source*, e.g. `env:JIRA_TOKEN`. Never its value. */
  readonly authSource: string;
}

export interface DomainReport {
  readonly domain: DomainName;
  readonly source: string;
  readonly target: string;
  /** Capabilities the source provides and the target cannot represent. */
  readonly capabilityGaps: readonly string[];
  readonly counts: Readonly<Record<RunItemStatus, number>>;
  readonly items: readonly RunItemResult[];
  /** Fidelity losses observed per item: dropped comments, links, revisions. */
  readonly degradations: readonly string[];
  /** Work a human must finish by hand. */
  readonly manualFollowUp: readonly string[];
}

export interface RunSummary {
  readonly totalItems: number;
  readonly counts: Readonly<Record<RunItemStatus, number>>;
  readonly domainsRun: number;
  readonly failed: number;
}

export interface RunReport {
  readonly configPath: string;
  readonly configVersion: 1 | 2;
  readonly dryRun: boolean;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly systems: readonly SystemReport[];
  readonly domains: readonly DomainReport[];
  readonly summary: RunSummary;
}

export function countStatuses(items: readonly RunItemResult[]): Record<RunItemStatus, number> {
  const counts = emptyStatusCounts();
  for (const item of items) {
    counts[item.status] += 1;
  }
  return counts;
}

export interface BuildRunReportInput {
  readonly configPath: string;
  readonly configVersion: 1 | 2;
  readonly dryRun: boolean;
  readonly startedAt: Date;
  readonly completedAt: Date;
  readonly systems: readonly SystemReport[];
  readonly domains: readonly DomainReport[];
}

export function buildRunReport(input: BuildRunReportInput): RunReport {
  const allItems = input.domains.flatMap((d) => d.items);
  const counts = countStatuses(allItems);

  return {
    configPath: input.configPath,
    configVersion: input.configVersion,
    dryRun: input.dryRun,
    startedAt: input.startedAt.toISOString(),
    completedAt: input.completedAt.toISOString(),
    durationMs: input.completedAt.getTime() - input.startedAt.getTime(),
    systems: input.systems,
    domains: input.domains,
    summary: {
      totalItems: allItems.length,
      counts,
      domainsRun: input.domains.length,
      failed: counts.failed,
    },
  };
}

/**
 * Logs the summary.
 *
 * Capability gaps and manual follow-up are surfaced here as well as in the file,
 * because a loss nobody reads about is a loss discovered after cutover.
 */
export function printRunSummary(report: RunReport, logger: Logger): void {
  logger.info(
    {
      dryRun: report.dryRun,
      durationMs: report.durationMs,
      domainsRun: report.summary.domainsRun,
      totalItems: report.summary.totalItems,
      ...report.summary.counts,
    },
    report.dryRun ? 'Dry run complete; nothing was written' : 'Migration complete',
  );

  for (const domain of report.domains) {
    if (domain.capabilityGaps.length > 0) {
      logger.warn(
        { domain: domain.domain, gaps: domain.capabilityGaps },
        'Target cannot represent everything the source provides',
      );
    }
    for (const followUp of domain.manualFollowUp) {
      logger.warn({ domain: domain.domain }, followUp);
    }
  }
}

export async function writeRunReport(report: RunReport, path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
}
