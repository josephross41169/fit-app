// Accountability groups ("crews") — server side of every crew_* action.
// Called from /api/db with the service-role client. Tables:
//   crews(id, crew_key, focus, cardio_type, name, status, created_at,
//         streak_weeks, last_scored_week)
//   crew_members(crew_id, user_id, joined_at, left_at)
//   crew_goals(crew_id, user_id, week_start, target, kind, created_at, updated_at)
//   crew_messages(id, crew_id, user_id, kind 'user'|'system', body, created_at)
//
// How a crew works:
// • Each week (Mon–Sun) every member sets their own goal: 1–7 workout days,
//   counting any workout, only lifting, or only cardio. Editable through
//   Wednesday. Progress counts itself from activity_logs.
// • Group chat. System messages post goals, joins, leaves and removals.
// • Week rolls over → last week is scored: everyone hit their goal → the
//   group streak goes up, otherwise it resets. Recap goes to chat + push.
// • 2 weeks with no workouts logged → moved out (fresh slate: they lose
//   access, and whoever replaces them sees nothing from before they joined).
//   The open spot is filled from people waiting with the same focus.

import * as CREW from "@/lib/crew";

type Admin = any;
type Push = (uid: string, p: { title: string; body: string; url?: string; tag?: string }) => Promise<void> | void;

const DAY = 86400000;
const CONNECT_URL = "/rivals";
const KINDS = ["any", "lifting", "cardio"] as const;
type Kind = typeof KINDS[number];

// ── Week math (Mon–Sun) in the caller's time zone ───────────────────────────
// tz = minutes from Date.getTimezoneOffset() (UTC − local).
function weekOf(now: number, tz: number) {
  const local = new Date(now - tz * 60000);
  const dow = (local.getUTCDay() + 6) % 7;             // 0 = Monday
  const startLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - dow * DAY;
  const startUtc = startLocal + tz * 60000;
  const iso = new Date(startLocal).toISOString().slice(0, 10);
  return { start: iso, startUtc, endUtc: startUtc + 7 * DAY, dow };
}
const isoAdd = (iso: string, days: number) => new Date(Date.parse(iso + "T00:00:00Z") + days * DAY).toISOString().slice(0, 10);
const localDayKey = (ts: string, tz: number) => new Date(Date.parse(ts) - tz * 60000).toISOString().slice(0, 10);

function isLifting(l: any) { return Array.isArray(l.exercises) && l.exercises.length > 0; }
function isCardio(l: any) { return Array.isArray(l.cardio) && l.cardio.length > 0; }
function counts(l: any, kind: Kind) {
  if (kind === "lifting") return isLifting(l) || (!isCardio(l) && !!l.muscle_groups?.length);
  if (kind === "cardio") return isCardio(l);
  return true;
}
function summarize(l: any): string {
  const c = Array.isArray(l.cardio) ? l.cardio : [];
  if (c.length && !(Array.isArray(l.exercises) && l.exercises.length)) {
    const x = c[0] || {};
    const t = String(x.type || "Cardio").toLowerCase();
    const mi = parseFloat(String(x.distance ?? x.miles ?? "")) || 0;
    const mins = parseFloat(String(x.duration ?? "")) || 0;
    return mi ? `${+mi.toFixed(1)} mi ${t}` : mins ? `${Math.round(mins)} min ${t}` : (x.type || "Cardio");
  }
  const mg: string[] = Array.isArray(l.muscle_groups) ? l.muscle_groups : [];
  if (mg.length) return mg.slice(0, 3).map((m) => m.charAt(0).toUpperCase() + m.slice(1)).join(" & ");
  const ex = Array.isArray(l.exercises) ? l.exercises : [];
  if (ex.length) return `${ex.length} exercise${ex.length === 1 ? "" : "s"}`;
  return l.workout_type ? String(l.workout_type) : "Workout";
}
const firstName = (u: any) => String(u?.full_name || u?.username || "Someone").split(" ")[0];

export const CREW_ACTIONS = new Set([
  "crew_get", "crew_join_pool", "crew_set_goal", "crew_messages", "crew_send", "crew_nudge", "crew_leave",
]);

export async function crewAction(action: string, payload: any, cid: string, admin: Admin, push: Push) {
  const p = payload || {};
  const tz = Number.isFinite(Number(p.tz)) ? Math.max(-840, Math.min(840, Number(p.tz))) : 0;
  const now = Date.now();
  const week = weekOf(now, tz);

  const sys = async (crewId: string, body: string) => {
    try { await admin.from("crew_messages").insert({ crew_id: crewId, user_id: null, kind: "system", body }); } catch {}
  };
  const notify = async (uids: string[], crewId: string, type: string, body: string, fromId: string, opts: { row?: boolean } = {}) => {
    for (const uid of uids) {
      if (opts.row !== false) {
        try { await admin.from("notifications").insert({ user_id: uid, from_user_id: fromId, type, reference_id: crewId, body, read: false }); } catch {}
      }
      try { await push(uid, { title: "Livelee", body, url: CONNECT_URL, tag: `crew:${crewId}:${type}` }); } catch {}
    }
  };
  const activeMembers = async (crewId: string) => {
    const { data } = await admin.from("crew_members").select("user_id, joined_at").eq("crew_id", crewId).is("left_at", null);
    return (data || []) as { user_id: string; joined_at: string }[];
  };
  const myMembership = async () => {
    const { data } = await admin.from("crew_members").select("crew_id, joined_at, crews!inner(status)")
      .eq("user_id", cid).is("left_at", null).eq("crews.status", "active").limit(1);
    return (data && data[0]) ? { crewId: data[0].crew_id as string, joinedAt: data[0].joined_at as string } : null;
  };
  const addMember = async (crewId: string, uid: string) => {
    // Upsert so someone matched back into a crew they once left starts fresh.
    await admin.from("crew_members").upsert({ crew_id: crewId, user_id: uid, joined_at: new Date().toISOString(), left_at: null }, { onConflict: "crew_id,user_id" });
  };

  // Fill open spots from people waiting with the same answers.
  const refill = async (crewId: string) => {
    const { data: crew } = await admin.from("crews").select("id, crew_key, focus, cardio_type").eq("id", crewId).maybeSingle();
    if (!crew) return;
    const mem = await activeMembers(crewId);
    let room = CREW.CREW_MAX - mem.length;
    if (room <= 0) return;
    let q = admin.from("users").select("id, full_name, username, city, created_at").eq("crew_opt_in", true).eq("crew_focus", crew.focus).limit(40);
    if (crew.focus === "cardio") q = q.eq("crew_cardio_type", crew.cardio_type || "other");
    const { data: pool } = await q;
    const ids = (pool || []).map((u: any) => u.id).filter((id: string) => !mem.some((m) => m.user_id === id));
    if (!ids.length) return;
    const { data: inCrews } = await admin.from("crew_members").select("user_id, crews!inner(status)").in("user_id", ids).is("left_at", null).eq("crews.status", "active");
    const busy = new Set((inCrews || []).map((m: any) => m.user_id));
    const free = (pool || []).filter((u: any) => ids.includes(u.id) && !busy.has(u.id))
      .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)));
    const label = CREW.crewLabel(crew.crew_key);
    for (const u of free) {
      if (room <= 0) break;
      await addMember(crewId, u.id);
      room--;
      await sys(crewId, `${firstName(u)} joined the group. Say hi! 👋`);
      await notify([u.id], crewId, "crew_matched", `You're in a ${label} accountability group! Meet your crew 🤝`, u.id);
      await notify(mem.map((m) => m.user_id), crewId, "crew_matched", `${u.full_name || "Someone new"} joined your ${label} crew 👋`, u.id);
    }
  };

  // Weekly scoring + inactivity. Runs whenever a member opens the group; the
  // conditional update makes sure only one request scores a given week.
  const maintain = async (crewId: string) => {
    const { data: crew } = await admin.from("crews").select("*").eq("id", crewId).maybeSingle();
    if (!crew) return;

    if (crew.last_scored_week !== week.start) {
      const { data: claimed } = await admin.from("crews").update({ last_scored_week: week.start })
        .eq("id", crewId).or(`last_scored_week.is.null,last_scored_week.neq.${week.start}`).select("id");
      if (claimed && claimed.length && crew.last_scored_week) {
        const prev = isoAdd(week.start, -7);
        const prevStart = week.startUtc - 7 * DAY;
        const mem = await activeMembers(crewId);
        // Only people who were in the group for that whole week are scored.
        const scored = mem.filter((m) => Date.parse(m.joined_at) <= prevStart);
        const { data: goals } = await admin.from("crew_goals").select("user_id, target, kind").eq("crew_id", crewId).eq("week_start", prev);
        const ids = scored.map((m) => m.user_id);
        const { data: logs } = ids.length ? await admin.from("activity_logs")
          .select("user_id, logged_at, exercises, cardio, muscle_groups").eq("log_type", "workout").in("user_id", ids)
          .gte("logged_at", new Date(prevStart).toISOString()).lt("logged_at", new Date(week.startUtc).toISOString()) : { data: [] as any[] };
        let hit = 0;
        for (const m of scored) {
          const g = (goals || []).find((x: any) => x.user_id === m.user_id);
          if (!g) continue;
          const days = new Set((logs || []).filter((l: any) => l.user_id === m.user_id && counts(l, g.kind)).map((l: any) => localDayKey(l.logged_at, tz)));
          if (days.size >= g.target) hit++;
        }
        const all = scored.length > 0 && hit === scored.length;
        const streak = all ? (crew.streak_weeks || 0) + 1 : 0;
        await admin.from("crews").update({ streak_weeks: streak }).eq("id", crewId);
        if (scored.length) {
          const recap = all
            ? `Last week: everyone hit their goal! 🔥 Streak: ${streak} week${streak === 1 ? "" : "s"}.`
            : `Last week: ${hit} of ${scored.length} hit their goal. The streak starts over this week.`;
          await sys(crewId, recap);
          if ([4, 8, 12, 26, 52].includes(streak)) await sys(crewId, `🏆 ${streak}-week streak! This crew shows up.`);
          await notify(mem.map((m) => m.user_id), crewId, "crew_recap", `Weekly recap for ${crew.name || "your crew"}: ${recap}`, cid, { row: true });
        }
        await sys(crewId, "New week 🎯 Set your goal by Wednesday.");
      } else if (claimed && claimed.length) {
        await sys(crewId, "New week 🎯 Set your goal by Wednesday.");
      }
    }

    // Inactivity: no workout in 14 days (and in the group at least 14 days).
    const mem = await activeMembers(crewId);
    const cutoff = now - 14 * DAY;
    const old = mem.filter((m) => Date.parse(m.joined_at) < cutoff);
    if (!old.length) return;
    const { data: recent } = await admin.from("activity_logs").select("user_id").eq("log_type", "workout")
      .in("user_id", old.map((m) => m.user_id)).gte("logged_at", new Date(cutoff).toISOString());
    const active = new Set((recent || []).map((r: any) => r.user_id));
    const gone = old.filter((m) => !active.has(m.user_id));
    if (!gone.length) return;
    const { data: us } = await admin.from("users").select("id, full_name, username").in("id", gone.map((g) => g.user_id));
    for (const g of gone) {
      const u = (us || []).find((x: any) => x.id === g.user_id);
      await admin.from("crew_members").update({ left_at: new Date().toISOString() }).eq("crew_id", crewId).eq("user_id", g.user_id).is("left_at", null);
      await admin.from("users").update({ crew_opt_in: false }).eq("id", g.user_id);
      await sys(crewId, `${firstName(u)} was moved out after 2 weeks with no workouts logged. A new member will join soon.`);
      await notify([g.user_id], crewId, "crew_removed", `You were moved out of ${crew.name || "your crew"} after 2 weeks without a workout. Jump back in anytime from Connect.`, g.user_id);
    }
    await refill(crewId);
  };

  // ── crew_join_pool ────────────────────────────────────────────────────────
  if (action === "crew_join_pool") {
    const cur = await myMembership();
    if (cur) return { crewId: cur.crewId, already: true };
    const { data: me } = await admin.from("users").select("id, full_name, username, city, crew_opt_in, crew_focus, crew_cardio_type").eq("id", cid).maybeSingle();
    if (!me?.crew_opt_in) return { waiting: false, optedIn: false };
    const key = CREW.crewKey(me.crew_focus, me.crew_cardio_type);
    if (!key) return { waiting: false, optedIn: false };
    const label = CREW.crewLabel(key);

    // 1) An open crew with the same key and room (newest first).
    const { data: open } = await admin.from("crews").select("id").eq("crew_key", key).eq("status", "active").order("created_at", { ascending: false }).limit(20);
    for (const c of open || []) {
      const mem = await activeMembers(c.id);
      if (mem.length > 0 && mem.length < CREW.CREW_MAX) {
        await addMember(c.id, cid);
        await sys(c.id, `${firstName(me)} joined the group. Say hi! 👋`);
        await notify([cid], c.id, "crew_matched", `You're in a ${label} accountability group! Meet your crew 🤝`, cid);
        await notify(mem.map((m) => m.user_id), c.id, "crew_matched", `${me.full_name || "Someone new"} joined your ${label} crew 👋`, cid);
        return { crewId: c.id, joined: "existing" };
      }
    }

    // 2) Everyone else waiting with the same answers (not already in a crew).
    let q = admin.from("users").select("id, city, created_at").eq("crew_opt_in", true).eq("crew_focus", me.crew_focus).neq("id", cid).limit(60);
    if (me.crew_focus === "cardio") q = q.eq("crew_cardio_type", me.crew_cardio_type || "other");
    const { data: pool } = await q;
    const poolIds = (pool || []).map((u: any) => u.id);
    let busy = new Set<string>();
    if (poolIds.length) {
      const { data: inCrews } = await admin.from("crew_members").select("user_id, crews!inner(status)").in("user_id", poolIds).is("left_at", null).eq("crews.status", "active");
      busy = new Set((inCrews || []).map((m: any) => m.user_id));
    }
    const myCity = String(me.city || "").split(",")[0].trim().toLowerCase();
    const free = (pool || []).filter((u: any) => !busy.has(u.id)).sort((a: any, b: any) => {
      const ac = myCity && String(a.city || "").toLowerCase().startsWith(myCity) ? 0 : 1;
      const bc = myCity && String(b.city || "").toLowerCase().startsWith(myCity) ? 0 : 1;
      return ac - bc || String(a.created_at).localeCompare(String(b.created_at));
    });
    if (free.length + 1 < CREW.CREW_MIN) return { waiting: true };

    const picks = [cid, ...free.slice(0, CREW.CREW_MAX - 1).map((u: any) => u.id)];
    const { data: crew, error: cErr } = await admin.from("crews").insert({
      crew_key: key, focus: me.crew_focus, cardio_type: me.crew_focus === "cardio" ? (me.crew_cardio_type || "other") : null,
      name: `${label} Crew`, status: "active", last_scored_week: week.start,
    }).select("id").single();
    if (cErr || !crew) return { error: cErr?.message || "Could not create crew", status: 500 };
    await admin.from("crew_members").insert(picks.map((uid) => ({ crew_id: crew.id, user_id: uid })));
    await sys(crew.id, `Welcome to your ${label} crew! 🤝 Each week, set your own goal and cheer each other on. Heads up: 2 weeks with no workouts logged moves you out of the group.`);
    await notify(picks, crew.id, "crew_matched", `You've been matched with a ${label} accountability group! Meet your crew 🤝`, cid);
    return { crewId: crew.id, joined: "new", size: picks.length };
  }

  // Everything below needs an active crew.
  const { data: meRow } = await admin.from("users").select("crew_opt_in, crew_focus, crew_cardio_type, full_name, username").eq("id", cid).maybeSingle();
  const mine = await myMembership();
  if (action === "crew_get" && !mine) return { crew: null, members: [], me: meRow };
  if (!mine) return { error: "You're not in an accountability group.", status: 400 };
  const crewId = mine.crewId;

  // ── crew_get ──────────────────────────────────────────────────────────────
  if (action === "crew_get") {
    await maintain(crewId);
    const still = await myMembership();
    if (!still) return { crew: null, members: [], me: { ...meRow, crew_opt_in: false }, removed: true };
    const { data: crew } = await admin.from("crews").select("*").eq("id", crewId).maybeSingle();
    const mem = await activeMembers(crewId);
    const ids = mem.map((m) => m.user_id);
    const [{ data: us }, { data: goals }, { data: lastGoals }, { data: logs }, { data: lastLogs }] = await Promise.all([
      admin.from("users").select("id, username, full_name, avatar_url, city").in("id", ids),
      admin.from("crew_goals").select("user_id, target, kind").eq("crew_id", crewId).eq("week_start", week.start),
      admin.from("crew_goals").select("user_id, target, kind").eq("crew_id", crewId).eq("week_start", isoAdd(week.start, -7)).eq("user_id", cid),
      admin.from("activity_logs").select("id, user_id, logged_at, exercises, cardio, muscle_groups, workout_type").eq("log_type", "workout").in("user_id", ids)
        .gte("logged_at", new Date(week.startUtc).toISOString()).lt("logged_at", new Date(week.endUtc).toISOString()).order("logged_at", { ascending: true }),
      admin.from("activity_logs").select("user_id, logged_at").eq("log_type", "workout").in("user_id", ids)
        .gte("logged_at", new Date(now - 21 * DAY).toISOString()).order("logged_at", { ascending: false }),
    ]);
    // My own count last week, to suggest a goal.
    const { data: myLast } = await admin.from("activity_logs").select("logged_at").eq("log_type", "workout").eq("user_id", cid)
      .gte("logged_at", new Date(week.startUtc - 7 * DAY).toISOString()).lt("logged_at", new Date(week.startUtc).toISOString());
    const members = mem.map((m) => {
      const g = (goals || []).find((x: any) => x.user_id === m.user_id) || null;
      const kind: Kind = (g?.kind as Kind) || "any";
      const mine = (logs || []).filter((l: any) => l.user_id === m.user_id);
      const byDay = new Map<string, string[]>();
      mine.filter((l: any) => counts(l, kind)).forEach((l: any) => {
        const k = localDayKey(l.logged_at, tz);
        byDay.set(k, [...(byDay.get(k) || []), summarize(l)]);
      });
      const last = (lastLogs || []).find((l: any) => l.user_id === m.user_id)?.logged_at || null;
      return {
        user_id: m.user_id, joined_at: m.joined_at,
        user: (us || []).find((u: any) => u.id === m.user_id) || null,
        goal: g, done: byDay.size,
        days: Array.from(byDay.entries()).map(([day, items]) => ({ day, items })),
        lastLogAt: last,
        newThisWeek: Date.parse(m.joined_at) > week.startUtc,
      };
    });
    return {
      crew, members, me: meRow, myJoinedAt: mine.joinedAt,
      week: { start: week.start, end: isoAdd(week.start, 6), dow: week.dow, canEdit: week.dow <= 2 },
      lastWeek: { goal: (lastGoals || [])[0] || null, done: new Set((myLast || []).map((l: any) => localDayKey(l.logged_at, tz))).size },
    };
  }

  // ── crew_set_goal { target 1–7, kind } ─────────────────────────────────────
  if (action === "crew_set_goal") {
    const target = Math.round(Number(p.target));
    const kind: Kind = KINDS.includes(p.kind) ? p.kind : "any";
    if (!(target >= 1 && target <= 7)) return { error: "Pick between 1 and 7 workouts.", status: 400 };
    const { data: existing } = await admin.from("crew_goals").select("target, kind").eq("crew_id", crewId).eq("user_id", cid).eq("week_start", week.start).maybeSingle();
    if (existing && week.dow > 2) return { error: "Goals lock after Wednesday. You can set a new one Monday.", status: 400 };
    const { error } = await admin.from("crew_goals").upsert({
      crew_id: crewId, user_id: cid, week_start: week.start, target, kind, updated_at: new Date().toISOString(),
    }, { onConflict: "crew_id,user_id,week_start" });
    if (error) return { error: error.message, status: 500 };
    const what = kind === "any" ? "workout" : kind === "lifting" ? "lifting day" : "cardio day";
    const n = `${target} ${what}${target === 1 ? "" : "s"}`;
    if (!existing) await sys(crewId, `${firstName(meRow)} set a goal of ${n} 🎯`);
    else if (existing.target !== target || existing.kind !== kind) await sys(crewId, `${firstName(meRow)} changed their goal to ${n}`);
    return { ok: true };
  }

  // ── crew_messages { after? } — only what was posted since you joined ──────
  if (action === "crew_messages") {
    let q = admin.from("crew_messages").select("id, user_id, kind, body, created_at").eq("crew_id", crewId)
      .gte("created_at", mine.joinedAt).order("created_at", { ascending: false }).limit(150);
    if (typeof p.after === "string" && p.after) q = q.gt("created_at", p.after);
    const { data, error } = await q;
    if (error) return { error: error.message, status: 500 };
    const rows = (data || []).reverse();
    const ids = Array.from(new Set(rows.map((r: any) => r.user_id).filter(Boolean)));
    const { data: us } = ids.length ? await admin.from("users").select("id, username, full_name, avatar_url").in("id", ids) : { data: [] as any[] };
    return { messages: rows.map((r: any) => ({ ...r, user: (us || []).find((u: any) => u.id === r.user_id) || null })) };
  }

  // ── crew_send { body } ─────────────────────────────────────────────────────
  if (action === "crew_send") {
    const body = String(p.body || "").trim().slice(0, 1000);
    if (!body) return { error: "Type a message first.", status: 400 };
    const { data, error } = await admin.from("crew_messages").insert({ crew_id: crewId, user_id: cid, kind: "user", body }).select("id, created_at").single();
    if (error) return { error: error.message, status: 500 };
    const others = (await activeMembers(crewId)).map((m) => m.user_id).filter((id) => id !== cid);
    const { data: crew } = await admin.from("crews").select("name").eq("id", crewId).maybeSingle();
    for (const uid of others) {
      try { await push(uid, { title: crew?.name || "Your crew", body: `${firstName(meRow)}: ${body.slice(0, 120)}`, url: CONNECT_URL, tag: `crew-chat:${crewId}` }); } catch {}
    }
    return { ok: true, id: data.id, created_at: data.created_at };
  }

  // ── crew_nudge { userId } — once a day per person ─────────────────────────
  if (action === "crew_nudge") {
    const uid = String(p.userId || "");
    if (!uid || uid === cid) return { error: "Pick someone to nudge.", status: 400 };
    const mem = await activeMembers(crewId);
    if (!mem.some((m) => m.user_id === uid)) return { error: "They're not in your group.", status: 400 };
    const since = new Date(now - DAY).toISOString();
    const { data: dup } = await admin.from("notifications").select("id").eq("type", "crew_nudge").eq("user_id", uid).eq("from_user_id", cid).gte("created_at", since).limit(1);
    if (dup && dup.length) return { ok: true, already: true };
    await notify([uid], crewId, "crew_nudge", `${firstName(meRow)} nudged you: your crew is waiting on you 💪`, cid);
    return { ok: true };
  }

  // ── crew_leave ────────────────────────────────────────────────────────────
  if (action === "crew_leave") {
    await admin.from("crew_members").update({ left_at: new Date().toISOString() }).eq("crew_id", crewId).eq("user_id", cid).is("left_at", null);
    await admin.from("users").update({ crew_opt_in: false }).eq("id", cid);
    await sys(crewId, `${firstName(meRow)} left the group.`);
    await refill(crewId);
    return { ok: true };
  }

  return { error: "Unknown action", status: 400 };
}
