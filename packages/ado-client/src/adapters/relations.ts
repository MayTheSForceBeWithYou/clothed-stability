import type {
  CanonicalAttachment,
  CanonicalComment,
  CanonicalLink,
  CanonicalLinkKind,
  CanonicalRef,
} from '@clothed-stability/core';
import type { AdoComment, AdoRelation } from '../work-item.js';
import { toCanonicalUser } from './mapping.js';

/**
 * Azure DevOps relations and comments to the canonical model.
 *
 * Relations arrive free: every work item read already uses `$expand=all`, so the
 * only cost of links and attachments is mapping them. Comments are a separate
 * endpoint and therefore one request per item.
 */

/**
 * ADO `rel` value to canonical link kind.
 *
 * The `-Forward` / `-Reverse` suffixes encode direction, and the two directions
 * are different canonical kinds: `Hierarchy-Reverse` points at a *parent*,
 * `Hierarchy-Forward` at a *child*.
 */
const REL_TO_KIND: Readonly<Record<string, CanonicalLinkKind>> = {
  'System.LinkTypes.Hierarchy-Reverse': 'parent',
  'System.LinkTypes.Hierarchy-Forward': 'child',
  'System.LinkTypes.Related': 'related',
  'System.LinkTypes.Duplicate-Forward': 'duplicate',
  'System.LinkTypes.Duplicate-Reverse': 'duplicate',
  'System.LinkTypes.Dependency-Forward': 'successor',
  'System.LinkTypes.Dependency-Reverse': 'predecessor',
  'Microsoft.VSTS.Common.TestedBy-Forward': 'tested-by',
  'Microsoft.VSTS.Common.TestedBy-Reverse': 'tests',
  Hyperlink: 'external',
};

/**
 * `ArtifactLink` covers commits, pull requests, builds and branches, told apart
 * by `attributes.name` and, failing that, by the `vstfs:///` URI's type segment.
 *
 * These are the dominant relation in the measured project -- 1,862 across 200
 * sampled items -- and almost none have a target-side equivalent. They are
 * mapped so the report can say what was dropped, not because they can be
 * recreated.
 */
const ARTIFACT_NAME_TO_KIND: Readonly<Record<string, CanonicalLinkKind>> = {
  'fixed in commit': 'commit',
  commit: 'commit',
  'pull request': 'pull-request',
  'fixed in changeset': 'commit',
  branch: 'branch',
  build: 'build',
  'found in build': 'build',
  'integrated in build': 'build',
  'failed in build': 'build',
};

const VSTFS_TYPE_TO_KIND: Readonly<Record<string, CanonicalLinkKind>> = {
  commit: 'commit',
  pullrequestid: 'pull-request',
  ref: 'branch',
  build: 'build',
  changeset: 'commit',
};

/** The relation type ADO uses for a file attached to a work item. */
export const ATTACHED_FILE_REL = 'AttachedFile';

function attributeString(relation: AdoRelation, key: string): string | undefined {
  const value = relation.attributes?.[key];
  return typeof value === 'string' ? value : undefined;
}

function artifactKind(relation: AdoRelation): CanonicalLinkKind {
  const name = attributeString(relation, 'name')?.toLowerCase();
  if (name !== undefined) {
    const byName = ARTIFACT_NAME_TO_KIND[name];
    if (byName !== undefined) return byName;
  }

  // vstfs:///Git/Commit/<project>%2F<repo>%2F<sha>
  const match = /^vstfs:\/\/\/[^/]+\/([^/]+)\//i.exec(relation.url);
  const segment = match?.[1]?.toLowerCase();
  if (segment !== undefined) {
    const byType = VSTFS_TYPE_TO_KIND[segment];
    if (byType !== undefined) return byType;
  }

  // Unrecognised artifact: still reported, just not classified.
  return 'external';
}

/**
 * Extracts the work item id a relation points at.
 *
 * Returns `undefined` for a relation that does not target a work item -- an
 * attachment, a commit, a hyperlink -- so callers do not fabricate a ref.
 */
export function relatedWorkItemId(url: string): string | undefined {
  const match = /\/_apis\/wit\/workItems\/(\d+)(?:$|[?#])/i.exec(url);
  return match?.[1];
}

export interface MappedRelations {
  readonly links: readonly CanonicalLink[];
  readonly attachments: readonly CanonicalAttachment[];
  readonly parent?: CanonicalRef;
  /** Relation types this mapping did not recognise, for the run report. */
  readonly unrecognised: readonly string[];
}

export function mapRelations(
  relations: readonly AdoRelation[] | undefined,
  systemName: string,
): MappedRelations {
  const links: CanonicalLink[] = [];
  const attachments: CanonicalAttachment[] = [];
  const unrecognised = new Set<string>();
  let parent: CanonicalRef | undefined;

  for (const relation of relations ?? []) {
    if (relation.rel === ATTACHED_FILE_REL) {
      const size = relation.attributes?.['resourceSize'];
      attachments.push({
        name: attributeString(relation, 'name') ?? 'attachment',
        sourceUrl: relation.url,
        ...(typeof size === 'number' ? { sizeBytes: size } : {}),
      });
      continue;
    }

    const kind =
      relation.rel === 'ArtifactLink' ? artifactKind(relation) : REL_TO_KIND[relation.rel];

    if (kind === undefined) {
      unrecognised.add(relation.rel);
      continue;
    }

    const targetId = relatedWorkItemId(relation.url);
    const target: CanonicalRef = {
      system: systemName,
      domain: 'workItems',
      // An artifact or hyperlink has no work item id; keep the URL as identity so
      // the link is still reportable.
      id: targetId ?? relation.url,
      url: relation.url,
    };

    const comment = attributeString(relation, 'comment');
    links.push({ kind, target, ...(comment !== undefined ? { comment } : {}) });

    if (kind === 'parent' && targetId !== undefined && parent === undefined) {
      parent = target;
    }
  }

  return {
    links,
    attachments,
    ...(parent !== undefined ? { parent } : {}),
    unrecognised: [...unrecognised],
  };
}

/** Number of comments ADO reports on a work item, used to skip the fetch. */
export function commentCountOf(fields: Readonly<Record<string, unknown>>): number {
  const count = fields['System.CommentCount'];
  return typeof count === 'number' ? count : 0;
}

export function mapComments(comments: readonly AdoComment[]): readonly CanonicalComment[] {
  return comments.map((comment) => {
    const author = toCanonicalUser(comment.createdBy) ?? { displayName: 'unknown' };
    const createdAt =
      comment.createdDate !== undefined ? new Date(comment.createdDate) : new Date(0);
    const modifiedAt =
      comment.modifiedDate !== undefined ? new Date(comment.modifiedDate) : undefined;

    return {
      sourceId: String(comment.id),
      author,
      createdAt: Number.isNaN(createdAt.getTime()) ? new Date(0) : createdAt,
      ...(modifiedAt !== undefined && !Number.isNaN(modifiedAt.getTime()) ? { modifiedAt } : {}),
      // ADO renders comment bodies as HTML, like other large-text fields.
      body: { format: 'html' as const, value: comment.text },
    };
  });
}
