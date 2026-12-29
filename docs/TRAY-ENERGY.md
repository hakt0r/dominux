# TRAY-ENERGY — battery, sleep inhibit and power controls

`src/tray/energy/` is the `energy` tray provider. It reads UPower, logind and
PowerProfiles over the system D-Bus (`src/dbus`), with sysfs fallbacks for
charge threshold, ACPI `platform_profile` and CPU frequency governors. Every
source is optional; with no bus or no battery it still renders a dim element
and says what is missing.

## Files

| File | Concern |
| --- | --- |
| `backend.js` | UPower `EnumerateDevices`/`GetDisplayDevice`/`OnBattery` reads and `PropertiesChanged` watch |
| `logind.js` | logind `Can*`, `ListInhibitors`, sleep inhibit fd, `PrepareForSleep`, suspend/hibernate/reboot/poweroff calls |
| `profiles.js` | PowerProfiles D-Bus profiles/active/switching with writable sysfs `platform_profile` fallback |
| `governor.js` | cpufreq `scaling_governor` state and switching across all policies |
| `sysfs.js` | charge threshold, `platform_profile` and cpufreq sysfs reads/writes and permission probing |
| `model.js` · `format.js` | UPower device normalization/summarization, tones, ETA/capacity/voltage/current/power formatting |
| `menu.js` | element and menu rendering, power/details expansions, confirm dialog |
| `index.js` | `create_energy` wiring, subscriptions, refresh and action dispatch |

## API

```js
import { create_energy } from './energy/index.js'

const energy = create_energy({
  connect, bus, close_fd, read_threshold, read_profile_sysfs, write_profile_sysfs,
  read_governor_sysfs, write_governor_sysfs, interval = 30_000,
})
```

`connect` opens the system bus; `bus`, `close_fd`, sysfs readers/writers and
interval are injection seams for tests. PowerProfiles is preferred (D-Bus
`ActiveProfile` switch); without it, a root session can switch ACPI
`platform_profile` and cpufreq governors. Non-root sysfs writes surface an
error instead of silently doing nothing.

## Bar element

`percentage` drives a battery glyph (`󰁹`/`󰂄` when charging) with tone by level
(good > 40%, warn 15–40%, bad ≤ 15%). With no battery and AC online it shows
the AC glyph; with nothing found it shows `󰂃` dim. The tooltip carries
percentage, charge state and ETA.

## Menu

- **Battery** — meter, state/AC/power detail, health (capacity, wear, cycles).
- **Power profile** — PowerProfiles radios (`profile:<id>`) when the daemon is
  present, or ACPI `platform_profile` radios when root-writable (otherwise
  disabled with a read-only hint). The active row is checked and marked.
- **CPU governor** — cpufreq governor radios (`governor:<id>`) when policies
  expose `scaling_available_governors`; mixed policies are called out and a
  non-writable governor list is read-only.
- **Sleep inhibit** — toggles a logind inhibitor fd
  (`sleep:inhibit:on|off`), shown disabled when logind is unavailable.
- **Sleep & power** — expands suspend/hibernate/reboot/poweroff rows gated by
  logind `CanSuspend`/`CanHibernate`/`CanReboot`/`CanPowerOff`; hibernate,
  reboot and poweroff ask for confirmation (`power:confirm:<action>`).
- **Battery details** — design/full capacity, voltage, current, temperature,
  active inhibitors (up to three) and Back.
- A failed read or action renders a bad label row.

Actions: `sleep:inhibit:on|off`, `profile:<id>`, `governor:<id>`,
`energy:power`, `energy:details`, `power:<action>`, `power:confirm:<action>`,
`nav:back`.

## Tests

`tests/tray-energy*.test.js` drives the provider over fake UPower/logind/
PowerProfiles buses and sysfs fixtures: readings, percentages, profiles, power
availability/confirmation, inhibit fd handling and signal refresh. No daemon,
sysfs access or command is executed.
