// Garmin sends new data here (set this URL as the endpoint for Activities,
// Dailies, Sleeps, Deregistrations and User Permissions in the Garmin
// developer portal): https://liveleeapp.com/api/integrations/garmin/webhook
//
// Handles both Garmin delivery styles: "push" (the data is in the body) and
// "ping" (the body has a callbackURL we fetch with the user's token).
import { NextRequest } from "next/server";
import { admin, accessToken, saveWorkouts, saveDaily, saveSleep, garminWorkout } from "@/lib/wearables";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function connFor(garminUserId: string) {
  const { data } = await admin().from("wearable_connections").select("*")
    .eq("provider", "garmin").eq("provider_user_id", garminUserId).maybeSingle();
  return data;
}

async function items(item: any, conn: any): Promise<any[]> {
  if (!item.callbackURL) return [item];
  try {
    const token = await accessToken(conn);
    const r = await fetch(item.callbackURL, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json();
    return Array.isArray(j) ? j : [];
  } catch { return []; }
}

export async function POST(req: NextRequest) {
  const body: any = await req.json().catch(() => ({}));
  try {
    for (const key of ["activities", "manuallyUpdatedActivities"]) {
      for (const it of body[key] || []) {
        const conn = await connFor(String(it.userId)); if (!conn) continue;
        const list = await items(it, conn);
        await saveWorkouts(conn.user_id, "garmin", list.map(garminWorkout));
      }
    }
    for (const it of body.dailies || []) {
      const conn = await connFor(String(it.userId)); if (!conn) continue;
      const list = await items(it, conn);
      await saveDaily(conn.user_id, "garmin", list.filter(d => d.calendarDate).map(d => ({ kind: "steps" as const, day: d.calendarDate, value: d.steps || 0 })));
      // Resting heart rate goes on that night's sleep
      for (const d of list) if (d.calendarDate && d.restingHeartRateInBeatsPerMinute)
        await admin().from("sleep_logs").update({ resting_hr: d.restingHeartRateInBeatsPerMinute }).eq("user_id", conn.user_id).eq("source", "garmin").eq("night", d.calendarDate);
    }
    for (const it of body.sleeps || []) {
      const conn = await connFor(String(it.userId)); if (!conn) continue;
      const list = await items(it, conn);
      const iso = (sec: number) => new Date(sec * 1000).toISOString();
      await saveSleep(conn.user_id, "garmin", list.filter(s => s.calendarDate).map(s => {
        const lv = s.sleepLevelsMap || {};
        const stages = (["deep", "light", "rem", "awake"] as const).flatMap(k => (lv[k] || []).map((x: any) => ({ s: k, a: iso(x.startTimeInSeconds), b: iso(x.endTimeInSeconds) })))
          .sort((x, y) => x.a.localeCompare(y.a));
        const deep = s.deepSleepDurationInSeconds, light = s.lightSleepDurationInSeconds, rem = s.remSleepInSeconds, awake = s.awakeDurationInSeconds;
        const total = ((deep || 0) + (light || 0) + (rem || 0)) / 60 || (s.durationInSeconds || 0) / 60;
        const start = s.startTimeInSeconds ? iso(s.startTimeInSeconds) : null;
        const endSec = stages.length ? Math.max(...stages.map(x => +new Date(x.b) / 1000)) : (s.startTimeInSeconds ? s.startTimeInSeconds + (s.durationInSeconds || 0) + (awake || 0) : null);
        const m = (x: any) => (x != null ? x / 60 : null);
        return {
          night: s.calendarDate, start_at: start, end_at: endSec ? iso(endSec) : null, total_min: total,
          deep_min: m(deep), light_min: m(light), rem_min: m(rem), awake_min: m(awake),
          score: s.overallSleepScore?.value ?? null, awakenings: stages.length ? (lv.awake || []).length : null,
          stages: stages.length ? stages : null,
        };
      }));
    }
    for (const it of [...(body.deregistrations || []), ...(body.userPermissionsChange || []).filter((x: any) => Array.isArray(x.permissions) && x.permissions.length === 0)]) {
      await admin().from("wearable_connections").delete().eq("provider", "garmin").eq("provider_user_id", String(it.userId));
    }
    for (const key of ["activities", "dailies", "sleeps"]) {
      const ids = new Set<string>((body[key] || []).map((x: any) => String(x.userId)));
      for (const id of Array.from(ids)) await admin().from("wearable_connections").update({ last_synced: new Date().toISOString() }).eq("provider", "garmin").eq("provider_user_id", id);
    }
  } catch (e) {
    console.error("[garmin] webhook", e);
  }
  // Always 200 so Garmin doesn't keep retrying.
  return new Response("ok");
}
