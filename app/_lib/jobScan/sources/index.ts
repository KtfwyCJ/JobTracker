import type { ScanConfig } from '../config'
import type { ScanSource } from '../types'
import { searchArbeitnow } from './arbeitnow'
import { searchArbeitsagentur } from './arbeitsagentur'
import { searchDirectory } from './directory'
import { searchFreehire } from './freehire'
import { searchGermanTechJobs } from './germantechjobs'
import { searchLinkedIn } from './linkedin'
import { searchWorkable } from './workable'
import type { Fetch, SourceResult } from './shared'

export type { Fetch, SourceResult } from './shared'

export const SOURCES: Record<ScanSource, (cfg: ScanConfig, f?: Fetch) => Promise<SourceResult>> = {
  linkedin: searchLinkedIn,
  freehire: searchFreehire,
  arbeitsagentur: searchArbeitsagentur,
  arbeitnow: searchArbeitnow,
  directory: searchDirectory,
  workable: searchWorkable,
  germantechjobs: searchGermanTechJobs,
}
