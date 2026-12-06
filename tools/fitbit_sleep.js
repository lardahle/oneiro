// Fitbit via Google handoff: persisted+refreshed token, sleep stages, intraday HR,
// and historical trends over a date range. (Flow from raitoxlol/fitbit-cli PR #3.)
//
//   node tools/fitbit_sleep.js start
//   node tools/fitbit_sleep.js finish '<clienthandler#code=... URL>' [YYYY-MM-DD]
//   node tools/fitbit_sleep.js hist <START YYYY-MM-DD> <END YYYY-MM-DD>   (reuses saved token)
//
// Writes: docs/reference/night_stages.csv, night_hr.csv, sleep_trends.csv
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
const PENDING = path.join(DIR, ".pending_auth.json");
const TOKF = path.join(DIR, ".fitbit_token.json");       // secret: gitignored
const REF = path.join(DIR, "..", "docs", "reference");
const API = "https://web-api.fitbit.com";
const API2 = "https://api.fitbit.com";
const AUTHORIZE = "https://fitbit.google.com/auth/signin";
const REDIRECT = "https://accounts.fitbit.com/clienthandler";
const CLIENT_ID = "228TQF";

const b64url = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hdr = (t) => ({ Authorization: `Bearer ${t.access_token}`, "Accept-Language": "en_US", "fitbit-client-id": CLIENT_ID });
const saveTok = (t) => { t.obtained = Date.now(); fs.writeFileSync(TOKF, JSON.stringify(t), { mode: 0o600 }); };
const loadTok = () => JSON.parse(fs.readFileSync(TOKF, "utf8"));
const prevDate = (ds) => new Date(Date.parse(ds + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
const dateRange = (a, b) => { const o = []; for (let t = Date.parse(a + "T12:00:00Z"); t <= Date.parse(b + "T12:00:00Z"); t += 86400000) o.push(new Date(t).toISOString().slice(0, 10)); return o; };

async function refreshIfNeeded(t) {
  if (t.refresh_token && Date.now() - (t.obtained || 0) > 7 * 3600 * 1000) {
    const r = await fetch(`${API}/oauth2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: CLIENT_ID }) });
    if (r.ok) { const nt = await r.json(); saveTok(nt); console.log("token refreshed"); return nt; }
    console.log("refresh failed", r.status, "- re-run 'start'/'finish'");
  }
  return t;
}

async function pullSleep(t, d) {
  for (const base of [API, API2]) {
    const r = await fetch(`${base}/1.2/user/-/sleep/date/${d}.json`, { headers: hdr(t) });
    if (r.status === 200) return JSON.parse(await r.text());
  }
  return null;
}
async function pullHR(t, d) {   // intraday 1-min; try both hosts, return non-empty dataset
  for (const base of [API2, API]) {
    const r = await fetch(`${base}/1/user/-/activities/heart/date/${d}/1d/1min.json`, { headers: hdr(t) });
    if (r.status === 200) {
      const j = JSON.parse(await r.text());
      const ds = ((j["activities-heart-intraday"]) || {}).dataset || [];
      const rest = ((j["activities-heart"] || [])[0] || {}).value;  // resting HR if present
      if (ds.length) return { ds, rest, host: base };
      if (rest && rest.restingHeartRate) return { ds: [], rest, host: base };
    } else { console.log(`  hr/${d} ${base} -> ${r.status}`); }
  }
  return { ds: [], rest: null, host: null };
}
function stageMins(sleepJson) {   // minutes per stage for the main sleep
  const s = (sleepJson.sleep || []).find((x) => x.isMainSleep) || (sleepJson.sleep || [])[0];
  if (!s) return null;
  const su = (s.levels && s.levels.summary) || {};
  const g = (k) => (su[k] && su[k].minutes) || 0;
  return { date: s.dateOfSleep, type: s.type, asleep: s.minutesAsleep, eff: s.efficiency,
           rem: g("rem"), deep: g("deep"), light: g("light"), wake: g("wake") };
}

async function start() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  fs.writeFileSync(PENDING, JSON.stringify({ verifier }), { mode: 0o600 });
  console.log(`${AUTHORIZE}?${new URLSearchParams({ redirect_url: REDIRECT, code_challenge: challenge })}`);
}

async function finish(pasted, date) {
  const { verifier } = JSON.parse(fs.readFileSync(PENDING, "utf8"));
  let code = pasted.trim();
  if (code.includes("#")) code = new URLSearchParams(code.split("#")[1]).get("code");
  else if (code.includes("?")) code = new URL(code).searchParams.get("code");
  if (!code) throw new Error("no code in pasted value");
  const tr = await fetch(`${API}/oauth2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier }) });
  if (!tr.ok) { console.log("token exchange FAILED", tr.status, (await tr.text()).slice(0, 200)); return; }
  const tok = await tr.json();
  saveTok(tok);
  console.log("token ok + saved. scopes:", tok.scope, "| refresh_token:", tok.refresh_token ? "yes" : "NO");

  const d = date || new Date().toISOString().slice(0, 10);
  const sj = await pullSleep(tok, d);
  if (!sj || !(sj.sleep || []).length) { console.log("no sleep for", d, "- pass the prior date as 2nd arg"); return; }
  const labels = [];
  for (const s of sj.sleep) {
    console.log(`  log ${s.dateOfSleep} type=${s.type} mins=${s.minutesAsleep} isMain=${s.isMainSleep}`);
    for (const seg of ((s.levels && s.levels.data) || [])) { const st = Date.parse(seg.dateTime); labels.push([st, st + seg.seconds * 1000, seg.level].join(",")); }
  }
  fs.writeFileSync(path.join(REF, "night_stages.csv"), "start_ms,end_ms,stage\n" + labels.join("\n") + "\n");
  console.log(`wrote ${labels.length} stage segments -> docs/reference/night_stages.csv`);

  const hrRows = [];
  for (const hd of [prevDate(d), d]) { const h = await pullHR(tok, hd); for (const pt of h.ds) hrRows.push(Date.parse(hd + "T" + pt.time) + "," + pt.value); console.log(`  hr/${hd}: ${h.ds.length} intraday pts${h.rest && h.rest.restingHeartRate ? ", restingHR=" + h.rest.restingHeartRate : ""}`); }
  if (hrRows.length) { fs.writeFileSync(path.join(REF, "night_hr.csv"), "ts_ms,bpm\n" + hrRows.join("\n") + "\n"); console.log(`wrote ${hrRows.length} HR points -> docs/reference/night_hr.csv`); }
  else console.log("no intraday HR (Google-migrated accounts often withhold it from this client); resting HR may still show in trends");
}

const addDays = (ds, n) => new Date(Date.parse(ds + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const minDate = (a, b) => (a < b ? a : b);
async function getJson(tok, pathStr) { for (const base of [API, API2]) { const r = await fetch(base + pathStr, { headers: hdr(tok) }); if (r.status === 200) return JSON.parse(await r.text()); } return null; }

async function hist(startD, endD) {
  let tok = await refreshIfNeeded(loadTok());
  const today = new Date().toISOString().slice(0, 10);
  if (!startD) { const p = await getJson(tok, "/1/user/-/profile.json"); startD = (p && p.user && p.user.memberSince) || "2016-01-01"; console.log("account memberSince:", startD); }
  endD = endD || today;

  // resting HR over the whole span in <=365-day windows (daily values, 1 call each)
  const restByDate = {};
  for (let s = startD; s <= endD; s = addDays(s, 365)) {
    const e = minDate(addDays(s, 364), endD);
    const hj = await getJson(tok, `/1/user/-/activities/heart/date/${s}/${e}.json`);
    for (const row of ((hj && hj["activities-heart"]) || [])) { const rh = row.value && row.value.restingHeartRate; if (rh) restByDate[row.dateTime] = rh; }
  }

  // sleep stages over the whole span in <=100-day windows (1 call each)
  const nights = [];
  for (let s = startD; s <= endD; s = addDays(s, 100)) {
    const e = minDate(addDays(s, 99), endD);
    const sj = await getJson(tok, `/1.2/user/-/sleep/date/${s}/${e}.json`);
    for (const sl of ((sj && sj.sleep) || [])) {
      if (!sl.isMainSleep && (sj.sleep || []).some((x) => x.dateOfSleep === sl.dateOfSleep && x.isMainSleep)) continue;
      const su = (sl.levels && sl.levels.summary) || {};
      const g = (k) => (su[k] && su[k].minutes) || 0;
      nights.push({ date: sl.dateOfSleep, type: sl.type, asleep: sl.minutesAsleep, eff: sl.efficiency,
                    rem: g("rem"), deep: g("deep"), light: g("light"), wake: g("wake") });
    }
    console.log(`  ${s}..${e}: ${nights.length} nights so far`);
  }
  nights.sort((a, b) => a.date.localeCompare(b.date));

  const out = ["date,type,asleep_min,efficiency,rem_min,deep_min,light_min,wake_min,rem_pct,resting_hr"];
  let stageN = 0;
  for (const m of nights) {
    const remPct = (m.type === "stages" && m.asleep) ? (100 * m.rem / m.asleep).toFixed(1) : "";
    if (m.type === "stages") stageN++;
    out.push([m.date, m.type, m.asleep, m.eff, m.rem, m.deep, m.light, m.wake, remPct, restByDate[m.date] || ""].join(","));
  }
  const dest = path.join(REF, "sleep_trends.csv");
  if (nights.length === 0) {   // a failed/empty pull must NEVER clobber an existing history
    console.error(`\nREFUSED to write: 0 nights returned (token expired or range empty). Left ${fs.existsSync(dest) ? "existing" : "no"} sleep_trends.csv untouched.`);
    return;
  }
  if (fs.existsSync(dest)) {   // back up the prior history before replacing it
    try { fs.copyFileSync(dest, dest + "." + new Date().toISOString().slice(0, 10) + ".bak"); } catch (e) {}
  }
  fs.writeFileSync(dest, out.join("\n") + "\n");
  console.log(`\nwrote ${nights.length} nights (${stageN} with REM stages) ${nights[0] && nights[0].date} .. ${nights[nights.length - 1] && nights[nights.length - 1].date} -> docs/reference/sleep_trends.csv`);
}

// REM timing relative to sleep onset, across the whole history -> where to aim the cue.
async function remtiming(startD, endD) {
  let tok = await refreshIfNeeded(loadTok());
  if (!startD) { const p = await getJson(tok, "/1/user/-/profile.json"); startD = (p && p.user && p.user.memberSince) || "2016-01-01"; }
  endD = endD || new Date().toISOString().slice(0, 10);
  const BIN = 30;                                  // minutes per bucket
  const remMin = {}, nightsWithRem = {};
  let nights = 0;
  for (let s = startD; s <= endD; s = addDays(s, 100)) {
    const e = minDate(addDays(s, 99), endD);
    const sj = await getJson(tok, `/1.2/user/-/sleep/date/${s}/${e}.json`);
    for (const sl of ((sj && sj.sleep) || [])) {
      if (sl.type !== "stages" || !sl.isMainSleep) continue;
      const data = (sl.levels && sl.levels.data) || [];
      if (!data.length) continue;
      nights++;
      const onset = Date.parse(data[0].dateTime), seen = {};
      for (const seg of data) {
        if (seg.level !== "rem") continue;
        const bin = Math.floor(((Date.parse(seg.dateTime) + seg.seconds * 500) - onset) / 60000 / BIN);
        if (bin < 0) continue;
        remMin[bin] = (remMin[bin] || 0) + seg.seconds / 60;
        if (!seen[bin]) { nightsWithRem[bin] = (nightsWithRem[bin] || 0) + 1; seen[bin] = 1; }
      }
    }
  }
  console.log(`nights=${nights}, bin=${BIN}min, since sleep onset:`);
  const out = ["bin_start_min,hours,avg_rem_min_per_night,pct_nights_with_rem"];
  for (const b of Object.keys(remMin).map(Number).sort((x, y) => x - y)) {
    const avg = remMin[b] / nights, pct = 100 * nightsWithRem[b] / nights;
    console.log(`  ${String(b * BIN).padStart(4)}min (${(b * BIN / 60).toFixed(1)}h): avgREM=${avg.toFixed(1)}min  nights_w_REM=${pct.toFixed(0)}%`);
    out.push([b * BIN, (b * BIN / 60).toFixed(2), avg.toFixed(2), pct.toFixed(1)].join(","));
  }
  fs.writeFileSync(path.join(REF, "rem_timing.csv"), out.join("\n") + "\n");
  console.log(`wrote -> docs/reference/rem_timing.csv`);
}

const [cmd, a, b] = process.argv.slice(2);
const run = cmd === "start" ? start() : cmd === "hist" ? hist(a, b) : cmd === "remtiming" ? remtiming(a, b) : finish(a, b);
run.catch((e) => { console.error("error:", e.message); process.exit(1); });
