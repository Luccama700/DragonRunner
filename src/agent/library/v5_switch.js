// (v5) The switches of version 5. Each new part is a key of box_settings.json ("on" or "off"), which the box and the scene
// harness hand to the bot as SETTINGS_JSON (main.js puts it into the settings of the repo root). Read when asked, never kept:
// a test, or the lead, may change it. With a switch off the part behaves as 4.8 did.
import settings from '../../../settings.js';

/** The parts that are off unless set: their scene did not show them better (29 Dec). Every other part is on unless set. */
export const OFF_BY_DEFAULT = ['fireball_dodge', 'enderman_shelter', 'no_run_enderman'];

/** Whether a part is on. `otherwise` is what it is when the key is not set. */
export const on = (key, otherwise = OFF_BY_DEFAULT.includes(key) ? 'off' : 'on') => String(settings[key] ?? otherwise) === 'on';

/** For tests: sets switches, and returns a function that puts back what was there. */
export function setSwitches(values) {
    const before = Object.fromEntries(Object.keys(values).map(key => [key, settings[key]]));
    Object.assign(settings, values);
    return () => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete settings[key]; else settings[key] = value; } };
}
