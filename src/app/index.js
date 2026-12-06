/*
 * Oneiro — unified face (no AOD; access_aod is device-blocked on sideload).
 * Auto day/night by time. Day: reality-check trainer. Night: batch HR+motion
 * logger (Phase 0 data collection). All pieces proven stable via the diag ladder.
 */
import clock from "clock";
import document from "document";
import { HeartRateSensor } from "heart-rate";
import { Accelerometer } from "accelerometer";
import { battery, charger } from "power";
import { vibration } from "haptics";
import { me as appbit } from "appbit";
import * as fs from "fs";
import { display } from "display";
import { memory } from "system";
import { LAYOUT } from "./layout";

const TEST = false;
const RETRIEVE = false;     // normal operation (set true only to recover a saved log)
const SYNTH = false;        // test: seed ~800 rows via appendRow, then pull to validate the dump path (set false for real use)
// Cue-engine test flags, declared early so clock.ontick's first tick (fires during load) sees them.
var CUE_TEST = false;       // true: tap the face to fire a cue by hand (testing)
var FAST = false;           // true: compress schedule + bypass clock/charger guards (testing only)
const HOUR12 = true;        // 12-hour clock (false = 24h)                 // test: RC every 60s, writes every 10s
const NIGHT_START_HOUR = 23;
const WAKE_HOUR = 9;
const RC_INTERVAL_MIN = 45;  // ~lit. 10/day; tap the face for an RC on demand
const DAY_CUE_PATTERN = "buzz";  // screen-off daytime RC buzz (the clock tick can't fire screen-off). "alert"=alarm-strong, "bump"/"nudge-nudge"=softer
const RCS = ["Pinch your nose", "Count fingers", "Read text twice", "Check time 2x",
             "Finger thru palm?", "Mirror check", "Flip a switch", "Jump - float?",
             "How'd I get here?", "Look at hands", "Breathe, mouth shut", "Read a sign 2x",
             "Is this a dream?", "Recall last hour", "Look away & back", "Spin around",
             "Stretch a finger", "Push palm to palm", "Toggle a light", "Where am I?"];
const LOG_PREFIX = "on_";              // per-night file: on_YYYYMMDD.csv (keyed to sleep-window start date)
const LOG_KEEP = 7;                    // keep last N nights on-watch, oldest get unlinkSync'd
const BATCH = 25;
const WRITE_MS = TEST ? 10000 : 60000;
const DUMP_CHUNK_BYTES = 2048;         // bytes per readSync slice -> one console.log line
const DUMP_LINE_MS = 350;              // ms between dump lines (bridge drains ~3 lines/sec; queue-floods above ~50 lines burst)
const FORCE_DAY_MS = 30 * 60000;       // tap night face -> force day for 30 min then let the clock take over
const CSV_HEADER = "epoch_ms,tz_offset_min,hr,motion_peak,battery,motion_mean,js_mem_used";
function kb(b) { return Math.round(b / 1024); }
function logHeap(tag) { try { console.log(tag + " heap js used=" + kb(memory.js.used) + "kB tot=" + kb(memory.js.total) + "kB peak=" + kb(memory.js.peak) + "kB"); } catch (e) {} }
try { memory.monitor.onmemorypressurechange = function () { console.log("MEM-PRESSURE " + memory.monitor.pressure + " used=" + kb(memory.js.used) + "kB"); }; } catch (e) {}
function dateKey(d) {                  // YYYYMMDD of the sleep window this timestamp belongs to (before 8 AM = yesterday)
  var x = new Date(d.getTime()); if (x.getHours() < SLEEP_WIN_END) x.setTime(x.getTime() - 86400000);
  return "" + x.getFullYear() + pad(x.getMonth() + 1) + pad(x.getDate());
}
function logFileName(d) { return LOG_PREFIX + dateKey(d) + ".csv"; }

var imgH10=document.getElementById("imgH10"), imgH1=document.getElementById("imgH1"),
    imgColon=document.getElementById("imgColon"), imgM10=document.getElementById("imgM10"),
    imgM1=document.getElementById("imgM1"), imgAmpm=document.getElementById("imgAmpm");
function applyLayout(){
  try{
    var w=LAYOUT.wings;
    [["wingTL",w.tl],["wingTR",w.tr],["wingBL",w.bl],["wingBR",w.br]].forEach(function(p){
      var e=document.getElementById(p[0]); if(e){ e.x=p[1].x; e.y=p[1].y; }
    });
  }catch(e){ console.log("layout err: "+e.message); }
}
const statusLbl = document.getElementById("status");
const presetLbl = document.getElementById("preset");
const grpFace = document.getElementById("face");
const grpAod = document.getElementById("aod");
const aodTime = document.getElementById("aodTime");
const rc = document.getElementById("rc");
const rcText = document.getElementById("rcText");
const presetTap = document.getElementById("presetTap");
const rcDismiss = document.getElementById("rcDismiss");

let mode = null;
let forceNight = false;             // manual "bedtime" override (tap-and-hold)
let releaseAt = 0;                  // absolute ms to auto-release the override (next WAKE_HOUR:00)
const HOLD_MS = 1500;               // press this long to toggle night mode
const STATE = "oneiro_state.txt";   // persist override across a face restart
const EVENTS = "oneiro_events.txt"; // append-only cue log: answers "did it buzz last night?" with no reinstall
let lastNightCues = 0;              // count shown on the day face
function isCharging() { try { return !!charger.connected; } catch (e) { return false; } }
function logEvent(tag) {            // append one "<ms>,<tag>" line; trim so it can't grow forever
  try { var cur = ""; try { cur = fs.readFileSync(EVENTS, "utf-8"); } catch (e) {}
    var lines = (cur + Date.now() + "," + tag + "\n").split("\n").filter(function (l) { return l.length; });
    if (lines.length > 150) lines = lines.slice(lines.length - 150);
    fs.writeFileSync(EVENTS, lines.join("\n") + "\n", "utf-8");
  } catch (e) {}
}
function countRecentCues() {        // cue-starts in the last 16h (for the morning readout)
  try { var ev = fs.readFileSync(EVENTS, "utf-8").split("\n"), cut = Date.now() - 16 * 3600000, n = 0;
    for (var i = 0; i < ev.length; i++) { var p = ev[i].split(","); if (p[1] === "cue-start" && parseInt(p[0], 10) > cut) n++; }
    return n;
  } catch (e) { return 0; }
}
var DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDate(d) { return DOW[d.getDay()] + " " + MON[d.getMonth()] + " " + d.getDate(); }
function isNight(d) { var h = d.getHours(); return (h >= NIGHT_START_HOUR) || (h < WAKE_HOUR); }
function nextWake() { var w = new Date(); w.setHours(WAKE_HOUR, 0, 0, 0); if (w.getTime() <= Date.now()) w.setTime(w.getTime() + 86400000); return w.getTime(); }
function parseState() { try { return JSON.parse(fs.readFileSync(STATE, "utf-8")); } catch (e) { return {}; } }
function saveState() { try { fs.writeFileSync(STATE, JSON.stringify({ releaseAt: forceNight ? releaseAt : 0, nightStartMs: nightStartMs, cuedWindows: cuedWindows, forceDayUntil: forceDayUntil, appendErrs: appendErrs, lastAppendErr: lastAppendErr }), "utf-8"); } catch (e) {} }
function median(a) { if (!a.length) return 0; a.sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; }
function pad(n) { return n < 10 ? "0" + n : "" + n; }

/* DAY: reality-checks */
let rcLast = -1, rcShowing = false, rcCount = 0;
let pendingWakeRc = false;          // a screen-off day-cue fired; show the visual RC prompt on next wrist-raise
function intervalMs() { return RC_INTERVAL_MIN * 60000; }
let nextRcAt = Date.now() + intervalMs();
function showRC(reason) {
  if (rcShowing) return;
  rcShowing = true;
  var i = Math.floor(Math.random() * RCS.length);
  if (i === rcLast) i = (i + 1) % RCS.length;
  rcLast = i;
  rcText.text = RCS[i];
  rc.style.display = "inline";
  vibration.start("nudge");
  rcCount++;
  console.log("RC (" + reason + "): " + RCS[i]);
}
function dismissRC() { if (rcShowing) { rcShowing = false; rc.style.display = "none"; nextRcAt = Date.now() + intervalMs(); } }

/* NIGHT: append-mode logger -- flat memory, O(1) per row. No in-memory rows[].
   One file per night (on_YYYYMMDD.csv keyed to sleep-window start). Dump is
   on-demand only, streamed in paced 2KB slices. This replaces the crash-loop path
   where rows[] grew + writeFileSync rewrote the whole file every minute + launch
   tried to dump everything synchronously. Per advisor + dev.fitbit.com/fs ref. */
let samples = 0, accMotionPeak = 0, lastWriteMs = 0, accMotionSum = 0, accMotionN = 0;
let nacc = null, lastBatchMs = 0, restlessMs = 0;
// CSV is pure ASCII, so manual char-code -> Uint8Array. TextEncoder is NOT in Fitbit OS's JS
// runtime (ReferenceError on-device, 2026-12-05 crash). Avoid Web APIs entirely for this path.
function strToAB(s) {
  var buf = new ArrayBuffer(s.length), v = new Uint8Array(buf);
  for (var i = 0; i < s.length; i++) v[i] = s.charCodeAt(i) & 0xff;
  return buf;
}
var appendErrs = 0, lastAppendErr = "";
function appendRow(file, line) {
  try {
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, CSV_HEADER + "\n", "utf-8");
    }
    var s = line + "\n", buf = strToAB(s);
    var fd = fs.openSync(file, "a");
    fs.writeSync(fd, buf, 0, s.length);
    fs.closeSync(fd);
  } catch (e) { appendErrs++; lastAppendErr = e.message; if (appendErrs === 1) saveState(); }
}
function findLogFiles() {
  var names = [];
  for (var di = 0; di < LOG_KEEP + 7; di++) {
    var f = logFileName(new Date(Date.now() - di * 86400000));
    try { if (fs.existsSync(f) && names.indexOf(f) < 0) names.push(f); } catch (e) {}
  }
  names.sort();
  return names;
}
function pruneOldLogs(keep) {
  var names = findLogFiles();
  while (names.length > keep) { try { fs.unlinkSync(names.shift()); } catch (e) {} }
}
// ===== Paced streaming dump: reads a file in DUMP_CHUNK_BYTES slices, one console.log per
// slice spaced DUMP_LINE_MS apart. Never a CPU burst, never the whole file in memory, never
// a queue flood. Pauses when the screen sleeps (console only drains screen-on) and resumes
// on wake. Triggered on-demand (tap a dedicated zone), NEVER at launch. =====
var dumping = false, dumpState = null;
function startDump(reason) {
  if (dumping) { console.log("dump already running"); return; }
  var names = findLogFiles();
  var legacy = ["oneiro_p0.csv", "oneiro_prev.csv"];
  for (var li = 0; li < legacy.length; li++) { try { if (fs.existsSync(legacy[li])) names.push(legacy[li]); } catch (e) {} }
  if (!names.length) { console.log("=== ONEIRO NO LOGS === appendErrs=" + appendErrs + " lastErr=" + lastAppendErr); return; }
  dumping = true;
  dumpState = { files: names, fi: 0, fd: 0, pos: 0, size: 0, idx: 0, totalIdx: 0, reason: reason };
  logHeap("dump-start");
  console.log("=== ONEIRO DUMP START (" + reason + ") files=" + names.length + " ===");
  dumpNext();
}
function dumpNext() {
  if (!dumping) return;
  if (!display.on) {                     // screen off -> console doesn't drain; wait for wake
    statusLbl.text = "dump paused"; setTimeout(dumpNext, 1000); return;
  }
  try { display.poke(); } catch (e) {}   // keep the screen lit through the dump
  var S = dumpState;
  if (S.fd === 0) {                      // open next file
    if (S.fi >= S.files.length) { finishDump(); return; }
    try {
      var name = S.files[S.fi];
      S.size = fs.statSync(name).size;
      S.fd = fs.openSync(name, "r");
      S.pos = 0; S.idx = 0;
      console.log("=== FILE " + name + " bytes=" + S.size + " ===");
    } catch (e) { console.log("open err: " + e.message); S.fi++; S.fd = 0; setTimeout(dumpNext, DUMP_LINE_MS); return; }
  }
  if (S.pos >= S.size) {                 // close finished file, advance
    try { fs.closeSync(S.fd); } catch (e) {}
    console.log("=== FILE END " + S.files[S.fi] + " read=" + S.pos + " ===");
    S.fi++; S.fd = 0;
    setTimeout(dumpNext, DUMP_LINE_MS); return;
  }
  // read ONE slice: length computed from statSync size, not trusting readSync's return value
  var len = Math.min(DUMP_CHUNK_BYTES, S.size - S.pos);
  var buf = new ArrayBuffer(len);
  try { fs.readSync(S.fd, buf, 0, len, S.pos); } catch (e) { console.log("read err: " + e.message); S.pos = S.size; setTimeout(dumpNext, DUMP_LINE_MS); return; }
  // bytes -> ascii text (CSV is ASCII), swap newlines for | so each slice fits on one console line
  var b = new Uint8Array(buf), s = "";
  for (var i = 0; i < len; i++) { var c = b[i]; s += (c === 10) ? "|" : (c === 13) ? "" : String.fromCharCode(c); }
  console.log("#" + S.totalIdx + "#" + s);
  S.pos += len; S.idx++; S.totalIdx++;
  statusLbl.text = "dump " + S.totalIdx;
  setTimeout(dumpNext, DUMP_LINE_MS);
}
function finishDump() {
  console.log("=== ONEIRO DUMP END idx=" + (dumpState ? dumpState.totalIdx : 0) + " ===");
  logHeap("dump-end");
  dumping = false; dumpState = null;
  statusLbl.text = (mode === "day") ? fmtDate(new Date()) : "logging " + samples;
}
// One accelerometer at night serves everything: stillness tracking, the cue heartbeat,
// and the motion+battery log. (HR is walled off on Sense 2, so it's dropped entirely.)
function nightReading() {
  var rd = nacc.readings || {}, xs = rd.x || [], ys = rd.y || [], zs = rd.z || [], peak = 0, sum = 0, nn = xs.length;
  for (var i = 0; i < nn; i++) { var m = Math.abs(Math.sqrt(xs[i] * xs[i] + ys[i] * ys[i] + zs[i] * zs[i]) - 9.806); if (m > peak) peak = m; sum += m; }
  var mean = nn ? sum / nn : 0;                         // batch-mean |accel-g|: the atonia/arousal signal for training
  var now = Date.now();
  var dt = lastBatchMs ? (now - lastBatchMs) : 1000; lastBatchMs = now;
  if (peak > STILL_G) lastStirMs = now;                 // stillness / arousal signal

  // --- CONTINUOUS training trace: log motion every ~minute through the whole sleep window (or an
  //     active schedule), off charger -- decoupled from the cue engine, so every night yields a full
  //     IMU-derived trace (peak + mean) to align against Fitbit cloud sleep stages. HR col=0 (dead on Sense 2). ---
  if (!RETRIEVE && !dumping) {                          // never write during a dump (keeps the trace stable while reading)
    if (peak > accMotionPeak) accMotionPeak = peak;
    accMotionSum += mean; accMotionN++;
    var doLog = (FAST || nightStartMs || inSleepWindow(new Date(now))) && (FAST || !isCharging());
    if (doLog && now - lastWriteMs >= WRITE_MS) {
      lastWriteMs = now;
      var mo = accMotionN ? accMotionSum / accMotionN : 0;
      // append one line to today's per-night file; flat memory, no in-memory buffer, no rewrite
      var line = [now, -(new Date().getTimezoneOffset()), 0, accMotionPeak.toFixed(2), battery.chargeLevel, mo.toFixed(3), memory.js.used].join(",");
      appendRow(logFileName(new Date(now)), line);
      samples++; accMotionPeak = 0; accMotionSum = 0; accMotionN = 0;
    }
  }

  if (!nightStartMs) {                                  // not in a sleep schedule: daytime RC + onset watch
    // Daytime reality-check buzz. clock.ontick can't fire with the screen off, so when the screen
    // is dark we ride this always-on accel instead (same heartbeat that detects sleep at night).
    // Screen-ON reality checks stay with the tick (they get the visible prompt); this one only has
    // to be FELT, so it uses a stronger pattern. Shares the tick's nextRcAt schedule -> no double buzz.
    if (!cueActive && !CUE_TEST && !display.on && !isCharging() && !inSleepWindow(new Date(now)) && now >= nextRcAt) {
      nextRcAt = now + intervalMs();
      try { vibration.start(DAY_CUE_PATTERN); } catch (e) {}
      pendingWakeRc = true;                            // show the visual prompt when the wrist comes up
      logEvent("day-cue");
      console.log("DAY-CUE pattern=" + DAY_CUE_PATTERN + " screenOff ts=" + now);
    }
    if ((FAST || inSleepWindow(new Date(now))) && (FAST || !isCharging()) && (now - lastStirMs >= ONSET_STILL_MS)) {
      // onset is a marker event; per-night files already segment the data, no file surgery needed
      samples = 0; lastWriteMs = 0; restlessMs = 0; accMotionPeak = 0; accMotionSum = 0; accMotionN = 0;
      nightStartMs = now - ONSET_STILL_MS; cuedWindows = {}; saveState(); logEvent("onset");
      console.log("sleep onset detected, nightStart=" + nightStartMs);
    }
    return;
  }
  var elapsed = now - nightStartMs;
  if (elapsed > REM_WINDOWS[REM_WINDOWS.length - 1][1] + 10 * 60000) {   // last window closed -> reset for next night
    nightStartMs = 0; cuedWindows = {}; restlessMs = 0; saveState(); console.log("schedule complete, reset");
    return;
  }
  if (!FAST && isCharging()) return;                    // paused on the charger (no logging / no cue)
  if (elapsed < REM_WINDOWS[0][0]) {                    // re-arm: sustained motion before window 1 = not actually asleep
    if (peak > STILL_G) restlessMs += dt; else restlessMs = Math.max(0, restlessMs - dt);
    if (restlessMs > REARM_MS) { nightStartMs = 0; cuedWindows = {}; restlessMs = 0; saveState(); console.log("re-arm: active, re-detecting onset"); return; }
  }
  if (cueActive) cueHeartbeat(peak);                    // drive an active cue's escalation/abort
  else autoCueCheck(now);                               // or check whether to start one
}
// Always-on accelerometer: started once at launch, never stopped (it keeps running screen-off,
// which the clock tick and timers cannot). It's the only thing that can notice you fall asleep.
function startAccel() {
  if (nacc) return;
  try {
    nacc = new Accelerometer({ frequency: 1, batch: BATCH });
    nacc.addEventListener("reading", nightReading); nacc.start();
    console.log("accel on (always-on: onset detect + logger + cue)");
  } catch (e) { console.log("accel err: " + e.message); }
}

/* mode + taps */
function setMode(m) {   // display/day-RC mode only; the sleep schedule is driven by the always-on accel
  if (m === mode) return;
  mode = m;
  if (m === "night") dismissRC();
  else nextRcAt = Date.now() + intervalMs();
  console.log("mode -> " + m);
}
rcDismiss.onclick = dismissRC;
function effectiveNight(d) {             // force-day short-circuits the clock; manual night + clock still apply
  if (forceDayUntil && Date.now() < forceDayUntil) return false;
  return FAST || forceNight || isNight(d);
}
function applyMode() { setMode(effectiveNight(new Date()) ? "night" : "day"); }
function toggleNight() {
  forceNight = !forceNight;
  releaseAt = forceNight ? nextWake() : 0;
  if (forceNight) onEnterNight();                          // manual "I'm asleep now" anchor (auto-onset also works)
  saveState();
  vibration.start(forceNight ? "confirmation" : "nudge");  // long buzz in, short out
  console.log("manual night -> " + forceNight + " releaseAt=" + releaseAt);
  applyMode();                                             // switch mode now, don't wait for next minute
  renderTime(new Date());                                  // swap chrome + redraw now
}
// Calibration bench (CUE_TEST only): each tap fires the next pattern, weakest->strongest, and
// shows its name, so you can report the gentlest one you reliably feel. No arousal abort (you're
// awake and moving), no ladder — one clean pattern per tap.
var CAL = ["nudge", "nudge-nudge", "bump", "buzz", "alert"], calIdx = 0;
function calStep() {
  var p = CAL[calIdx % CAL.length];
  try { vibration.start(p); } catch (e) {}
  statusLbl.text = "feel? " + p;
  presetLbl.text = ((calIdx % CAL.length) + 1) + "/" + CAL.length;
  console.log("CAL " + p);
  calIdx++;
}
// Force-day: a plain TAP on the night face kicks it back to the day face for 30 min, then the
// clock takes over again. Side-steps the hold/face-switcher collision entirely. Display-only --
// cues + logging keep running underneath. Expires on its own so a sleep-tap can't leave the
// bright face up all night.
var forceDayUntil = 0;
function startForceDay() {
  forceDayUntil = Date.now() + FORCE_DAY_MS;
  forceNight = false; releaseAt = 0;
  saveState();
  vibration.start("nudge");
  console.log("force-day until " + forceDayUntil);
  applyMode(); renderTime(new Date());
}
// Hold (~1.5s) toggles night mode (manual bedtime anchor). Short tap in day mode = RC; in night
// mode = force-day. Tap handlers gated while a dump runs so screen-wake taps don't trigger RCs.
let holdTimer = 0, holdFired = false;
presetTap.onmousedown = function () {
  if (CUE_TEST || dumping) return;
  holdFired = false;
  holdTimer = setTimeout(function () { holdFired = true; toggleNight(); }, HOLD_MS);
};
presetTap.onmouseup = function () { if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; } };
presetTap.onclick = function () {
  if (dumping) return;                                      // taps during a dump are just keep-the-screen-lit
  if (CUE_TEST) { calStep(); return; }                      // test: tap steps through patterns to find the felt threshold
  if (holdFired) { holdFired = false; return; }            // this click ended a hold
  if (mode === "night") { startForceDay(); return; }        // night face: tap = back to day (30 min)
  if (rcShowing) { dismissRC(); return; }
  showRC("tap");
};
// Dedicated dump zone: top of the day face (16x40 pixels, see index.view). Deliberately out of
// the way so normal day-face taps don't trigger a 30-second data drain.
try {
  var dumpTap = document.getElementById("dumpTap");
  if (dumpTap) dumpTap.onclick = function () {
    if (dumping) return;
    if (mode === "night") { startForceDay(); return; }       // night tap in the dump-zone strip still kicks to day
    startDump("tap");
  };
} catch (e) {}

var WINGS=["wingTL","wingTR","wingBL","wingBR"];
function setChrome(night){
  for(var i=0;i<WINGS.length;i++){ var e=document.getElementById(WINGS[i]); if(e) e.style.display=night?"none":"inline"; }
  grpFace.style.display = night?"none":"inline";
  grpAod.style.display  = night?"inline":"none";
}
function renderTime(d){
  try {
    var H=d.getHours(); var ap=H<12?"am":"pm"; if(HOUR12) H=H%12||12;
    var night = effectiveNight(d);
    setChrome(night);
    if(night){ aodTime.text = (HOUR12?H:pad(H))+":"+pad(d.getMinutes())+(HOUR12?(" "+ap):""); return; }
    var ms=pad(d.getMinutes()); var hs=HOUR12?(""+H):pad(H);
    var seq=[];
    if(hs.length===2) seq.push([imgH10,40,"g"+hs.charAt(0)+".png"]); else imgH10.style.display="none";
    seq.push([imgH1,40,"g"+hs.charAt(hs.length-1)+".png"]);
    seq.push([imgColon,23,"gcolon.png"]);
    seq.push([imgM10,40,"g"+ms.charAt(0)+".png"]);
    seq.push([imgM1,40,"g"+ms.charAt(1)+".png"]);
    var GAP=12, AW=58, i, total=GAP+AW;
    for(i=0;i<seq.length;i++) total+=seq[i][1];
    var x=Math.round((336-total)/2);
    for(i=0;i<seq.length;i++){ var e=seq[i]; e[0].href=e[2]; e[0].x=x; e[0].y=LAYOUT.clockY; e[0].style.display="inline"; x+=e[1]; }
    x+=GAP;
    imgAmpm.href = ap==="am"?"gam.png":"gpm.png"; imgAmpm.x=x; imgAmpm.y=LAYOUT.clockY; imgAmpm.style.display = HOUR12?"inline":"none";
  } catch(e){ console.log("rt err: "+e.message); }
}

try {
  display.addEventListener("change", function () {
    if (!display.on || mode !== "day" || rcShowing) return;
    if (pendingWakeRc) { pendingWakeRc = false; showRC("after-buzz"); return; }  // explain the screen-off buzz you just felt
    if (Date.now() >= nextRcAt) showRC("wake");
  });
} catch (e) { console.log("display err: " + e.message); }

clock.granularity = "minutes";
clock.ontick = function (evt) {
  var d = evt.date;
  if (forceNight && Date.now() >= releaseAt) { forceNight = false; saveState(); }  // absolute wake deadline
  if (forceDayUntil && Date.now() >= forceDayUntil) { forceDayUntil = 0; saveState(); }  // force-day expires -> clock resumes
  renderTime(d);
  setMode(effectiveNight(d) ? "night" : "day");
  if (mode === "day") {
    statusLbl.text = rcShowing ? "- reality check -" : fmtDate(d);   // date, not the next-RC countdown
    presetLbl.text = "cues: " + lastNightCues;           // cues fired last night (fits the label buffer now)
    if (!rcShowing && Date.now() >= nextRcAt) showRC("timed");
  } else {
    statusLbl.text = "logging " + samples;
    presetLbl.text = "";
  }
};

lastNightCues = countRecentCues();
applyLayout();
pruneOldLogs(LOG_KEEP);                  // cap on-watch storage at last N nights
// NO launch dumps -- big launch-time console bursts are what crashed us. Tap the top of the
// face in day mode to start a paced streaming dump on demand. Events are small + bounded (<=150
// lines by logEvent's own trim) so one quick print at launch stays well under the queue limit.
try {
  var ev = fs.readFileSync(EVENTS, "utf-8").split("\n").filter(function (l) { return l.length; });
  console.log("=== ONEIRO EVENTS n=" + ev.length + " ===");
  for (var ei = 0; ei < ev.length; ei++) console.log("EV " + ev[ei]);
  console.log("=== EVENTS END ===");
} catch (e) { console.log("=== ONEIRO EVENTS n=0 ==="); }
// List per-night files via existsSync probing (listDirSync("/") fails on Fitbit OS)
try {
  var logs = findLogFiles().map(function (f) { try { return f + ":" + fs.statSync(f).size; } catch (e) { return f + ":?"; } });
  console.log("ONEIRO FILES " + (logs.length ? logs.join(" ") : "(none)"));
} catch (e) {}
// Launch probe: verify appendRow actually creates+writes a file, then clean up
try {
  var probe = "on_probe.csv";
  appendRow(probe, "0,0,0,0,0,0,0");
  var pOK = fs.existsSync(probe);
  var pSz = pOK ? fs.statSync(probe).size : -1;
  console.log("PROBE write=" + pOK + " size=" + pSz + " errs=" + appendErrs + " lastErr=" + lastAppendErr);
  if (pOK) fs.unlinkSync(probe);
} catch (e) { console.log("PROBE err: " + e.message); }
// Report any append errors from previous run (persisted in state)
try {
  var st2 = parseState();
  if (st2.appendErrs) console.log("PREV-RUN append-errors=" + st2.appendErrs + " lastErr=" + (st2.lastAppendErr || "?"));
} catch (e) {}
logHeap("launch");
console.log("Oneiro unified start. TEST=" + TEST + " SYNTH=" + SYNTH);

// ===== Night cue engine: escalating gentle haptic, auto-fired in REM windows =====
// Driven by nightReading() (the single night accelerometer) — the only callback that runs
// screen-off. It is the clock, the stillness sensor, and the arousal detector at once.
// (CUE_TEST and FAST are declared at the top of the file so the first tick sees them.)
var CUE_LADDER = ["nudge", "nudge-nudge", "buzz"];   // gentlest -> strongest; rung 0 == the daytime reality-check buzz (conditioning)
var STEP_MS    = FAST ? 3000 : 7000;       // ms between escalation rungs
var SETTLE_MS  = 2500;                      // ignore accel this long after a pulse (the buzz shakes the watch)
var AROUSAL_G  = 2.0;                       // m/s^2 off gravity that counts as a real stir (twitches <1)
var STILL_G    = 0.6;                       // motion below this = still / stable sleep
var STILL_MS   = FAST ? 8000 : 120000;     // require this much calm before firing a cue
var LATENCY_MS = 0;                         // windows are measured from the DETECTED sleep onset -> no offset
var ONSET_STILL_MS  = FAST ? 8000 : 25 * 60000;     // this much sustained calm inside the window = "asleep" -> anchor schedule
var REARM_MS        = FAST ? 4000 : 4 * 60000;      // this much net motion before window 1 = not actually asleep -> re-detect onset
var SLEEP_WIN_START = 20, SLEEP_WIN_END = 8;        // only arm the schedule in the 8pm..8am window
function inSleepWindow(d) { var h = d.getHours(); return h >= SLEEP_WIN_START || h < SLEEP_WIN_END; }
var MIN = 60000;
// Target windows [start,end] ms after sleep onset. Real values from rem_timing.csv (465 nights):
// the REM-rich late band ~4.5-7.8h (REM-present probability peaks 48% at 5.5h), WBTB-aligned.
var REM_WINDOWS = FAST
  ? [[20000, 35000], [45000, 60000], [70000, 85000]]
  : [[270 * MIN, 330 * MIN], [330 * MIN, 400 * MIN], [400 * MIN, 470 * MIN]];

var cueActive = false, cueStep = 0, cueStepAt = 0, cuePeak = 0, cueIgnoreUntil = 0;
var nightStartMs = 0, lastStirMs = Date.now(), cuedWindows = {};
function onEnterNight() { if (!nightStartMs) { nightStartMs = Date.now(); cuedWindows = {}; saveState(); logEvent("manual-night"); console.log("cue: night schedule started (manual hold)"); } }
function onExitNight() { if (!FAST) { nightStartMs = 0; cuedWindows = {}; saveState(); } }

function fireCue(level) {
  try { vibration.start(CUE_LADDER[level]); } catch (e) {}
  cueIgnoreUntil = Date.now() + SETTLE_MS;            // the pulse itself jostles the accelerometer
  console.log("CUE step=" + level + " pattern=" + CUE_LADDER[level] + " displayOn=" + display.on + " ts=" + Date.now());
}
function startCue(reason) {
  if (cueActive) return;
  cueActive = true; cueStep = 0; cueStepAt = Date.now(); cuePeak = 0;
  logEvent("cue-start"); lastNightCues = countRecentCues();
  console.log("CUE START (" + reason + ") ladder=" + CUE_LADDER.length + " rungs");
  fireCue(0);
}
function cueHeartbeat(motionPeak) {                   // called every night-accel batch while a cue runs
  if (!cueActive) return;
  console.log("  motion peak=" + motionPeak.toFixed(2) + " ts=" + Date.now());
  if (Date.now() >= cueIgnoreUntil && motionPeak > cuePeak) cuePeak = motionPeak;  // skip the post-pulse settle window
  if (Date.now() - cueStepAt < STEP_MS) return;
  if (cuePeak >= AROUSAL_G) { logEvent("cue-abort"); console.log("CUE ABORT: stirred (peak=" + cuePeak.toFixed(2) + ") at step=" + cueStep); cueActive = false; return; }
  cueStep++; cueStepAt = Date.now(); cuePeak = 0;
  if (cueStep < CUE_LADDER.length) fireCue(cueStep);
  else { logEvent("cue-done"); console.log("CUE DONE: full ladder, no arousal"); cueActive = false; }
}
// Auto-trigger: inside a target REM window AND still long enough -> fire once per window.
function autoCueCheck(now) {
  if (cueActive || !nightStartMs) return;               // gating is now the sleep window + onset in nightReading
  var elapsed = now - (nightStartMs + LATENCY_MS);
  if (elapsed < 0) return;
  for (var k = 0; k < REM_WINDOWS.length; k++) {
    if (elapsed >= REM_WINDOWS[k][0] && elapsed <= REM_WINDOWS[k][1]) {
      if (cuedWindows[k]) return;
      if (now - lastStirMs < STILL_MS) return;        // not calm long enough yet
      cuedWindows[k] = 1; saveState();
      console.log("AUTO-CUE window=" + k + " (" + Math.round(elapsed / 60000) + "min in, still " + Math.round((now - lastStirMs) / 1000) + "s)");
      startCue("rem-w" + k);
      return;
    }
  }
}

// Restore a schedule / bedtime override left by a session before a restart.
(function () {
  var st = parseState();
  if (st.releaseAt && Date.now() < st.releaseAt) { forceNight = true; releaseAt = st.releaseAt; }
  if (st.forceDayUntil && Date.now() < st.forceDayUntil) forceDayUntil = st.forceDayUntil;
  if (st.nightStartMs && Date.now() - st.nightStartMs < 14 * 3600000) { nightStartMs = st.nightStartMs; cuedWindows = st.cuedWindows || {}; console.log("restored night schedule"); }
})();
if (FAST) { nightStartMs = 0; cuedWindows = {}; }     // TEST: clear schedule so stillness-onset must detect it
if (SYNTH) {                                           // SYNTH test: seed ~800 rows through the real appendRow path, paced in setTimeout batches
  (function () {
    var seeded = 0, TOTAL = 800, BATCH_N = 20, name = "on_SYNTH.csv";
    try { if (fs.existsSync(name)) fs.unlinkSync(name); } catch (e) {}
    console.log("SYNTH seed start -> " + name + " target=" + TOTAL);
    function step() {
      var base = Date.now() - (TOTAL - seeded) * 60000;
      for (var i = 0; i < BATCH_N && seeded < TOTAL; i++) {
        var ts = base + i * 60000;
        appendRow(name, [ts, -(new Date().getTimezoneOffset()), 0, "0.50", 90, "0.100", memory.js.used].join(","));
        seeded++;
      }
      if (seeded >= TOTAL) {
        try { console.log("SYNTH seed done n=" + seeded + " bytes=" + fs.statSync(name).size); } catch (e) {}
        logHeap("synth-done");
      } else { setTimeout(step, 60); }
    }
    setTimeout(step, 500);                            // give launch time to settle before seeding
  })();
}
startAccel();                                          // always-on accelerometer: onset detection runs from launch
