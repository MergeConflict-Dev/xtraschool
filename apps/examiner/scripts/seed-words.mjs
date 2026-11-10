/**
 * Puts a word list into the local database, for development only.
 *
 * EX-004 is what really fills this table, from the portal, and it is blocked
 * on PT-042. Until then there is no way to get a word onto the machine, and
 * an exam engine with an empty pool cannot be tried by hand. These are the
 * forty-three words from prototype/spellbee-examiner.html, so the desktop app
 * and the prototype are asking the same questions.
 *
 *   node apps/examiner/scripts/seed-words.mjs            # the dev profile
 *   node apps/examiner/scripts/seed-words.mjs --packaged # the installed app
 *   node apps/examiner/scripts/seed-words.mjs --clear    # empty the table
 *
 * Safe to run while the app is open -- SQLite is in WAL mode -- but the pool
 * is read when a session starts, so seed first and start the session after.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import Database from 'better-sqlite3'

// [word, meaning, level, scope]
const WORDS = [
  ['accommodate', 'To provide lodging or space for; to adapt to.', 2, 'both'],
  ['beautiful', 'Pleasing to the senses or mind.', 1, 'state'],
  ['conscience', 'A sense of right and wrong that guides behaviour.', 2, 'national'],
  ['definitely', 'Without doubt; certainly.', 1, 'both'],
  ['embarrass', 'To cause someone to feel awkward or ashamed.', 2, 'national'],
  ['fluorescent', 'Giving off bright light when exposed to radiation.', 2, 'national'],
  ['guarantee', 'A formal promise that something will be done.', 1, 'both'],
  ['hierarchy', 'A system in which members are ranked according to status.', 2, 'national'],
  ['independent', 'Free from outside control; self-reliant.', 1, 'state'],
  ['jewellery', 'Ornaments such as rings, necklaces and bracelets.', 1, 'both'],
  ['knowledge', 'Facts, information and skills acquired through experience.', 1, 'state'],
  ['lieutenant', 'A deputy acting for a superior; a military rank.', 2, 'national'],
  ['millennium', 'A period of one thousand years.', 2, 'both'],
  ['necessary', 'Required to be done; essential.', 1, 'state'],
  ['occurrence', 'An incident or event.', 2, 'national'],
  ['parliament', 'The highest legislature of a country.', 1, 'both'],
  ['questionnaire', 'A set of printed questions for a survey.', 2, 'national'],
  ['rhythm', 'A strong, regular repeated pattern of movement or sound.', 2, 'both'],
  ['separate', 'Forming or viewed as a unit apart or by itself.', 1, 'state'],
  ['tomorrow', 'The day after today.', 1, 'state'],
  ['umbrella', 'A device for protection against rain or sun.', 1, 'both'],
  ['vacuum', 'A space entirely empty of matter.', 2, 'state'],
  ['weather', 'The state of the atmosphere at a place and time.', 1, 'both'],
  ['xylophone', 'A musical instrument with wooden bars struck by mallets.', 2, 'both'],
  ['yesterday', 'The day before today.', 1, 'national'],
  ['zealous', 'Showing great energy or enthusiasm for a cause.', 2, 'national'],
  ['calendar', 'A chart showing the days, weeks and months of a year.', 1, 'national'],
  ['dictionary', 'A book listing words with their meanings.', 1, 'both'],
  ['environment', 'The surroundings in which a person, animal or plant lives.', 2, 'state'],
  ['fascinate', 'To attract and hold the attention of.', 2, 'both'],
  ['grammar', 'The whole system and structure of a language.', 1, 'national'],
  ['harvest', 'The gathering of crops.', 1, 'both'],
  ['imagination', 'The ability to form new ideas or images in the mind.', 2, 'state'],
  ['journey', 'An act of travelling from one place to another.', 1, 'both'],
  ['library', 'A building or room with a collection of books.', 1, 'state'],
  ['magnificent', 'Impressively beautiful or elaborate.', 2, 'both'],
  ['neighbour', 'A person living next door or nearby.', 1, 'national'],
  ['opportunity', 'A set of circumstances that makes something possible.', 2, 'both'],
  ['pronunciation', 'The way in which a word is pronounced.', 2, 'national'],
  ['restaurant', 'A place where people pay to sit and eat meals.', 1, 'both'],
  ['acquaintance', 'A person one knows slightly, but who is not a close friend.', 2, 'national'],
  ['bicycle', 'A vehicle with two wheels, pedals and a seat.', 1, 'state'],
  ['courageous', 'Not deterred by danger or pain; brave.', 2, 'both'],
]

const packaged = process.argv.includes('--packaged')
const clear = process.argv.includes('--clear')

const appData = process.env.APPDATA ?? join(process.env.HOME ?? '', 'AppData', 'Roaming')
const profile = packaged ? 'ExtraSchool Spell Bee Examiner' : 'ExtraSchool Examiner (dev)'
const file = process.env.EXAMINER_DB ?? join(appData, profile, 'examiner.db')

const out = (message) => {
  process.stdout.write(`[seed-words] ${message}\n`)
}

if (!existsSync(file)) {
  process.stderr.write(
    `[seed-words] no database at ${file}\n` +
      `[seed-words] run the app once first -- it creates and migrates the file on startup\n`,
  )
  process.exit(1)
}

const db = new Database(file)
db.pragma('foreign_keys = ON')

if (clear) {
  // session_words denormalises the word text, so clearing the pool does not
  // damage sessions that already asked from it.
  const { changes } = db.prepare('DELETE FROM words').run()
  out(`removed ${changes} words from ${file}`)
  db.close()
  process.exit(0)
}

// The id is the portal's id, not a local one. The portal issues UUIDs
// (PT-038), so these are deliberately not UUIDs: a real id can never collide
// with 'dev-0001', and a glance at the table says which words are fake.
//
// They were negative integers until schema v2, when words.id became TEXT to
// match what the portal actually allocates.
const insert = db.prepare(
  `INSERT INTO words (id, level, scope, word, meaning, version, updated_at)
   VALUES (?, ?, ?, ?, ?, 1, ?)
   ON CONFLICT (id) DO UPDATE SET
     level = excluded.level,
     scope = excluded.scope,
     word = excluded.word,
     meaning = excluded.meaning,
     deleted_at = NULL,
     updated_at = excluded.updated_at`,
)

const now = new Date().toISOString()
const seed = db.transaction(() => {
  WORDS.forEach(([word, meaning, level, scope], index) => {
    insert.run(`dev-${String(index + 1).padStart(4, '0')}`, level, scope, word, meaning, now)
  })
})
seed()

const counts = db
  .prepare(
    `SELECT level, count(*) n FROM words WHERE deleted_at IS NULL GROUP BY level ORDER BY level`,
  )
  .all()

out(`seeded ${WORDS.length} words into ${file}`)
for (const { level, n } of counts) out(`  level ${level}: ${n}`)
out('start a session after seeding -- the pool is read when the session begins')

db.close()
