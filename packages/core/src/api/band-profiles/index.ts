/** band-profiles — `cad.bandProfiles` 及其摘要/分页助手。 */

export { bandProfiles } from './band-profiles'
export { formatBandProfilesSummary, sliceBandProfiles } from './summary'
export type {
  BandAxis,
  BandLineSegment,
  BandArcSegment,
  BandOtherSegment,
  BandSeg,
  BandProfileIsland,
  BandCheck,
  BandProfileSet,
  BandProfilesOptions,
} from './types'
export type {
  BandProfilesSummaryOptions,
  BandProfilesSliceOptions,
  BandProfilesSlice,
} from './summary'