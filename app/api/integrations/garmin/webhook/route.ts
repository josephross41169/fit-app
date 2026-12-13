// Garmin sends new data here (set this URL as the endpoint for Activities,
// Dailies, Sleeps, Deregistrations and User Permissions in the Garmin
// developer portal): https://liveleeapp.com/api/integrations/garmin/webhook
//
// Handles both Garmin delivery styles: "push" (the data is in the body) and
// "ping" (the body has a callbackURL we fetch with the user's token).
import { NextRequest } from "next/server";
import { admin, accessToken, saveWorkouts, saveDaily, garminWorkout } from "@/lib/wearables";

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
    }
    for (const it of body.sleeps || []) {
      const conn = await connFor(String(it.userId)); if (!conn) continue;
      const list = await items(it, conn);
      await saveDaily(conn.user_id, "garmin", list.filter(s => s.calendarDate).map(s => ({
        kind: "sleep" as const, day: s.calendarDate,
        value: ((s.deepSleepDurationInSeconds || 0) + (s.lightSleepDurationInSeconds || 0) + (s.remSleepInSeconds || 0)) / 60
          || (s.durationInSeconds || 0) / 60,
      })));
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
