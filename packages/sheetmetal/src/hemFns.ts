/**
 * Compatibility re-export of the hem authoring entry point.
 *
 * The hem implementation lives in `author/hem.ts` (true revolved cross-section);
 * this module keeps the historical `./hemFns.js` import path working.
 */

export { hem, planHem, type HemPlan } from './author/hem.js';