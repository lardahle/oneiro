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
const rc = document.getElementById("rc");
const rcText = document.getElementById("rcText");
const presetTap = document.getElementById("presetTap");
const rcDismiss = document.getElementById("rcDismiss");

let mode = null;
function isNight(d) { var h = d.getHours(); return (h >= NIGHT_START_HOUR) || (h < WAKE_HOUR); }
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
  if (rcShowing) { dismissRC(); return; }
  showRC("tap");
};

function renderTime(d){
  try {
    var H=d.getHours(); var ap=H<12?"am":"pm"; if(HOUR12) H=H%12||12;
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
  renderTime(d);
  setMode(isNight(d) ? "night" : "day");
  if (mode === "day") {
    var mins = Math.max(0, Math.round((nextRcAt - Date.now()) / 60000));
    statusLbl.text = rcShowing ? "- reality check -" : ("next RC " + (mins >= 1 ? mins + "m" : "<1m"));
    presetLbl.text = "\u21BB " + rcCount;
    if (!rcShowing && Date.now() >= nextRcAt) showRC("timed");
  } else {
    statusLbl.text = "logging hr" + lastHr;
    presetLbl.text = "● " + samples;
  }
};

applyLayout();
if (rows.length > 0) dump("launch");
console.log("Oneiro unified start. TEST=" + TEST + " restored=" + rows.length);
