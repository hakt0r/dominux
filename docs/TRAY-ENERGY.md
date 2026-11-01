# TRAY-ENERGY — battery, sleep inhibit and power tuning

`src/tray/energy/` is the `energy` tray provider: one bar element, one menu,
three actions. Every source is optional; with no `/sys/class/power_supply` it
still renders `bat --` and says what is missing.

## Files

| File | Concern |
| --- | --- |
| `parse.js` | pure parsing and formatting: supply map → battery/AC, governor, profile, ETA text, tone |
| `sysfs.js` | path list, tolerant reader, sysfs writer, `rt:process` runner |
| `commands.js` | `systemd-inhibit` argv, probe/spawn/stop, sysfs choice writes |
| `index.js` | provider wiring, element, menu, action dispatch |

## API

```js
import { create_energy } from './src/tray/energy/index.js'

const energy = create_energy({ read, runner, write, interval }) // all injectable
```

`create_energy` returns `create_provider(...)` with `id: 'energy'`,
`title: 'Energy'`, icon `󰁹`, `interval: 10000`.

| Hook | Shape |
| --- | --- |
| `read(paths)` | `async (string[]) => Record<string, string \| null>`; defaults to `system_read` (one `readFile` per path, null on any failure) |
| `runner(argv, options)` | `async (string[], { spawn }) => { ok, code, stdout, stderr }` for one-shots, or a live child (`kill`) when `spawn: true`; defaults to `system_runner` |
| `write(path, text)` | `async (string, string) => void`; defaults to `system_write` (`rt:io` `writeFile`) |

## Sources

* `BAT*/{capacity,status,power_now,energy_now,energy_full,charge_now,charge_full,current_now,cycle_count}`
  and `AC*/online`. Multiple batteries are aggregated by full capacity; ETA is
  `energy_now / power_now` hours (falling back to `charge_now / current_now`).
* `cpu0/cpufreq/scaling_governor` with `available_governors`.
* `/sys/firmware/acpi/platform_profile` with `platform_profile_choices`.
* `thermal_zone0/temp` for the Details section.
* `systemd-inhibit --what=sleep:idle --why="dominux tray" --mode=block sleep infinity`.
  The provider probes `systemd-inhibit --version` once; without it the toggle row
  is hidden and the action reports `sleep inhibit unavailable`.

## Bar element

| State | Text | Tone |
| --- | --- | --- |
| discharging, 87% | `bat 87` | `good` above 40%, `warn` 15–40%, `bad` ≤ 15% |
| charging, 87% | `bat 87+` | `good` |
| no battery, AC present | `ac` | `accent` |
| nothing found | `bat --` | `dim` |

## Menu

* header — `87% · discharging · 1h 42m left` (`full in 35m` while charging).
* `meter` row for charge (tone from the element).
* `Power` — sleep inhibit toggle, CPU governor radios, platform profile radios.
  A current value without a choice list is shown as a disabled radio.
* `Details` — energy/full, draw, charge cycles, temperature, AC state.
* the last action failure as a `label` row with `tone: 'bad'` at the top.

## Actions

| Action | Effect |
| --- | --- |
| `inhibit:toggle` | spawn the inhibitor, or `SIGTERM` the child the provider owns; checked = child alive |
| `governor:<name>` | write `<name>\n` to `scaling_governor` (only names in `available_governors`) |
| `profile:<name>` | write `<name>\n` to `platform_profile` (only names in `platform_profile_choices`) |

Writes go through `write`, so permission failures surface as the bad label row
instead of a rejection. Every action re-reads before returning; unknown actions
and choices are ignored or reported, never thrown.
