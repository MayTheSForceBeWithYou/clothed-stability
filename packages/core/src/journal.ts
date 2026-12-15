import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { DOMAIN_NAMES } from './canonical/names.js';
import type { DomainName } from './canonical/names.js';
import { RUN_ITEM_STATUSES } from './canonical/status.js';
import type { RunItemStatus } from './canonical/status.js';

/**
 * Source-to-target ID mapping, the thing that makes a re-run safe.
 *
 * Ported from the `journal-reference` tag (`b7977fb`), which was deliberately
 * not merged. What it got right is kept: atomic rewrite, a Zod-validated
 * envelope with an explicit version, missing-file-is-empty, corrupt-file-is-a-
 * descriptive-error, idempotent add and conflict detection.
 *
 * Three things had to change:
 *
 *   1. **Ids are strings.** It used `z.number().int().positive()` in both the
 *      TypeScript types and the persisted schema. Jira keys (`AIE-123`),
 *      Confluence page ids and GitLab paths are not numeric.
 *   2. **The key is composite.** It was a flat `Map<number, …>` keyed on
 *      `sourceId` alone, so work item 42 and wiki page 42 collided and two ADO
 *      organizations shared one id space.
 *   3. **Persistence is incremental.** It wrote the whole map at the end, and
 *      nothing in production ever called `save()`. Atomic rewrite protects
 *      against a *corrupt* file, not *lost progress*: dying at item 12,000 of
 *      20,000 left nothing on disk, and resume is half the point.
 *
 * Hence append-only JSONL, compacted on load, with the atomic rewrite retained
 * for compaction.
 */

export interface MappingKey {
  /** Config system name, so two instances of one kind never collide. */
  readonly sourceSystem: string;
  readonly domain: DomainName;
  /** Always a string. */
  readonly sourceId: string;
}

export interface MappingRecord extends MappingKey {
  readonly targetSystem: string;
  readonly targetId: string;
  readonly targetUrl?: string;
  /** ISO 8601. */
  readonly recordedAt: string;
  readonly status: RunItemStatus;
  /** Hash of the canonical entity, so an unchanged item can be skipped. */
  readonly contentHash?: string;
}

const MappingRecordSchema = z.object({
  sourceSystem: z.string().min(1),
  domain: z.enum(DOMAIN_NAMES),
  sourceId: z.string().min(1),
  targetSystem: z.string().min(1),
  targetId: z.string().min(1),
  targetUrl: z.string().optional(),
  recordedAt: z.string().min(1),
  status: z.enum(RUN_ITEM_STATUSES as [RunItemStatus, ...RunItemStatus[]]),
  contentHash: z.string().optional(),
});

/** Header line, so the format can be migrated without guessing. */
const JournalHeaderSchema = z.object({
  journal: z.literal('clothed-stability'),
  version: z.literal(2),
});

const JOURNAL_HEADER = { journal: 'clothed-stability', version: 2 } as const;

/**
 * Stable content hash of a canonical entity.
 *
 * Keys are sorted so an irrelevant property-order change does not look like a
 * content change, and `undefined` is dropped so an absent field and an
 * explicitly-undefined one hash alike.
 */
export function contentHashOf(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 32);
}

function stableStringify(value: unknown): string {
  // JSON.stringify returns undefined only for functions and symbols, which
  // cannot appear in a canonical entity.
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(',')}}`;
}

export function mappingKeyOf(record: MappingKey): string {
  // Tab-separated: system names may contain spaces, never a tab.
  return `${record.sourceSystem}\t${record.domain}\t${record.sourceId}`;
}

export class MappingConflictError extends Error {
  constructor(key: MappingKey, existingTargetId: string, newTargetId: string) {
    super(
      `Conflicting mapping for ${key.sourceSystem} ${key.domain} ${key.sourceId}: ` +
        `existing targetId="${existingTargetId}", new targetId="${newTargetId}". ` +
        'The journal may be from a different target system.',
    );
    this.name = 'MappingConflictError';
  }
}

export interface JournalStats {
  readonly total: number;
  readonly byStatus: Readonly<Record<string, number>>;
  readonly byDomain: Readonly<Record<string, number>>;
  readonly bySourceSystem: Readonly<Record<string, number>>;
}

/**
 * Append-only mapping journal.
 *
 * `record()` appends immediately so an interrupted run keeps every mapping it
 * had already written. `compact()` rewrites the file atomically with one line
 * per surviving mapping.
 */
export class MigrationJournal {
  private readonly filePath: string;
  private mappings = new Map<string, MappingRecord>();
  private loaded = false;
  /** Lines read on load, used to decide whether compaction is worthwhile. */
  private linesOnDisk = 0;

  constructor(filePath: string) {
    this.filePath = resolve(filePath);
  }

  get path(): string {
    return this.filePath;
  }

  /**
   * Loads the journal.
   *
   * A missing file is an empty journal, not an error -- the first run of any
   * migration has no journal. A **truncated final line** is skipped rather than
   * failing the load, because that is exactly what a killed process leaves
   * behind and refusing to load it would make resume impossible. Any other
   * malformed line is an error: silently discarding mappings would let a re-run
   * duplicate data.
   */
  load(): void {
    this.mappings = new Map();
    this.linesOnDisk = 0;
    this.loaded = true;

    if (!existsSync(this.filePath)) return;

    let contents: string;
    try {
      contents = readFileSync(this.filePath, 'utf-8');
    } catch (error: unknown) {
      throw new Error(`Failed to read migration journal "${this.filePath}"`, { cause: error });
    }

    const lines = contents.split('\n');
    const lastIndex = lines.length - 1;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim() ?? '';
      if (line.length === 0) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error: unknown) {
        // Only the final line may be a partial write from a killed process.
        if (i === lastIndex) break;
        throw new Error(
          `Migration journal "${this.filePath}" has invalid JSON on line ${String(i + 1)}`,
          { cause: error },
        );
      }

      this.linesOnDisk += 1;

      if (i === 0) {
        const header = JournalHeaderSchema.safeParse(parsed);
        if (header.success) continue;
        throw new Error(
          `Migration journal "${this.filePath}" is missing its header line. ` +
            'Expected {"journal":"clothed-stability","version":2}.',
        );
      }

      const record = MappingRecordSchema.safeParse(parsed);
      if (!record.success) {
        if (i === lastIndex) break;
        throw new Error(
          `Migration journal "${this.filePath}" has an unexpected record on line ` +
            `${String(i + 1)}: ${record.error.issues.map((x) => x.message).join('; ')}`,
        );
      }

      // Zod emits `prop?: T | undefined`, which exactOptionalPropertyTypes
      // rejects, so the optional fields are reattached only when present.
      const data = record.data;
      const normalized: MappingRecord = {
        sourceSystem: data.sourceSystem,
        domain: data.domain,
        sourceId: data.sourceId,
        targetSystem: data.targetSystem,
        targetId: data.targetId,
        recordedAt: data.recordedAt,
        status: data.status,
        ...(data.targetUrl !== undefined ? { targetUrl: data.targetUrl } : {}),
        ...(data.contentHash !== undefined ? { contentHash: data.contentHash } : {}),
      };

      // Later lines supersede earlier ones for the same key.
      this.mappings.set(mappingKeyOf(normalized), normalized);
    }
  }

  private ensureLoaded(): void {
    if (!this.loaded) {
      throw new Error('MigrationJournal.load() must be called before use.');
    }
  }

  /**
   * Records a mapping and appends it to disk immediately.
   *
   * Idempotent: re-recording the same source-to-target pair is a no-op that
   * returns the existing entry. A different target id for the same source is a
   * conflict and throws rather than overwriting.
   */
  record(
    key: MappingKey,
    target: {
      readonly targetSystem: string;
      readonly targetId: string;
      readonly targetUrl?: string;
    },
    options: { readonly status: RunItemStatus; readonly contentHash?: string } = {
      status: 'created',
    },
  ): MappingRecord {
    this.ensureLoaded();

    const mapKey = mappingKeyOf(key);
    const existing = this.mappings.get(mapKey);

    if (existing !== undefined && existing.targetId !== target.targetId) {
      throw new MappingConflictError(key, existing.targetId, target.targetId);
    }

    const record: MappingRecord = {
      ...key,
      targetSystem: target.targetSystem,
      targetId: target.targetId,
      ...(target.targetUrl !== undefined ? { targetUrl: target.targetUrl } : {}),
      recordedAt: new Date().toISOString(),
      status: options.status,
      ...(options.contentHash !== undefined ? { contentHash: options.contentHash } : {}),
    };

    // Unchanged content and status: nothing new to persist.
    if (
      existing !== undefined &&
      existing.contentHash === record.contentHash &&
      existing.status === record.status
    ) {
      return existing;
    }

    this.mappings.set(mapKey, record);
    this.append([record]);
    return record;
  }

  private append(records: readonly MappingRecord[]): void {
    const isNew = !existsSync(this.filePath);
    mkdirSync(dirname(this.filePath), { recursive: true });

    const lines = records.map((r) => JSON.stringify(r));
    const payload = isNew
      ? `${JSON.stringify(JOURNAL_HEADER)}\n${lines.join('\n')}\n`
      : `${lines.join('\n')}\n`;

    appendFileSync(this.filePath, payload, 'utf-8');
    this.linesOnDisk += records.length + (isNew ? 1 : 0);
  }

  get(key: MappingKey): MappingRecord | undefined {
    this.ensureLoaded();
    return this.mappings.get(mappingKeyOf(key));
  }

  getTargetId(key: MappingKey): string | undefined {
    return this.get(key)?.targetId;
  }

  has(key: MappingKey): boolean {
    return this.get(key) !== undefined;
  }

  /** Deterministic order: source system, then domain, then source id. */
  all(): readonly MappingRecord[] {
    this.ensureLoaded();
    return [...this.mappings.values()].sort(
      (a, b) =>
        a.sourceSystem.localeCompare(b.sourceSystem) ||
        a.domain.localeCompare(b.domain) ||
        a.sourceId.localeCompare(b.sourceId, undefined, { numeric: true }),
    );
  }

  stats(): JournalStats {
    const byStatus: Record<string, number> = {};
    const byDomain: Record<string, number> = {};
    const bySourceSystem: Record<string, number> = {};

    for (const record of this.all()) {
      byStatus[record.status] = (byStatus[record.status] ?? 0) + 1;
      byDomain[record.domain] = (byDomain[record.domain] ?? 0) + 1;
      bySourceSystem[record.sourceSystem] = (bySourceSystem[record.sourceSystem] ?? 0) + 1;
    }

    return { total: this.mappings.size, byStatus, byDomain, bySourceSystem };
  }

  /** True when the file holds materially more lines than live mappings. */
  needsCompaction(): boolean {
    this.ensureLoaded();
    return this.linesOnDisk > this.mappings.size * 2 + 1;
  }

  /**
   * Rewrites the file with one line per surviving mapping.
   *
   * Atomic: writes a temp file and renames, so a crash mid-compaction leaves the
   * previous journal intact rather than a half-written one. Retained verbatim
   * from the reference implementation, which got this right.
   */
  compact(): void {
    this.ensureLoaded();

    const lines = [JSON.stringify(JOURNAL_HEADER), ...this.all().map((r) => JSON.stringify(r))];
    const json = `${lines.join('\n')}\n`;
    const tmpPath = `${this.filePath}.tmp`;

    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      writeFileSync(tmpPath, json, { encoding: 'utf-8' });
      renameSync(tmpPath, this.filePath);
      this.linesOnDisk = lines.length;
    } catch (error: unknown) {
      throw new Error(`Failed to compact migration journal "${this.filePath}"`, { cause: error });
    }
  }
}
