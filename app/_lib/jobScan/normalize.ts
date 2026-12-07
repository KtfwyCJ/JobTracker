import type { RawScanJob, ScanJob } from './types'

// One gender token: m/w/f/d/x, or div / div. / divers.
const G = String.raw`(?:[mwfdx]|div(?:ers|\.)?)`
const GENDER_SUFFIX = new RegExp(
  [
    String.raw`\(\s*(?:${G}\s*[/|]\s*)+${G}\s*\)`, // (m/w/d), (w/m/div), (m/w/divers)
    String.raw`\(\s*all\s+genders?\s*\)`, // (all genders)
    String.raw`\(\s*gn\*?\s*\)`, // (gn), (gn*)
    String.raw`(?:^|\s)(?:[-–|]\s*)?[mwfdx]\s*/\s*[mwfdx]\s*/\s*[mwfdx]\s*$`, // trailing bare "m/w/d"
  ].join('|'),
  'gi',
)
// Legal forms, matched only at the end of a (lowercased) name and only after a space or comma,
// so a leading/mid-name token stays ("SE Ranking" -> "se ranking"). Longer forms come first.
const LEGAL_FORM = [
  String.raw`(?:gmbh|se|ag)\s*&\s*co\.?\s*kgaa`,
  String.raw`(?:gmbh|se|ag)\s*&\s*co\.?\s*kg`,
  String.raw`ug\s*\(haftungsbeschränkt\)`,
  String.raw`s\.\s*à\s*r\.\s*l\.?`,
  String.raw`s[àa]rl`,
  String.raw`e\.\s*v\.?`,
  String.raw`s\.\s*a\.?`,
  String.raw`b\.\s*v\.?`,
  'kgaa', 'gmbh', 'mbh', 'ag', 'se', 'kg', 'ug', String.raw`inc\.?`, String.raw`ltd\.?`, 'llc', String.raw`corp\.?`,
].join('|')
const LEGAL_SUFFIX = new RegExp(String.raw`[\s,]+(?:${LEGAL_FORM})\s*$`, 'i')

const GERMAN_WORDS = [
  'entwickler', 'softwareentwickler', 'ingenieur', 'werkstudent', 'praktikum', 'praktikant',
  'ausbildung', 'fachinformatiker', 'berater', 'leiter', 'mitarbeiter', 'referent',
  'sachbearbeiter', 'informatiker', 'duales studium',
]

const BW_CITIES = [
  'stuttgart', 'karlsruhe', 'mannheim', 'heidelberg', 'freiburg', 'ulm', 'walldorf',
  'heilbronn', 'pforzheim', 'reutlingen', 'tübingen', 'konstanz',
  'baden-württemberg', 'baden-wurttemberg',
]
const PREFERRED = ['berlin', 'munich', 'münchen', ...BW_CITIES]

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Compiled once per word: these run for every location of every scanned job.
const WORD_RE = new Map<string, RegExp>()
/** Whole-word/phrase match (case-insensitive); letters and digits are the word characters. */
export function hasWord(text: string, word: string): boolean {
  let re = WORD_RE.get(word)
  if (!re) {
    re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(word)}(?![\\p{L}\\p{N}])`, 'iu')
    WORD_RE.set(word, re)
  }
  return re.test(text)
}

export function normalizeTitle(s: string): string {
  return s.replace(GENDER_SUFFIX, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function normalizeCompany(s: string): string {
  let name = s.toLowerCase().trim()
  for (let prev = ''; prev !== name; ) {
    prev = name
    name = name.replace(LEGAL_SUFFIX, '')
  }
  return name.replace(/[,\s]+/g, ' ').trim()
}

const TITLE_COMPANY_SEP = /\s+(?:[-–—|@]|at|bei)\s+/gi

/** Drop a trailing "<sep> <company>" from a title ("Engineer (m/w/d) - Acme GmbH" → "Engineer (m/w/d)"). */
export function stripCompanyFromTitle(title: string, company: string): string {
  const target = normalizeCompany(company)
  if (!target) return title
  const cuts = [...title.matchAll(TITLE_COMPANY_SEP)].reverse()
  for (const m of cuts) {
    const head = title.slice(0, m.index).trim()
    if (head && normalizeCompany(title.slice(m.index! + m[0].length)) === target) return head
  }
  return title
}

export function dedupeKey(company: string, title: string): string {
  return `${normalizeCompany(company)}|${normalizeTitle(stripCompanyFromTitle(title, company))}`
}

export function isGermanTitle(title: string): boolean {
  const lower = title.toLowerCase()
  if (GERMAN_WORDS.some((w) => lower.includes(w))) return true
  // Umlauts only count in the role part; a trailing ", München" is a location, not German prose.
  return /[äöüß]/.test(lower.split(',')[0])
}

export function matchesDirection(title: string, directionWords: string[]): boolean {
  return directionWords.some((w) => hasWord(title, w))
}

export function isPreferredLocation(loc: string): boolean {
  return PREFERRED.some((c) => hasWord(loc, c))
}

export function mergeDuplicates(raw: RawScanJob[]): Omit<ScanJob, 'fit' | 'selected'>[] {
  const byKey = new Map<string, Omit<ScanJob, 'fit' | 'selected'>>()
  for (const r of raw) {
    const key = dedupeKey(r.company, r.title)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, {
        key,
        title: r.title,
        company: r.company,
        locations: r.location ? [r.location] : [],
        url: r.url,
        source: r.source,
        sourceId: r.sourceId,
        postedAt: r.postedAt,
        description: r.description || undefined,
        ...(r.origin ? { origin: r.origin } : {}),
        preferred: isPreferredLocation(r.location),
      })
      continue
    }
    if (r.location && !existing.locations.includes(r.location)) existing.locations.push(r.location)
    if (!existing.description && r.description) existing.description = r.description
    if (isPreferredLocation(r.location)) existing.preferred = true
  }
  return [...byKey.values()]
}
