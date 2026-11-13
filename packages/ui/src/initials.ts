/**
 * Two letters at most, from the first and last word of a name.
 *
 * Not `name[0] + name[1]`: "Asha Venkatesh" should read AV, and a one-word
 * name should not render a stray second letter from the middle of it.
 *
 * Lives here rather than in either app because both draw the same avatar —
 * the portal's account menu and the examiner's profile menu — and two
 * copies would eventually disagree about a name with a middle initial.
 */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  const first = words[0]?.[0] ?? ''
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : ''
  return `${first}${last}`.toUpperCase()
}
