import type { UpdatePlan } from './types.js';

/**
 * Merges a work item's existing tags with the tags to add and remove.
 *
 * Matching is case-insensitive, but the casing of retained and newly added tags
 * is preserved. Azure DevOps stores tags as a single delimited string, so the
 * full merged set has to be written back on every change.
 */
export function mergeTags(
  existing: readonly string[] | undefined,
  toAdd: readonly string[] = [],
  toRemove: readonly string[] = [],
): string[] {
  const removeLower = new Set(toRemove.map((t) => t.toLowerCase()));
  const merged = (existing ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => !removeLower.has(t.toLowerCase()));

  for (const tag of toAdd) {
    const trimmed = tag.trim();
    if (trimmed && !merged.some((t) => t.toLowerCase() === trimmed.toLowerCase())) {
      merged.push(trimmed);
    }
  }

  return merged;
}

/**
 * Converts a planned change into the field map accepted by
 * `IAdoClient.updateWorkItem`, which builds the JSON Patch document itself.
 */
export function buildFieldsFromChange(
  plan: UpdatePlan,
): Record<string, string | number | boolean | null> {
  const fields: Record<string, string | number | boolean | null> = {};
  const { change } = plan;

  if (change.setFields) {
    Object.assign(fields, change.setFields);
  }

  if (change.clearFields) {
    for (const key of change.clearFields) {
      fields[key] = null;
    }
  }

  const hasTagChanges =
    (change.tagsToAdd?.length ?? 0) > 0 || (change.tagsToRemove?.length ?? 0) > 0;

  if (hasTagChanges) {
    fields['System.Tags'] = mergeTags(
      plan.workItem.tags,
      change.tagsToAdd,
      change.tagsToRemove,
    ).join('; ');
  }

  return fields;
}
