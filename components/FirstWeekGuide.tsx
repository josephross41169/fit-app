"use client";
// "Your first week" — owner-only card on Home for a user's first 7 days.
// One part of the app per day. Each day checks itself off when the user has
// actually done it (logged a workout, joined a group…) or opened that page
// (pages mark themselves seen in components/PageIntro.tsx).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

const DISMISS_KEY = "ll_firstweek_dismissed";
export const seenKey = (id: string) => `ll_seen_${id}`;
const seen = (id: string) => { try { return localStorage.getItem(seenKey(id)) === "1"; } catch { return false; } };

export function accountAgeDays(createdAt?: string | null) {
  if (!createdAt) return 999;
  const t = Date.parse(createdAt);
  return Number.isFinite(t) ? Math.floor((Date.now() - t) / 86400000) : 999;
}

const DAYS = [
  { id: "post", icon: "💪", title: "Log your first workout", why: "Lifts, cardio, food or recovery. Your time is tracked from your first lift to your last.", href: "/post?openBuilder=1", cta: "Log a workout" },
  { id: "stats", icon: "📊", title: "Check your Stats", why: "See your week, month and year: days lifted, volume, cardio, PRs and recovery.", href: "/stats", cta: "Open Stats" },
  { id: "groups", icon: "👥", title: "Join a group", why: "Post, run polls, ask questions, share recipes and do the Monday check-in together.", href: "/connect?tab=mygroups", cta: "Find a group" },
  { id: "plan", icon: "🤖", title: "Build your AI plan", why: "Tell the coach your goals. It builds your workouts and meals and adjusts them every week.", href: "/workout-plan", cta: "Build my plan" },
  { id: "connect", icon: "🤝", title: "Find accountability", why: "Get matched with a small group that keeps each other on track, or start a couples challenge.", href: "/rivals", cta: "Open Connect" },
  { id: "challenges", icon: "🏆", title: "Take on a challenge", why: "Join a challenge on your own or with friends and watch your progress fill up.", href: "/challenges", cta: "See challenges" },
  { id: "recap", icon: "🗓️", title: "See your weekly recap", why: "Your first week, all in one place. Share it if you're proud of it.", href: "/recap", cta: "Open my recap" },
];

export default function FirstWeekGuide({ userId, createdAt }: { userId: string; createdAt?: string | null }) {
  const router = useRouter();
  const age = accountAgeDays(createdAt);
  const day = Math.min(7, age + 1);
  const [hidden, setHidden] = useState(true);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (age >= 7) return;
    try { if (localStorage.getItem(DISMISS_KEY) === "1") return; } catch {}
    setHidden(false);
    let alive = true;
    (async () => {
      const [w, g, p] = await Promise.all([
        supabase.from("activity_logs").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("log_type", "workout"),
        supabase.from("group_members").select("group_id", { count: "exact", head: true }).eq("user_id", userId),
        supabase.from("ai_plans").select("id", { count: "exact", head: true }).eq("user_id", userId),
      ]).catch(() => [{ count: 0 }, { count: 0 }, { count: 0 }] as any[]);
      if (!alive) return;
      setDone({
        post: (w.count || 0) > 0,
        stats: seen("stats"),
        groups: (g.count || 0) > 0,
        plan: (p.count || 0) > 0 || seen("plan"),
        connect: seen("connect"),
        challenges: seen("challenges"),
        recap: seen("recap"),
      });
    })();
    return () => { alive = false; };
  }, [userId, age]);

  if (hidden || age >= 7) return null;
  const count = DAYS.filter((d) => done[d.id]).length;
  if (count === DAYS.length) return null;
  // Today's step: the first unfinished one up to today; otherwise the next one.
  const idx = Math.max(0, DAYS.findIndex((d, i) => i < day && !done[d.id]) >= 0 ? DAYS.findIndex((d, i) => i < day && !done[d.id]) : DAYS.findIndex((d) => !done[d.id]));
  const cur = DAYS[idx];
  const ahead = idx >= day;

  return (
    <div style={{ background: "linear-gradient(135deg, rgba(74,157,110,0.16), rgba(74,157,110,0.04))", border: "1.5px solid #2E6B4A", borderRadius: 18, padding: "16px 18px", marginBottom: 20 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div>
          <div style={{ fontSize: 11, fontWeight: 900, color: "#5DCAA5", letterSpacing: 0.8, textTransform: "uppercase" }}>Your first week · Day {day} of 7</div>
          <div style={{ fontSize: 12, color: "#9CA3AF", marginTop: 2 }}>{count} of 7 done</div>
        </div>
        <button type="button" aria-label="Hide" onClick={() => { try { localStorage.setItem(DISMISS_KEY, "1"); } catch {} setHidden(true); }}
          style={{ background: "none", border: "none", color: "#6B7280", fontSize: 16, cursor: "pointer", padding: 4 }}>✕</button>
      </div>

      {/* 7 days */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 6, margin: "12px 0" }}>
        {DAYS.map((d, i) => {
          const isDone = !!done[d.id];
          const isCur = i === idx;
          return (
            <button key={d.id} type="button" onClick={() => router.push(d.href)} title={d.title}
              style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, background: "none", border: "none", cursor: "pointer", padding: 0, fontFamily: "inherit" }}>
              <span style={{
                width: 34, height: 34, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15,
                background: isDone ? "#4A9D6E" : isCur ? "rgba(74,157,110,0.25)" : "#161D19",
                border: `2px solid ${isDone || isCur ? "#4A9D6E" : "#2A3A31"}`, opacity: !isDone && i >= day && !isCur ? 0.55 : 1,
              }}>{isDone ? "✓" : d.icon}</span>
              <span style={{ fontSize: 10, fontWeight: 800, color: isCur ? "#F0F0F0" : "#6B7280" }}>Day {i + 1}</span>
            </button>
          );
        })}
      </div>

      <div style={{ background: "#111814", border: "1px solid #24302A", borderRadius: 14, padding: "12px 14px", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <span style={{ fontSize: 26 }}>{cur.icon}</span>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ fontWeight: 900, fontSize: 15, color: "#F0F0F0" }}>{ahead ? "Up next: " : ""}{cur.title}</div>
          <div style={{ fontSize: 12.5, color: "#9CA3AF", marginTop: 2, lineHeight: 1.45 }}>{cur.why}</div>
        </div>
        <button type="button" onClick={() => router.push(cur.href)}
          style={{ padding: "9px 16px", borderRadius: 12, border: "none", background: "#4A9D6E", color: "#fff", fontWeight: 800, fontSize: 13, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" }}>{cur.cta}</button>
      </div>

      <button type="button" onClick={() => setOpen((v) => !v)} style={{ background: "none", border: "none", color: "#5DCAA5", fontWeight: 800, fontSize: 12, cursor: "pointer", padding: "10px 0 0", fontFamily: "inherit" }}>
        {open ? "Hide the week ▴" : "See the whole week ▾"}
      </button>
      {open && (
        <div style={{ marginTop: 6 }}>
          {DAYS.map((d, i) => (
            <button key={d.id} type="button" onClick={() => router.push(d.href)}
              style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "8px 0", background: "none", border: "none", borderTop: "1px solid #24302A", color: "#F0F0F0", cursor: "pointer", textAlign: "left", fontFamily: "inherit" }}>
              <span style={{ width: 22, textAlign: "center" }}>{done[d.id] ? "✅" : d.icon}</span>
              <span style={{ flex: 1, fontSize: 13.5, fontWeight: 700, textDecoration: done[d.id] ? "line-through" : "none", color: done[d.id] ? "#6B7280" : "#F0F0F0" }}>Day {i + 1} · {d.title}</span>
              <span style={{ color: "#6B7280" }}>›</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
