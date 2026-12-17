"use client";
// ─── Group badges — full page (FIT-80) ──────────────────────────────────────
// Every group badge with its tier, the 8 tier milestones (when each was
// earned and who pushed the group over), and contributors most → least.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { GROUP_BADGES, tierStyle, progressInfo, formatBadgeValue, type GroupBadgeDef } from "@/lib/groupBadges";
import { profileHref } from "@/lib/profileLink";

const G = { bg: "#0E1311", card: "#161D19", border: "#1E3D34", line: "#22302A", accent: "#4A9D6E", light: "#7FBF98", green: "#1F5F3F", gold: "#F5A623", text: "#F0F0F0", sub: "#9CA3AF", soft: "#C9D3CD" };
type U = { id: string; username: string | null; full_name: string | null; avatar_url: string | null };
type B = { metric: string; total: number; tier: number; history: { tier: number; at: string; userId: string }[]; contributors: { userId: string; value: number }[] };

async function api(action: string, payload: any) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try { const { data: { session } } = await supabase.auth.getSession(); if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`; } catch {}
  try { const r = await fetch("/api/db", { method: "POST", headers, body: JSON.stringify({ action, payload: { ...payload, tz: new Date().getTimezoneOffset() } }) }); return await r.json().catch(() => ({})); } catch { return {}; }
}
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const nameOf = (u?: U) => u?.full_name || u?.username || "Member";
const defOf = (m: string) => GROUP_BADGES.find(d => d.metric === m) as GroupBadgeDef;

function Av({ u, size = 28 }: { u?: U; size?: number }) {
  return (
    <span style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg,#1F5F3F,#4A9D6E)", color: "#fff", fontWeight: 800, fontSize: Math.round(size * 0.4) }}>
      {u?.avatar_url ? <img src={u.avatar_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : nameOf(u)[0]?.toUpperCase()}
    </span>
  );
}

function BadgeTile({ b, onClick }: { b: B; onClick: () => void }) {
  const def = defOf(b.metric); const st = tierStyle(b.tier); const { nextThreshold, pct } = progressInfo(def, b.total);
  return (
    <button onClick={onClick} style={{ position: "relative", textAlign: "left", background: b.tier > 0 && st ? st.gradient : "#0D1320", border: `1.5px solid ${b.tier > 0 ? st?.border || def.accent : G.border}`, borderRadius: 14, padding: "12px 13px", cursor: "pointer", overflow: "hidden", color: G.text }}>
      <div aria-hidden style={{ position: "absolute", top: -20, right: -20, width: 70, height: 70, borderRadius: "50%", background: def.accent, opacity: b.tier > 0 ? 0.22 : 0.1, filter: "blur(14px)" }} />
      <div style={{ position: "relative" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 26 }}>{def.emoji}</span>
          <span style={{ fontSize: 9, fontWeight: 900, letterSpacing: "0.1em", color: b.tier > 0 ? st?.border || "#fff" : G.sub, textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}>{b.tier > 0 ? st?.name : "LOCKED"}</span>
        </div>
        <div style={{ fontSize: 12, fontWeight: 800, marginTop: 8 }}>{def.label}</div>
        <div style={{ fontSize: 19, fontWeight: 900, color: "#fff", marginTop: 2 }}>{formatBadgeValue(def, b.total)} <span style={{ fontSize: 11, color: G.sub }}>{def.unit}</span></div>
        <div style={{ height: 5, borderRadius: 3, background: "rgba(0,0,0,0.4)", overflow: "hidden", marginTop: 8 }}><div style={{ height: "100%", width: `${Math.round(pct * 100)}%`, background: def.accent }} /></div>
        <div style={{ fontSize: 9, color: G.sub, marginTop: 4, fontWeight: 700 }}>{nextThreshold === null ? "MAX TIER" : `${formatBadgeValue(def, nextThreshold)} ${def.unit} for next tier`}</div>
      </div>
    </button>
  );
}

export default function GroupBadgesPage({ groupId, hidden = [], initialMetric = null, onClose }: { groupId: string; hidden?: string[]; initialMetric?: string | null; onClose: () => void }) {
  const [data, setData] = useState<{ badges: B[]; users: Record<string, U> } | null>(null);
  const [open, setOpen] = useState<string | null>(initialMetric);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); const o = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = o; }; }, []);
  useEffect(() => { api("gch_badges", { groupId }).then(r => setData({ badges: r.badges || [], users: r.users || {} })); }, [groupId]);
  if (!mounted) return null;
  const badges = (data?.badges || []).filter(b => !hidden.includes(b.metric)).sort((a, b) => (b.tier - a.tier) || (b.total - a.total));
  const users = data?.users || {};
  const earned = badges.filter(b => b.tier > 0).length;
  const best = badges[0];
  const recent = badges.flatMap(b => b.history.map(h => ({ ...h, metric: b.metric }))).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
  const sel = open ? (data?.badges || []).find(b => b.metric === open) : null;
  const secH: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: G.sub, letterSpacing: ".06em", textTransform: "uppercase", marginBottom: 8 };
  const sec: React.CSSProperties = { background: G.card, border: `1.5px solid ${G.border}`, borderRadius: 16, padding: "12px 13px", marginTop: 10 };

  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 9400, background: "rgba(0,0,0,.6)", display: "flex", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 640, height: "100%", background: G.bg, color: G.text, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", padding: "calc(env(safe-area-inset-top, 0px) + 12px) 16px 10px", borderBottom: `1px solid ${G.line}` }}>
          <button onClick={sel ? () => setOpen(null) : onClose} style={{ background: "none", border: "none", color: G.light, fontWeight: 800, fontSize: 15, cursor: "pointer", padding: 0 }}>‹ Back</button>
          <b style={{ margin: "0 auto", fontSize: 16, paddingRight: 44 }}>{sel ? defOf(sel.metric).label : "Group badges"}</b>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px calc(env(safe-area-inset-bottom, 0px) + 24px)" }}>
          {!data ? <div style={{ color: G.sub, textAlign: "center", padding: 40 }}>Loading badges…</div>
            : sel ? <Detail b={sel} users={users} /> : (
              <>
                <div style={{ display: "flex", gap: 6 }}>
                  {[[`${earned} / ${badges.length}`, "Badges earned"], [best && best.tier > 0 ? tierStyle(best.tier)?.name || "" : "None yet", "Highest tier"], [String(badges.reduce((a, b) => a + b.history.length, 0)), "Tier ups"]].map(([v, l]) => (
                    <div key={l} style={{ flex: 1, background: G.card, border: `1px solid ${G.border}`, borderRadius: 12, padding: "10px 6px", textAlign: "center" }}>
                      <b style={{ display: "block", fontSize: 16 }}>{v}</b><span style={{ fontSize: 11, color: G.sub }}>{l}</span></div>
                  ))}
                </div>
                {recent.length > 0 && (
                  <div style={sec}>
                    <div style={secH}>Recent tier ups</div>
                    {recent.map((h, i) => {
                      const def = defOf(h.metric); const st = tierStyle(h.tier);
                      return (
                        <button key={i} onClick={() => setOpen(h.metric)} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", background: "none", border: "none", borderBottom: `1px solid ${G.line}`, padding: "8px 0", color: G.text, cursor: "pointer" }}>
                          <span style={{ fontSize: 20 }}>{def.emoji}</span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 13.5 }}>{def.label} reached <b style={{ color: st?.border }}>{st?.name}</b></div>
                            <div style={{ fontSize: 11.5, color: G.sub }}>{fmtDate(h.at)} · pushed over by {nameOf(users[h.userId])}</div>
                          </div>
                          <Av u={users[h.userId]} size={26} />
                        </button>
                      );
                    })}
                  </div>
                )}
                <div style={{ ...secH, marginTop: 16 }}>All badges</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 9 }}>
                  {badges.map(b => <BadgeTile key={b.metric} b={b} onClick={() => setOpen(b.metric)} />)}
                </div>
                <div style={{ fontSize: 11.5, color: G.sub, marginTop: 12 }}>Earned together by everyone in the group, counting each member's cardio from the day they joined.</div>
              </>
            )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Detail({ b, users }: { b: B; users: Record<string, U> }) {
  const router = useRouter();
  const def = defOf(b.metric); const st = tierStyle(b.tier); const { nextThreshold, pct } = progressInfo(def, b.total);
  const nextSt = tierStyle(b.tier + 1);
  const max = b.contributors[0]?.value || 1;
  const sec: React.CSSProperties = { background: G.card, border: `1.5px solid ${G.border}`, borderRadius: 16, padding: "12px 13px", marginTop: 10 };
  const secH: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: G.sub, letterSpacing: ".06em", textTransform: "uppercase", marginBottom: 8 };
  return (
    <div>
      <div style={{ position: "relative", background: b.tier > 0 && st ? st.gradient : "#0D1320", border: `1.5px solid ${b.tier > 0 ? st?.border : G.border}`, borderRadius: 18, padding: 16, overflow: "hidden" }}>
        <div aria-hidden style={{ position: "absolute", top: -30, right: -30, width: 120, height: 120, borderRadius: "50%", background: def.accent, opacity: 0.25, filter: "blur(20px)" }} />
        <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontSize: 44 }}>{def.emoji}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: ".12em", color: b.tier > 0 ? st?.border : G.sub }}>{b.tier > 0 ? `${st?.name} · TIER ${b.tier} OF 8` : "LOCKED"}</div>
            <div style={{ fontSize: 26, fontWeight: 900, color: "#fff" }}>{formatBadgeValue(def, b.total)} <span style={{ fontSize: 13, color: G.soft }}>{def.unit}</span></div>
            <div style={{ fontSize: 12.5, color: G.soft }}>{def.label} · {b.contributors.length} contributor{b.contributors.length === 1 ? "" : "s"}</div>
          </div>
        </div>
        <div style={{ position: "relative", height: 7, borderRadius: 99, background: "rgba(0,0,0,0.4)", overflow: "hidden", marginTop: 12 }}><div style={{ height: "100%", width: `${Math.round(pct * 100)}%`, background: def.accent }} /></div>
        <div style={{ position: "relative", fontSize: 12, color: G.soft, marginTop: 6, fontWeight: 700 }}>
          {nextThreshold === null ? "Max tier reached 🏆" : `${formatBadgeValue(def, nextThreshold - b.total)} ${def.unit} to ${nextSt?.name}`}
        </div>
      </div>

      <div style={sec}>
        <div style={secH}>Tiers & milestones</div>
        {def.thresholds.map((th, i) => {
          const t = i + 1; const ts = tierStyle(t); const h = b.history.find(x => x.tier === t);
          const isNext = t === b.tier + 1;
          return (
            <div key={t} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: t < 8 ? `1px solid ${G.line}` : "none", opacity: h || isNext ? 1 : 0.55 }}>
              <span style={{ width: 34, height: 34, borderRadius: 10, background: h ? ts?.gradient : "#0D1320", border: `1.5px solid ${h ? ts?.border : G.border}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 900, color: "#fff", flexShrink: 0 }}>{t}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: h ? ts?.border : G.text }}>{ts?.name} <span style={{ color: G.sub, fontWeight: 600 }}>· {formatBadgeValue(def, th)} {def.unit}</span></div>
                <div style={{ fontSize: 11.5, color: G.sub }}>
                  {h ? <>Earned {fmtDate(h.at)} · pushed over by <b style={{ color: G.soft }}>{nameOf(users[h.userId])}</b></>
                    : isNext ? `${formatBadgeValue(def, th - b.total)} ${def.unit} to go` : "Locked"}
                </div>
              </div>
              {h ? <Av u={users[h.userId]} size={26} /> : isNext ? <span style={{ fontSize: 11, color: G.light, fontWeight: 800 }}>Next</span> : <span style={{ color: G.sub }}>🔒</span>}
            </div>
          );
        })}
      </div>

      <div style={sec}>
        <div style={secH}>Who contributed · {b.contributors.length}</div>
        {b.contributors.length === 0 ? <div style={{ fontSize: 13, color: G.sub }}>No one has logged toward this badge yet.</div> : b.contributors.map((c, i) => {
          const u = users[c.userId]; const href = profileHref(u?.username, c.userId);
          return (
            <div key={c.userId} onClick={() => href && router.push(href)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: `1px solid ${G.line}`, cursor: "pointer" }}>
              <b style={{ width: 22, textAlign: "center", color: G.sub }}>{i < 3 ? ["🥇", "🥈", "🥉"][i] : i + 1}</b>
              <Av u={u} size={32} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{nameOf(u)}</div>
                <div style={{ height: 5, background: G.line, borderRadius: 9, overflow: "hidden", marginTop: 4 }}><i style={{ display: "block", height: "100%", width: `${Math.round((c.value / max) * 100)}%`, background: i === 0 ? G.gold : def.accent, borderRadius: 9 }} /></div>
              </div>
              <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                <b style={{ fontSize: 13, color: i === 0 ? G.gold : G.light }}>{formatBadgeValue(def, c.value)} {def.unit}</b>
                <div style={{ fontSize: 10.5, color: G.sub }}>{Math.round((c.value / Math.max(1, b.total)) * 100)}% of total</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
