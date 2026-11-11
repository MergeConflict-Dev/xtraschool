import { Card } from '@extraschool/ui'

/**
 * The Spell Bee module's own screen is `PT-040`.
 *
 * This exists so the route in `PT-047`'s acceptance is real — the Modules
 * card has somewhere to go, the breadcrumb has a second level, and the
 * shell can be navigated end to end — without pretending the word table is
 * here. `PT-040` replaces the whole file.
 */
export function SpellBee() {
  return (
    <div className="es-page">
      <header className="es-page__head">
        <h1>Spell Bee</h1>
        <p className="es-page__lede">Words, audio and the examiner app.</p>
      </header>

      <Card title="Not built yet">
        <p>
          The word list, Excel import and audio live here when <code>PT-040</code> lands. The API
          behind them is already running: words, import and export are <code>PT-038</code> and{' '}
          <code>PT-048</code>.
        </p>
      </Card>
    </div>
  )
}
