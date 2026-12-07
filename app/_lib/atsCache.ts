import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { detectAts, type AtsMapping } from './providers'

const CACHE_FILE = 'company-ats-cache.json'
const OVERRIDES_FILE = 'company-providers.json'
const CACHE_PATH = join(process.cwd(), CACHE_FILE)
const OVERRIDES_PATH = join(process.cwd(), OVERRIDES_FILE)

// `null` = resolved, no ATS detected. Absent key = not yet resolved.
type AtsCache = Record<string, AtsMapping | null>
type AtsOverrides = Record<string, AtsMapping>

function loadCache(path = CACHE_PATH): AtsCache {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return {}
  }
}

function saveCache(cache: AtsCache): void {
  try {
    writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2))
  } catch (err) {
    console.error('[atsCache] Failed to persist company-ats-cache.json:', err)
  }
}

/**
 * Hand-confirmed provider mappings, checked before heuristic detection. Useful
 * for companies whose ATS reference is only visible after client-side JS runs
 * (invisible to the plain HTML fetch `detectAts` does) but was confirmed some
 * other way — e.g. inspecting real network requests in a browser.
 */
function loadOverrides(path = OVERRIDES_PATH): AtsOverrides {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return {}
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0

  async function worker() {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/**
 * Returns each company's ATS mapping (or null if none detected / no portal URL).
 * Manual overrides in company-providers.json always win. Everything else is
 * resolved via heuristic detection and cached — that involves fetching each
 * company's career portal page, which is too slow to redo on every refresh.
 */
export async function resolveCompanyAts(
  companies: { name: string; careerPortalUrl: string | null }[],
  force = false
): Promise<Map<string, AtsMapping | null>> {
  const overrides = loadOverrides()
  const cache = loadCache()

  const toResolve = companies.filter(
    (c) => !(c.name in overrides) && c.careerPortalUrl && (force || !(c.name in cache))
  )

  if (toResolve.length > 0) {
    const resolved = await mapWithConcurrency(toResolve, 8, async (c) => {
      const mapping = await detectAts(c.careerPortalUrl!)
      return [c.name, mapping] as const
    })
    for (const [name, mapping] of resolved) cache[name] = mapping
    saveCache(cache)
  }

  return new Map(
    companies.map((c) => [c.name, overrides[c.name] ?? cache[c.name] ?? null])
  )
}

/**
 * Synchronous, cache-only lookup: reads company-providers.json (wins) and
 * company-ats-cache.json. Never triggers detection or any network call.
 * `root` is the directory holding both files (defaults to the app's cwd).
 */
export function cachedCompanyAts(companyName: string, root = process.cwd()): AtsMapping | null {
  return loadOverrides(join(root, OVERRIDES_FILE))[companyName] ?? loadCache(join(root, CACHE_FILE))[companyName] ?? null
}
