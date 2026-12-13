// Garmin + WHOOP connections for the signed-in user (see lib/wearables.ts).
//
// POST /api/integrations  { action: "status" }                 → which apps are available / connected
//                         { action: "start", provider, native } → URL of the provider's sign-in page
//                         { action: "sync" }                    → pull new WHOOP data now
//                         { action: "disconnect", provider }
import { NextRequest } from "next/server";
import { PROVIDERS, type Provider, admin, callerId, providerKeys, startAuth, syncWhoop, disconnect } from "@/lib/wearables";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ALLOWED_ORIGINS = new Set([
  "capacitor://localhost", "ionic://localhost", "http://localhost", "https://localhost",
  "https://liveleeapp.com", "https://www.liveleeapp.com",
]);
function cors(req: NextRequest): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "capacitor://localhost",
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
    "Access-Control-Max-Age": "86400",
  };
}
export async function OPTIONS(req: NextRequest) {
  return new Response(null, { status: 204, headers: cors(req) });
}

export async function POST(req: NextRequest) {
  const headers = { ...cors(req), "Content-Type": "application/json" };
  const reply = (body: any, status = 200) => new Response(JSON.stringify(body), { status, headers });
  const uid = await callerId(req.headers.get("authorization"));
  if (!uid) return reply({ error: "Sign in again." }, 401);
  const body = await req.json().catch(() => ({}));
  const provider = body.provider as Provider;
  const db = admin();

  switch (body.action) {
    case "status": {
      const available: Provider[] = [];
      for (const p of PROVIDERS) if (await providerKeys(p)) available.push(p);
      let connections: any[] = [];
      try {
        const { data } = await db.from("wearable_connections").select("provider, last_synced, created_at").eq("user_id", uid);
        connections = data || [];
      } catch { /* tables not created yet */ }
      return reply({ available, connections });
    }
    case "start": {
      if (!PROVIDERS.includes(provider)) return reply({ error: "Unknown app." }, 400);
      try {
        return reply({ url: await startAuth(provider, uid, !!body.native) });
      } catch (e: any) {
        return reply({ error: e?.message === "not_configured" ? `${provider} isn't set up yet.` : "Couldn't start the connection. Try again." }, 400);
      }
    }
    case "sync": {
      const { data: conns } = await db.from("wearable_connections").select("*").eq("user_id", uid);
      let workouts = 0;
      for (const c of conns || []) {
        if (c.provider !== "whoop") continue; // Garmin sends its data to us on its own
        try { workouts += await syncWhoop(c); } catch (e) { console.error("[whoop] sync", e); }
      }
      return reply({ ok: true, workouts });
    }
    case "disconnect": {
      if (!PROVIDERS.includes(provider)) return reply({ error: "Unknown app." }, 400);
      await disconnect(uid, provider);
      return reply({ ok: true });
    }
    default:
      return reply({ error: "Unknown action." }, 400);
  }
}
