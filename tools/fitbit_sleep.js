// Phase 0b: mint a Fitbit token via the Google handoff, pull a night's sleep
// stages, and report whether they're stage-level (REM/deep/light) or "classic".
// Flow from raitoxlol/fitbit-cli PR #3; see memory fitbit-google-data-token.
//
//   node -I fitbit_sleep.js start
//   node -I fitbit_sleep.js finish '<clienthandler#code=... URL>' [YYYY-MM-DD]
//
// Writes labels to night_stages.csv (start_ms,end_ms,stage) on success.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
const PENDING = path.join(DIR, ".pending_auth.json");
const API = "https://web-api.fitbit.com";
const AUTHORIZE = "https://fitbit.google.com/auth/signin";
const REDIRECT = "https://accounts.fitbit.com/clienthandler";
const CLIENT_ID = "228TQF";

const b64url = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function start() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  fs.writeFileSync(PENDING, JSON.stringify({ verifier }), { mode: 0o600 });
  const q = new URLSearchParams({ redirect_url: REDIRECT, code_challenge: challenge });
  console.log(`${AUTHORIZE}?${q}`);
}

async function finish(pasted, date) {
  const { verifier } = JSON.parse(fs.readFileSync(PENDING, "utf8"));
  let code = pasted.trim();
  if (code.includes("#")) code = new URLSearchParams(code.split("#")[1]).get("code");
  else if (code.includes("?")) code = new URL(code).searchParams.get("code");
  if (!code) throw new Error("no code in pasted value");

  const tr = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier }),
  });
  if (!tr.ok) { console.log("token exchange FAILED", tr.status, (await tr.text()).slice(0, 200)); return; }
  const tok = await tr.json();
  console.log("token ok. scopes:", tok.scope);

  // last night defaults to today's date (Fitbit files sleep under the wake date)
  const d = date || new Date().toISOString().slice(0, 10);
  const get = async (base) => {
    const r = await fetch(`${base}/1.2/user/-/sleep/date/${d}.json`, {
      headers: { Authorization: `Bearer ${tok.access_token}`, "Accept-Language": "en_US", "fitbit-client-id": CLIENT_ID },
    });
    return [r.status, await r.text()];
  };
  let [st, body] = await get(API);
  if (st !== 200) { const r2 = await get("https://api.fitbit.com"); st = r2[0]; body = r2[1]; }
  console.log(`sleep/${d} -> ${st}`);
  if (st !== 200) { console.log(body.slice(0, 300)); return; }

  const j = JSON.parse(body);
  const sleeps = j.sleep || [];
  if (!sleeps.length) { console.log("no sleep logged for", d, "- try the prior date as the 2nd arg"); return; }
  const labels = [];
  for (const s of sleeps) {
    console.log(`  log ${s.dateOfSleep} type=${s.type} mins=${s.minutesAsleep} isMain=${s.isMainSleep}`);
    const data = (s.levels && s.levels.data) || [];
    for (const seg of data) {
      const start = Date.parse(seg.dateTime);
      labels.push([start, start + seg.seconds * 1000, seg.level].join(","));
    }
  }
  const hasStages = sleeps.some((s) => s.type === "stages");
  console.log(hasStages
    ? "*** STAGE-LEVEL data present (rem/deep/light/wake) -> training approach is ALIVE ***"
    : "*** only CLASSIC data (asleep/restless/awake) - NO REM labels -> fall back to timing cue ***");
  fs.writeFileSync(path.join(DIR, "..", "docs", "reference", "night_stages.csv"), "start_ms,end_ms,stage\n" + labels.join("\n") + "\n");
  console.log(`wrote ${labels.length} stage segments -> docs/reference/night_stages.csv`);
}

const [cmd, arg, date] = process.argv.slice(2);
(cmd === "start" ? start() : finish(arg, date)).catch((e) => { console.error("error:", e.message); process.exit(1); });
