import type {
  ContestHitOut,
  SchoolHitOut,
  SearchOut,
  StudentHitOut,
  WordHitOut,
} from '@extraschool/api-client'
import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { api } from '../api/client'

/** The API answers nothing for less, so the box does not ask. */
export const MIN_LENGTH = 2

export function useSearch(term: string) {
  const q = term.trim()
  return useQuery({
    queryKey: ['search', q],
    queryFn: () => api.search.search({ q }),
    enabled: q.length >= MIN_LENGTH,
    // The last answer stays up while the next is fetched, so the list does
    // not blank out on every keystroke.
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
}

/** One row of the palette, whatever group it came from. */
export interface Hit {
  key: string
  group: 'contests' | 'students' | 'schools' | 'words'
  title: string
  detail: string
  /** Where Enter goes, and what it says it will open. */
  to: string
  opens: string
}

const MODULE: Record<string, string> = { drawing: 'Drawing', handwriting: 'Handwriting' }

export const GROUP_TITLES: Record<Hit['group'], string> = {
  contests: 'Contests',
  students: 'Students',
  schools: 'Schools',
  words: 'Spell Bee words',
}

export function hits(data: SearchOut | undefined): Hit[] {
  if (!data) return []
  return [
    ...data.contests.rows.map(contestHit),
    ...data.students.rows.map(studentHit),
    ...data.schools.rows.map(schoolHit),
    ...data.words.rows.map(wordHit),
  ]
}

function contestHit(c: ContestHitOut): Hit {
  const bits = [MODULE[c.module] ?? c.module, String(c.year)]
  if (c.theme) bits.push(`“${c.theme}”`)
  if (c.status === 'archived') bits.push('Archived')
  return {
    key: `contest:${c.id}`,
    group: 'contests',
    title: c.name,
    detail: bits.join(' · '),
    to: `/evaluations/${c.id}`,
    opens: 'Overview',
  }
}

/**
 * A student opens where their work has got to: their marks once marked,
 * the check once checked, and the student list (filtered to them) before.
 */
function studentHit(s: StudentHitOut): Hit {
  const base = `/evaluations/${s.evaluation_id}`
  const reg = encodeURIComponent(s.reg_no)
  const where =
    s.progress === 'checked' && s.entry_id
      ? { to: `${base}/human-check?entry=${s.entry_id}`, opens: 'Checked · Human check' }
      : s.progress === 'marked' && s.entry_id
        ? { to: `${base}/evaluate?q=${reg}&entry=${s.entry_id}`, opens: 'Marked · Marks' }
        : {
            to: `${base}/students?q=${reg}`,
            opens: s.progress === 'sheets_in' ? 'Sheets in · Students' : 'No sheets yet · Students',
          }
  return {
    key: `student:${s.id}`,
    group: 'students',
    title: s.name,
    detail: `${s.reg_no} · ${s.class_label} · ${s.school} · ${s.contest}`,
    ...where,
  }
}

function schoolHit(s: SchoolHitOut): Hit {
  const students = s.students === 1 ? '1 student' : `${s.students} students`
  return {
    key: `school:${s.evaluation_id}:${s.school}:${s.state}`,
    group: 'schools',
    title: s.school,
    detail: `${s.state} · ${students} · ${s.contest}`,
    to: `/evaluations/${s.evaluation_id}/students?school=${encodeURIComponent(s.school)}`,
    opens: 'Students',
  }
}

function wordHit(w: WordHitOut): Hit {
  const bits = [`Level ${w.level}`]
  if (w.class_number != null) bits.push(`Class ${w.class_number}`)
  bits.push(w.scope === 'national' ? 'National' : 'State')
  return {
    key: `word:${w.id}`,
    group: 'words',
    title: w.word,
    detail: bits.join(' · '),
    to: `/spell-bee?q=${encodeURIComponent(w.word)}`,
    opens: 'Word list',
  }
}
