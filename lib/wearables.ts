// ─────────────────────────────────────────────────────────────────────────────
// Garmin + WHOOP connections (server only).
//
// How it fits together:
//  • Keys: each provider's client ID + secret live in the Supabase table
//    `integration_keys` (readable only with the service role), so they can be
//    set without Vercel. Env vars GARMIN_CLIENT_ID / WHOOP_CLIENT_ID (+ _SECRET)
//    work too and win if present.
//  • Connect: /api/integrations {action:"start"} → OAuth page on garmin.com /
//    whoop.com → /api/integrations/<provider>/callback stores the tokens in
//    `wearable_connections`.
//  • Data: WHOOP is pulled (sync on demand + when the app opens). Garmin pushes
//    new data to /api/integrations/garmin/webhook.
//  • Workouts land in activity_logs like Apple Health imports
//    (external_source = "garmin" | "whoop", external_id = provider's id), and
//    skip anything the user already logged or already imported from another
//    source at the same time.
// ─────────────────────────────────────────────────────────────────────────────

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import crypto from "crypto";
import { mapHealthWorkout } from "@/lib/workoutSource";

export type Provider = "garmin" | "whoop";
export const PROVIDERS: Provider[] = ["garmin", "whoop"];
export const PROVIDER_NAMES: Record<Provider, string> = { garmin: "Garmin", whoop: "WHOOP" };

export const SITE = "https://liveleeapp.com";
export const redirectUri = (p: Provider) => `${SITE}/api/integrations/${p}/callback`;

let _admin: SupabaseClient | null = null;
export function admin(): SupabaseClient {
  if (!_admin) _admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co",
    process.env.SUPABASE_SERVICE_ROLE_KEY || "placeholder-key-for-build",
    { auth: { persistSession: false } },
  );
  return _admin;
}

/** Verifies the Supabase access token the app sends (lib/mobileFetchShim.ts). */
export async function callerId(authHeader: string | null): Promise<string | null> {
  const h = authHeader || "";
  const token = h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : "";
  if (!token) return null;
  try {
    const { data } = await admin().auth.getUser(token);
    return data?.user?.id ?? null;
  } catch { return null; }
}

// ── Keys ─────────────────────────────────────────────────────────────────────
type Keys = { clientId: string; clientSecret: string };
const keyCache: Record<string, { at: number; keys: Keys | null }> = {};
export async function providerKeys(p: string): Promise<Keys | null> {
  const env = process.env as Record<string, string | undefined>;
  const eid = env[`${p.toUpperCase()}_CLIENT_ID`], esec = env[`${p.toUpperCase()}_CLIENT_SECRET`];
  if (eid && esec) return { clientId: eid, clientSecret: esec };
  const c = keyCache[p];
  if (c && Date.now() - c.at < 5 * 60 * 1000) return c.keys;
  let keys: Keys | null = null;
  try {
    const { data } = await admin().from("integration_keys").select("client_id, client_secret").eq("provider", p).maybeSingle();
    if (data?.client_id) keys = { clientId: data.client_id, clientSecret: data.client_secret || "" };
  } catch { /* table not created yet */ }
  keyCache[p] = { at: Date.now(), keys };
  return keys;
}

// ── OAuth ────────────────────────────────────────────────────────────────────
const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function startAuth(p: Provider, userId: string, native: boolean): Promise<string> {
  const keys = await providerKeys(p);
  if (!keys) throw new Error("not_configured");
  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(48));
  const { error } = await admin().from("oauth_states").insert({ state, user_id: userId, provider: p, code_verifier: verifier, native });
  if (error) throw new Error("state_failed");
  if (p === "garmin") {
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const q = new URLSearchParams({
      client_id: keys.clientId, response_type: "code", redirect_uri: redirectUri(p), state,
      code_challenge: challenge, code_challenge_method: "S256",
    });
    return `https://connect.garmin.com/oauth2Confirm?${q}`;
  }
  const q = new URLSearchParams({
    client_id: keys.clientId, response_type: "code", redirect_uri: redirectUri(p), state,
    scope: "offline read:workout read:sleep read:recovery read:cycles read:profile",
  });
  return `https://api.prod.whoop.com/oauth/oauth2/auth?${q}`;
}

const TOKEN_URL: Record<Provider, string> = {
  garmin: "https://connectapi.garmin.com/di-oauth2-service/oauth/token",
  whoop: "https://api.prod.whoop.com/oauth/oauth2/token",
};

async function tokenRequest(p: Provider, params: Record<string, string>) {
  const keys = await providerKeys(p);
  if (!keys) throw new Error("not_configured");
  const r = await fetch(TOKEN_URL[p], {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: keys.clientId, client_secret: keys.clientSecret, ...params }).toString(),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`token_${r.status}`);
  return j as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
}

/** Finishes the OAuth round trip. Returns where to send the browser next. */
export async function finishAuth(p: Provider, code: string, state: string): Promise<{ userId: string; native: boolean }> {
  const db = admin();
  const { data: st } = await db.from("oauth_states").select("*").eq("state", state).eq("provider", p).maybeSingle();
  if (!st) throw new Error("bad_state");
  await db.from("oauth_states").delete().eq("state", state);
  if (Date.now() - new Date(st.created_at).getTime() > 30 * 60 * 1000) throw new Error("expired");
  const tok = await tokenRequest(p, p === "garmin"
    ? { grant_type: "authorization_code", code, code_verifier: st.code_verifier, redirect_uri: redirectUri(p) }
    : { grant_type: "authorization_code", code, redirect_uri: redirectUri(p) });
  let providerUserId: string | null = null;
  try {
    if (p === "garmin") {
      const r = await fetch("https://apis.garmin.com/wellness-api/rest/user/id", { headers: { Authorization: `Bearer ${tok.access_token}` } });
      providerUserId = (await r.json())?.userId ?? null;
    } else {
      const r = await fetch("https://api.prod.whoop.com/developer/v2/user/profile/basic", { headers: { Authorization: `Bearer ${tok.access_token}` } });
      const j = await r.json(); providerUserId = j?.user_id != null ? String(j.user_id) : null;
    }
  } catch { /* not fatal */ }
  const { error } = await db.from("wearable_connections").upsert({
    user_id: st.user_id, provider: p, provider_user_id: providerUserId,
    access_token: tok.access_token, refresh_token: tok.refresh_token || null,
    expires_at: new Date(Date.now() + (tok.expires_in || 3600) * 1000).toISOString(),
    scope: tok.scope || null,
  }, { onConflict: "user_id,provider" });
  if (error) throw new Error("save_failed");
  return { userId: st.user_id, native: !!st.native };
}

/** A working access token for this connection, refreshing it if it's about to expire. */
export async function accessToken(conn: any): Promise<string> {
  const exp = conn.expires_at ? new Date(conn.expires_at).getTime() : 0;
  if (exp - Date.now() > 5 * 60 * 1000 || !conn.refresh_token) return conn.access_token;
  const p = conn.provider as Provider;
  const tok = await tokenRequest(p, p === "whoop"
    ? { grant_type: "refresh_token", refresh_token: conn.refresh_token, scope: "offline" }
    : { grant_type: "refresh_token", refresh_token: conn.refresh_token });
  await admin().from("wearable_connections").update({
    access_token: tok.access_token, refresh_token: tok.refresh_token || conn.refresh_token,
    expires_at: new Date(Date.now() + (tok.expires_in || 3600) * 1000).toISOString(),
  }).eq("user_id", conn.user_id).eq("provider", p);
  return tok.access_token;
}

// Garmin / WHOOP names that Apple's list doesn't cover.
const EXTRA_TYPES: Record<string, string> = {
  spin: "cycling", "functional fitness": "crossTraining", crossfit: "crossTraining",
  "weightlifting": "traditionalStrengthTraining", "powerlifting": "traditionalStrengthTraining",
  "strength trainer": "traditionalStrengthTraining", "f45 training": "highIntensityIntervalTraining",
  "orangetheory": "highIntensityIntervalTraining", "stairmaster": "stairClimbing",
  "elliptical": "elliptical", "jumping rope": "jumpRope", "hiking/rucking": "hiking",
};

// ── Saving data ──────────────────────────────────────────────────────────────
export type WorkoutIn = {
  id: string; startISO: string; durationMin: number | null; type: string;
  calories?: number | null; distanceM?: number | null; avgHr?: number | null; strain?: number | null; device?: string | null;
};

/** Saves workouts for one user, skipping ones already logged by hand or imported from another app. */
export async function saveWorkouts(userId: string, p: Provider, items: WorkoutIn[]): Promise<number> {
  if (!items.length) return 0;
  const db = admin();
  const times = items.map(w => new Date(w.startISO).getTime()).filter(t => !isNaN(t));
  const from = new Date(Math.min(...times) - 3 * 3600 * 1000).toISOString();
  const to = new Date(Math.max(...times) + 3 * 3600 * 1000).toISOString();
  const { data: existing } = await db.from("activity_logs")
    .select("logged_at, external_source, workout_duration_min")
    .eq("user_id", userId).eq("log_type", "workout").gte("logged_at", from).lte("logged_at", to);
  const PAD = 45 * 60 * 1000, NEAR = 15 * 60 * 1000;
  const rows = items.filter(w => {
    const s = new Date(w.startISO).getTime(); if (isNaN(s)) return false;
    const e = s + (w.durationMin || 60) * 60000;
    return !(existing || []).some((x: any) => {
      if (x.external_source === p) return false; // same source → handled by the unique index
      const t = new Date(x.logged_at).getTime();
      return x.external_source ? Math.abs(t - s) <= NEAR : (t >= s - PAD && t <= e + PAD);
    });
  }).map(w => {
    const t = String(w.type || "").trim().toLowerCase();
    const m = mapHealthWorkout(EXTRA_TYPES[t] || t);
    const miles = w.distanceM && w.distanceM > 0 ? (w.distanceM / 1609.34).toFixed(2) : "";
    const extras = [w.avgHr ? `avg HR ${Math.round(w.avgHr)} bpm` : "", w.strain != null ? `strain ${Number(w.strain).toFixed(1)}` : ""].filter(Boolean);
    // Outdoor = a run / walk / hike / ride with GPS distance that isn't a
    // treadmill or indoor session. Counts as an outdoor workout.
    const indoor = /treadmill|indoor|virtual|spin|stationary|trainer/.test(t);
    const outdoor = !indoor && !!miles && ["running", "walking", "biking"].includes(m.workout_category);
    const runType = m.workout_category === "running" ? (indoor ? "treadmill" : outdoor ? (/trail/.test(t) ? "trail" : "outdoor") : undefined) : undefined;
    return {
      user_id: userId, log_type: "workout", is_public: true,
      logged_at: new Date(w.startISO).toISOString(),
      workout_type: m.workout_type, workout_category: m.workout_category,
      workout_duration_min: w.durationMin != null ? Math.round(w.durationMin) : null,
      workout_calories: w.calories != null ? Math.round(w.calories) : null,
      cardio: miles ? [{ type: m.workout_type, duration: w.durationMin ? `${Math.round(w.durationMin)}` : "", distance: miles, miles, ...(runType ? { run_type: runType } : {}) }] : [],
      ...(outdoor ? { is_outdoor: true } : {}),
      notes: [`Synced from ${w.device || PROVIDER_NAMES[p]}`, ...extras].join(" • "),
      external_source: p, external_id: `${p}_${w.id}`,
    };
  });
  if (!rows.length) return 0;
  const save = (r: any[]) => db.from("activity_logs")
    .upsert(r, { onConflict: "user_id,external_source,external_id", ignoreDuplicates: true })
    .select("id");
  let { data, error } = await save(rows);
  if (error && /is_outdoor/i.test(error.message || "")) ({ data, error } = await save(rows.map(({ is_outdoor, ...r }: any) => r)));
  if (error) { console.error(`[${p}] save workouts`, error.message); return 0; }
  return data?.length || 0;
}

/** Daily totals (steps, sleep) — replaced each time so the latest number wins. */
export async function saveDaily(userId: string, p: Provider, rows: { kind: "steps" | "sleep"; day: string; value: number }[]) {
  const db = admin();
  const out = rows.filter(r => r.value > 0).map(r => r.kind === "steps" ? {
    user_id: userId, log_type: "wellness", logged_at: `${r.day}T12:00:00.000Z`,
    wellness_type: "steps", wellness_duration_min: null, notes: `${Math.round(r.value).toLocaleString()} steps`,
    steps: Math.round(r.value), external_id: `${p}_steps_${r.day}`, external_source: p,
  } : {
    user_id: userId, log_type: "wellness", logged_at: `${r.day}T08:00:00.000Z`,
    wellness_type: "Sleep", wellness_duration_min: Math.round(r.value),
    notes: `${Math.floor(r.value / 60)}h ${Math.round(r.value % 60)}m sleep • Synced from ${PROVIDER_NAMES[p]}`,
    external_id: `${p}_sleep_${r.day}`, external_source: p,
  });
  if (!out.length) return;
  await db.from("activity_logs").delete().eq("user_id", userId).eq("external_source", p).in("external_id", out.map(r => r.external_id));
  const { error } = await db.from("activity_logs").insert(out);
  if (error) console.error(`[${p}] save daily`, error.message);
}

/** Tracked sleep → sleep_logs (one row per night per device). Not a wellness log. */
export async function saveSleep(userId: string, p: Provider, rows: Array<Record<string, any> & { night: string; total_min: number }>) {
  const out = rows.filter(r => r.night && r.total_min > 0).map(r => ({ ...r, user_id: userId, source: p, total_min: Math.round(r.total_min) }));
  if (!out.length) return;
  const { error } = await admin().from("sleep_logs").upsert(out, { onConflict: "user_id,source,night" });
  if (error) console.error(`[${p}] save sleep`, error.message);
}

// ── WHOOP pull ───────────────────────────────────────────────────────────────
async function whoopPages(token: string, path: string, startISO: string): Promise<any[]> {
  const all: any[] = [];
  let next: string | null = null;
  for (let i = 0; i < 8; i++) {
    const q = new URLSearchParams({ start: startISO, limit: "25" });
    if (next) q.set("nextToken", next);
    const r = await fetch(`https://api.prod.whoop.com/developer/v2/${path}?${q}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) break;
    const j: any = await r.json();
    all.push(...(j.records || []));
    next = j.next_token || null;
    if (!next) break;
  }
  return all;
}

export async function syncWhoop(conn: any): Promise<number> {
  const token = await accessToken(conn);
  const since = conn.last_synced
    ? new Date(new Date(conn.last_synced).getTime() - 48 * 3600 * 1000)
    : new Date(Date.now() - 30 * 86400 * 1000);
  const startISO = since.toISOString();
  const workouts = await whoopPages(token, "activity/workout", startISO);
  const n = await saveWorkouts(conn.user_id, "whoop", workouts
    .filter(w => w.score_state !== "UNSCORABLE")
    .map(w => ({
      id: String(w.id), startISO: w.start,
      durationMin: w.start && w.end ? (new Date(w.end).getTime() - new Date(w.start).getTime()) / 60000 : null,
      type: w.sport_name || "Workout",
      calories: w.score?.kilojoule != null ? w.score.kilojoule / 4.184 : null,
      distanceM: w.score?.distance_meter ?? null,
      avgHr: w.score?.average_heart_rate ?? null,
      strain: w.score?.strain ?? null,
    })));
  const sleeps = await whoopPages(token, "activity/sleep", startISO);
  const recov = await whoopPages(token, "recovery", startISO);
  const recBySleep: Record<string, any> = {};
  for (const r of recov) if (r.sleep_id) recBySleep[String(r.sleep_id)] = r.score || {};
  const nights: Record<string, any> = {};
  for (const s of sleeps) {
    if (s.nap || !s.end) continue;
    const st = s.score?.stage_summary;
    const min = (x: any) => (x != null ? x / 60000 : null);
    const total = st ? ((st.total_in_bed_time_milli || 0) - (st.total_awake_time_milli || 0)) / 60000
      : (new Date(s.end).getTime() - new Date(s.start).getTime()) / 60000;
    // Night = local date you woke up (WHOOP gives the offset, e.g. "-08:00")
    const m = /^([+-])(\d{2}):(\d{2})$/.exec(String(s.timezone_offset || ""));
    const offMin = m ? (m[1] === "-" ? -1 : 1) * (parseInt(m[2]) * 60 + parseInt(m[3])) : 0;
    const night = new Date(new Date(s.end).getTime() + offMin * 60000).toISOString().slice(0, 10);
    const rec = recBySleep[String(s.id)] || {};
    const row = {
      night, start_at: s.start, end_at: s.end, total_min: total,
      awake_min: min(st?.total_awake_time_milli), rem_min: min(st?.total_rem_sleep_time_milli),
      light_min: min(st?.total_light_sleep_time_milli), deep_min: min(st?.total_slow_wave_sleep_time_milli),
      score: s.score?.sleep_performance_percentage ?? null, awakenings: st?.disturbance_count ?? null,
      resting_hr: rec.resting_heart_rate ?? null, hrv: rec.hrv_rmssd_milli ?? null, stages: null,
    };
    if (!nights[night] || row.total_min > nights[night].total_min) nights[night] = row;
  }
  await saveSleep(conn.user_id, "whoop", Object.values(nights));
  await admin().from("wearable_connections").update({ last_synced: new Date().toISOString() }).eq("user_id", conn.user_id).eq("provider", "whoop");
  return n;
}

// ── Garmin push data ─────────────────────────────────────────────────────────
export function garminWorkout(a: any): WorkoutIn {
  return {
    id: String(a.summaryId || a.activityId),
    startISO: new Date((a.startTimeInSeconds || 0) * 1000).toISOString(),
    durationMin: a.durationInSeconds != null ? a.durationInSeconds / 60 : null,
    type: String(a.activityType || "Workout").toLowerCase(),
    calories: a.activeKilocalories ?? null,
    distanceM: a.distanceInMeters ?? null,
    avgHr: a.averageHeartRateInBeatsPerMinute ?? null,
    device: a.deviceName ? `Garmin ${String(a.deviceName).replace(/^garmin\s*/i, "")}` : "Garmin",
  };
}

/** Garmin only sends new data going forward; ask it to resend the last 30 days once after connecting. */
export async function garminBackfill(conn: any) {
  try {
    const token = await accessToken(conn);
    const end = Math.floor(Date.now() / 1000), start = end - 30 * 86400;
    for (const kind of ["activities", "dailies", "sleeps"]) {
      await fetch(`https://apis.garmin.com/wellness-api/rest/backfill/${kind}?summaryStartTimeInSeconds=${start}&summaryEndTimeInSeconds=${end}`,
        { headers: { Authorization: `Bearer ${token}` } });
    }
  } catch (e) { console.error("[garmin] backfill", e); }
}

export async function disconnect(userId: string, p: Provider) {
  const db = admin();
  const { data: conn } = await db.from("wearable_connections").select("*").eq("user_id", userId).eq("provider", p).maybeSingle();
  if (conn) {
    try {
      const token = await accessToken(conn);
      const url = p === "garmin" ? "https://apis.garmin.com/wellness-api/rest/user/registration" : "https://api.prod.whoop.com/developer/v2/user/access";
      await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    } catch { /* the connection is removed on our side regardless */ }
  }
  await db.from("wearable_connections").delete().eq("user_id", userId).eq("provider", p);
}

// ── OAuth return page (shared by both providers' callback routes) ────────────
// After connecting, the website goes back to Settings; the phone app is
// reopened through the livelee:// link (the sign-in happened in Safari).
function finishedPage(p: Provider, native: boolean, status: "connected" | "cancelled" | "error", page: "settings" | "onboarding" = "settings") {
  const name = PROVIDER_NAMES[p];
  const target = native ? `livelee://${page}?${p}=${status}` : `${SITE}/${page}?${p}=${status}`;
  const ok = status === "connected";
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Livelee</title>
<body style="background:#0E1311;color:#F0F0F0;font-family:-apple-system,system-ui,sans-serif;text-align:center;padding:60px 24px">
<div style="font-size:44px">${ok ? "✅" : "⚠️"}</div>
<h2>${ok ? `${name} connected` : `Couldn't connect ${name}`}</h2>
<p><a href="${target}" style="color:#4A9D6E;font-weight:800">Back to Livelee</a></p>
<script>location.replace(${JSON.stringify(target)})</script></body>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export async function handleCallback(p: Provider, sp: URLSearchParams): Promise<Response> {
  const code = sp.get("code"), state = sp.get("state");
  let native = false;
  // People connecting during signup go back to the setup flow, not Settings.
  let page: "settings" | "onboarding" = "settings";
  if (state) {
    try {
      const { data } = await admin().from("oauth_states").select("native, user_id").eq("state", state).maybeSingle();
      native = !!data?.native;
      if (data?.user_id) {
        const { data: u } = await admin().from("users").select("onboarded").eq("id", data.user_id).maybeSingle();
        if (u && u.onboarded !== true) page = "onboarding";
      }
    } catch {}
  }
  if (!code || !state || sp.get("error")) return finishedPage(p, native, "cancelled", page);
  try {
    const r = await finishAuth(p, code, state);
    const { data: conn } = await admin().from("wearable_connections").select("*").eq("user_id", r.userId).eq("provider", p).maybeSingle();
    if (conn) {
      try { if (p === "garmin") await garminBackfill(conn); else await syncWhoop(conn); }
      catch (e) { console.error(`[${p}] first sync`, e); }
    }
    return finishedPage(p, r.native, "connected", page);
  } catch (e) {
    console.error(`[${p}] callback`, e);
    return finishedPage(p, native, "error", page);
  }
}
