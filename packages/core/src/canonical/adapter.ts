import type { Logger } from '@clothed-stability/utils';
import type { AdapterRole, DomainName, SystemKind } from './names.js';

/**
 * Resolved connection settings for one configured system instance.
 *
 * Deliberately loose for now: the per-kind required fields are validated by the
 * config layer in phase 2, which is where the error messages in SPEC.md section
 * 9.6 live. Adapters read the fields their kind requires.
 */
export interface SystemConnection {
  readonly systemName: string;
  readonly kind: SystemKind;
  readonly baseUrl: string;
  readonly deployment?: 'cloud' | 'datacenter';
  /** Resolved secret. Never logged, never written to a report or journal. */
  readonly token: string;
  /** How the token is presented: Basic, bearer, or a system-specific header. */
  readonly authScheme: 'pat' | 'bearer' | 'basic' | 'private-token';
  /** Basic auth only. Never a secret -- the token is in `token`. */
  readonly username?: string;
  /** Remaining per-kind settings: project, projectKey, spaceKey, group, apiVersion. */
  readonly settings: Readonly<Record<string, string | undefined>>;
}

/** Everything an adapter needs to talk to one configured system instance. */
export interface AdapterContext {
  readonly systemName: string;
  readonly connection: SystemConnection;
  /** Named child logger, e.g. `migrate:workItems:target:Jira`. */
  readonly logger: Logger;
  /**
   * Injected fetch. Proxy and CA trust are already applied, and during a dry run
   * this rejects any non-GET/HEAD request, so the no-writes guarantee does not
   * depend on every adapter remembering to check `dryRun`.
   */
  readonly fetchFn: typeof fetch;
  readonly dryRun: boolean;
  /**
   * The domain's configured `mapping` block.
   *
   * Opaque to the orchestrator and typed by whichever adapter consumes it --
   * a work-item target parses it as `WorkItemMapping`. It lives here because
   * mapping is per *domain*, not per system: the same Jira instance can be the
   * target of two migrations with different type maps.
   */
  readonly mapping: Readonly<Record<string, unknown>>;
}

export interface AdapterDescriptor {
  readonly kind: SystemKind;
  readonly domain: DomainName;
  readonly role: AdapterRole;
}

/**
 * What an adapter can and cannot represent for its domain.
 *
 * The orchestrator compares source against target before any work begins, so a
 * fidelity gap is reported up front rather than discovered item by item. A
 * missing `idempotentUpsert` on a target always fails the run: without it a
 * re-run duplicates data.
 */
export interface DomainCapabilities {
  readonly attachments: boolean;
  readonly comments: boolean;
  /** Full revision history, not a rendered summary. */
  readonly history: boolean;
  readonly links: boolean;
  readonly hierarchy: boolean;
  readonly customFields: boolean;
  /** `extract` honours `ExtractOptions.since`. */
  readonly incremental: boolean;
  /** `upsert` with an existing target id updates rather than duplicating. */
  readonly idempotentUpsert: boolean;
  /** `preflight` can validate write permission without writing. */
  readonly dryRunPreflight: boolean;
}

/** Every capability false — a base to spread over, so new flags default to off. */
export function noCapabilities(): DomainCapabilities {
  return {
    attachments: false,
    comments: false,
    history: false,
    links: false,
    hierarchy: false,
    customFields: false,
    incremental: false,
    idempotentUpsert: false,
    dryRunPreflight: false,
  };
}

export interface PreflightReport {
  readonly ok: boolean;
  /** e.g. "Jira 9.12.4 (Data Center)". Recorded in the run report. */
  readonly detectedVersion?: string;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

export interface ExtractOptions {
  /** Incremental sync: only entities changed at or after this instant. */
  readonly since?: Date;
  /** Restrict to specific source ids. Used by resume and targeted re-runs. */
  readonly ids?: readonly string[];
}

export type UpsertAction = 'created' | 'updated' | 'unchanged' | 'would-create' | 'would-update';

export interface UpsertOutcome {
  readonly action: UpsertAction;
  /** Always a string: Jira keys and GitLab paths are not numeric. */
  readonly targetId: string;
  readonly targetUrl?: string;
  readonly warnings?: readonly string[];
}

export interface SourceAdapter<TCanonical> {
  readonly descriptor: AdapterDescriptor;
  readonly capabilities: DomainCapabilities;
  preflight(ctx: AdapterContext): Promise<PreflightReport>;
  /**
   * Streams canonical entities, paging internally.
   *
   * An async iterable rather than a promised array because the measured source
   * project holds 64,455 work items: materialising everything before the first
   * write is what made the previous single-query extract unworkable.
   */
  extract(ctx: AdapterContext, options: ExtractOptions): AsyncIterable<TCanonical>;
  /** Total if cheaply knowable, for progress reporting. */
  estimateCount?(ctx: AdapterContext, options: ExtractOptions): Promise<number | undefined>;
}

export interface TargetAdapter<TCanonical> {
  readonly descriptor: AdapterDescriptor;
  readonly capabilities: DomainCapabilities;
  preflight(ctx: AdapterContext): Promise<PreflightReport>;
  /**
   * Creates or updates one entity.
   *
   * `existingTargetId` comes from the journal; when present the adapter must
   * update rather than create. Must perform no writes when `ctx.dryRun` is true.
   */
  upsert(
    ctx: AdapterContext,
    item: TCanonical,
    existingTargetId: string | undefined,
  ): Promise<UpsertOutcome>;
}
