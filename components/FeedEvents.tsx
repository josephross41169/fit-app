"use client";
// ─── Feed events: "X started a challenge / set a goal" ───────────────────────
// Small cards on the For You + Following timelines. Only people you follow
// (and you) — the server filters by your follows (get_feed_events).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { GroupPostCard, gpApi, thisWeek } from "@/components/GroupPosts";

export type FeedEvent = {
  id: string; user_id: string; kind: "goal" | "challenge" | "badge" | "group_post";
  post?: any; // kind "group_post": a post from one of your groups
  title: string; emoji: string | null; detail: string | null; photo: string | null;
  created_at: string;
  users?: { id: string; username: string; full_name: string | null; avatar_url: string | null } | null;
};

async function authHeaders(): Promise<Record<string, string>> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) h.Authorization = `Bearer ${session.access_token}`;
  } catch {}
  return h;
}

/** Tell followers you set a new goal (fire-and-forget). */
export async function announceGoal(goalId: string) {
  try {
    await fetch("/api/db", { method: "POST", headers: await authHeaders(), body: JSON.stringify({ action: "feed_event_goal", payload: { goalId } }) });
  } catch {}
}

/** Share an earned badge with your followers. Returns an error message, or null. */
export async function shareBadge(p: { badgeRowId: string; title: string; emoji?: string; detail?: string; image?: string | null }): Promise<string | null> {
  try {
    const res = await fetch("/api/db", { method: "POST", headers: await authHeaders(), body: JSON.stringify({ action: "feed_event_badge", payload: p }) });
    const json = await res.json().catch(() => ({}));
    return res.ok && json.ok ? null : (json.error || "Couldn't share right now.");
  } catch { return "Couldn't share right now."; }
}

/** Recent goal/challenge starts from people you follow (and you). */
export function useFeedEvents(enabled: boolean, refreshKey: any = 0): FeedEvent[] {
  const [events, setEvents] = useState<FeedEvent[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    (async () => {
      // Feed events + posts from the groups you're in (shown in time order).
      const [ev, gp] = await Promise.all([
        (async () => {
          try {
            const res = await fetch("/api/db", { method: "POST", headers: await authHeaders(), body: JSON.stringify({ action: "get_feed_events", payload: {} }) });
            const json = await res.json().catch(() => ({}));
            return Array.isArray(json.events) ? json.events : [];
          } catch { return []; }
        })(),
        gpApi("gp_feed", { week: thisWeek() }).then((r: any) => (Array.isArray(r?.posts) ? r.posts : [])),
      ]);
      const groupPosts: FeedEvent[] = gp.map((p: any) => ({
        id: `gp-${p.id}`, user_id: p.user_id, kind: "group_post", title: "", emoji: null, detail: null, photo: null,
        created_at: p.created_at, users: p.user, post: p,
      }));
      if (alive) setEvents([...ev, ...groupPosts]);
    })();
    return () => { alive = false; };
  }, [enabled, refreshKey]);
  return events;
}

/**
 * Places events among time-ordered-ish items. Returns, for each item index,
 * the events to show just before it, plus any older events for the end.
 * An event goes before the first item that is older than it.
 */
export function placeEvents(itemTimes: number[], events: FeedEvent[]) {
  const before: Record<number, FeedEvent[]> = {};
  const tail: FeedEvent[] = [];
  const sorted = [...events].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  for (const ev of sorted) {
    const t = +new Date(ev.created_at);
    const idx = itemTimes.findIndex(it => Number.isFinite(it) && it < t);
    if (idx === -1) tail.push(ev);
    else (before[idx] = before[idx] || []).push(ev);
  }
  return { before, tail };
}

function ago(iso: string) {
  const d = new Date(iso); const diff = Date.now() - d.getTime();
  if (diff < 3600000) return `${Math.max(1, Math.floor(diff / 60000))}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function FeedEventCard({ ev }: { ev: FeedEvent }) {
  const router = useRouter();
  if (ev.kind === "group_post" && ev.post) return <GroupPostCard post={ev.post} showGroup />;
  const u = ev.users;
  const name = u?.full_name || u?.username || "Someone";
  const initials = name.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase();
  const verb = ev.kind === "challenge" ? "started a challenge" : ev.kind === "badge" ? "earned a badge" : "set a new goal";
  return (
    <div style={{ background: "#161D19", border: "1.5px solid #1E3D34", borderRadius: 20, overflow: "hidden", marginBottom: 16 }}>
      <div onClick={() => u?.username && router.push(`/profile/${u.username}`)} role="button"
        style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", cursor: "pointer" }}>
        <div style={{ width: 38, height: 38, borderRadius: "50%", overflow: "hidden", flexShrink: 0, background: "linear-gradient(135deg,#1F5F3F,#4A9D6E)", color: "#fff", fontWeight: 900, fontSize: 13, display: "flex", alignItems: "center", justifyContent: "center" }}>
          {u?.avatar_url ? <img src={u.avatar_url} alt="" loading="lazy" decoding="async" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : initials}
        </div>
        <div style={{ flex: 1, minWidth: 0, fontSize: 14, color: "#F0F0F0", lineHeight: 1.35 }}>
          <span style={{ fontWeight: 800 }}>{name}</span> <span style={{ color: "#9CA3AF" }}>{verb}</span>
          <div style={{ fontSize: 11, color: "#6B7280", marginTop: 1 }}>{ago(ev.created_at)}</div>
        </div>
      </div>
      {ev.kind === "challenge" && ev.photo ? (
        <div style={{ position: "relative", aspectRatio: "16 / 9", width: "100%" }}>
          <img src={ev.photo} alt="" loading="lazy" decoding="async" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
          <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.2) 55%, rgba(0,0,0,0) 80%)" }} />
          <div style={{ position: "absolute", left: 16, right: 16, bottom: 14, color: "#fff" }}>
            <div style={{ fontWeight: 900, fontSize: 22, textShadow: "0 1px 8px rgba(0,0,0,.6)" }}>{ev.emoji ? `${ev.emoji} ` : ""}{ev.title}</div>
            {ev.detail && <div style={{ fontSize: 13, fontWeight: 700, opacity: 0.9, marginTop: 2 }}>{ev.detail}</div>}
          </div>
        </div>
      ) : ev.kind === "badge" ? (
        <div style={{ margin: "0 14px 14px", padding: "18px 16px", borderRadius: 14, background: "radial-gradient(circle at 50% 0%, rgba(245,166,35,.22), rgba(31,95,63,.18) 60%, rgba(14,19,17,0) 100%)", border: "1px solid rgba(245,166,35,.35)", display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 8 }}>
          {ev.photo
            ? <img src={ev.photo} alt="" loading="lazy" decoding="async" style={{ width: 96, height: 96, borderRadius: "50%", objectFit: "cover", border: "3px solid rgba(245,166,35,.6)" }} />
            : <div style={{ fontSize: 54, lineHeight: 1 }}>{ev.emoji || "🏅"}</div>}
          <div style={{ fontWeight: 900, fontSize: 18, color: "#F5A623" }}>{ev.title}</div>
          {ev.detail && <div style={{ fontSize: 13, color: "#C9D6CF", fontWeight: 600 }}>{ev.detail}</div>}
        </div>
      ) : (
        <div style={{ margin: "0 14px 14px", padding: "14px 16px", borderRadius: 14, background: "linear-gradient(135deg, rgba(31,95,63,.35), rgba(74,157,110,.12))", border: "1px solid #1E3D34", display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ fontSize: 30 }}>{ev.emoji || "🎯"}</div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 900, fontSize: 16, color: "#F0F0F0" }}>{ev.title}</div>
            {ev.detail && <div style={{ fontSize: 13, color: "#7FBF98", fontWeight: 700, marginTop: 2 }}>{ev.detail}</div>}
          </div>
        </div>
      )}
    </div>
  );
}
