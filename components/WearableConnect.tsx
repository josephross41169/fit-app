"use client";
// Garmin + WHOOP rows for Settings → Integrations (server side: lib/wearables.ts).
// Each app only shows once its developer keys are set up, so nobody (App
// Review included) ever sees a Connect button that can't work.
// Also exports WearableAutoSync: pulls new WHOOP workouts when the app opens
// (at most every 3 hours).
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";

type Provider = "garmin" | "whoop";
const INFO: Record<Provider, { name: string; emoji: string; blurb: string }> = {
  garmin: { name: "Garmin", emoji: "⌚", blurb: "Workouts, steps and sleep from Garmin Connect" },
  whoop: { name: "WHOOP", emoji: "🟡", blurb: "Workouts (with strain) and sleep from WHOOP" },
};

const isNative = () => typeof window !== "undefined" && !!(window as any).Capacitor?.isNativePlatform?.();

async function call(action: string, extra: Record<string, any> = {}) {
  const r = await fetch("/api/integrations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...extra }),
  });
  return r.json().catch(() => ({}));
}

function ago(iso: string | null) {
  if (!iso) return "waiting for first sync";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "synced just now";
  if (m < 60) return `synced ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `synced ${h}h ago`;
  return `synced ${Math.round(h / 24)}d ago`;
}

export default function WearableConnect() {
  const { user } = useAuth();
  const [available, setAvailable] = useState<Provider[]>([]);
  const [conns, setConns] = useState<Record<string, { last_synced: string | null }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const d = await call("status");
    setAvailable(Array.isArray(d.available) ? d.available : []);
    const m: Record<string, { last_synced: string | null }> = {};
    for (const c of d.connections || []) m[c.provider] = { last_synced: c.last_synced };
    setConns(m);
  }, []);

  useEffect(() => { if (user) load(); }, [user, load]);

  // Coming back from the Garmin / WHOOP sign-in page.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    for (const p of ["garmin", "whoop"] as Provider[]) {
      const s = sp.get(p);
      if (s === "connected") setMsg(`✅ ${INFO[p].name} connected. Your recent workouts are coming in.`);
      else if (s === "error") setMsg(`Couldn't connect ${INFO[p].name}. Try again.`);
    }
  }, []);

  async function connect(p: Provider) {
    setBusy(p); setMsg(null);
    const d = await call("start", { provider: p, native: isNative() });
    if (d.url) { window.location.href = d.url; return; }
    setMsg(d.error || "Couldn't start the connection. Try again.");
    setBusy(null);
  }
  async function syncNow() {
    setBusy("sync"); setMsg(null);
    const d = await call("sync");
    setMsg(d.ok ? (d.workouts ? `Added ${d.workouts} workout${d.workouts === 1 ? "" : "s"}.` : "You're up to date.") : (d.error || "Sync failed. Try again."));
    await load(); setBusy(null);
  }
  async function disconnectP(p: Provider) {
    if (!window.confirm(`Disconnect ${INFO[p].name}? Workouts already imported stay on your profile.`)) return;
    setBusy(p);
    await call("disconnect", { provider: p });
    await load(); setBusy(null);
  }

  if (!available.length) return null;

  const btn = (primary: boolean) => ({
    flexShrink: 0, borderRadius: 99, padding: "8px 16px", fontSize: 13, fontWeight: 800, cursor: "pointer",
    border: primary ? "none" : "1.5px solid #2A3A2A",
    background: primary ? "linear-gradient(135deg,#1F5F3F,#4A9D6E)" : "transparent",
    color: primary ? "#fff" : "#9CA3AF",
  } as const);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
      {available.map(p => {
        const c = conns[p];
        return (
          <div key={p} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", background: "#0E1311", border: "1px solid #232C27", borderRadius: 12, flexWrap: "wrap" }}>
            <div style={{ fontSize: 24, flexShrink: 0 }}>{INFO[p].emoji}</div>
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 15, color: "#F0F0F0" }}>{INFO[p].name}</div>
              <div style={{ fontSize: 12, color: c ? "#4A9D6E" : "#9CA3AF", marginTop: 2 }}>
                {c ? `Connected · ${ago(c.last_synced)}` : INFO[p].blurb}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
              {c && p === "whoop" && (
                <button onClick={syncNow} disabled={!!busy} style={btn(false)}>{busy === "sync" ? "Syncing…" : "Sync now"}</button>
              )}
              {c
                ? <button onClick={() => disconnectP(p)} disabled={!!busy} style={btn(false)}>Disconnect</button>
                : <button onClick={() => connect(p)} disabled={!!busy} style={btn(true)}>{busy === p ? "Opening…" : "Connect"}</button>}
            </div>
          </div>
        );
      })}
      {msg && <div style={{ fontSize: 13, color: "#C9E8D8", padding: "8px 4px" }}>{msg}</div>}
    </div>
  );
}

/** Pulls new WHOOP workouts in the background when the app opens (max every 3h). */
export function WearableAutoSync() {
  const { user } = useAuth();
  useEffect(() => {
    if (!user?.id) return;
    const key = `livelee_wearable_sync_${user.id}`;
    try {
      const last = Number(localStorage.getItem(key) || 0);
      if (Date.now() - last < 3 * 3600 * 1000) return;
      localStorage.setItem(key, String(Date.now()));
    } catch { return; }
    const t = setTimeout(() => { call("sync").catch(() => {}); }, 5000);
    return () => clearTimeout(t);
  }, [user?.id]);
  return null;
}
