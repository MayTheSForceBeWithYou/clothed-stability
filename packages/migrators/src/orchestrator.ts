import {
  MigrationJournal,
  contentHashOf,
  describeCredentialSource,
  isStatusAllowedForMode,
} from '@clothed-stability/core';
import { isArtifactLink } from '@clothed-stability/core';
import type {
  AdapterContext,
  AdapterRegistry,
  AttachmentContent,
  CanonicalAttachment,
  CanonicalLink,
  CanonicalRef,
  LinkPassEntry,
  DomainCapabilities,
  MappingKey,
  NormalizedConfig,
  NormalizedDomain,
  NormalizedSystem,
  RunItemStatus,
  SourceAdapter,
  SystemConnection,
  TargetAdapter,
} from '@clothed-stability/core';
import { createDryRunGuard, runOverAsyncIterable } from '@clothed-stability/utils';
import type { DryRunGuardOptions } from '@clothed-stability/utils';
import type { Logger } from '@clothed-stability/utils';
import { buildInventory, buildRunReport, countStatuses, describeEntity } from './report.js';
import type { DomainReport, RunItemResult, RunReport, SystemReport } from './report.js';

/**
 * The orchestrator.
 *
 * One flow shared by every domain: resolve adapters, reconcile capabilities,
 * preflight, then stream extract into map into load, recording a result per item.
 * It replaces `IMigrator`, whose `run(dryRun)` signature baked in "one class per
 * migration that knows both ends" -- exactly what this design separates.
 *
 * No journal yet, so `existingTargetId` is always undefined and targets always
 * create. That is precisely today's behaviour, which is what makes the parity
 * check meaningful. Idempotency arrives with the journal.
 */

/** Capabilities compared between source and target, in report order. */
const FIDELITY_CAPABILITIES = [
  'attachments',
  'comments',
  'history',
  'links',
  'hierarchy',
  'customFields',
] as const satisfies readonly (keyof DomainCapabilities)[];

export class MigrationAbortedError extends Error {
  readonly problems: readonly string[];

  constructor(message: string, problems: readonly string[]) {
    super(`${message}\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'MigrationAbortedError';
    this.problems = problems;
  }
}

export interface RunMigrationOptions {
  readonly config: NormalizedConfig;
  readonly configPath: string;
  readonly registry: AdapterRegistry;
  /** Resolved at preflight by the caller; never read from config. */
  readonly credentials: ReadonlyMap<string, string>;
  readonly logger: Logger;
  /** Restrict the run to these domains. Defaults to every configured domain. */
  readonly domains?: readonly string[];
  /** Incremental sync. Requires the source to declare `incremental`. */
  readonly since?: Date;
  readonly dryRun?: boolean;
  /**
   * Stop each domain's extraction after this many entities. Dry run only: a
   * capped live run would leave a half-migrated target that looks complete.
   */
  readonly limit?: number;
  /**
   * Base fetch for adapter contexts. During a dry run it is wrapped in the write
   * guard, so the no-writes guarantee does not depend on adapter discipline.
   */
  readonly fetchFn?: typeof fetch;
  /**
   * ID-mapping journal. Defaults to `execution.journalPath`; injected by tests.
   * A dry run loads it but never writes to it.
   */
  readonly journal?: MigrationJournal;
  /**
   * Overrides adapter resolution. Production resolves from the registry --
   * adapters are stateless and build their client from the context -- so this
   * exists only so tests can supply fakes without a registry.
   */
  readonly createAdapters?: (
    domain: NormalizedDomain,
    sourceSystem: NormalizedSystem,
    targetSystem: NormalizedSystem,
  ) => {
    readonly source: SourceAdapter<unknown>;
    readonly target: TargetAdapter<unknown>;
  };
}

/**
 * POSTs that only read. Azure DevOps runs WIQL queries as `POST .../wiql`, and
 * the source adapter cannot enumerate work items without one. Applied to source
 * contexts only: the target's guard has no exceptions.
 */
const SOURCE_GUARD: DryRunGuardOptions = {
  readOnlyPostPatterns: [/\/_apis\/wit\/wiql(?:[/?]|$)/i],
};

export function connectionFor(system: NormalizedSystem, token: string): SystemConnection {
  const username = system.auth.type === 'basic' ? system.auth.username : undefined;
  return {
    systemName: system.name,
    kind: system.kind,
    baseUrl: system.baseUrl,
    ...(system.deployment !== undefined ? { deployment: system.deployment } : {}),
    token,
    authScheme: system.auth.type,
    ...(username !== undefined ? { username } : {}),
    settings: system.settings,
  };
}

export function contextFor(
  system: NormalizedSystem,
  token: string,
  role: 'source' | 'target',
  domain: NormalizedDomain,
  options: Pick<RunMigrationOptions, 'logger' | 'fetchFn'>,
  dryRun: boolean,
  fetchAttachment?: (attachment: CanonicalAttachment) => Promise<AttachmentContent>,
): AdapterContext {
  const base = options.fetchFn ?? fetch;
  return {
    systemName: system.name,
    connection: connectionFor(system, token),
    logger: options.logger.child({ domain: domain.domain, role, system: system.name }),
    fetchFn: dryRun ? createDryRunGuard(base, role === 'source' ? SOURCE_GUARD : {}) : base,
    dryRun,
    mapping: domain.mapping,
    ...(fetchAttachment !== undefined ? { fetchAttachment } : {}),
  };
}

/** Capabilities the source provides that the target cannot represent. */
export function capabilityGaps(
  source: DomainCapabilities,
  target: DomainCapabilities,
): readonly string[] {
  return FIDELITY_CAPABILITIES.filter((key) => source[key] && !target[key]);
}

/** Yields at most `limit` values, then closes the source so it stops fetching. */
async function* takeFirst<T>(
  source: AsyncIterable<T>,
  limit: number | undefined,
): AsyncGenerator<T> {
  if (limit === undefined) {
    yield* source;
    return;
  }
  let taken = 0;
  for await (const value of source) {
    yield value;
    taken += 1;
    if (taken >= limit) return;
  }
}

export async function runMigration(options: RunMigrationOptions): Promise<RunReport> {
  const { config, registry, logger } = options;
  const dryRun = options.dryRun ?? config.execution.dryRun;
  const startedAt = new Date();

  const selected =
    options.domains === undefined
      ? config.domains
      : config.domains.filter((d) => options.domains?.includes(d.domain));

  if (options.limit !== undefined) {
    if (!dryRun) {
      throw new MigrationAbortedError('--limit is only allowed on a dry run', [
        'a capped live run would leave the target looking complete when it is not',
      ]);
    }
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new MigrationAbortedError('--limit must be a positive integer', [
        `received ${String(options.limit)}`,
      ]);
    }
  }

  if (selected.length === 0) {
    throw new MigrationAbortedError('No domains selected to run', [
      `requested: ${options.domains?.join(', ') ?? '(all)'}; ` +
        `configured: ${config.domains.map((d) => d.domain).join(', ')}`,
    ]);
  }

  // One journal for the whole run: the key carries the domain, so domains share
  // a file without colliding.
  const journal = options.journal ?? new MigrationJournal(config.execution.journalPath);
  journal.load();
  logger.info({ path: journal.path, mappings: journal.stats().total }, 'Loaded ID-mapping journal');

  const systemReports = new Map<string, SystemReport>();
  const domainReports: DomainReport[] = [];

  for (const domain of selected) {
    const sourceSystem = config.systems.get(domain.source);
    const targetSystem = config.systems.get(domain.target);
    if (sourceSystem === undefined || targetSystem === undefined) {
      throw new MigrationAbortedError(`Domain "${domain.domain}" references an unknown system`, [
        `source "${domain.source}", target "${domain.target}"`,
      ]);
    }

    const sourceToken = options.credentials.get(sourceSystem.name);
    const targetToken = options.credentials.get(targetSystem.name);
    if (sourceToken === undefined || targetToken === undefined) {
      throw new MigrationAbortedError(`Domain "${domain.domain}" has an unresolved credential`, [
        `systems "${domain.source}" and "${domain.target}" must both resolve before a run`,
      ]);
    }

    const resolved =
      options.createAdapters !== undefined
        ? options.createAdapters(domain, sourceSystem, targetSystem)
        : {
            source: registry.getSource<unknown>(sourceSystem.kind, domain.domain),
            target: registry.getTarget<unknown>(targetSystem.kind, domain.domain),
          };

    if (resolved.source === undefined || resolved.target === undefined) {
      throw new MigrationAbortedError(`Domain "${domain.domain}" has no adapter pair`, [
        resolved.source === undefined
          ? `no source adapter for kind "${sourceSystem.kind}" and domain "${domain.domain}"`
          : `no target adapter for kind "${targetSystem.kind}" and domain "${domain.domain}"`,
      ]);
    }
    const { source, target } = resolved;

    // --- capability reconciliation, before any work -------------------------
    const problems: string[] = [];
    const gaps = capabilityGaps(source.capabilities, target.capabilities);

    if (!target.capabilities.idempotentUpsert) {
      // Always fatal: without it a re-run duplicates everything.
      problems.push(
        `config.domains.${domain.domain}.target: system "${domain.target}" cannot upsert ` +
          'idempotently, so a re-run would duplicate data.',
      );
    }
    if (options.since !== undefined && !source.capabilities.incremental) {
      problems.push(
        `config.domains.${domain.domain}.source: system "${domain.source}" does not support ` +
          'incremental extraction, so --since cannot be honoured.',
      );
    }
    if (gaps.length > 0 && config.execution.onCapabilityGap === 'fail') {
      problems.push(`config.domains.${domain.domain}: target cannot represent ${gaps.join(', ')}.`);
    }
    if (problems.length > 0) {
      throw new MigrationAbortedError(`Domain "${domain.domain}" cannot run`, problems);
    }

    // --- preflight ----------------------------------------------------------
    const sourceCtx = contextFor(sourceSystem, sourceToken, 'source', domain, options, dryRun);

    // A target adapter holds only its own credentials, so attachment content is
    // fetched through the source adapter and handed over bound to its context.
    const openAttachment = source.openAttachment?.bind(source);
    const fetchAttachment =
      openAttachment === undefined
        ? undefined
        : (attachment: CanonicalAttachment): Promise<AttachmentContent> =>
            openAttachment(sourceCtx, attachment);

    const targetCtx = contextFor(
      targetSystem,
      targetToken,
      'target',
      domain,
      options,
      dryRun,
      fetchAttachment,
    );

    const [sourcePreflight, targetPreflight] = await Promise.all([
      source.preflight(sourceCtx),
      target.preflight(targetCtx),
    ]);

    const preflightProblems = [...sourcePreflight.problems, ...targetPreflight.problems];
    if (!sourcePreflight.ok || !targetPreflight.ok) {
      throw new MigrationAbortedError(
        `Preflight failed for domain "${domain.domain}"`,
        preflightProblems,
      );
    }

    for (const [system, preflight] of [
      [sourceSystem, sourcePreflight],
      [targetSystem, targetPreflight],
    ] as const) {
      systemReports.set(system.name, {
        name: system.name,
        kind: system.kind,
        baseUrl: system.baseUrl,
        ...(preflight.detectedVersion !== undefined
          ? { detectedVersion: preflight.detectedVersion }
          : {}),
        authSource: describeCredentialSource(system.auth),
      });
    }

    // --- extract, map, load -------------------------------------------------
    const items: RunItemResult[] = [];
    const degradations = new Set<string>();

    /**
     * Links queued for the second pass.
     *
     * Only entity-to-entity links are kept. Source-control artifacts are the
     * dominant relation in the measured project (about 9 per item) and can never
     * be created in a target, so queueing them would cost memory for nothing.
     */
    const linkQueue: LinkPassEntry[] = [];

    const extractOptions = options.since !== undefined ? { since: options.since } : {};

    await runOverAsyncIterable(
      takeFirst(source.extract(sourceCtx, extractOptions), options.limit),
      config.execution.concurrency,
      async (entity) => {
        const ref = (entity as { ref: { id: string }; title?: string }).ref;
        const title = (entity as { title?: string }).title;
        const described = describeEntity(entity);

        const mappingKey: MappingKey = {
          sourceSystem: sourceSystem.name,
          domain: domain.domain,
          sourceId: ref.id,
        };
        const hash = contentHashOf(entity);
        const existing = journal.get(mappingKey);

        try {
          // The short-circuit that makes a second run a no-op: a known mapping
          // whose content has not changed needs no call to the target at all.
          if (existing !== undefined && existing.contentHash === hash) {
            items.push({
              sourceId: ref.id,
              ...(title !== undefined ? { sourceTitle: title } : {}),
              ...described,
              targetId: existing.targetId,
              ...(existing.targetUrl !== undefined ? { targetUrl: existing.targetUrl } : {}),
              status: 'unchanged',
            });
            return;
          }

          const outcome = await target.upsert(targetCtx, entity, existing?.targetId);
          const status = outcome.action as RunItemStatus;

          if (!isStatusAllowedForMode(status, dryRun)) {
            // An adapter reporting a write during a dry run is a bug worth failing on.
            throw new Error(
              `adapter reported "${outcome.action}" during a ${dryRun ? 'dry' : 'live'} run`,
            );
          }

          for (const warning of outcome.warnings ?? []) degradations.add(warning);

          // A dry run must not touch the journal: writing it is a write.
          if (!dryRun) {
            journal.record(
              mappingKey,
              {
                targetSystem: targetSystem.name,
                targetId: outcome.targetId,
                ...(outcome.targetUrl !== undefined ? { targetUrl: outcome.targetUrl } : {}),
              },
              { status, contentHash: hash },
            );
          }

          const entityLinks = ((entity as { links?: readonly CanonicalLink[] }).links ?? []).filter(
            (link) => !isArtifactLink(link),
          );
          if (entityLinks.length > 0 && target.linkPass !== undefined) {
            linkQueue.push({
              source: (entity as { ref: CanonicalRef }).ref,
              targetId: outcome.targetId,
              links: entityLinks,
            });
          }

          items.push({
            sourceId: ref.id,
            ...(title !== undefined ? { sourceTitle: title } : {}),
            ...described,
            targetId: outcome.targetId,
            ...(outcome.targetUrl !== undefined ? { targetUrl: outcome.targetUrl } : {}),
            status,
            ...(outcome.warnings !== undefined ? { warnings: outcome.warnings } : {}),
          });
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          logger.error({ domain: domain.domain, sourceId: ref.id, error: message }, 'Item failed');

          if (!config.execution.continueOnError) throw error;

          items.push({
            sourceId: ref.id,
            ...(title !== undefined ? { sourceTitle: title } : {}),
            ...described,
            status: 'failed',
            error: message,
          });
        }
      },
    );

    // --- second pass: links, now that every entity exists -------------------
    if (target.linkPass !== undefined && linkQueue.length > 0) {
      const resolve = (ref: CanonicalRef): string | undefined =>
        journal.getTargetId({
          sourceSystem: ref.system,
          domain: domain.domain,
          sourceId: ref.id,
        });

      const linkResult = await target.linkPass(targetCtx, linkQueue, resolve);
      for (const warning of linkResult.warnings) degradations.add(warning);

      logger.info(
        {
          domain: domain.domain,
          created: linkResult.created,
          skipped: linkResult.skipped,
        },
        dryRun ? 'Link preview complete' : 'Link pass complete',
      );
    }

    const manualFollowUp = gaps.map(
      (gap) =>
        `${gap} is not written by the "${domain.target}" target; migrate it by hand if needed`,
    );

    domainReports.push({
      domain: domain.domain,
      source: domain.source,
      target: domain.target,
      capabilityGaps: gaps,
      counts: countStatuses(items),
      inventory: buildInventory(items),
      items,
      degradations: [...degradations],
      manualFollowUp,
    });

    logger.info(
      { domain: domain.domain, ...countStatuses(items) },
      dryRun ? 'Domain preview complete' : 'Domain migration complete',
    );
  }

  // Compaction is cheap and keeps a long-lived journal from growing without
  // bound across many re-runs. Atomic, so an interrupted compaction is harmless.
  if (!dryRun && journal.needsCompaction()) {
    journal.compact();
    logger.debug({ path: journal.path }, 'Compacted ID-mapping journal');
  }

  return buildRunReport({
    configPath: options.configPath,
    configVersion: config.sourceVersion,
    dryRun,
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    startedAt,
    completedAt: new Date(),
    systems: [...systemReports.values()],
    domains: domainReports,
  });
}
