import type { ScanConfig } from '../config'
import type { ScanSource } from '../types'
import { searchDirectory } from './directory'
import { searchIndeed } from './indeed'
import { searchLinkedIn } from './linkedin'
import { searchStepStone } from './stepstone'
import type { Fetch, SourceResult } from './shared'

export type { Fetch, SourceResult } from './shared'

/**
 * Sources a scan runs. freehire, Arbeitnow, GermanTechJobs, Workable and Bundesagentur are no longer
 * scanned (their posting dates could not be trusted); their modules stay for older batches' data.
 */
export const SOURCES: Partial<Record<ScanSource, (cfg: ScanConfig, f?: Fetch) => Promise<SourceResult>>> = {
  linkedin: searchLinkedIn,
  stepstone: searchStepStone,
  indeed: searchIndeed,
  directory: searchDirectory,
}
