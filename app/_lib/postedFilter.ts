/**
 * Watchlist "published after" filter. Undated postings from job boards are hidden
 * once a date is set; undated postings from the company's own ATS stay, since
 * several ATS feeds (e.g. Pinpoint) carry no date and those jobs are still live.
 */
export function passesPublishedAfter(postedAt: string, minDateMs: number | null, fromAts: boolean): boolean {
  if (minDateMs === null) return true
  if (!postedAt) return fromAts
  return !(Date.parse(postedAt) < minDateMs)
}
