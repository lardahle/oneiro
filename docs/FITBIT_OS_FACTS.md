# Fitbit OS (Sense 2) — Verified Facts

Every claim below is tagged with its verification status.
"On-device" means confirmed by running the code on the actual Sense 2 and observing the result in the debug console.

## Filesystem

| Fact | Status | Date | Evidence |
|------|--------|------|----------|
| `listDirSync("/")` throws "opendir failed for: /" | **On-device** | 2026-12-06 | Launch diagnostic printed `listDir err: opendir failed for: "/"` |
| `listDirSync("/private/data/")` is the documented path | **Reference code** | 2026-12-05 | gondwanasoft/fitbit-accel-fetcher uses `listDirSync('/private/data')` |
| `fs.existsSync(name)` works for files written by relative name | **On-device** | 2026-12-06 | Launch probe: `PROBE write=true size=84` using existsSync after appendRow |
| `fs.openSync(name, "a")` creates files if they don't exist | **On-device** | 2026-12-06 | Launch probe wrote+verified `on_probe.csv` via appendRow (openSync "a") |
| `fs.writeFileSync(name, text, "utf-8")` creates/overwrites files | **On-device** | 2026-12-04 | `oneiro_events.txt` and `oneiro_state.txt` created this way across multiple sessions |
| `fs.statSync(name).size` returns byte count | **On-device** | 2026-12-06 | Probe reported `size=84` matching header + one data row |
| Reinstall (full) wipes the on-watch filesystem | **On-device** | 2026-12-05 | Events file absent after `App install complete (full)` |
| Face swap (off→on) preserves the filesystem | **On-device** | 2026-12-04 | Events persisted across face swap; documented in prior sessions |
| Watch reboot preserves the filesystem | **Inferred** | — | Consistent with swap behavior; not independently tested |

## Runtime

| Fact | Status | Date | Evidence |
|------|--------|------|----------|
| `TextEncoder` does not exist | **On-device** | 2026-12-05 | `ReferenceError: TextEncoder is not defined` crashed the face |
| `import { memory } from "system"` provides `memory.js.used/total/peak` | **On-device** | 2026-12-05 | Launch heap log: `js used=35kB tot=128kB peak=35kB` |
| Console bursts above ~50 lines crash the face | **On-device** | 2026-12-04 | 20 lines OK, 50 crashed, 604 crashed. Gondwana FAQ confirms ~3 lines/sec drain rate |
| CPU budget: ~10s startup, ~1s steady-state | **Reference** | — | Gondwana SDK FAQ |
| Accelerometer runs with screen off | **On-device** | 2026-12-04 | Cue-start events logged at 12:54/1:54/3:06 AM with screen off |
| `display.on` is false when screen is off | **Inferred** | — | Daytime RC code gates on `!display.on`; cues fire screen-off |
| REPL (`repl device`) is not supported on Sense 2 | **On-device** | 2026-12-06 | CLI returned "Connected device does not support REPL" |

## Developer Bridge / USB

| Fact | Status | Date | Evidence |
|------|--------|------|----------|
| Console output only flows when Developer Bridge handshake completes | **On-device** | 2026-12-06 | Multiple connect attempts; output only appeared with screen awake at connect time |
| Watch screen must be awake for handshake | **On-device** | 2026-12-06 | Screen-off connections showed "Auto-connecting" but no App: output |
| `LIBUSB_ERROR_BUSY` = stale CLI process holding USB | **On-device** | 2026-12-05 | Resolved by killing PID of `node .../fitbit` |
| Piped stdin EOF crashes the CLI's readline | **On-device** | 2026-12-06 | Every piped attempt ended with `ERR_USE_AFTER_CLOSE` |

## Data Loss Incidents

### Night of Dec 5→6 (data lost)
- **What happened:** Face ran overnight. `appendRow` was writing `on_20261205.csv` successfully. `startDump` couldn't find it because `listDirSync("/")` fails. Reinstall wiped the file.
- **Root cause:** I used `listDirSync("/")` from Node.js habit despite the reference code (gondwanasoft accel-fetcher) explicitly using `listDirSync('/private/data')`. Never verified directory listing on-device. Error swallowed by `catch (e) {}`.
- **Status of "data was written" claim:** *Inferred, not verified.* The launch probe confirms writes work at 1:20 PM on 2026-12-06. Whether overnight logging actually ran (requires `!isCharging()` + live accel + `inSleepWindow`) is unproven — the events file was wiped by the reinstall before it could be checked.
- **Fix:** Commit `b9b1e92` — replaced all `listDirSync` with `existsSync` probing via `findLogFiles()`.

### Night of Dec 4→5 (partial recovery)
- **What happened:** Old build crashed on launch (synchronous console dump burst). 126 of ~480 motion rows + 9 events rescued from console-truncation during install transition.
- **Root cause:** Launch code dumped entire rows[] array synchronously, exceeding console queue limit.
- **Fix:** Commit `3089bda` — removed all launch dumps, replaced with on-demand paced streaming.

### Night of Dec 3→4 (data partially recovered)
- **What happened:** 3 cues fired (12:54/1:54/3:06 AM). Motion data recovered via console dump before crash-loop era.
- **Data location:** `docs/reference/night1.csv`, `docs/reference/events_2026-12-04.txt`

## Pre-Install Checklist

Run after every install, before trusting an overnight run. Takes ~2 minutes.
All 5 must pass or the build is not ready for overnight.

| # | Check | How | Pass |
|---|-------|-----|------|
| 1 | Launch probe writes + reads back | Console shows `PROBE write=true size=84 errs=0` | `write=true`, `errs=0` |
| 2 | File discovery works | Console shows `ONEIRO FILES` with at least one entry (or `(none)` on fresh install — that's OK if probe passed) | No `listDir err` line |
| 3 | No append errors from previous run | Console shows `PREV-RUN append-errors=` or nothing (fresh install) | Not `append-errors=` with a nonzero count |
| 4 | No error lines in launch output | Scan all `App:` lines | No `err:` or `Error` lines |
| 5 | Dump round-trips a file | Wait 2 min (one row gets written if in sleep window, or tap to trigger an RC which logs an event). Tap top-center dump zone. Capture console. Run `python3 -I tools/extract_dump.py <capture> docs/reference/`. | `extract_dump.py` prints `[OK]` on byte count, output file is valid CSV |

**If check 5 fails**, the write→find→dump→extract chain is broken and overnight data will be unrecoverable even if it's being written. Do not sleep on it.

**If check 1 fails**, `appendRow` can't create files — overnight logging will silently fail. Do not sleep on it.
