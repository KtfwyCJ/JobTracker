import { COUNTRY_CITIES, COUNTRY_SYNONYMS, FOREIGN_CITY_HINTS, countryFromLocationTail } from '../location'
import { hasWord } from './normalize'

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

/**
 * Whole-word match that also skips German locative town names: "Linz am Rhein" is
 * not Linz, "Bernau" is not Bern.
 */
function namesPlace(text: string, place: string): boolean {
  if (!hasWord(text, place)) return false
  const esc = place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])(?!\\s+(?:am|an|im|in|ob|bei|vor)\\b)`, 'iu').test(text)
}

export function isTargetLocation(location: string): boolean {
  const loc = location.trim()
  if (!loc) return false

  // A trailing country ("…, Germany", "Braga, pt") is authoritative.
  const tail = countryFromLocationTail(loc)
  if (tail) return tail === 'germany'

  if (OTHER_COUNTRY_NAMES.some((c) => namesPlace(loc, c))) return false
  if (FOREIGN_CITIES.some((c) => namesPlace(loc, c))) return false
  if (REGIONS.some((r) => hasWord(loc, r))) return false
  if (OTHER_CODES.test(loc)) return false

  if (TARGET_NAMES.some((c) => hasWord(loc, c)) || TARGET_CODES.test(loc)) return true
  if (LUXEMBOURG_PLACES.some((c) => hasWord(loc, c))) return true
  if (COUNTRY_CITIES.germany.some((c) => hasWord(loc, c))) return true

  // German locative town names not in the city list ("Ludwigshafen am Rhein (Remote)").
  if (LOCATIVE_TOWN.test(loc)) return true

  // "Remote" (or "Remote, US") without a target country is not a target location.
  if (/remote/i.test(loc)) return false
  return true
}
