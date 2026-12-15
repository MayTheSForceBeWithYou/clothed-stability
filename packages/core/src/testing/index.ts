/**
 * Test-only entry point: `@clothed-stability/core/testing`.
 *
 * Separate from the main barrel on purpose. The contract suites import `vitest`,
 * so re-exporting them from `@clothed-stability/core` would make every
 * production consumer -- the CLI included -- load vitest at startup.
 */
export { runWorkItemSourceContract, runWorkItemTargetContract } from './work-item-contract.js';
export type { SourceContractHarness, TargetContractHarness } from './work-item-contract.js';

export {
  createFakeConnection,
  createFakeContext,
  createFakeWorkItem,
  createFakeWorkItemSource,
  createFakeWorkItemTarget,
} from './fakes.js';
export type {
  FakeContextOptions,
  FakeSourceOptions,
  FakeTarget,
  FakeTargetOptions,
} from './fakes.js';
