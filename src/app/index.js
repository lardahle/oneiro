/*
 * Oneiro — Phase 0 logging spike (throwaway).
 * Goal: prove HR+accel read screen-off, log them + battery to fs overnight,
 * fire a couple early test buzzes, and dump the log over console on tap/launch.
 * Night mode kicks in at NIGHT_START_HOUR. Cue-free (training night).
 */
import clock from "clock";
import document from "document";
import { HeartRateSensor } from "heart-rate";
import { Accelerometer } from "accelerometer";
import { battery } from "power";
import { vibration } from "haptics";
import { me as appbit } from "appbit";
import * as fs from "fs";

const LOG = "oneiro_p0.csv";
const NIGHT_START_HOUR = 23; // 11pm
const WAKE_HOUR = 9;

appbit.appTimeoutEnabled = false; // keep the face/logic alive

const timeLbl = document.getElementById("time");
const statusLbl = document.getElementById("status");
const tap = document.getElementById("tap");

// ---- rolling sensor state ----
let hr = 0;
let motion = 0;            // |accel magnitude - gravity|, rough motion proxy
let rows = [];             // in-memory buffer, flushed to fs each minute
let samples = 0;
let hrOk = false, accelOk = false;

// restore any prior buffer so a relaunch continues the night
try {
  if (fs.existsSync(LOG)) {
    const prev = fs.readFileSync(LOG, "utf-8");
    rows = prev.split("\n").filter(function (l) { return l.length > 0; });
  }
} catch (e) { console.log("restore err: " + e.message); }

// ---- sensors (continuous, background) ----
if (HeartRateSensor && appbit.permissions.granted("access_heart_rate")) {
  var hrm = new HeartRateSensor({ frequency: 1 });
  hrm.addEventListener("reading", function () {
    if (hrm.heartRate != null) { hr = hrm.heartRate; hrOk = true; }
  });
  hrm.start();
} else {
  console.log("HR sensor unavailable or permission not granted");
}
if (Accelerometer) {
  var accel = new Accelerometer({ frequency: 1 });
  accel.addEventListener("reading", function () {
    var m = Math.sqrt(accel.x * accel.x + accel.y * accel.y + accel.z * accel.z);
    motion = Math.abs(m - 9.806); // readings are m/s^2; subtract 1g
    accelOk = true;
  });
  accel.start();
}

function isNight(d) {
  var h = d.getHours();
  return (h >= NIGHT_START_HOUR) || (h < WAKE_HOUR);
}

function dump(tag) {
  console.log("=== ONEIRO LOG DUMP (" + tag + ") rows=" + rows.length + " ===");
  for (var i = 0; i < rows.length; i++) console.log(rows[i]);
  console.log("=== ONEIRO LOG END ===");
}

function flush() {
  try { fs.writeFileSync(LOG, rows.join("\n"), "utf-8"); }
  catch (e) { console.log("flush err: " + e.message); }
}

function logEvent(kind) {
  // kind: "buzz" etc. Marker row so we can exclude windows during analysis.
  rows.push([Date.now(), -(new Date().getTimezoneOffset()), "EVENT", kind].join(","));
}

// ---- minute sampler: fires on the clock tick (runs with screen off) ----
clock.granularity = "minutes";
clock.ontick = function (evt) {
  var d = evt.date;
  var hh = d.getHours(), mm = d.getMinutes();
  timeLbl.text = (hh < 10 ? "0" + hh : hh) + ":" + (mm < 10 ? "0" + mm : mm);

  var night = isNight(d);
  statusLbl.text = (night ? "N" : "D") + " hr" + hr + " b" + battery.chargeLevel +
                   " #" + samples;

  // One compact row per minute: epoch, tzOffsetMin, hr, motion, battery
  var row = [Date.now(), -(d.getTimezoneOffset()), hr, motion.toFixed(2),
             battery.chargeLevel].join(",");
  rows.push(row);
  samples++;
  flush(); // crash-safe: whole buffer rewritten each minute (~15KB/night)
};

// ---- early test buzzes (confirm haptics screen-off; timestamped & excluded) ----
setTimeout(function () { logEvent("buzz"); vibration.start("nudge"); }, 60000);   // +1 min
setTimeout(function () { logEvent("buzz"); vibration.start("nudge"); }, 180000);  // +3 min

// ---- tap to dump the night's log (morning retrieval trigger) ----
if (tap) tap.onclick = function () { dump("tap"); };

// ---- startup: 0a sensor check + dump any restored data ----
console.log("Oneiro P0 start. restored rows=" + rows.length);
if (rows.length > 0) dump("launch");
setTimeout(function () {
  console.log("0a CHECK after 6s: hrOk=" + hrOk + " hr=" + hr +
              " accelOk=" + accelOk + " motion=" + motion.toFixed(2) +
              " battery=" + battery.chargeLevel);
}, 6000);
