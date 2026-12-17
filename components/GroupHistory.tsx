"use client";
// ─── Past group goals & challenges — full page (FIT-79) ─────────────────────
// List of everything the group finished, newest first. Each one opens to:
// dates & times, the result, the full contributor leaderboard (most → least)
// and the photos/videos members took during it (tap → full screen, swipe).

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { profileHref } from "@/lib/profileLink";

const G = { bg: "#0E1311", card: "#161D19", border: "#1E3D34", line: "#22302A", accent: "#4A9D6E", light: "#7FBF98", green: "#1F5F3F", gold: "#F5A623", text: "#F0F0F0", sub: "#9CA3AF", soft: "#C9D3CD" };
type Meta = { label: string; icon: string; unit: string };
type Row = { userId: string; name: string; username: string | null; avatarUrl: string | null; value: number; label: string };
type Item = {
  kind: "goal" | "challenge"; id: string; title: string; icon: string; subtitle: string;
  start: string; end: string; showTime: boolean; achieved: boolean | null; resultText: string;
  total: number | null; target: number | null; unit: string; rows: Row[]; userIds: string[]; mediaChallengeId: string | null;
};

async function api(action: string, payload: any) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try { const { data: { session } } = await supabase.auth.getSession(); if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`; } catch {}
  try {
    const r = await fetch("/api/db", { method: "POST", headers, body: JSON.stringify({ action, payload: { ...payload, tz: new Date().getTimezoneOffset() } }) });
    return await r.json().catch(() => ({}));
  } catch { return {}; }
}
const fmtD = (iso: string, time: boolean) => {
  const d = new Date(iso.length === 10 ? iso + "T12:00:00" : iso);
  const date = d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined });
  return time ? `${date}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : date;
};
const round = (n: number) => Math.round(n * 100) / 100;

function Av({ url, name, size = 32 }: { url?: string | null; name: string; size?: number }) {
  return (
    <span style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg,#1F5F3F,#4A9D6E)", color: "#fff", fontWeight: 800, fontSize: Math.round(size * 0.38) }}>
      {url ? <img src={url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : (name || "?")[0]?.toUpperCase()}
    </span>
  );
}

export default function GroupHistory({ groupId, pastGoals, metricMeta, onClose }: {
  groupId: string; pastGoals: any[]; metricMeta: (metric: string) => Meta; onClose: () => void;
}) {
  const [challenges, setChallenges] = useState<any[] | null>(null);
  const [filter, setFilter] = useState<"all" | "goal" | "challenge">("all");
  const [open, setOpen] = useState<Item | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); const o = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = o; }; }, []);
  useEffect(() => { api("gch_list", { groupId }).then(r => setChallenges((r.challenges || []).filter((c: any) => c.status === "ended"))); }, [groupId]);

  const goalItems: Item[] = pastGoals.map((g: any) => {
    const meta = metricMeta(g.metric);
    const members = g.group_challenge_members || [];
    const rows: Row[] = members.filter((m: any) => (m.contribution || 0) > 0).map((m: any) => {
      const u = m.users || {};
      return { userId: m.user_id, name: u.full_name || u.username || "Member", username: u.username || null, avatarUrl: u.avatar_url || null, value: m.contribution || 0, label: `${round(m.contribution || 0)} ${meta.unit}` };
    }).sort((a: Row, b: Row) => b.value - a.value);
    const total = members.reduce((s: number, m: any) => s + (m.contribution || 0), 0);
    const target = g.goal || 0;
    const achieved = target > 0 ? total >= target : null;
    return {
      kind: "goal", id: g.id, title: g.title || g.name || "Group goal", icon: meta.icon, subtitle: `${meta.label} · Group goal`,
      start: g.start_date || g.created_at, end: g.end_date || g.updated_at || g.created_at, showTime: true,
      achieved, resultText: target > 0 ? `${round(total)} / ${target} ${meta.unit}` : `${round(total)} ${meta.unit}`,
      total, target: target || null, unit: meta.unit, rows, userIds: members.map((m: any) => m.user_id), mediaChallengeId: g.id,
    };
  });
  const chItems: Item[] = (challenges || []).map((c: any) => {
    const rows: Row[] = (c.board || []).map((r: any) => ({
      userId: r.userId, name: r.name, username: r.username, avatarUrl: r.avatarUrl, value: r.score || 0,
      label: c.kind === "points" ? (c.preset === "100_mile_month" ? `${round(r.score)} mi` : `${r.score} pts`) : c.strict ? `${r.streak} day streak` : `${r.completedDays}/${c.days} days`,
    }));
    const winner = rows[0];
    // A challenge counts as completed when at least one member finished it.
    const board = c.board || [];
    const finished = c.kind === "points"
      ? (c.preset === "100_mile_month" ? board.some((r: any) => (r.score || 0) >= 100) : board.some((r: any) => (r.score || 0) > 0))
      : board.some((r: any) => c.strict ? (r.streak || 0) >= c.days : (r.completedDays || 0) >= c.days);
    return {
      kind: "challenge", id: c.id, title: c.name, icon: c.emoji || "🏆", subtitle: `${c.days} days · Group challenge`,
      start: c.start_date, end: c.endDate, showTime: false, achieved: finished,
      resultText: winner && winner.value > 0 ? `🏆 ${winner.name} won · ${winner.label}` : `${rows.length} took part`,
      total: null, target: null, unit: "", rows, userIds: rows.map(r => r.userId), mediaChallengeId: null,
    };
  });
  // Only completed goals/challenges are shown (missed ones are hidden).
  const all = [...goalItems, ...chItems].filter(i => i.achieved === true || (i.achieved === null && i.rows.length > 0)).sort((a, b) => String(b.end).localeCompare(String(a.end)));
  const shown = all.filter(i => filter === "all" || i.kind === filter);
  const chip = (on: boolean): React.CSSProperties => ({ fontSize: 13, padding: "6px 14px", borderRadius: 99, border: `1.5px solid ${on ? G.accent : G.border}`, background: on ? G.green : "transparent", color: on ? "#fff" : G.soft, cursor: "pointer", whiteSpace: "nowrap" });

  if (!mounted) return null;
  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 9400, background: "rgba(0,0,0,.6)", display: "flex", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 640, height: "100%", background: G.bg, color: G.text, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", padding: "calc(env(safe-area-inset-top, 0px) + 12px) 16px 10px", borderBottom: `1px solid ${G.line}` }}>
          <button onClick={open ? () => setOpen(null) : onClose} style={{ background: "none", border: "none", color: G.light, fontWeight: 800, fontSize: 15, cursor: "pointer", padding: 0 }}>‹ Back</button>
          <b style={{ margin: "0 auto", fontSize: 16, paddingRight: 44 }}>{open ? (open.kind === "goal" ? "Group goal" : "Group challenge") : "Past goals & challenges"}</b>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px calc(env(safe-area-inset-bottom, 0px) + 24px)" }}>
          {open ? <Detail item={open} groupId={groupId} /> : (
            <>
              <div style={{ display: "flex", gap: 6, marginBottom: 12, overflowX: "auto" }}>
                <span style={chip(filter === "all")} onClick={() => setFilter("all")}>All {all.length}</span>
                <span style={chip(filter === "goal")} onClick={() => setFilter("goal")}>🎯 Goals {goalItems.length}</span>
                <span style={chip(filter === "challenge")} onClick={() => setFilter("challenge")}>🏆 Challenges {chItems.length}</span>
              </div>
              {challenges === null && <div style={{ color: G.sub, fontSize: 13, padding: "6px 2px" }}>Loading challenges…</div>}
              {challenges !== null && shown.length === 0 && (
                <div style={{ textAlign: "center", color: G.sub, padding: "40px 10px" }}><div style={{ fontSize: 34 }}>🏁</div><div style={{ fontWeight: 800, color: G.text, marginTop: 6 }}>Nothing finished yet</div><div style={{ fontSize: 13, marginTop: 4 }}>Goals and challenges show up here once they end.</div></div>
              )}
              {shown.map(i => (
                <button key={i.kind + i.id} onClick={() => setOpen(i)} style={{ display: "block", width: "100%", textAlign: "left", background: G.card, border: `1.5px solid ${i.achieved ? G.accent : G.border}`, borderRadius: 16, padding: "13px 14px", marginBottom: 10, cursor: "pointer", color: G.text }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ width: 40, height: 40, borderRadius: 12, background: "rgba(74,157,110,.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>{i.icon}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 900, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{i.title}</div>
                      <div style={{ fontSize: 12, color: G.sub }}>{fmtD(i.start, false)} – {fmtD(i.end, false)} · {i.kind === "goal" ? "Goal" : "Challenge"}</div>
                    </div>
                    {i.achieved != null && <span style={{ fontSize: 11, fontWeight: 800, padding: "3px 9px", borderRadius: 99, background: i.achieved ? "rgba(74,157,110,.18)" : "rgba(245,166,35,.14)", color: i.achieved ? G.light : G.gold, whiteSpace: "nowrap" }}>{i.achieved ? (i.kind === "challenge" ? "Completed ✓" : "Reached ✓") : "Missed"}</span>}
                    <span style={{ color: G.sub, fontSize: 18 }}>›</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
                    <span style={{ display: "inline-flex" }}>{i.rows.slice(0, 4).map((r, k) => <span key={r.userId} style={{ marginLeft: k ? -8 : 0, border: `2px solid ${G.card}`, borderRadius: "50%" }}><Av url={r.avatarUrl} name={r.name} size={24} /></span>)}</span>
                    <span style={{ fontSize: 12.5, color: G.soft, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{i.resultText}</span>
                  </div>
                </button>
              ))}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Detail({ item, groupId }: { item: Item; groupId: string }) {
  const router = useRouter();
  const [media, setMedia] = useState<any[] | null>(null);
  const [viewer, setViewer] = useState<number | null>(null);
  useEffect(() => {
    api("gch_media", { groupId, challengeId: item.mediaChallengeId, start: item.start, end: item.end, userIds: item.userIds }).then(r => setMedia(r.items || []));
  }, [groupId, item]);
  const days = Math.max(1, Math.round((+new Date(item.end) - +new Date(item.start)) / 86400000) + (item.showTime ? 0 : 1));
  const max = item.rows[0]?.value || 1;
  const sum = item.rows.reduce((s, r) => s + r.value, 0) || 1;
  const sec: React.CSSProperties = { background: G.card, border: `1.5px solid ${G.border}`, borderRadius: 16, padding: "12px 13px", marginTop: 10 };
  const secH: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: G.sub, letterSpacing: ".06em", textTransform: "uppercase", marginBottom: 8 };
  return (
    <div>
      <div style={{ background: "#2E6B4C", borderRadius: 18, padding: 15 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ fontSize: 32 }}>{item.icon}</span>
          <div style={{ minWidth: 0 }}><div style={{ fontWeight: 900, fontSize: 19 }}>{item.title}</div><div style={{ fontSize: 12, color: "#D6EBDD" }}>{item.subtitle}</div></div>
        </div>
        <div style={{ display: "flex", gap: 6, marginTop: 12 }}>
          {[[fmtD(item.start, item.showTime), "Started"], [fmtD(item.end, item.showTime), "Ended"], [`${days} day${days === 1 ? "" : "s"}`, "Length"]].map(([v, l]) => (
            <div key={l} style={{ flex: 1, background: "rgba(0,0,0,.18)", borderRadius: 10, padding: "7px 4px", textAlign: "center", minWidth: 0 }}>
              <b style={{ display: "block", fontSize: 12.5 }}>{v}</b><span style={{ fontSize: 10.5, color: "#D6EBDD" }}>{l}</span></div>
          ))}
        </div>
        <div style={{ marginTop: 8, background: item.achieved === false ? "rgba(245,166,35,.18)" : "rgba(255,255,255,.14)", borderRadius: 10, padding: 8, textAlign: "center", fontSize: 13, fontWeight: 800, color: item.achieved === false ? "#FFD27A" : "#fff" }}>
          {item.achieved === true ? (item.kind === "challenge" ? `🏁 Completed · ${item.resultText}` : `🏁 Goal reached · ${item.resultText}`) : item.achieved === false ? `Goal missed · ${item.resultText}` : item.resultText}
        </div>
        {item.target ? (
          <div style={{ height: 7, background: "rgba(0,0,0,.25)", borderRadius: 99, overflow: "hidden", marginTop: 8 }}>
            <div style={{ height: "100%", width: `${Math.min(100, ((item.total || 0) / item.target) * 100)}%`, background: "#7FBF98", borderRadius: 99 }} />
          </div>
        ) : null}
      </div>

      <div style={sec}>
        <div style={secH}>Leaderboard · {item.rows.length}</div>
        {item.rows.length === 0 ? <div style={{ fontSize: 13, color: G.sub }}>No one logged toward this one.</div> : item.rows.map((r, i) => {
          const h = profileHref(r.username, r.userId);
          return (
            <div key={r.userId} onClick={() => h && router.push(h)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: `1px solid ${G.line}`, cursor: h ? "pointer" : "default" }}>
              <b style={{ width: 22, textAlign: "center", color: i === 0 ? G.gold : i === 1 ? G.soft : i === 2 ? "#B87333" : G.sub }}>{i < 3 ? ["🥇", "🥈", "🥉"][i] : i + 1}</b>
              <Av url={r.avatarUrl} name={r.name} size={32} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</div>
                <div style={{ height: 5, background: G.line, borderRadius: 9, overflow: "hidden", marginTop: 4 }}><i style={{ display: "block", height: "100%", width: `${Math.round((r.value / max) * 100)}%`, background: i === 0 ? G.gold : G.accent, borderRadius: 9 }} /></div>
              </div>
              <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                <b style={{ fontSize: 13, color: i === 0 ? G.gold : G.light }}>{r.label}</b>
                {item.kind === "goal" && <div style={{ fontSize: 10.5, color: G.sub }}>{Math.round((r.value / sum) * 100)}% of total</div>}
              </div>
            </div>
          );
        })}
      </div>

      <div style={sec}>
        <div style={secH}>Photos & videos{media?.length ? ` · ${media.length}` : ""}</div>
        {media === null ? <div style={{ fontSize: 13, color: G.sub }}>Loading…</div>
          : media.length === 0 ? <div style={{ fontSize: 13, color: G.sub }}>No photos or videos were posted during this one.</div>
          : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 4 }}>
              {media.map((m, i) => (
                <button key={m.url} onClick={() => setViewer(i)} style={{ position: "relative", padding: 0, border: "none", aspectRatio: "1", borderRadius: 8, overflow: "hidden", cursor: "pointer", background: G.card }}>
                  {m.type === "video"
                    ? <video src={m.url} muted playsInline preload="metadata" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                    : <img src={m.url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />}
                  {m.type === "video" && <span style={{ position: "absolute", top: 5, right: 6, fontSize: 12, color: "#fff", textShadow: "0 1px 4px #000" }}>▶</span>}
                </button>
              ))}
            </div>
          )}
      </div>
      {viewer != null && media && <MediaViewer list={media} start={viewer} onClose={() => setViewer(null)} />}
    </div>
  );
}

function MediaViewer({ list, start, onClose }: { list: any[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(start);
  const touch = useRef<number | null>(null);
  const go = useCallback((d: number) => setI(x => Math.max(0, Math.min(list.length - 1, x + d))), [list.length]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "ArrowLeft") go(-1); if (e.key === "ArrowRight") go(1); if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [go, onClose]);
  const m = list[i]; if (!m) return null;
  const u = m.user || {};
  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 9800, background: "#000", color: "#fff", display: "flex", flexDirection: "column" }}
      onTouchStart={e => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={e => { if (touch.current == null) return; const dx = e.changedTouches[0].clientX - touch.current; touch.current = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "calc(env(safe-area-inset-top, 0px) + 12px) 16px 8px" }}>
        <Av url={u.avatar_url} name={u.full_name || u.username || "?"} size={32} />
        <div style={{ minWidth: 0 }}><div style={{ fontWeight: 800, fontSize: 14 }}>{u.full_name || u.username || "Member"}</div>
          <div style={{ fontSize: 12, color: G.sub }}>{fmtD(m.at, true)}</div></div>
        <span style={{ marginLeft: "auto", fontSize: 12, color: G.sub }}>{i + 1} of {list.length}</span>
        <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", color: "#fff", fontSize: 24, cursor: "pointer", marginLeft: 12 }}>✕</button>
      </div>
      <div style={{ flex: 1, position: "relative", display: "flex", alignItems: "center", justifyContent: "center", minHeight: 0 }}>
        {m.type === "video"
          ? <video key={m.url} src={m.url} controls autoPlay playsInline style={{ maxWidth: "100%", maxHeight: "100%" }} />
          : <img src={m.url} alt="" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />}
        {i > 0 && <button onClick={() => go(-1)} aria-label="Previous" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", width: 40, height: 40, borderRadius: "50%", border: "none", background: "rgba(0,0,0,.45)", color: "#fff", fontSize: 22, cursor: "pointer" }}>‹</button>}
        {i < list.length - 1 && <button onClick={() => go(1)} aria-label="Next" style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", width: 40, height: 40, borderRadius: "50%", border: "none", background: "rgba(0,0,0,.45)", color: "#fff", fontSize: 22, cursor: "pointer" }}>›</button>}
      </div>
      <div style={{ padding: "10px 16px calc(env(safe-area-inset-bottom, 0px) + 16px)", minHeight: 40, fontSize: 14, color: "#E5E7EB" }}>{m.caption || ""}</div>
    </div>,
    document.body,
  );
}
