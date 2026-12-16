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
  /** Source entity type, e.g. "User Story". Feeds the per-type inventory. */
  readonly sourceType?: string;
  readonly sourceState?: string;
  /** How much content the entity carries; what a live run would also write. */
  readonly commentCount?: number;
  readonly attachmentCount?: number;
  readonly linkCount?: number;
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

export interface TypeInventory {
  readonly items: number;
  /** Outcome per status. In a dry run these are would-create / would-update. */
  readonly counts: Readonly<Record<RunItemStatus, number>>;
  readonly comments: number;
  readonly attachments: number;
  readonly links: number;
}

export interface DomainInventory {
  readonly totalItems: number;
  readonly byType: Readonly<Record<string, TypeInventory>>;
  readonly byState: Readonly<Record<string, number>>;
  readonly comments: number;
  readonly attachments: number;
  readonly links: number;
}

export interface DomainReport {
  readonly domain: DomainName;
  readonly source: string;
  readonly target: string;
  /** Capabilities the source provides and the target cannot represent. */
  readonly capabilityGaps: readonly string[];
  readonly counts: Readonly<Record<RunItemStatus, number>>;
  /** What the source holds, by type and state, and what the run did with each. */
  readonly inventory: DomainInventory;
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
  /** Set when the run was capped with --limit, so the counts are a sample. */
  readonly limit?: number;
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

const UNKNOWN = '(unknown)';

/**
 * Reads the descriptive fields every entity kind may carry. Orchestrator code is
 * generic over the entity, so this is deliberately defensive: a domain without a
 * `type` simply contributes no per-type breakdown.
 */
export function describeEntity(
  entity: unknown,
): Pick<
  RunItemResult,
  'sourceType' | 'sourceState' | 'commentCount' | 'attachmentCount' | 'linkCount'
> {
  const e = entity as {
    type?: unknown;
    state?: unknown;
    comments?: unknown;
    attachments?: unknown;
    links?: unknown;
  };
  const count = (value: unknown): number | undefined =>
    Array.isArray(value) ? value.length : undefined;
  const comments = count(e.comments);
  const attachments = count(e.attachments);
  const links = count(e.links);

  return {
    ...(typeof e.type === 'string' ? { sourceType: e.type } : {}),
    ...(typeof e.state === 'string' ? { sourceState: e.state } : {}),
    ...(comments !== undefined ? { commentCount: comments } : {}),
    ...(attachments !== undefined ? { attachmentCount: attachments } : {}),
    ...(links !== undefined ? { linkCount: links } : {}),
  };
}

/** Tallies items by type and state. Pure, so the same figures can be re-derived. */
export function buildInventory(items: readonly RunItemResult[]): DomainInventory {
  const byType = new Map<
    string,
    { items: number; counts: Record<RunItemStatus, number>; c: number; a: number; l: number }
  >();
  const byState = new Map<string, number>();
  let comments = 0;
  let attachments = 0;
  let links = 0;

  for (const item of items) {
    const type = item.sourceType ?? UNKNOWN;
    const state = item.sourceState ?? UNKNOWN;
    const bucket = byType.get(type) ?? {
      items: 0,
      counts: emptyStatusCounts(),
      c: 0,
      a: 0,
      l: 0,
    };
    bucket.items += 1;
    bucket.counts[item.status] += 1;
    bucket.c += item.commentCount ?? 0;
    bucket.a += item.attachmentCount ?? 0;
    bucket.l += item.linkCount ?? 0;
    byType.set(type, bucket);
    byState.set(state, (byState.get(state) ?? 0) + 1);
    comments += item.commentCount ?? 0;
    attachments += item.attachmentCount ?? 0;
    links += item.linkCount ?? 0;
  }

  const sortedEntries = <T>(map: Map<string, T>): [string, T][] =>
    [...map.entries()].sort(([a], [b]) => a.localeCompare(b));

  return {
    totalItems: items.length,
    byType: Object.fromEntries(
      sortedEntries(byType).map(([type, b]) => [
        type,
        {
          items: b.items,
          counts: b.counts,
          comments: b.c,
          attachments: b.a,
          links: b.l,
        } satisfies TypeInventory,
      ]),
    ),
    byState: Object.fromEntries(sortedEntries(byState)),
    comments,
    attachments,
    links,
  };
}

export interface BuildRunReportInput {
  readonly configPath: string;
  readonly configVersion: 1 | 2;
  readonly dryRun: boolean;
  readonly limit?: number;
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
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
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
