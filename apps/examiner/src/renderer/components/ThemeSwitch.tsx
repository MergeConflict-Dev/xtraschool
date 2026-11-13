/**
 * Light or dark, as one switch in the top bar.
 *
 * It was a line in the account menu reading "Dark appearance", which hid a
 * setting people flip by the hour -- a hall with the blinds up at nine and
 * the lights off at three -- two clicks deep behind an avatar. A switch
 * shows the current state as well as offering the change, which the menu
 * line could not: "Dark appearance" never said which one you were in.
 *
 * `role="switch"` rather than a pair of radios: there are two states and
 * pressing it moves to the other one, which is what a switch means to a
 * screen reader and to everyone else.
 */

export interface ThemeSwitchProps {
  dark: boolean
  onToggle: () => void
}

export function ThemeSwitch({ dark, onToggle }: ThemeSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark appearance"
      title={dark ? 'Switch to light' : 'Switch to dark'}
      className="shell__theme"
      onClick={onToggle}
    >
      {/* Both icons sit on the track and the knob slides over one of them,
          so the choice is visible without reading anything. */}
      <span className="shell__theme-icon" aria-hidden="true">
        &#9728;
      </span>
      <span className="shell__theme-icon" aria-hidden="true">
        &#9789;
      </span>
      <span className="shell__theme-knob" aria-hidden="true" />
    </button>
  )
}
