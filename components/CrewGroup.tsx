"use client";
// The accountability group itself (once you're matched): this week's goal,
// everyone's progress (tap a row for their goal + what they logged), the
// group chat, and the rules / leave button. Data comes from crew_get.

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { crewLabel } from "@/lib/crew";
import NameLink from "@/components/NameLink";

const C = {
  green: "#1F5F3F", mint: "#4A9D6E", soft: "#7FBF98", text: "#EEF3F0", sub: "#9DB0A6", faint: "#6C7F72",
  card: "#141B17", card2: "#18211C", row: "#121915", line: "#243329", gold: "#F5A623", red: "#FCA5A5",
  ghost: "rgba(74,157,110,0.16)",
};
const KIND_LABEL: Record<string, string> = { any: "Any workout", lifting: "Lifting", cardio: "Cardio" };
const unit = (kind: string, n: number) => `${kind === "lifting" ? "lifting day" : kind === "cardio" ? "cardio day" : "workout"}${n === 1 ? "" : "s"}`;

export async function crewApi(action: string, payload: any = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const r = await fetch("/api/db", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    body: JSON.stringify({ action, payload: { ...payload, tz: new Date().getTimezoneOffset() } }),
  });
  return r.json().catch(() => ({}));
}

const fmtDay = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const fmtRange = (a: string, b: string) => {
  const o: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", timeZone: "UTC" };
  const f = (x: string) => new Date(x + "T12:00:00Z").toLocaleDateString("en-US", o);
  return `${f(a)} – ${f(b)}`;
};
const daysSince = (ts: string | null) => ts ? Math.floor((Date.now() - Date.parse(ts)) / 86400000) : null;

function Avatar({ u, size = 38 }: { u: any; size?: number }) {
  const name = u?.full_name || u?.username || "?";
  return u?.avatar_url
    ? <img src={u.avatar_url} alt="" style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
    : <div style={{ width: size, height: size, borderRadius: "50%", background: C.green, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: size * 0.36, flexShrink: 0 }}>{name.charAt(0).toUpperCase()}</div>;
}

// ── Set / edit this week's goal ──────────────────────────────────────────────
function GoalCard({ data, onSaved, onCancel }: { data: any; onSaved: () => void; onCancel?: () => void }) {
  const mineRow = (data.members || []).find((m: any) => m.user_id === data.me?.id) || null;
  const current = mineRow?.goal;
  const last = data.lastWeek || {};
  const [n, setN] = useState<number>(current?.target || last.goal?.target || Math.max(1, Math.min(7, last.done || 3)));
  const [kind, setKind] = useState<string>(current?.kind || last.goal?.kind || "any");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const lastDone = Number(last.done || 0);
  const hint = lastDone === 0 ? "Start where it feels doable. You can raise it next week."
    : n > lastDone ? `Last week you did ${lastDone}. Nice step up.`
    : n === lastDone ? `Same as last week (${lastDone}). Steady.`
    : `Last week you did ${lastDone}. An easier week is fine.`;
  const save = async () => {
    setBusy(true); setErr("");
    const r = await crewApi("crew_set_goal", { target: n, kind });
    setBusy(false);
    if (r?.error) { setErr(r.error); return; }
    onSaved();
  };
  const stepBtn: React.CSSProperties = { width: 48, height: 48, borderRadius: "50%", border: `1.5px solid #2E3D33`, background: C.card2, color: C.text, fontSize: 24, cursor: "pointer", lineHeight: 1 };
  return (
    <div style={{ background: C.card, border: `1.5px solid ${C.mint}`, borderRadius: 18, padding: 16, marginTop: 14 }}>
      <div style={{ fontSize: 17, fontWeight: 900 }}>{current ? "Edit this week's goal" : "Set this week's goal"}</div>
      <div style={{ fontSize: 13, color: C.sub, marginTop: 2 }}>Everyone picks their own number. It counts from what you log.</div>
      <div style={{ textAlign: "center", marginTop: 14 }}>
        <div style={{ fontSize: 13, color: C.sub }}>{kind === "any" ? "Workouts" : kind === "lifting" ? "Lifting days" : "Cardio days"} this week</div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 26, margin: "8px 0 4px" }}>
          <button type="button" aria-label="Fewer" style={stepBtn} onClick={() => setN((x) => Math.max(1, x - 1))}>−</button>
          <div style={{ fontSize: 52, fontWeight: 900, lineHeight: 1, minWidth: 40 }}>{n}</div>
          <button type="button" aria-label="More" style={stepBtn} onClick={() => setN((x) => Math.min(7, x + 1))}>+</button>
        </div>
        <div style={{ fontSize: 12.5, color: C.sub }}>{hint}</div>
      </div>
      <div style={{ fontSize: 13, color: C.sub, margin: "14px 0 8px" }}>What counts</div>
      <div style={{ display: "flex", gap: 6 }}>
        {(["any", "lifting", "cardio"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} style={{
            flex: 1, padding: "10px 0", borderRadius: 10, cursor: "pointer", fontSize: 13, fontWeight: 700,
            border: `1.5px solid ${kind === k ? C.mint : C.line}`, background: kind === k ? C.ghost : C.card, color: kind === k ? C.text : C.sub,
          }}>{KIND_LABEL[k]}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 14, padding: 12, borderRadius: 14, background: "rgba(245,166,35,.08)", border: "1px solid rgba(245,166,35,.3)" }}>
        <span aria-hidden>⚠️</span>
        <div style={{ fontSize: 12.5, color: "#E7D3A8", lineHeight: 1.45 }}>2 weeks in a row with no workouts logged moves you out of the group, so the spot goes to someone ready to go.</div>
      </div>
      {err && <div role="alert" style={{ color: C.red, fontSize: 13, marginTop: 10 }}>{err}</div>}
      <button type="button" onClick={save} disabled={busy} style={{ marginTop: 14, width: "100%", border: "none", borderRadius: 14, padding: 14, fontSize: 15, fontWeight: 900, cursor: "pointer", background: C.mint, color: "#0E1A13" }}>
        {busy ? "Saving…" : `Lock in ${n} ${unit(kind, n)}`}
      </button>
      <div style={{ display: "flex", justifyContent: "center", gap: 14, marginTop: 8 }}>
        <span style={{ fontSize: 12, color: C.faint }}>You can change it until Wednesday</span>
        {onCancel && <button type="button" onClick={onCancel} style={{ background: "none", border: "none", color: C.sub, fontSize: 12, fontWeight: 700, cursor: "pointer", padding: 0 }}>Cancel</button>}
      </div>
    </div>
  );
}

// ── One member's row + dropdown ──────────────────────────────────────────────
function MemberRow({ m, meId, open, onToggle, daysLeft }: { m: any; meId: string; open: boolean; onToggle: () => void; daysLeft: number }) {
  const u = m.user || {};
  const name = (u.full_name || u.username || "Member") + (m.user_id === meId ? " (you)" : "");
  const g = m.goal;
  const pct = g ? Math.min(100, Math.round((m.done / g.target) * 100)) : 0;
  const hit = g && m.done >= g.target;
  const idle = daysSince(m.lastLogAt);
  const quiet = m.user_id !== meId && !m.newThisWeek && (idle === null || idle >= 2);
  const note = m.newThisWeek && !g ? "New this week" : !g ? "No goal set yet" : hit ? "Goal hit 🎉" : quiet ? (idle === null ? "No workouts yet" : `Last workout ${idle} days ago`) : "";
  const [nudge, setNudge] = useState<"" | "sending" | "sent">("");
  const doNudge = async (e: React.MouseEvent) => {
    e.stopPropagation(); setNudge("sending");
    await crewApi("crew_nudge", { userId: m.user_id });
    setNudge("sent");
  };
  return (
    <div style={{ border: `1px solid ${C.line}`, borderRadius: 14, marginTop: 8, background: C.row, overflow: "hidden" }}>
      <div role="button" tabIndex={0} aria-expanded={open} onClick={onToggle}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle(); } }}
        style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", cursor: "pointer", minHeight: 60 }}>
        <NameLink username={u.username} userId={m.user_id}><Avatar u={u} /></NameLink>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <NameLink username={u.username} userId={m.user_id} style={{ fontSize: 14.5, fontWeight: 800, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</NameLink>
            <span style={{ fontSize: 14, fontWeight: 800, color: hit ? C.soft : C.text, flexShrink: 0 }}>{g ? `${m.done} / ${g.target}` : `${m.done} / –`}</span>
          </div>
          <div style={{ height: 6, borderRadius: 6, background: C.line, overflow: "hidden", marginTop: 6 }}>
            <div style={{ height: "100%", width: `${pct}%`, borderRadius: 6, background: quiet && !hit ? C.gold : C.mint }} />
          </div>
          {note && <div style={{ fontSize: 11.5, marginTop: 4, color: quiet && !hit ? C.gold : C.sub }}>{note}</div>}
        </div>
        <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={C.sub} strokeWidth="2.5" style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform .2s", flexShrink: 0 }}><path d="M6 9l6 6 6-6" /></svg>
      </div>
      {open && (
        <div style={{ padding: "2px 12px 12px", borderTop: `1px solid #1C2621` }}>
          <div style={{ margin: "10px 0 6px", display: "flex", gap: 6, flexWrap: "wrap" }}>
            {g ? <>
              <span style={{ fontSize: 11.5, padding: "3px 10px", borderRadius: 99, background: C.ghost, color: C.soft, fontWeight: 700 }}>Goal: {g.target} {unit(g.kind, g.target)}</span>
              <span style={{ fontSize: 11.5, padding: "3px 10px", borderRadius: 99, background: C.card2, color: C.sub, fontWeight: 700 }}>{KIND_LABEL[g.kind] || "Any workout"}</span>
            </> : <span style={{ fontSize: 12, color: C.sub }}>Hasn&apos;t set a goal this week yet.</span>}
          </div>
          {g && <div style={{ fontSize: 12, color: C.sub, margin: "4px 0 2px" }}>
            {hit ? "Goal hit this week" : `${g.target - m.done} more to hit the goal`} · {daysLeft} day{daysLeft === 1 ? "" : "s"} left
          </div>}
          {m.days.length ? m.days.map((d: any) => (
            <div key={d.day} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 13, padding: "7px 0", borderBottom: `1px solid #1A231E` }}>
              <span style={{ color: C.sub, flexShrink: 0 }}>{fmtDay(d.day)}</span>
              <span style={{ textAlign: "right" }}>{d.items.join(" · ")}</span>
            </div>
          )) : <div style={{ fontSize: 13, color: C.faint, padding: "8px 0" }}>Nothing logged yet this week</div>}
          {quiet && (
            <button type="button" onClick={doNudge} disabled={!!nudge} style={{ marginTop: 10, width: "100%", border: `1px solid #2E3D33`, background: C.card2, color: C.text, borderRadius: 12, padding: 11, fontSize: 13, fontWeight: 800, cursor: nudge ? "default" : "pointer" }}>
              {nudge === "sent" ? "Nudge sent 👋" : nudge === "sending" ? "Sending…" : `👋 Nudge ${(u.full_name || u.username || "them").split(" ")[0]}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Group chat ───────────────────────────────────────────────────────────────
function CrewChat({ meId }: { meId: string }) {
  const [msgs, setMsgs] = useState<any[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const lastRef = useRef<string>("");
  const load = useCallback(async (initial = false) => {
    const r = await crewApi("crew_messages", initial ? {} : { after: lastRef.current });
    if (!Array.isArray(r?.messages)) return;
    if (r.messages.length) lastRef.current = r.messages[r.messages.length - 1].created_at;
    setMsgs((prev) => {
      if (initial) return r.messages;
      const seen = new Set(prev.map((m) => m.id));
      return [...prev, ...r.messages.filter((m: any) => !seen.has(m.id))];
    });
  }, []);
  useEffect(() => {
    load(true);
    const t = setInterval(() => { if (document.visibilityState === "visible") load(false); }, 8000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { const b = boxRef.current; if (b) b.scrollTop = b.scrollHeight; }, [msgs.length]);
  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true); setErr("");
    const r = await crewApi("crew_send", { body });
    setSending(false);
    if (r?.error) { setErr(r.error); return; }
    setText("");
    load(false);
  };
  return (
    <div style={{ marginTop: 22 }}>
      <div style={{ fontSize: 16, fontWeight: 900, marginBottom: 8 }}>💬 Group chat</div>
      <div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 18, overflow: "hidden" }}>
        <div ref={boxRef} style={{ maxHeight: 420, minHeight: 160, overflowY: "auto", padding: "10px 10px 4px" }}>
          {msgs.length === 0 && <div style={{ textAlign: "center", color: C.faint, fontSize: 13, padding: "40px 10px" }}>Say hi to your crew 👋</div>}
          {msgs.map((m) => {
            if (m.kind === "system") {
              const warn = /moved out|left the group/.test(m.body);
              return <div key={m.id} style={{ fontSize: 12.5, color: warn ? "#E7D3A8" : C.sub, textAlign: "center", background: C.row, border: `1px solid ${warn ? "rgba(245,166,35,.35)" : C.line}`, borderRadius: 12, padding: "8px 10px", margin: "8px 6px", lineHeight: 1.45 }}>{m.body}</div>;
            }
            const mine = m.user_id === meId;
            const u = m.user || {};
            return (
              <div key={m.id} style={{ display: "flex", gap: 8, justifyContent: mine ? "flex-end" : "flex-start", alignItems: "flex-end", margin: "8px 2px" }}>
                {!mine && <NameLink username={u.username} userId={m.user_id}><Avatar u={u} size={28} /></NameLink>}
                <div style={{ maxWidth: "78%" }}>
                  {!mine && <NameLink username={u.username} userId={m.user_id} style={{ fontSize: 11, color: C.sub, fontWeight: 700, marginLeft: 4 }}>{(u.full_name || u.username || "Member").split(" ")[0]}</NameLink>}
                  <div style={{ background: mine ? C.green : C.card2, borderRadius: 14, padding: "9px 12px", fontSize: 14, lineHeight: 1.4, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.body}</div>
                </div>
              </div>
            );
          })}
        </div>
        <div style={{ display: "flex", gap: 8, padding: 10, borderTop: `1px solid ${C.line}` }}>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder="Message your crew"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
            style={{ flex: 1, minWidth: 0, background: C.row, border: `1px solid ${C.line}`, borderRadius: 20, padding: "10px 14px", color: C.text, fontSize: 16, outline: "none", fontFamily: "inherit" }} />
          <button type="button" onClick={send} disabled={sending || !text.trim()} aria-label="Send"
            style={{ width: 42, height: 42, borderRadius: "50%", border: "none", background: text.trim() ? C.mint : C.line, color: "#0E1A13", cursor: text.trim() ? "pointer" : "default", fontSize: 16, flexShrink: 0 }}>➤</button>
        </div>
        {err && <div role="alert" style={{ color: C.red, fontSize: 12, padding: "0 12px 10px" }}>{err}</div>}
      </div>
    </div>
  );
}

export default function CrewGroup({ data, reload }: { data: any; reload: () => void }) {
  const { user } = useAuth();
  const meId = user?.id || "";
  const crew = data.crew;
  const members: any[] = data.members || [];
  const week = data.week || {};
  const me = members.find((m) => m.user_id === meId);
  const [editing, setEditing] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(meId);
  const [leaving, setLeaving] = useState(false);
  const withGoal = members.filter((m) => m.goal);
  const onTrack = members.filter((m) => m.goal && m.done >= m.goal.target).length;
  const daysLeft = Math.max(0, 6 - Number(week.dow || 0));
  const streak = Number(crew?.streak_weeks || 0);
  const showGoal = !me?.goal || editing;

  const leave = async () => {
    if (!confirm("Leave this accountability group? You'll lose access to the chat and everything in it.")) return;
    setLeaving(true);
    await crewApi("crew_leave");
    setLeaving(false);
    reload();
  };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginTop: 4 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: 1.2, color: C.soft, textTransform: "uppercase" }}>Your accountability group</div>
          <h1 style={{ fontSize: 26, fontWeight: 900, margin: "4px 0 2px" }}>{crew.name || `${crewLabel(crew.crew_key)} Crew`}</h1>
          <div style={{ fontSize: 13.5, color: C.sub }}>{members.length} member{members.length === 1 ? "" : "s"}{week.start ? ` · ${fmtRange(week.start, week.end)}` : ""}</div>
        </div>
        <div style={{ textAlign: "center", background: C.card, border: `1px solid ${C.line}`, borderRadius: 14, padding: "8px 14px", flexShrink: 0 }}>
          <div style={{ fontSize: 20 }}>🔥</div>
          <div style={{ fontSize: 15, fontWeight: 900 }}>{streak} wk{streak === 1 ? "" : "s"}</div>
          <div style={{ fontSize: 10, color: C.sub }}>streak</div>
        </div>
      </div>

      {showGoal && <GoalCard data={{ ...data, me: { ...(data.me || {}), id: meId } }} onSaved={() => { setEditing(false); reload(); }} onCancel={me?.goal ? () => setEditing(false) : undefined} />}

      {!showGoal && me?.goal && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 14, padding: "12px 14px", background: C.card, border: `1px solid ${C.line}`, borderRadius: 16 }}>
          <div style={{ fontSize: 14 }}>🎯 Your goal: <b>{me.goal.target} {unit(me.goal.kind, me.goal.target)}</b> · {me.done} done</div>
          {week.canEdit && <button type="button" onClick={() => setEditing(true)} style={{ background: "none", border: `1px solid ${C.line}`, color: C.soft, borderRadius: 10, padding: "6px 12px", fontSize: 12, fontWeight: 800, cursor: "pointer", flexShrink: 0 }}>Edit</button>}
        </div>
      )}

      <div style={{ marginTop: 14, padding: 14, background: C.card, border: `1px solid ${C.line}`, borderRadius: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5 }}>
          <span>Group on track</span>
          <span style={{ color: C.soft, fontWeight: 800 }}>{onTrack} of {members.length}</span>
        </div>
        <div style={{ height: 6, borderRadius: 6, background: C.line, overflow: "hidden", marginTop: 8 }}>
          <div style={{ height: "100%", width: `${members.length ? Math.round((onTrack / members.length) * 100) : 0}%`, background: C.mint }} />
        </div>
        <div style={{ fontSize: 12, color: C.sub, marginTop: 6 }}>
          {withGoal.length < members.length ? `${members.length - withGoal.length} still need to set a goal. ` : ""}Everyone hits their goal → the streak goes to {streak + 1} week{streak + 1 === 1 ? "" : "s"}.
        </div>
      </div>

      <div style={{ marginTop: 6 }}>
        {members.map((m) => (
          <MemberRow key={m.user_id} m={m} meId={meId} daysLeft={daysLeft} open={openRow === m.user_id} onToggle={() => setOpenRow((o) => (o === m.user_id ? null : m.user_id))} />
        ))}
      </div>

      <CrewChat meId={meId} />

      <div style={{ marginTop: 18, padding: 14, borderRadius: 14, background: C.card2, border: `1px solid ${C.line}`, fontSize: 12.5, color: C.sub, lineHeight: 1.55 }}>
        <b style={{ color: C.text }}>How it works:</b> set your goal each week (you can change it through Wednesday). Workouts you log count automatically. When everyone hits their goal, the group streak grows. 2 weeks with no workouts logged moves you out of the group.
      </div>
      <button type="button" onClick={leave} disabled={leaving} style={{ marginTop: 12, background: "none", border: `1px solid ${C.line}`, color: C.sub, borderRadius: 12, padding: "10px 16px", fontWeight: 700, cursor: "pointer", minHeight: 44, fontSize: 13 }}>
        {leaving ? "Leaving…" : "Leave group"}
      </button>
    </div>
  );
}
