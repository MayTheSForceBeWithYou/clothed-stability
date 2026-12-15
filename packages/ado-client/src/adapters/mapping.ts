import type {
  CanonicalAttachment,
  CanonicalComment,
  CanonicalLink,
  CanonicalRef,
  CanonicalUser,
  CanonicalWorkItem,
  RichText,
} from '@clothed-stability/core';
import type { AdoWorkItem } from '../work-item.js';

/**
 * Translation between the Azure DevOps field vocabulary and the canonical model.
 *
 * Both directions live together so a field added to one is obviously missing
 * from the other.
 */

/** Separator in ADO classification paths. Never split on anything else. */
const PATH_SEPARATOR = '\\';

/** Fields the canonical model has a home for, so they are not duplicated into `extensions`. */
const CONSUMED_FIELDS = new Set([
  'System.Id',
  'System.Title',
  'System.WorkItemType',
  'System.State',
  'System.Description',
  'System.AssignedTo',
  'System.CreatedBy',
  'System.CreatedDate',
  'System.ChangedDate',
  'System.AreaPath',
  'System.IterationPath',
  'System.Tags',
  'System.TeamProject',
  'Microsoft.VSTS.Common.Priority',
  'Microsoft.VSTS.Common.ClosedDate',
]);

interface AdoIdentity {
  readonly displayName?: unknown;
  readonly uniqueName?: unknown;
  readonly id?: unknown;
}

/**
 * Reads an ADO identity field into a canonical user.
 *
 * ADO returns identities as an object carrying both a display name and a
 * `uniqueName` (an email or alias). Keeping only the display name -- which the
 * convenience view does -- throws away the sole value usable as a mapping key in
 * any other system.
 */
export function toCanonicalUser(value: unknown): CanonicalUser | undefined {
  if (typeof value === 'string') {
    return value.length > 0 ? { displayName: value } : undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;

  const identity = value as AdoIdentity;
  const displayName = typeof identity.displayName === 'string' ? identity.displayName : undefined;
  const uniqueName = typeof identity.uniqueName === 'string' ? identity.uniqueName : undefined;
  const sourceId = typeof identity.id === 'string' ? identity.id : undefined;

  if (displayName === undefined && uniqueName === undefined) return undefined;

  return {
    displayName: displayName ?? uniqueName ?? '',
    ...(uniqueName !== undefined ? { uniqueName, email: uniqueName } : {}),
    ...(sourceId !== undefined ? { sourceId } : {}),
  };
}

/** Splits an ADO classification path into root-first segments. */
export function splitClassificationPath(path: string | undefined): readonly string[] | undefined {
  if (path === undefined || path.length === 0) return undefined;
  return path.split(PATH_SEPARATOR).filter((segment) => segment.length > 0);
}

/**
 * Joins canonical segments back into an ADO path, replacing the leading project
 * node with `targetProject`.
 *
 * Segment-wise rather than a string replace: a project whose name also appears
 * inside a child node (project `AIE` in `AIE\AIE-Platform`) was rewritten wrongly
 * by the substring approach.
 */
export function joinClassificationPath(segments: readonly string[], targetProject: string): string {
  if (segments.length === 0) return targetProject;
  return [targetProject, ...segments.slice(1)].join(PATH_SEPARATOR);
}

function parseDate(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function toRichText(html: string | undefined): RichText | undefined {
  // ADO stores large-text fields as HTML, which Confluence and Jira both need to
  // be told about rather than left to sniff.
  return html === undefined ? undefined : { format: 'html', value: html };
}

export interface ToCanonicalOptions {
  /** Config system name, recorded on the ref. */
  readonly systemName: string;
  /** Organization base URL, used to build a human-navigable source URL. */
  readonly baseUrl?: string;
  readonly project?: string;
  /** Mapped relations, when the caller has extracted them. */
  readonly links?: readonly CanonicalLink[];
  readonly attachments?: readonly CanonicalAttachment[];
  readonly parent?: CanonicalRef;
  /** Mapped comments, when the caller has fetched them. */
  readonly comments?: readonly CanonicalComment[];
}

/**
 * Azure DevOps work item to canonical.
 *
 * Links, attachments, parent and comments come from the caller, because
 * relations arrive with the work item while comments need their own request --
 * the source adapter decides whether that request is worth making. `revisions`
 * stays empty: no target can recreate a changelog, so extracting history has no
 * consumer yet.
 */
export function toCanonicalWorkItem(
  item: AdoWorkItem,
  options: ToCanonicalOptions,
): CanonicalWorkItem {
  const fields = item.fields;

  const assignedTo = toCanonicalUser(fields['System.AssignedTo']);
  const createdBy = toCanonicalUser(fields['System.CreatedBy']);
  const createdAt = parseDate(fields['System.CreatedDate']);
  const changedAt = parseDate(fields['System.ChangedDate']);
  const closedAt = parseDate(fields['Microsoft.VSTS.Common.ClosedDate']);
  const priority = fields['Microsoft.VSTS.Common.Priority'];

  const areaPath = splitClassificationPath(item.areaPath);
  const iterationPath = splitClassificationPath(item.iterationPath);

  const extensions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!CONSUMED_FIELDS.has(key) && value !== null && value !== undefined) {
      extensions[key] = value;
    }
  }

  const url =
    options.baseUrl !== undefined && options.project !== undefined
      ? `${options.baseUrl.replace(/\/$/, '')}/${encodeURIComponent(options.project)}` +
        `/_workitems/edit/${String(item.id)}`
      : undefined;

  return {
    ref: {
      system: options.systemName,
      domain: 'workItems',
      id: String(item.id),
      ...(url !== undefined ? { url } : {}),
    },
    title: item.title,
    type: item.type,
    state: item.state,
    ...(toRichText(item.description) !== undefined
      ? { description: toRichText(item.description) as RichText }
      : {}),
    ...(assignedTo !== undefined ? { assignedTo } : {}),
    ...(createdBy !== undefined ? { createdBy } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(changedAt !== undefined ? { changedAt } : {}),
    ...(closedAt !== undefined ? { closedAt } : {}),
    tags: item.tags ?? [],
    ...(areaPath !== undefined ? { areaPath } : {}),
    ...(iterationPath !== undefined ? { iterationPath } : {}),
    ...(typeof priority === 'number' ? { priority } : {}),
    ...(options.parent !== undefined ? { parent: options.parent } : {}),
    links: options.links ?? [],
    comments: options.comments ?? [],
    attachments: options.attachments ?? [],
    revisions: [],
    ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
  };
}

/**
 * Canonical work item to the ADO reference-named field map accepted by
 * `createWorkItem` / `updateWorkItem`.
 *
 * `System.AssignedTo` prefers `uniqueName` over the display name: ADO resolves
 * identities by unique name, and a display name is ambiguous. When only a
 * display name is known the behaviour is unchanged from before.
 */
export function toAdoFields(
  item: CanonicalWorkItem,
  targetProject: string,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    'System.Title': item.title,
  };

  if (item.state) fields['System.State'] = item.state;
  if (item.description !== undefined) fields['System.Description'] = item.description.value;
  if (item.tags.length > 0) fields['System.Tags'] = item.tags.join('; ');

  if (item.assignedTo !== undefined) {
    fields['System.AssignedTo'] = item.assignedTo.uniqueName ?? item.assignedTo.displayName;
  }

  if (item.areaPath !== undefined && item.areaPath.length > 0) {
    fields['System.AreaPath'] = joinClassificationPath(item.areaPath, targetProject);
  }
  if (item.iterationPath !== undefined && item.iterationPath.length > 0) {
    fields['System.IterationPath'] = joinClassificationPath(item.iterationPath, targetProject);
  }

  return fields;
}
