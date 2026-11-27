# Oneiro — a lucid-dreaming trainer on Fitbit Sense 2

*Design doc · 2026-11-26 · status: DRAFT (awaiting approval)*
*Working name "Oneiro" (placeholder, rename freely).*

## Intent & why
A sideloaded Fitbit Sense 2 clock face that helps the wearer trigger lucid dreams, two
ways: **daytime reality-check reminders** (build the habit of questioning reality, which
carries into dreams) and **nighttime dream cues** (a gentle haptic buzz delivered during
REM, meant to seep into the dream as a lucidity trigger — the MILD/TLR technique). The
wearer is also explicitly curious *how* wearables estimate sleep from raw sensors, so the
REM detector is built and **trained from their own data**, not copied blind.

Inspired by the commercial "Lucid Totem" face; this is an independent, from-scratch build.

## Goals
- Daytime: configurable reality-check reminders (haptic + brief on-screen prompt).
- Nighttime: detect REM on-device from heart rate + motion, deliver a gentle dream cue.
- A **training workflow**: collect raw overnight HR + accel on the watch, pull Fitbit's own
  cloud sleep stages for the same night as ground-truth labels, fit a lightweight REM
  detector on the desktop, deploy the fitted parameters back to the watch.
- Learn, hands-on, how actigraphy + HR map to sleep stages.
- Runs device-only over the USB sideload pipeline we already built (no phone companion, no
  Google gallery).

## Non-goals (v1)
- No phone companion / settings app (can't install device-only). Settings live on-watch.
- No real-time cloud calls from the watch. Training labels are pulled on the desktop.
- No heavy on-device ML. The watch runs fitted thresholds / a tiny rule set, not a model.
- Not a medical or clinically-accurate sleep tracker.

## Anti-goals (what would make it a failure even if it "works")
- A cue that reliably **wakes** the wearer instead of gently entering the dream.
- Battery drain that doesn't survive a full night.
- A REM detector we can't evaluate — if we can't say how well it matches Fitbit's labels,
  it's a guess, not a trainer.

## Constraints (verified against the Fitbit Device SDK, 2026-11-26)
- **No REM API on-device.** `sleep.state` is only `awake` / `asleep` / `unknown`, and its
  updates "deactivate when the display is off" — useless during actual sleep. REM must be
  estimated from raw sensors (HeartRateSensor + Accelerometer) ourselves.
- Sleep *stages* (REM/light/deep/wake) exist only in Fitbit's cloud, reachable via the web
  API token we already mint (see fitbit-google-data-token). Used as **training labels**, on
  the desktop, never from the watch.
- Clock face form factor: stays active with the screen off (an app would time out). Needs
  `run_background`; sensors need their permissions (`access_heart_rate`; accelerometer).
- Device-only install → **on-watch settings only** (tap-driven), no phone UI.
- No file-pull over the dev bridge. Retrieval trick: the face writes compact rows to its
  own filesystem overnight; on next launch while USB-connected it `console.log`s the buffer,
  and our patched debugger captures it to the desktop.
- Small app storage + battery → sample sparsely (≈ once/minute), store compactly.
- **Pipeline location:** the SDK CLI setup + Sense 2 (`rhea`) sideload patches + the
  crash-hardened debugger live on the fitbit-pomodoro **`clockface` branch** (commit 37824e0,
  `tools/` + `SIDELOADING.md`) and in this session's scratchpad — *not* on the current working
  branch. The "patched debugger" is specifically a null-safe `convertTimestamp` fix so the
  stock console.log stream survives a long overnight capture (stock streaming works; it just
  crashed on an early-message race). Phase 0 starts by making these reproducible for Oneiro.
- **Four open feasibility risks — any one can kill approach (B). Phase 0 is a go/no-go gate
  that proves all four before any detector work:**
  1. Can we read HR + accelerometer *at all* (awake) on this unofficial `rhea` target? Tomatina
     only ever used `run_background`; sensor permissions on this patched build are unproven.
  2. Does the minted web token return **stage-level** sleep (REM/light/deep/wake) for this
     account, not "classic" (asleep/restless/awake)? No REM labels → no training.
  3. Does an **instrumented** night (our always-on face + continuous sampling) still let Fitbit
     compute cloud stages for that same night? If our face suppresses native sleep detection,
     we get features with no labels.
  4. Do sensor sampling + haptics keep working with the **screen off**, all night?
- **No live phone/BLE data path (checked 2026-11-26).** Sense 2 does *not* broadcast standard
  BLE heart rate (that's Charge 6 / Pixel Watch 2–5 / Fitbit Air only), and the SDK has no raw
  BLE API — the only data-out hop is watch→companion→server, which needs a companion installed
  via the phone relay (the same 403 wall that forced device-only). Not needed anyway: the night
  cue detects + buzzes entirely on-watch; training uses the batch fs→console dump. So retrieval
  stays plug-in-and-dump.
- **Fallback if (B) can't be de-risked:** drop to approach **(A) timing/WBTB** — a configurable
  delayed cue. Still a working lucid tool (daytime reality-checks are unaffected), just without
  REM targeting. We decide at the Phase 0 gate, not after building.

## Approaches considered
- **(A) Timing / WBTB only** — buzz after a fixed delay (~4.5–6 h), no sensing. Reliable,
  trivial, but doesn't target REM and teaches nothing about sleep estimation. *Rejected as
  the core, kept as a fallback cue mode.*
- **(B) Sensor-estimated REM, trained on the wearer's own data** — log raw HR + accel,
  label with Fitbit's cloud stages, fit a detector, deploy. *Chosen.* Matches both the real
  goal (target REM) and the learning goal. More work and battery; accuracy is empirical.
- **(C) Hybrid** — use (A) timing as a safety net and (B) as the primary trigger. Folded
  into (B) as the fallback when the detector is low-confidence.

**Chosen: (B), with (A) as a built-in fallback.** Picked by the wearer, who wants to target
REM and learn how the estimation works.

## The build, in phases
**Phase 0 — go/no-go feasibility gate + training harness** (de-risks everything; throwaway-ish)
Proven in cheap order, each a kill-switch for approach (B):
- **0a — pipeline + awake sensors (minutes):** make the Sense 2 sideload reproducible for
  Oneiro; a bare face that reads HR + accel *awake* and prints them. Confirms sensor
  permissions are honored on the `rhea` target at all. *Fail → (B) is dead; go to (A).*
- **0b — labels exist (minutes, desktop):** with a fresh token, pull last night's sleep via
  the web API and confirm it returns **stage-level** data (REM/light/deep/wake), not classic.
  *Fail → no training labels; go to (A).*
- **0c + 0d — one instrumented night (cue-free):** the face samples HR + accel ~1×/min, screen
  off, appends compact rows (UTC epoch + device tz-offset, `hr`, motion magnitude, battery level
via the `power` API) to its fs — the battery column directly measures the overnight-drain risk.
  It fires only a few *early-night* (non-REM) test buzzes, timestamped and excluded from
  features, to confirm haptics work screen-off without confounding the REM data. Morning: plug
  in → it dumps rows over the console stream → desktop captures them. Then confirm (0c) Fitbit still computed cloud stages for that same night, and
  (0d) sampling + haptics actually ran with the screen off. *0c fail → instrument/clean nights
  must alternate; 0d fail → nighttime half needs rethinking.*
- **Training harness (desktop, Python):** align captured rows to the cloud stages by timestamp;
  chart raw signals against the REM/light/deep/wake bands so we *see* the signature. This is
  the "training setup."
- **Gate exit:** all of 0a–0d pass AND ≥1 clean night of aligned features+labels exists →
  proceed to Phase 1 (detector). Any hard fail → fall back to approach (A), keep daytime
  reality-checks, and skip the detector.

**Phase 1 — REM detector + nighttime cue**
- Desktop: fit a lightweight detector (features: motion stillness over a window, HR level &
  short-window HR variability relative to the night's running baseline; target: Fitbit's REM
  label). Start with interpretable thresholds; evaluate against the labels (precision/recall
  on REM). Keep it small enough to run as plain JS on-watch.
- Bake the fitted parameters into the face. At night, when the detector flags REM with
  enough confidence (with a WBTB timing guard so it can't fire in the first hours), deliver a
  **gentle, tunable** cue; cap cues/night. Fallback to pure timing if sensing is unreliable.

**Phase 2 — daytime reality-checks + auto mode + settings**
- **Automatic Day/Night by time of day** (primary): night mode activates at a configurable
  bedtime and ends at a configurable wake time (read from the clock API); day mode otherwise.
  A tap toggles a manual override for the current period. The night window also supplies the
  REM cue's timing guard (no cues until N hours into the window).
- Day mode: timed reality-check reminders (haptic + a brief on-screen RC prompt). Configurable
  interval and active window.
- Tap the face to reach on-watch settings (bedtime/wake window, cue delay/sensitivity,
  vibration pattern, RC interval, max cues).

**Phase 3 — tuning / optimization**
- More nights → refit → better detector. Compare cue timing against next-day lucidity notes.
  Optional later: the sensor-estimate "beta" refinements.

## Decisions made here (my calls unless flagged — correct any)
- **Form:** clock face, device-only, installed over the existing USB pipeline. New UUID so it
  coexists with Tomatina.
- **Sampling:** ~1/min in Phase 0; Phase 1 may vary rate by context. Store a compact numeric
  row per sample.
- **Retrieval:** fs-write overnight → `console.log` dump on reconnect (no file-pull exists).
- **Training location:** desktop (Python: fit + chart). Watch runs only the fitted result.
- **Cue default:** a short, soft vibration pattern, ≤ a few per night, WBTB-guarded; tunable.
- **Repo:** new project at `Coding/Learning/Repos/oneiro`, reusing the fitbit-pomodoro SDK CLI
  + sideload patches from the **`clockface` branch** (`tools/`, `SIDELOADING.md`) and scratchpad.
- **Timestamp alignment:** on-watch log uses UTC epoch + captured device tz-offset; the desktop
  harness reconciles to Fitbit's stage-timestamp convention (local time) — a silent few-minute
  skew would smear REM labels, so this is nailed down, not left loose.

## Feature set (inspired by Lucid Totem, the Apple Watch app)
Lucid Totem is the design inspiration (independent build; our own code/aesthetic). Ideas to adopt:
- **Heart-Rate Reality Check (quick win, no model needed):** fire a daytime reality-check when
  HR rises a set margin above the running resting baseline. Shippable in Phase 2 independent of
  the REM detector — a cheap, high-value feature that only needs HR + a threshold.
- **Reality-check frequency presets:** Low / Medium / High / Hyper cadence for daytime prompts.
- **Night "stop with a task":** the night cue is dismissed only by touch / movement / a tiny
  math prompt, so it can't be swiped away while half-asleep.
- **Research Mode == our Phase 0 logger:** a mode that records live HR, motion (magnitude/"norm"),
  and battery for analysis — exactly the data-collection face we're already building.
- **Automatic logs:** mode changes, reality checks, night cues, WBTB sessions, settings changes.
- **Privacy stance to mirror:** clearly separate *live* vs *estimated* signals; keep biometric
  data local (the repo gitignores it); any export is explicit opt-in.
We can't do their iPhone companion (device-only sideload), but our desktop USB pipeline is the
analogue for logs/research.

## Visual direction (wearer-chosen)
Antique engraving / etching aesthetic — think Fuseli's *The Nightmare* and old
line-engraved book plates: high-contrast, cross-hatched, **1-bit dithered monochrome**.
This is both a mood choice (oneiric, classical, uncanny) and a great technical fit for the
Sense 2: dithered 1-bit art is memory-cheap (TXI assets), crisp on 336×336, and legible in
the dimmed display.
- **Palette:** near-black ground, bone/parchment ink (or inverted), no gradients — just
  dither patterns and hatching.
- **Type:** a classical serif (engraved/old-style); Blackletter only for an accent if it
  stays legible at size. Custom fonts cost memory — budget them.
- **Imagery:** a dithered engraving motif as the face's ground; the daytime reality-check
  prompt framed like an engraving plate caption; optional dithered "dream figure" flourish
  on a cue. (Night cues mostly fire with the screen off, so the art serves day mode + prompts
  most.) Reference image saved with the project (`docs/reference/`).
- Open: exact motif(s), whether to commission/generate custom dithered art vs adapt
  reference, and the memory budget for assets+fonts. Deferred to the build; direction is set.

## Left to the builder
- Exact feature engineering and the detector's form (thresholds vs tiny logistic/decision
  rule) — chosen from what the Phase 0 data actually shows.
- On-watch settings UI layout (tap zones), within the squircle-safe layout lessons learned.
- Row format / storage budget specifics and how many nights before refitting.

## Decisions (resolved with the wearer)
- **Cue intensity:** gentlest possible, tunable up — seep into the dream, don't wake.
- **Daytime reality-check:** buzz + a brief on-screen RC prompt to act on (builds the habit).
- **Training cadence:** iterative — fit after the first clean night, then refit after each
  further night ("tune, tune, tune"). Usable detector early; it sharpens over nights.
- **If approach (B) can't be de-risked at the Phase 0 gate:** fall back to approach (A)
  timing/WBTB cue; keep daytime reality-checks.

## Keeping the cue from poisoning the data (wearer raised this — important)
The dream cue can corrupt the very signal we train on, two ways:
- **Haptic vibration can register on the accelerometer** as "motion" right when we're judging
  stillness. Mitigation: timestamp every buzz and **mask accel for ~±2 s** around it; exclude
  those windows from motion features.
- **A cue disturbs natural sleep**, skewing that night's stages (our labels). So **training
  nights are cue-free** — collect clean nights to fit the detector, deploy the live dream cue
  only once it's trusted. The Phase 0 haptic test (0d) uses a few *early-night* (non-REM) test
  buzzes, timestamped and excluded, so it can't confound REM data.
