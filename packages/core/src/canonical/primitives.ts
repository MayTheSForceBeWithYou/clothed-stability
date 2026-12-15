import type { DomainName } from './names.js';

/**
 * Identity of an entity in the system it came from.
 *
 * `id` is always a string. Numeric ids are stringified at the adapter boundary:
 * Jira keys (`AIE-123`), Confluence page ids and GitLab paths are not numeric,
 * and a numeric id type is what made the `journal-reference` store unusable for
 * anything but Azure DevOps. See SPEC.md section 8.1.
 */
export interface CanonicalRef {
  /** Config system name, e.g. "Azure DevOps Cloud". */
  readonly system: string;
  readonly domain: DomainName;
  readonly id: string;
  /** Human-navigable URL in the source system, when available. */
  readonly url?: string;
}

/**
 * Declared rich-text format.
 *
 * Carrying the format is not pedantry: ADO ships HTML, Confluence Data Center
 * wants storage format, Jira Cloud wants Atlassian Document Format and Jira Data
 * Center wants wiki markup. A consumer that cannot handle a format must say so
 * rather than guess, which is what an untyped `string` forced.
 */
export type RichTextFormat =
  | 'plain'
  | 'markdown'
  | 'html'
  | 'adf'
  | 'confluence-storage'
  | 'jira-wiki';

export interface RichText {
  readonly format: RichTextFormat;
  readonly value: string;
}

export function plainText(value: string): RichText {
  return { format: 'plain', value };
}

export function htmlText(value: string): RichText {
  return { format: 'html', value };
}

/**
 * A person, carrying every identifier the source could supply.
 *
 * `displayName` alone is not a usable key in any target system, which is why the
 * previous ADO-to-ADO path wrote display names into identity fields and lost the
 * actual identity.
 */
export interface CanonicalUser {
  readonly displayName: string;
  /** ADO uniqueName, Jira username/accountId, GitLab username. */
  readonly uniqueName?: string;
  readonly email?: string;
  /** Opaque source identifier (ADO descriptor, Jira accountId). */
  readonly sourceId?: string;
}

/**
 * The best available key for mapping this user to a target account, preferring
 * the most stable identifier. Returns `undefined` when only a display name is
 * known, which callers must treat as unmappable rather than guessing.
 */
export function userMappingKey(user: CanonicalUser): string | undefined {
  return user.uniqueName ?? user.email ?? user.sourceId;
}

export interface CanonicalAttachment {
  readonly name: string;
  readonly sizeBytes?: number;
  readonly contentType?: string;
  /** Source URL. Content is streamed at load time, never buffered wholesale. */
  readonly sourceUrl: string;
}

export interface CanonicalComment {
  readonly sourceId: string;
  readonly author: CanonicalUser;
  readonly createdAt: Date;
  readonly modifiedAt?: Date;
  readonly body: RichText;
}

/**
 * Link kinds.
 *
 * `commit`, `pull-request`, `build` and `branch` exist because ADO's
 * `ArtifactLink` is by far the most common relation in the measured source
 * project. Most have no target-side equivalent, so they are modelled in order to
 * be reported as dropped rather than vanishing silently.
 */
export type CanonicalLinkKind =
  | 'parent'
  | 'child'
  | 'related'
  | 'duplicate'
  | 'blocks'
  | 'blocked-by'
  | 'predecessor'
  | 'successor'
  | 'tests'
  | 'tested-by'
  | 'attachment'
  | 'commit'
  | 'pull-request'
  | 'build'
  | 'branch'
  | 'external';

export interface CanonicalLink {
  readonly kind: CanonicalLinkKind;
  /** Target of the link, in the SOURCE system's id space. */
  readonly target: CanonicalRef;
  readonly comment?: string;
}

/**
 * Link kinds that point at source-control or CI artifacts rather than at another
 * migratable entity. The orchestrator cannot resolve these through the journal,
 * so they are reported as degradations.
 */
export const ARTIFACT_LINK_KINDS: readonly CanonicalLinkKind[] = [
  'commit',
  'pull-request',
  'build',
  'branch',
  'external',
];

export function isArtifactLink(link: CanonicalLink): boolean {
  return ARTIFACT_LINK_KINDS.includes(link.kind);
}

export interface CanonicalRevision {
  readonly revision: number;
  readonly changedBy: CanonicalUser;
  readonly changedAt: Date;
  /** Field reference name to before/after values, as reported by the source. */
  readonly changes: Readonly<Record<string, { readonly from: unknown; readonly to: unknown }>>;
}

/**
 * Base of every canonical entity: where it came from, plus whatever the source
 * provided that has no canonical home.
 */
export interface CanonicalEntity {
  readonly ref: CanonicalRef;
  /**
   * Source fields with no canonical field, keyed by the source's own field
   * reference name. Target adapters may route these via configuration; anything
   * left over is reported as dropped, never silently discarded.
   */
  readonly extensions?: Readonly<Record<string, unknown>>;
}

/** Stable string key for a ref, used by the journal and for log correlation. */
export function refKey(ref: CanonicalRef): string {
  return `${ref.system} ${ref.domain} ${ref.id}`;
}
