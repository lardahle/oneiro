/*
 * Oneiro — unified face (no AOD; access_aod is device-blocked on sideload).
 * Auto day/night by time. Day: reality-check trainer. Night: batch HR+motion
 * logger (Phase 0 data collection). All pieces proven stable via the diag ladder.
 */
import clock from "clock";
import document from "document";
import { HeartRateSensor } from "heart-rate";
import { Accelerometer } from "accelerometer";
import { battery } from "power";
import { vibration } from "haptics";
import { me as appbit } from "appbit";
import * as fs from "fs";
import { display } from "display";
import { LAYOUT } from "./layout";

const TEST = false;
const RETRIEVE = false;     // normal operation (set true only to recover a saved log)
// Cue-engine test flags, declared early so clock.ontick's first tick (fires during load) sees them.
var CUE_TEST = false;       // true: tap the face to fire a cue by hand (testing)
var FAST = false;           // true: compress the schedule to ~90s + force night (testing only)
const HOUR12 = true;        // 12-hour clock (false = 24h)                 // test: RC every 60s, writes every 10s
const NIGHT_START_HOUR = 23;
const WAKE_HOUR = 9;
const RC_INTERVAL_MIN = 45;  // ~lit. 10/day; tap the face for an RC on demand
const RCS = ["Pinch your nose", "Count fingers", "Read text twice", "Check time 2x",
             "Finger thru palm?", "Mirror check", "Flip a switch", "Jump - float?",
             "How'd I get here?", "Look at hands", "Breathe, mouth shut", "Read a sign 2x",
             "Is this a dream?", "Recall last hour", "Look away & back", "Spin around",
             "Stretch a finger", "Push palm to palm", "Toggle a light", "Where am I?"];
const LOG = "oneiro_p0.csv";
const BATCH = 25;
const WRITE_MS = TEST ? 10000 : 60000;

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
function isNight(d) { var h = d.getHours(); return (h >= NIGHT_START_HOUR) || (h < WAKE_HOUR); }
function nextWake() { var w = new Date(); w.setHours(WAKE_HOUR, 0, 0, 0); if (w.getTime() <= Date.now()) w.setTime(w.getTime() + 86400000); return w.getTime(); }
function parseState() { try { return JSON.parse(fs.readFileSync(STATE, "utf-8")); } catch (e) { return {}; } }
function saveState() { try { fs.writeFileSync(STATE, JSON.stringify({ releaseAt: forceNight ? releaseAt : 0, nightStartMs: nightStartMs, cuedWindows: cuedWindows }), "utf-8"); } catch (e) {} }
function median(a) { if (!a.length) return 0; a.sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; }
function pad(n) { return n < 10 ? "0" + n : "" + n; }

/* DAY: reality-checks */
let rcLast = -1, rcShowing = false, rcCount = 0;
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

/* NIGHT: batch logger */
let rows = [], samples = 0, accMotionPeak = 0, lastWriteMs = 0;
let nacc = null;
try {
  if (fs.existsSync(LOG)) {
    var prev = fs.readFileSync(LOG, "utf-8").split("\n").filter(function (l) { return l.length > 0; });
    var firstTs = prev.length ? parseInt(prev[0].split(",")[0], 10) : 0;
    rows = (RETRIEVE || (firstTs && (Date.now() - firstTs) < 14 * 3600 * 1000)) ? prev : [];  // keep a full night's rows across a restart
  }
} catch (e) {}
// (bedtime override + night schedule are restored at the end of the file, after the cue engine declares its state)
function flush() { if (RETRIEVE) return; try { fs.writeFileSync(LOG, rows.join("\n"), "utf-8"); } catch (e) {} }
// Chunked dump: print a few rows, then yield to the event loop (setTimeout) so
// the responsiveness watchdog doesn't kill the face. 604 synchronous logs did.
function dump(tag) {
  // Pack many rows per line: the USB console throttles ~3 LINES/sec, so 604
  // single-row lines take minutes, but ~20 packed lines drain in seconds.
  var GROUP = 30;
  console.log("=== ONEIRO LOG DUMP (" + tag + ") rows=" + rows.length + " ===");
  for (var i = 0; i < rows.length; i += GROUP) {
    console.log("#" + i + "#" + rows.slice(i, i + GROUP).join("|"));
  }
  console.log("=== ONEIRO LOG END ===");
}
// One accelerometer at night serves everything: stillness tracking, the cue heartbeat,
// and the motion+battery log. (HR is walled off on Sense 2, so it's dropped entirely.)
function nightReading() {
  var rd = nacc.readings || {}, xs = rd.x || [], ys = rd.y || [], zs = rd.z || [], peak = 0;
  for (var i = 0; i < xs.length; i++) { var m = Math.abs(Math.sqrt(xs[i] * xs[i] + ys[i] * ys[i] + zs[i] * zs[i]) - 9.806); if (m > peak) peak = m; }
  var now = Date.now();
  if (peak > STILL_G) lastStirMs = now;                 // stillness/arousal signal for the cue engine
  if (peak > accMotionPeak) accMotionPeak = peak;
  if (now - lastWriteMs >= WRITE_MS) {                  // throttled log write (motion + battery; HR col = 0)
    lastWriteMs = now;
    rows.push([now, -(new Date().getTimezoneOffset()), 0, accMotionPeak.toFixed(2), battery.chargeLevel, 0].join(","));
    samples++; accMotionPeak = 0; flush();
  }
  if (cueActive) cueHeartbeat(peak);                    // drive an active cue's escalation/abort
  else autoCueCheck(now);                               // or check whether to start one
}
function startNightSensors() {
  if (RETRIEVE) { console.log("RETRIEVE mode: night logging disabled, file preserved"); return; }
  if (nacc) return;
  try {
    nacc = new Accelerometer({ frequency: 1, batch: BATCH });
    nacc.addEventListener("reading", nightReading); nacc.start();
    console.log("night accel on (single sensor: logger + cue heartbeat)");
  } catch (e) { console.log("night sensor err: " + e.message); }
}
function stopNightSensors() {
  if (!nacc) return;
  try { nacc.stop(); } catch (e) {}
  nacc = null; console.log("night accel off");
}

/* mode + taps */
function setMode(m) {
  if (m === mode) return;
  mode = m;
  if (m === "night") { dismissRC(); startNightSensors(); onEnterNight(); }
  else { stopNightSensors(); nextRcAt = Date.now() + intervalMs(); onExitNight(); }
  console.log("mode -> " + m);
}
rcDismiss.onclick = dismissRC;
function applyMode() { setMode((FAST || forceNight || isNight(new Date())) ? "night" : "day"); }
function toggleNight() {
  forceNight = !forceNight;
  releaseAt = forceNight ? nextWake() : 0;
  saveState();
  vibration.start(forceNight ? "confirmation" : "nudge");  // long buzz in, short out
  console.log("manual night -> " + forceNight + " releaseAt=" + releaseAt);
  applyMode();                                             // switch mode now, don't wait for next minute
  renderTime(new Date());                                  // swap chrome + redraw now
}
// Hold (~1.5s) toggles night mode: the timer fires while the finger is still
// down so the buzz tells you to let go. A short tap keeps its old action.
let holdTimer = 0, holdFired = false;
presetTap.onmousedown = function () {
  if (CUE_TEST) return;
  holdFired = false;
  holdTimer = setTimeout(function () { holdFired = true; toggleNight(); }, HOLD_MS);
};
presetTap.onmouseup = function () { if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; } };
presetTap.onclick = function () {
  if (CUE_TEST) { startCue("tap"); return; }                // test: tap fires an escalating cue
  if (holdFired) { holdFired = false; return; }            // this click ended a hold
  if (mode === "night") { dump("tap"); return; }
  if (rcShowing) { dismissRC(); return; }
  showRC("tap");
};

var WINGS=["wingTL","wingTR","wingBL","wingBR"];
function setChrome(night){
  for(var i=0;i<WINGS.length;i++){ var e=document.getElementById(WINGS[i]); if(e) e.style.display=night?"none":"inline"; }
  grpFace.style.display = night?"none":"inline";
  grpAod.style.display  = night?"inline":"none";
}
function renderTime(d){
  try {
    var H=d.getHours(); var ap=H<12?"am":"pm"; if(HOUR12) H=H%12||12;
    var night = FAST || forceNight || isNight(d);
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
    if (display.on && mode === "day" && !rcShowing && Date.now() >= nextRcAt) showRC("wake");
  });
} catch (e) { console.log("display err: " + e.message); }

clock.granularity = "minutes";
clock.ontick = function (evt) {
  var d = evt.date;
  if (forceNight && Date.now() >= releaseAt) { forceNight = false; saveState(); }  // absolute wake deadline
  renderTime(d);
  setMode((FAST || forceNight || isNight(d)) ? "night" : "day");
  if (mode === "day") {
    var mins = Math.max(0, Math.round((nextRcAt - Date.now()) / 60000));
    statusLbl.text = rcShowing ? "- reality check -" : ("next RC " + (mins >= 1 ? mins + "m" : "<1m"));
    presetLbl.text = "";                                 // (removed the vestigial reality-check counter)
    if (!rcShowing && Date.now() >= nextRcAt) showRC("timed");
  } else {
    statusLbl.text = "logging " + samples;
    presetLbl.text = "";
  }
};

applyLayout();
if (rows.length > 0) dump("launch");
console.log("Oneiro unified start. TEST=" + TEST + " restored=" + rows.length);

// ===== Night cue engine: escalating gentle haptic, auto-fired in REM windows =====
// Driven by nightReading() (the single night accelerometer) — the only callback that runs
// screen-off. It is the clock, the stillness sensor, and the arousal detector at once.
// (CUE_TEST and FAST are declared at the top of the file so the first tick sees them.)
var CUE_LADDER = ["nudge", "nudge-nudge", "buzz"];   // gentlest -> strongest; rung 0 == the daytime reality-check buzz (conditioning)
var STEP_MS    = FAST ? 3000 : 7000;       // ms between escalation rungs
var SETTLE_MS  = 2500;                      // ignore accel this long after a pulse (the buzz shakes the watch)
var AROUSAL_G  = 2.0;                       // m/s^2 off gravity that counts as a real stir (twitches <1)
var STILL_G    = 0.6;                       // motion below this = still / stable sleep
var STILL_MS   = FAST ? 8000 : 120000;     // require this much calm before firing
var LATENCY_MS = FAST ? 0 : 15 * 60000;    // lights-out -> sleep-onset offset (windows are measured from onset)
var MIN = 60000;
// Target windows [start,end] ms after sleep onset. Real values from rem_timing.csv (465 nights):
// the REM-rich late band ~4.5-7.8h (REM-present probability peaks 48% at 5.5h), WBTB-aligned.
var REM_WINDOWS = FAST
  ? [[20000, 35000], [45000, 60000], [70000, 85000]]
  : [[270 * MIN, 330 * MIN], [330 * MIN, 400 * MIN], [400 * MIN, 470 * MIN]];

var cueActive = false, cueStep = 0, cueStepAt = 0, cuePeak = 0, cueIgnoreUntil = 0;
var nightStartMs = 0, lastStirMs = Date.now(), cuedWindows = {};
function onEnterNight() { if (!nightStartMs) { nightStartMs = Date.now(); cuedWindows = {}; saveState(); console.log("cue: night schedule started"); } }
function onExitNight() { if (!FAST) { nightStartMs = 0; cuedWindows = {}; saveState(); } }

function fireCue(level) {
  try { vibration.start(CUE_LADDER[level]); } catch (e) {}
  cueIgnoreUntil = Date.now() + SETTLE_MS;            // the pulse itself jostles the accelerometer
  console.log("CUE step=" + level + " pattern=" + CUE_LADDER[level] + " displayOn=" + display.on + " ts=" + Date.now());
}
function startCue(reason) {
  if (cueActive) return;
  cueActive = true; cueStep = 0; cueStepAt = Date.now(); cuePeak = 0;
  console.log("CUE START (" + reason + ") ladder=" + CUE_LADDER.length + " rungs");
  fireCue(0);
}
function cueHeartbeat(motionPeak) {                   // called every night-accel batch while a cue runs
  if (!cueActive) return;
  console.log("  motion peak=" + motionPeak.toFixed(2) + " ts=" + Date.now());
  if (Date.now() >= cueIgnoreUntil && motionPeak > cuePeak) cuePeak = motionPeak;  // skip the post-pulse settle window
  if (Date.now() - cueStepAt < STEP_MS) return;
  if (cuePeak >= AROUSAL_G) { console.log("CUE ABORT: stirred (peak=" + cuePeak.toFixed(2) + ") at step=" + cueStep); cueActive = false; return; }
  cueStep++; cueStepAt = Date.now(); cuePeak = 0;
  if (cueStep < CUE_LADDER.length) fireCue(cueStep);
  else { console.log("CUE DONE: full ladder, no arousal"); cueActive = false; }
}
// Auto-trigger: inside a target REM window AND still long enough -> fire once per window.
function autoCueCheck(now) {
  if (cueActive || !nightStartMs) return;
  if (!FAST && mode !== "night") return;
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
  if (st.nightStartMs && Date.now() - st.nightStartMs < 14 * 3600000) { nightStartMs = st.nightStartMs; cuedWindows = st.cuedWindows || {}; console.log("restored night schedule"); }
})();
if (FAST) { nightStartMs = 0; cuedWindows = {}; onEnterNight(); }  // TEST: fresh schedule, start now
if (FAST || CUE_TEST) startNightSensors();             // TEST: run the accel so tap/auto cues have a heartbeat
