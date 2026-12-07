import type { ScanConfig } from '../config'
import type { ScanSource } from '../types'
import { searchArbeitnow } from './arbeitnow'
import { searchArbeitsagentur } from './arbeitsagentur'
import { searchFreehire } from './freehire'
import { searchLinkedIn } from './linkedin'
import type { Fetch, SourceResult } from './shared'

export type { Fetch, SourceResult } from './shared'

export const SOURCES: Record<ScanSource, (cfg: ScanConfig, f?: Fetch) => Promise<SourceResult>> = {
  linkedin: searchLinkedIn,
  freehire: searchFreehire,
  arbeitsagentur: searchArbeitsagentur,
  arbeitnow: searchArbeitnow,
}
