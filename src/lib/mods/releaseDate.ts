/** Positive when the candidate is newer. Unknown dates cannot establish order. */
export function compareReleases(local: string, candidate: string): number | undefined {
  function day(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
    const time = Date.parse(value)
    if (Number.isFinite(time) && new Date(time).toISOString().startsWith(value)) return time
  }
  const a = day(local)
  const b = day(candidate)
  return a === undefined || b === undefined ? undefined : b - a
}
