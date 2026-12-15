export { createAdoWorkItemSource } from './work-item-source.js';
export type { AdoWorkItemSourceOptions } from './work-item-source.js';
export { createAdoWorkItemTarget } from './work-item-target.js';
export type { AdoWorkItemTargetOptions } from './work-item-target.js';
export {
  toCanonicalWorkItem,
  toAdoFields,
  toCanonicalUser,
  splitClassificationPath,
  joinClassificationPath,
} from './mapping.js';
export type { ToCanonicalOptions } from './mapping.js';
export { clientFromContext, projectFromContext } from './context.js';
