/*
 * Oneiro — Phase 0 logger v3 (batch sensors, time-gated writes).
 * Sensors run continuously in hardware batch mode so they keep accumulating
 * through sleep; the batch "reading" events (accel always fires) drive a writer
 * that is TIME-GATED to one row per WRITE_MS, with motion = peak over the window
 * and HR = latest batch median. ~1 row/min, full coverage, bounded storage.
 * Row: epoch_ms, tz_off_min, medHR, peakMotion, battery, hr_n
 */
import clock from "clock";
import document from "document";
import { HeartRateSensor } from "heart-rate";
import { Accelerometer } from "accelerometer";
import { battery } from "power";
import { vibration } from "haptics";
import { me as appbit } from "appbit";
import * as fs from "fs";

const TEST = true;                 // test: write every 10s + console log
const LOG = "oneiro_p0.csv";
const NIGHT_START_HOUR = 23;
const WAKE_HOUR = 9;
const BATCH = 25;                  // readings per hardware batch
const WRITE_MS = TEST ? 10000 : 60000;

const timeLbl = document.getElementById("time");
const statusLbl = document.getElementById("status");
const tap = document.getElementById("tap");

let rows = [];
let samples = 0;
let lastHr = 0, lastHrN = 0, lastMotion = 0;
let accMotionPeak = 0;
let lastWriteMs = 0;

try {
  if (fs.existsSync(LOG)) {
    var prev = fs.readFileSync(LOG, "utf-8").split("\n").filter(function (l) { return l.length > 0; });
    var firstTs = prev.length ? parseInt(prev[0].split(",")[0], 10) : 0;
    rows = (firstTs && (Date.now() - firstTs) < 3 * 3600 * 1000) ? prev : [];
  }
} catch (e) { console.log("restore err: " + e.message); }

function dump(tag) {
  console.log("=== ONEIRO LOG DUMP (" + tag + ") rows=" + rows.length + " ===");
  for (var i = 0; i < rows.length; i++) console.log(rows[i]);
  console.log("=== ONEIRO LOG END ===");
}
function flush() {
  try { fs.writeFileSync(LOG, rows.join("\n"), "utf-8"); } catch (e) { console.log("flush err: " + e.message); }
}
function isNight(d) { var h = d.getHours(); return (h >= NIGHT_START_HOUR) || (h < WAKE_HOUR); }
function median(a) { if (!a.length) return 0; a.sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; }

// HR batch -> refresh latest median HR (empty on desk / poor contact is fine)
function onHrBatch() {
  var arr = ((hrm.readings || {}).heartRate || []).filter(function (h) { return h != null && h > 0; });
  if (arr.length) { lastHr = median(arr.slice()); lastHrN = arr.length; } else { lastHrN = 0; }
}

// Accel batch always fires -> accumulate peak motion, write a row once per WRITE_MS
function onAccelBatch() {
  var rd = accel.readings || {};
  var xs = rd.x || [], ys = rd.y || [], zs = rd.z || [];
  for (var i = 0; i < xs.length; i++) {
    var m = Math.abs(Math.sqrt(xs[i] * xs[i] + ys[i] * ys[i] + zs[i] * zs[i]) - 9.806);
    if (m > accMotionPeak) accMotionPeak = m;
  }
  var now = Date.now();
  if (now - lastWriteMs >= WRITE_MS) {
    lastWriteMs = now;
    var d = new Date();
    var row = [now, -(d.getTimezoneOffset()), lastHr, accMotionPeak.toFixed(2),
               battery.chargeLevel, lastHrN].join(",");
    rows.push(row); samples++;
    lastMotion = accMotionPeak; accMotionPeak = 0;
    flush();
    if (TEST) console.log("ROW " + row + " night=" + isNight(d));
  }
}

var hrm = null, accel = null;
try {
  if (HeartRateSensor && appbit.permissions.granted("access_heart_rate")) {
    hrm = new HeartRateSensor({ frequency: 1, batch: BATCH });
    hrm.addEventListener("reading", onHrBatch);
    hrm.start();
  } else { console.log("HR unavailable/denied"); }
  if (Accelerometer) {
    accel = new Accelerometer({ frequency: 1, batch: BATCH });
    accel.addEventListener("reading", onAccelBatch);
    accel.start();
  }
} catch (e) { console.log("sensor init err: " + e.message); }

clock.granularity = "minutes";
clock.ontick = function (evt) {
  var d = evt.date, hh = d.getHours(), mm = d.getMinutes();
  timeLbl.text = (hh < 10 ? "0" + hh : hh) + ":" + (mm < 10 ? "0" + mm : mm);
  statusLbl.text = (isNight(d) ? "N" : "D") + " hr" + lastHr + " b" + battery.chargeLevel + " #" + samples;
};

setTimeout(function () {
  rows.push([Date.now(), -(new Date().getTimezoneOffset()), "EVENT", "buzz"].join(","));
  vibration.start("nudge");
}, TEST ? 8000 : 60000);

if (tap) tap.onclick = function () { dump("tap"); };

console.log("Oneiro P0 v3 (batch=" + BATCH + " write=" + WRITE_MS + "ms) start. restored=" + rows.length);
if (rows.length > 0) dump("launch");
