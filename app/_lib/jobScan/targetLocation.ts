import { COUNTRY_CITIES, COUNTRY_SYNONYMS, FOREIGN_CITY_HINTS, countryFromLocationTail } from '../location'

/**
 * Strict scan-time location filter: Germany or Luxembourg only.
 *
 * Unlike `locationMatchesCountry` (lenient, used by Watchlist), this rejects bare
 * "Remote" and foreign cities named without a country ("Zürich", "Wien"). An
 * unrecognised bare town ("Fürth") is still accepted — the sources are already
 * scoped to DE/LU, so an unknown name is most likely a small German town.
 */

const TARGET_NAMES = ['germany', 'deutschland', 'luxembourg', 'luxemburg']
// Upper-case only: "Remote (DE)", "Esch-sur-Alzette, LU" — lower-case "de" is a common word part.
const TARGET_CODES = /(?<![\p{L}\p{N}])(?:DE|LU)(?![\p{L}\p{N}])/u
const LUXEMBOURG_PLACES = ['luxembourg city', 'esch-sur-alzette', 'differdange', 'dudelange']

const OTHER_COUNTRY_NAMES = Object.entries(COUNTRY_SYNONYMS)
  .filter(([syn, canon]) => canon !== 'germany' && syn.length > 2)
  .map(([syn]) => syn)
// Upper-case codes of other countries used bare ("UK", "Linnworks-UK"). Not CA/IN etc.,
// which are as often US states or plain words.
const OTHER_CODES = /(?<![\p{L}\p{N}])(?:UK|GB|USA|US|CH|AT|NL|FR|PL|ES|IE)(?![\p{L}\p{N}])/u
// UK cities missing from the shared hints.
const EXTRA_FOREIGN_CITIES = ['oxford', 'cambridge', 'edinburgh', 'bristol', 'leeds', 'birmingham', 'glasgow', 'belfast']

const LOCATIVE_TOWN = /(?<![\p{L}\p{N}])(?!remote)\p{L}+\s+(?:am|im|an der|ob der)\s+\p{L}+/iu

// Multi-country regions name no target country.
const REGIONS = ['europe', 'european union', 'eu', 'worldwide', 'anywhere']
const FOREIGN_CITIES = [
  ...FOREIGN_CITY_HINTS,
  ...EXTRA_FOREIGN_CITIES,
  ...Object.entries(COUNTRY_CITIES).filter(([c]) => c !== 'germany').flatMap(([, cities]) => cities),
]

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NOT_WORD_BEFORE = String.raw`(?<![\p{L}\p{N}])`
const NOT_WORD_AFTER = String.raw`(?![\p{L}\p{N}])`

/** One regex per list (compiled once): whole-word match of any of the words. */
function anyWord(words: string[]): RegExp {
  return new RegExp(`${NOT_WORD_BEFORE}(?:${words.map(escapeRe).join('|')})${NOT_WORD_AFTER}`, 'iu')
}

/**
 * Like `anyWord`, but also skips German locative town names: "Linz am Rhein" is
 * not Linz, "Bernau" is not Bern.
 */
function anyPlace(places: string[]): RegExp {
  return new RegExp(
    `${NOT_WORD_BEFORE}(?:${places.map(escapeRe).join('|')})${NOT_WORD_AFTER}(?!\\s+(?:am|an|im|in|ob|bei|vor)\\b)`,
    'iu',
  )
}

const OTHER_COUNTRY_RE = anyPlace(OTHER_COUNTRY_NAMES)
const FOREIGN_CITY_RE = anyPlace(FOREIGN_CITIES)
const REGION_RE = anyWord(REGIONS)
const TARGET_NAME_RE = anyWord(TARGET_NAMES)
const LUXEMBOURG_PLACE_RE = anyWord(LUXEMBOURG_PLACES)
const GERMAN_CITY_RE = anyWord(COUNTRY_CITIES.germany)

/** English names of every ISO region except the targets ("lithuania", "united states"). */
const OTHER_REGION_NAMES: ReadonlySet<string> = (() => {
  const names = new Set<string>()
  const dn = new Intl.DisplayNames(['en'], { type: 'region' })
  const A = 65
  for (let i = 0; i < 26; i++) {
    for (let j = 0; j < 26; j++) {
      const code = String.fromCharCode(A + i, A + j)
      if (code === 'DE' || code === 'LU') continue
      let name: string | undefined
      try {
        name = dn.of(code)
      } catch {
        continue
      }
      if (name && name !== code) names.add(name.toLowerCase())
    }
  }
  return names
})()

/**
 * `strict`: no benefit of the doubt for unrecognised places. For worldwide feeds (company job
 * boards), where "Utah" or "Hybrid" is not a small German town.
 */
export function isTargetLocation(location: string, opts: { strict?: boolean } = {}): boolean {
  const loc = location.trim()
  if (!loc) return false

  // A trailing country ("…, Germany", "Braga, pt") is authoritative.
  const tail = countryFromLocationTail(loc)
  if (tail) return tail === 'germany'
  // Any other country named as the last part ("Kaunas, Lithuania").
  const last = loc.split(',').pop()!.trim().toLowerCase()
  if (OTHER_REGION_NAMES.has(last)) return false

  if (OTHER_COUNTRY_RE.test(loc)) return false
  if (FOREIGN_CITY_RE.test(loc)) return false
  if (REGION_RE.test(loc)) return false
  if (OTHER_CODES.test(loc)) return false

  if (TARGET_NAME_RE.test(loc) || TARGET_CODES.test(loc)) return true
  if (LUXEMBOURG_PLACE_RE.test(loc)) return true
  if (GERMAN_CITY_RE.test(loc)) return true

  // German locative town names not in the city list ("Ludwigshafen am Rhein (Remote)").
  if (LOCATIVE_TOWN.test(loc)) return true

  // "Remote" (or "Remote, US") without a target country is not a target location.
  if (/remote/i.test(loc)) return false
  return !opts.strict
}
