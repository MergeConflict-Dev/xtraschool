/**
 * Join class names, dropping anything falsy.
 *
 * Deliberately not clsx. It is forty bytes of logic, and a dependency in a
 * package consumed by two bundlers is forty bytes of logic plus a version
 * to keep in step.
 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}
