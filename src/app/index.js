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

const TEST = true;
const HOUR12 = true;        // 12-hour clock (false = 24h)                 // test: RC every 60s, writes every 10s
const NIGHT_START_HOUR = 23;
const WAKE_HOUR = 9;
const PRESETS = [["Low", 180], ["Med", 120], ["High", 60], ["Hyper", 30]];
const RCS = ["Pinch your nose", "Count fingers", "Read text twice", "Check time 2x",
             "Finger thru palm?", "Mirror check", "Flip a switch", "Jump - float?",
             "How'd I get here?", "Look at hands"];
const LOG = "oneiro_p0.csv";
const BATCH = 25;
const WRITE_MS = TEST ? 10000 : 60000;

const gSlots = [0,1,2,3,4].map(function(i){return document.getElementById("g"+i);});
const ampmLbl = document.getElementById("ampm");
const statusLbl = document.getElementById("status");
const presetLbl = document.getElementById("preset");
const rc = document.getElementById("rc");
const rcText = document.getElementById("rcText");
const presetTap = document.getElementById("presetTap");
const rcDismiss = document.getElementById("rcDismiss");

let mode = null;
function isNight(d) { var h = d.getHours(); return (h >= NIGHT_START_HOUR) || (h < WAKE_HOUR); }
function median(a) { if (!a.length) return 0; a.sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; }
function pad(n) { return n < 10 ? "0" + n : "" + n; }

/* DAY: reality-checks */
let presetIdx = 1, rcIdx = 0, rcShowing = false, rcCount = 0;
function intervalMs() { return PRESETS[presetIdx][1] * (TEST ? 1000 : 60000); }
let nextRcAt = Date.now() + intervalMs();
function showRC(reason) {
  if (rcShowing) return;
  rcShowing = true;
  rcIdx = (rcIdx + 1) % RCS.length;
  rcText.text = RCS[rcIdx];
  rc.style.display = "inline";
  vibration.start("nudge");
  rcCount++;
  nextRcAt = Date.now() + intervalMs();
  console.log("RC (" + reason + "): " + RCS[rcIdx]);
}
function dismissRC() { if (rcShowing) { rcShowing = false; rc.style.display = "none"; } }

/* NIGHT: batch logger */
let rows = [], samples = 0, lastHr = 0, lastHrN = 0, accMotionPeak = 0, lastWriteMs = 0;
let hrm = null, accel = null, sensorsOn = false;
try {
  if (fs.existsSync(LOG)) {
    var prev = fs.readFileSync(LOG, "utf-8").split("\n").filter(function (l) { return l.length > 0; });
    var firstTs = prev.length ? parseInt(prev[0].split(",")[0], 10) : 0;
    rows = (firstTs && (Date.now() - firstTs) < 3 * 3600 * 1000) ? prev : [];
  }
} catch (e) {}
function flush() { try { fs.writeFileSync(LOG, rows.join("\n"), "utf-8"); } catch (e) {} }
function dump(tag) {
  console.log("=== ONEIRO LOG DUMP (" + tag + ") rows=" + rows.length + " ===");
  for (var i = 0; i < rows.length; i++) console.log(rows[i]);
  console.log("=== ONEIRO LOG END ===");
}
function onHrBatch() {
  var a = ((hrm.readings || {}).heartRate || []).filter(function (h) { return h > 0; });
  if (a.length) { lastHr = median(a.slice()); lastHrN = a.length; } else lastHrN = 0;
}
function onAccelBatch() {
  var rd = accel.readings || {}, xs = rd.x || [], ys = rd.y || [], zs = rd.z || [];
  for (var i = 0; i < xs.length; i++) {
    var m = Math.abs(Math.sqrt(xs[i] * xs[i] + ys[i] * ys[i] + zs[i] * zs[i]) - 9.806);
    if (m > accMotionPeak) accMotionPeak = m;
  }
  var now = Date.now();
  if (now - lastWriteMs >= WRITE_MS) {
    lastWriteMs = now;
    rows.push([now, -(new Date().getTimezoneOffset()), lastHr, accMotionPeak.toFixed(2), battery.chargeLevel, lastHrN].join(","));
    samples++; accMotionPeak = 0; flush();
  }
}
function startNightSensors() {
  if (sensorsOn) return;
  try {
    if (HeartRateSensor && appbit.permissions.granted("access_heart_rate")) {
      hrm = new HeartRateSensor({ frequency: 1, batch: BATCH });
      hrm.addEventListener("reading", onHrBatch); hrm.start();
    }
    if (Accelerometer) {
      accel = new Accelerometer({ frequency: 1, batch: BATCH });
      accel.addEventListener("reading", onAccelBatch); accel.start();
    }
    sensorsOn = true; console.log("night sensors on");
  } catch (e) { console.log("sensor err: " + e.message); }
}
function stopNightSensors() {
  if (!sensorsOn) return;
  try { if (hrm) hrm.stop(); } catch (e) {}
  try { if (accel) accel.stop(); } catch (e) {}
  hrm = null; accel = null; sensorsOn = false; console.log("night sensors off");
}

/* mode + taps */
function setMode(m) {
  if (m === mode) return;
  mode = m;
  if (m === "night") { dismissRC(); startNightSensors(); }
  else { stopNightSensors(); nextRcAt = Date.now() + intervalMs(); }
  console.log("mode -> " + m);
}
rcDismiss.onclick = dismissRC;
presetTap.onclick = function () {
  if (mode === "night") { dump("tap"); return; }
  presetIdx = (presetIdx + 1) % PRESETS.length;
  presetLbl.text = PRESETS[presetIdx][0];
  nextRcAt = Date.now() + intervalMs();
  vibration.start("bump");
};

function gWidth(ch){ return ch === ":" ? 26 : 48; }
function renderTime(d){
  var h = d.getHours(); var ap = h < 12 ? "AM" : "PM"; if (HOUR12) h = h % 12 || 12;
  var str = (HOUR12 ? ("" + h) : pad(h)) + ":" + pad(d.getMinutes());
  var total = 0, i; for (i = 0; i < str.length; i++) total += gWidth(str.charAt(i));
  var x = Math.round((336 - total) / 2);
  for (i = 0; i < 5; i++) {
    var sl = gSlots[i];
    if (i < str.length) {
      var ch = str.charAt(i);
      sl.href = ch === ":" ? "gcolon.png" : "g" + ch + ".png";
      sl.x = x; sl.width = gWidth(ch); sl.style.display = "inline"; x += gWidth(ch);
    } else { sl.style.display = "none"; }
  }
  ampmLbl.text = HOUR12 ? ap : "";
}

clock.granularity = "minutes";
clock.ontick = function (evt) {
  var d = evt.date;
  renderTime(d);
  setMode(isNight(d) ? "night" : "day");
  if (mode === "day") {
    var mins = Math.max(0, Math.round((nextRcAt - Date.now()) / 60000));
    statusLbl.text = "next RC " + (mins >= 1 ? mins + "m" : "<1m");
    presetLbl.text = PRESETS[presetIdx][0];
    if (!rcShowing && Date.now() >= nextRcAt) showRC("timed");
  } else {
    statusLbl.text = "logging hr" + lastHr;
    presetLbl.text = "● " + samples;
  }
};

if (rows.length > 0) dump("launch");
console.log("Oneiro unified start. TEST=" + TEST + " restored=" + rows.length);
