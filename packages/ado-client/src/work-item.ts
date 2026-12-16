/**
 * Azure DevOps wire-shape DTOs.
 *
 * These live here, not in `core`, because they are ADO's field vocabulary --
 * numeric ids, `areaPath`/`iterationPath` as backslash-delimited strings,
 * `description` as raw HTML. `core` exports the neutral `CanonicalWorkItem`
 * instead; the ADO adapters map between the two.
 *
 * `bulk-updater` keeps using these directly: it edits ADO work items in place
 * within one project and is not a source-to-target migration, so it has no
 * reason to pay the cost of the canonical model.
 */

/**
 * A work item as returned by the Azure DevOps REST API.
 *
 * The camelCase properties are a convenience view over the fields the tool reads
 * most. `fields` is the **raw field bag keyed by ADO reference name**
 * (`System.Title`, `System.Description`, `Microsoft.VSTS.Common.Priority`, …)
 * exactly as the API returned it.
 *
 * Both views are present deliberately. Callers that speak reference names --
 * anything driven by a user-supplied field list, such as the bulk-update spec --
 * must consult `fields`, because comparing a reference name against a camelCase
 * property silently matches nothing. That mismatch was a real defect: it made
 * `clearFields: ["System.Description"]` a permanent no-op.
 */
/**
 * One entry from a work item's `relations` array.
 *
 * Returned by `$expand=all`, which the client already requests -- so links and
 * attachments cost no extra requests. `rel` carries the link type
 * (`System.LinkTypes.Hierarchy-Reverse`, `AttachedFile`, `ArtifactLink`, ...) and
 * `attributes` the per-type detail: a file name and size for an attachment, a
 * human label such as "Pull Request" for an artifact link.
 */
export interface AdoRelation {
  readonly rel: string;
  readonly url: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface AdoWorkItem {
  readonly id: number;
  readonly title: string;
  readonly type: string;
  readonly state: string;
  readonly assignedTo?: string;
  readonly areaPath?: string;
  readonly iterationPath?: string;
  /** Raw ADO HTML, not plain text. */
  readonly description?: string;
  readonly tags?: readonly string[];
  /** Raw field bag keyed by ADO reference name, as returned by the API. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Links and attachments, as returned by `$expand=all`. */
  readonly relations?: readonly AdoRelation[];
}

/**
 * A work item comment.
 *
 * Comments are a separate endpoint, so fetching them costs one request per item.
 * `System.CommentCount` is used to skip items that have none -- across the
 * measured project that is a large share of the 64,455 items.
 */
export interface AdoComment {
  readonly id: number;
  readonly text: string;
  readonly createdBy?: Readonly<Record<string, unknown>>;
  readonly createdDate?: string;
  readonly modifiedDate?: string;
}

/** An Azure DevOps project. */
export interface AdoProject {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly url: string;
}

/** An Azure DevOps work item type definition. */
export interface AdoWorkItemType {
  readonly name: string;
  readonly referenceName: string;
  readonly description?: string;
}

/**
 * Reads one ADO reference-named field from a work item's raw bag.
 *
 * Returns `undefined` both when the field is absent and when ADO returned it as
 * null, so callers get one "no value here" answer rather than two.
 */
export function readAdoField(item: AdoWorkItem, referenceName: string): unknown {
  const value = item.fields[referenceName];
  return value === null ? undefined : value;
}
