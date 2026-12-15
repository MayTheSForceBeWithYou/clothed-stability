import { describe, it, expect } from 'vitest';
import type { AdoWorkItem } from '@clothed-stability/ado-client';
import { planUpdates } from '../planner.js';
import type { BulkUpdateSpec } from '../spec.js';

function makeItem(overrides: Partial<AdoWorkItem> = {}): AdoWorkItem {
  const { fields: fieldOverrides, ...rest } = overrides;
  const base = { id: 1, title: 'Test Item', type: 'Task', state: 'Active', ...rest };
  return {
    ...base,
    // The raw bag is what reference-name operations are compared against, so a
    // fixture has to carry it or the tests stop reflecting production.
    fields: {
      'System.Id': base.id,
      'System.Title': base.title,
      'System.WorkItemType': base.type,
      'System.State': base.state,
      ...(base.description !== undefined ? { 'System.Description': base.description } : {}),
      ...(base.tags !== undefined ? { 'System.Tags': base.tags.join('; ') } : {}),
      ...fieldOverrides,
    },
  };
}

function makeSpec(overrides: Partial<BulkUpdateSpec> = {}): BulkUpdateSpec {
  return {
    project: 'MyProject',
    selection: { ids: [1] },
    operations: { setFields: { 'System.Priority': 2 } },
    options: {
      dryRun: true,
      skipClosedItems: true,
      continueOnError: true,
      batchSize: 25,
    },
    ...overrides,
  };
}

describe('planUpdates', () => {
  it('skips closed item when skipClosedItems is true', () => {
    const item = makeItem({ state: 'Closed' });
    const [plan] = planUpdates([item], makeSpec());
    expect(plan?.status).toBe('skipped');
    expect(plan?.skipReason).toBe('closed');
  });

  it('does NOT skip closed item when skipClosedItems is false', () => {
    const item = makeItem({ state: 'Done' });
    const [plan] = planUpdates(
      [item],
      makeSpec({
        options: { dryRun: true, skipClosedItems: false, continueOnError: true, batchSize: 25 },
      }),
    );
    expect(plan?.status).toBe('planned');
  });

  it('skips as no-op when the field already holds the requested value', () => {
    const item = makeItem({ fields: { 'System.Priority': 2 } });
    const spec = makeSpec({ operations: { setFields: { 'System.Priority': 2 } } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('skipped');
    expect(plan?.skipReason).toBe('no-op');
  });

  it('plans a setField when the reference-named field holds a different value', () => {
    const item = makeItem({ fields: { 'System.Priority': 3 } });
    const spec = makeSpec({ operations: { setFields: { 'System.Priority': 2 } } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('planned');
    expect(plan?.change.setFields).toEqual({ 'System.Priority': 2 });
  });

  it('skips tag add if tag already present', () => {
    const item = makeItem({ tags: ['important', 'review'] });
    const spec = makeSpec({ operations: { addTags: ['important'] } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('skipped');
    expect(plan?.skipReason).toBe('no-op');
  });

  it('skips tag remove if tag not present', () => {
    const item = makeItem({ tags: ['alpha'] });
    const spec = makeSpec({ operations: { removeTags: ['beta'] } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('skipped');
  });

  it('produces planned status for effective change', () => {
    const item = makeItem({ tags: ['old'] });
    const spec = makeSpec({ operations: { addTags: ['new-tag'] } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('planned');
    expect(plan?.change.tagsToAdd).toContain('new-tag');
  });

  it('markerTag always causes a change even if no other ops match', () => {
    const item = makeItem({ tags: [] });
    const specWithMarker: BulkUpdateSpec = {
      project: 'MyProject',
      selection: { ids: [1] },
      operations: { addTags: ['placeholder'] },
      options: {
        dryRun: true,
        skipClosedItems: true,
        continueOnError: true,
        batchSize: 25,
        markerTag: 'bulk-run',
      },
    };
    const [plan] = planUpdates([item], specWithMarker);
    expect(plan?.status).toBe('planned');
    expect(plan?.change.tagsToAdd).toContain('bulk-run');
  });

  it('markerTag not added if already present', () => {
    const item = makeItem({ tags: ['bulk-run'] });
    const specWithMarker: BulkUpdateSpec = {
      project: 'MyProject',
      selection: { ids: [1] },
      operations: { setFields: { 'System.Priority': 99 } },
      options: {
        dryRun: true,
        skipClosedItems: true,
        continueOnError: true,
        batchSize: 25,
        markerTag: 'bulk-run',
      },
    };
    const [plan] = planUpdates([item], specWithMarker);
    expect(plan?.change.tagsToAdd).toBeUndefined();
  });

  it('handles Done, Removed, Resolved as closed states', () => {
    for (const state of ['Done', 'Removed', 'Resolved']) {
      const item = makeItem({ state });
      const [plan] = planUpdates([item], makeSpec());
      expect(plan?.status).toBe('skipped');
    }
  });

  // Phase 1 exit criterion. This is the defect README.md used to carry a note
  // about: the planner compared `System.Description` against the camelCase
  // `description` property, found undefined, and dropped the operation, so the
  // documented example silently did nothing.
  it('applies clearFields for a reference-named field that holds a value', () => {
    const item = makeItem({ description: '<p>stale copy</p>' });
    const spec = makeSpec({ operations: { clearFields: ['System.Description'] } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('planned');
    expect(plan?.change.clearFields).toEqual(['System.Description']);
  });

  it('skips clearFields for a reference-named field that is already empty', () => {
    const item = makeItem(); // no System.Description in the raw bag
    const spec = makeSpec({ operations: { clearFields: ['System.Description'] } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('skipped');
    expect(plan?.skipReason).toBe('no-op');
  });

  it('treats a null field value as already empty', () => {
    const item = makeItem({ fields: { 'Custom.Workaround': null } });
    const spec = makeSpec({ operations: { clearFields: ['Custom.Workaround'] } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('skipped');
  });

  it('clears a custom field by its reference name', () => {
    const item = makeItem({ fields: { 'Custom.Workaround': 'restart the pod' } });
    const spec = makeSpec({ operations: { clearFields: ['Custom.Workaround'] } });
    const [plan] = planUpdates([item], spec);
    expect(plan?.status).toBe('planned');
    expect(plan?.change.clearFields).toEqual(['Custom.Workaround']);
  });
});
