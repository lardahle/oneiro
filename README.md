# Oneiro

A lucid-dreaming trainer that runs as a **clock face on a Fitbit Sense 2** — sideloaded over
USB, no Google Health app, no cloud at runtime. Two halves:

- **Daytime:** reality-check reminders (a buzz + an on-screen prompt) to build the habit of
  questioning reality — the habit that carries into dreams.
- **Nighttime:** a gentle haptic **dream cue timed to REM**, meant to seep into the dream as a
  lucidity trigger (the MILD / targeted-lucidity technique).

<p align="center">
  <img src="docs/img/oneiro-face.png" alt="The Oneiro clock face on a Fitbit Sense 2 — blackletter clock, date, dithered Oneiroi wings" width="300">
  <br><em>The face running on a Sense 2: blackletter clock, date, and last night's cue count, framed by the Oneiroi wings.</em>
</p>

The Fitbit on-device SDK exposes no REM data (only `awake`/`asleep`, and it stops when the
screen is off). So Oneiro **estimates REM on-watch from heart rate + motion**, using a detector
**trained on your own sleep**.

> Status: **Phase 0** (feasibility + data collection). See the design doc in
> `docs/superpowers/specs/`. Working name; rename freely.

## The train-on-your-own-data pipeline

```
  watch (clock face)                desktop (tools/)                 watch
  ─────────────────                 ───────────────                 ─────
  log raw HR + motion   ──USB──▶    pull YOUR Fitbit cloud    ──▶   fitted REM
  overnight, batched                sleep stages as LABELS          detector runs
  (oneiro_p0 logger)                + align + train detector        the live cue
```

1. The logger clock face records heart rate + motion to watch storage overnight (batched
   sensors so it keeps sampling through deep sleep), and dumps the night over USB in the morning
   (`tools/extract_dump.py`).
2. `tools/fitbit_sleep.js` pulls **your** Fitbit cloud sleep stages (REM/light/deep/wake) for
   that night as ground-truth labels, via a Google-account token.
3. On the desktop we align features↔labels and fit a lightweight REM detector.
4. The fitted parameters are baked into the clock face; detection + cue run entirely on-watch.

### Generalizable — bring your own sleep
The detector is **not** my weights hardcoded. The repo ships the **pipeline**, and the weights
are per-person: anyone with a Sense 2 runs the same logger + training tools on **their** nights
to produce **their own** fitted detector. Sleep physiology varies between people, so a
personalized fit beats a shared one. The clock face loads whatever weights you trained.

## Verified so far (Phase 0)
- Heart rate + accelerometer read on-wrist on the (unofficially supported) Sense 2 target.
- A Google-account token returns **stage-level** sleep (REM included) — real training labels.
- Running our clock face overnight does **not** break Fitbit's own sleep tracking.
- Battery cost is small; duty-cycled/batched sampling is efficient.
- Open: reliable sampling *through* deep sleep (batch-mode fix under test).

## Build & sideload
Reuses the Sense 2 sideload toolkit (udev rule, SDK-CLI patches, build targets) — see the
companion repo **fitbit-sense2-toolkit**. In short: `cd src && npx fitbit-build && npx fitbit`,
then `connect device` → `install` over USB.

## Layout
- `src/` — the clock face (Fitbit SDK, clockface app). `src/app/index.js` is the logger.
- `tools/` — desktop pipeline: `extract_dump.py` (USB log → CSV), `fitbit_sleep.js` (cloud
  labels), training to come.
- `docs/` — design doc + visual reference. (Personal biometric CSVs stay local, gitignored.)

Unofficial, educational, use at your own risk. Not a medical device.
