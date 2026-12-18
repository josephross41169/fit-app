// Group posts — server side of every gp_* action (called from /api/db with
// the service-role client).
//
// Post types (group_posts.post_type, details in group_posts.meta):
//   post      text and/or photo/video
//   checkin   weekly check-in answer: meta {week, rating 1-5, win, focus}.
//             One per person per week. Only the current week's show; when
//             the next week starts last week's disappear.
//   poll      content = question; meta {options[2-4], ends_at}
//   question  content = question; meta {best_comment_id}
//   recipe    meta {title, prep_min, servings, kcal, protein, carbs, fat,
//             ingredients[], steps[]}; content = optional description
//
// Tables: group_posts, group_post_reactions(post_id,user_id,emoji),
// group_post_comments(id,post_id,user_id,content,media_url,created_at),
// group_poll_votes(post_id,user_id,option_idx).

type Admin = any;
type Push = (uid: string, p: { title: string; body: string; url?: string; tag?: string }) => Promise<void> | void;

export const GP_ACTIONS = new Set([
  "gp_list", "gp_feed", "gp_create", "gp_react", "gp_vote",
  "gp_comments", "gp_comment", "gp_best", "gp_delete_comment",
]);
export const GP_TYPES = ["post", "checkin", "poll", "question", "recipe"] as const;
export const REACTIONS = ["🔥", "💪", "❤️", "👏", "😂"];

const USER = "id,username,full_name,avatar_url";
const POST_SELECT = `*, user:users!group_posts_user_id_fkey(${USER})`;
const isWeek = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (v: any, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: any, lo: number, hi: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : 0; };

async function membership(admin: Admin, groupId: string, uid: string | null) {
  const { data: g } = await admin.from("groups").select("id,name,is_private,created_by").eq("id", groupId).maybeSingle();
  if (!g) return { group: null, member: false };
  if (!uid) return { group: g, member: false };
  if (g.created_by === uid) return { group: g, member: true };
  const { data: m } = await admin.from("group_members").select("user_id").eq("group_id", groupId).eq("user_id", uid).maybeSingle();
  return { group: g, member: !!m };
}

// Only this week's check-ins; everything else.
function weekFilter(q: any, week: string) {
  return q.or(`post_type.is.null,post_type.neq.checkin,meta->>week.eq.${week}`);
}

async function hydrate(admin: Admin, rows: any[], uid: string | null) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const pollIds = rows.filter((r) => r.post_type === "poll").map((r) => r.id);
  const bestIds = rows.map((r) => r.meta?.best_comment_id).filter(Boolean);
  const [rx, cm, votes, best] = await Promise.all([
    admin.from("group_post_reactions").select("post_id,user_id,emoji").in("post_id", ids),
    admin.from("group_post_comments").select("post_id").in("post_id", ids),
    pollIds.length ? admin.from("group_poll_votes").select("post_id,user_id,option_idx").in("post_id", pollIds) : Promise.resolve({ data: [] }),
    bestIds.length ? admin.from("group_post_comments").select(`*, user:users!group_post_comments_user_id_fkey(${USER})`).in("id", bestIds) : Promise.resolve({ data: [] }),
  ]);
  const bestMap = new Map((best.data || []).map((c: any) => [c.id, c]));
  return rows.map((r) => {
    const reactions: Record<string, number> = {};
    let mine: string | null = null;
    (rx.data || []).filter((x: any) => x.post_id === r.id).forEach((x: any) => {
      reactions[x.emoji] = (reactions[x.emoji] || 0) + 1;
      if (uid && x.user_id === uid) mine = x.emoji;
    });
    const out: any = {
      ...r, post_type: r.post_type || "post", meta: r.meta || {},
      reactions, my_reaction: mine,
      comment_count: (cm.data || []).filter((x: any) => x.post_id === r.id).length,
    };
    if (r.post_type === "poll") {
      const v = (votes.data || []).filter((x: any) => x.post_id === r.id);
      const n = (r.meta?.options || []).length;
      out.poll = {
        counts: Array.from({ length: n }, (_, i) => v.filter((x: any) => x.option_idx === i).length),
        total: v.length,
        my_vote: uid ? (v.find((x: any) => x.user_id === uid)?.option_idx ?? null) : null,
      };
    }
    if (r.meta?.best_comment_id) out.best_answer = bestMap.get(r.meta.best_comment_id) || null;
    return out;
  });
}

export async function gpAction(action: string, p: any, uid: string | null, admin: Admin, push: Push): Promise<any> {
  p = p || {};

  // ── List a group's posts ────────────────────────────────────────────────
  if (action === "gp_list") {
    const groupId = String(p.groupId || "");
    const week = isWeek(p.week) ? p.week : "";
    const { group, member } = await membership(admin, groupId, uid);
    if (!group) return { error: "Group not found", status: 404 };
    if (group.is_private && !member) return { posts: [], checkins: [] };
    const type = GP_TYPES.includes(p.type) ? p.type : null;
    const before = typeof p.before === "string" ? p.before : null;

    let q = admin.from("group_posts").select(POST_SELECT).eq("group_id", groupId).order("created_at", { ascending: false }).limit(20);
    q = type === "post" ? q.or("post_type.is.null,post_type.eq.post") : type && type !== "checkin" ? q.eq("post_type", type) : q.or("post_type.is.null,post_type.neq.checkin");
    if (before) q = q.lt("created_at", before);
    const [postsRes, checkRes] = await Promise.all([
      type === "checkin" ? Promise.resolve({ data: [] }) : q,
      week && !before
        ? admin.from("group_posts").select(POST_SELECT).eq("group_id", groupId).eq("post_type", "checkin").eq("meta->>week", week).order("created_at", { ascending: true })
        : Promise.resolve({ data: [] }),
    ]);
    const [posts, checkins] = await Promise.all([hydrate(admin, postsRes.data || [], uid), hydrate(admin, checkRes.data || [], uid)]);
    return { posts, checkins, member, more: (postsRes.data || []).length === 20 };
  }

  // ── Posts from my groups, for the home timeline ─────────────────────────
  if (action === "gp_feed") {
    if (!uid) return { posts: [] };
    const week = isWeek(p.week) ? p.week : "";
    const [{ data: mem }, { data: own }] = await Promise.all([
      admin.from("group_members").select("group_id").eq("user_id", uid),
      admin.from("groups").select("id").eq("created_by", uid),
    ]);
    const ids = Array.from(new Set([...(mem || []).map((m: any) => m.group_id), ...(own || []).map((g: any) => g.id)]));
    if (!ids.length) return { posts: [] };
    const since = new Date(Date.now() - 14 * 86400000).toISOString();
    let q = admin.from("group_posts").select(`${POST_SELECT}, group:groups(id,name)`).in("group_id", ids).gte("created_at", since)
      .order("created_at", { ascending: false }).limit(40);
    q = week ? weekFilter(q, week) : q.or("post_type.is.null,post_type.neq.checkin");
    const { data } = await q;
    return { posts: await hydrate(admin, data || [], uid) };
  }

  if (!uid) return { error: "Please sign in again.", status: 401 };

  // ── Create ──────────────────────────────────────────────────────────────
  if (action === "gp_create") {
    const groupId = String(p.groupId || "");
    const { group, member } = await membership(admin, groupId, uid);
    if (!group) return { error: "Group not found", status: 404 };
    if (!member) return { error: "Join the group to post.", status: 403 };
    const type = GP_TYPES.includes(p.type) ? p.type : "post";
    const content = str(p.content, 3000);
    const media_url = typeof p.media_url === "string" && /^https:\/\//.test(p.media_url) ? p.media_url : null;
    const media_type = p.media_type === "video" ? "video" : media_url ? "photo" : null;
    const m = p.meta || {};
    let meta: any = {};

    if (type === "post" || type === "question") {
      if (!content && !media_url) return { error: type === "question" ? "Write your question." : "Write something or add a photo.", status: 400 };
    } else if (type === "checkin") {
      if (!isWeek(m.week)) return { error: "Missing week.", status: 400 };
      meta = { week: m.week, rating: num(m.rating, 1, 5) || 3, win: str(m.win, 300), focus: str(m.focus, 300) };
      if (!meta.win && !meta.focus && !content && !media_url) return { error: "Share a win or what you're working on.", status: 400 };
      // One check-in per person per week — a second one updates the first.
      const { data: prev } = await admin.from("group_posts").select("id").eq("group_id", groupId).eq("user_id", uid).eq("post_type", "checkin").eq("meta->>week", m.week).maybeSingle();
      if (prev) {
        const { data } = await admin.from("group_posts").update({ content, media_url: media_url || null, media_type, meta }).eq("id", prev.id).select(POST_SELECT).single();
        return { post: (await hydrate(admin, data ? [data] : [], uid))[0] || null, updated: true };
      }
    } else if (type === "poll") {
      const options = (Array.isArray(m.options) ? m.options : []).map((o: any) => str(o, 80)).filter(Boolean).slice(0, 4);
      if (!content) return { error: "Write the poll question.", status: 400 };
      if (options.length < 2) return { error: "Add at least 2 options.", status: 400 };
      const days = [1, 3, 7].includes(Number(m.days)) ? Number(m.days) : 3;
      meta = { options, ends_at: new Date(Date.now() + days * 86400000).toISOString() };
    } else if (type === "recipe") {
      const title = str(m.title, 120);
      if (!title) return { error: "Give the recipe a name.", status: 400 };
      const list = (v: any, n: number) => (Array.isArray(v) ? v : String(v || "").split("\n")).map((x: any) => str(x, 200)).filter(Boolean).slice(0, n);
      meta = {
        title, prep_min: num(m.prep_min, 0, 600), servings: num(m.servings, 0, 50),
        kcal: num(m.kcal, 0, 5000), protein: num(m.protein, 0, 500), carbs: num(m.carbs, 0, 800), fat: num(m.fat, 0, 400),
        ingredients: list(m.ingredients, 40), steps: list(m.steps, 25),
      };
    }

    const { data, error } = await admin.from("group_posts").insert({ group_id: groupId, user_id: uid, content, media_url, media_type, post_type: type, meta })
      .select(POST_SELECT).single();
    if (error) return { error: error.message, status: 500 };
    return { post: (await hydrate(admin, [data], uid))[0] };
  }

  // Everything below acts on one existing post.
  const postId = String(p.postId || "");
  const { data: post } = await admin.from("group_posts").select("id,group_id,user_id,post_type,meta,content").eq("id", postId).maybeSingle();
  if (!post) return { error: "That post was deleted.", status: 404 };
  const { group, member } = await membership(admin, post.group_id, uid);
  if (group?.is_private && !member) return { error: "Join the group first.", status: 403 };

  if (action === "gp_comments") {
    const { data } = await admin.from("group_post_comments").select(`*, user:users!group_post_comments_user_id_fkey(${USER})`)
      .eq("post_id", postId).order("created_at", { ascending: true }).limit(200);
    return { comments: data || [] };
  }

  if (!member) return { error: "Join the group first.", status: 403 };

  if (action === "gp_react") {
    const emoji = REACTIONS.includes(p.emoji) ? p.emoji : null;
    if (!emoji) await admin.from("group_post_reactions").delete().eq("post_id", postId).eq("user_id", uid);
    else await admin.from("group_post_reactions").upsert({ post_id: postId, user_id: uid, emoji }, { onConflict: "post_id,user_id" });
    return { post: (await hydrate(admin, [(await admin.from("group_posts").select(POST_SELECT).eq("id", postId).single()).data], uid))[0] };
  }

  if (action === "gp_vote") {
    if (post.post_type !== "poll") return { error: "Not a poll.", status: 400 };
    if (post.meta?.ends_at && Date.parse(post.meta.ends_at) < Date.now()) return { error: "This poll has ended.", status: 400 };
    const idx = Number(p.option);
    if (!Number.isInteger(idx) || idx < 0 || idx >= (post.meta?.options || []).length) return { error: "Pick an option.", status: 400 };
    await admin.from("group_poll_votes").upsert({ post_id: postId, user_id: uid, option_idx: idx }, { onConflict: "post_id,user_id" });
    return { post: (await hydrate(admin, [(await admin.from("group_posts").select(POST_SELECT).eq("id", postId).single()).data], uid))[0] };
  }

  if (action === "gp_comment") {
    const content = str(p.content, 1500);
    const media_url = typeof p.media_url === "string" && /^https:\/\//.test(p.media_url) ? p.media_url : null;
    if (!content && !media_url) return { error: "Write something first.", status: 400 };
    const { data, error } = await admin.from("group_post_comments").insert({ post_id: postId, user_id: uid, content, media_url })
      .select(`*, user:users!group_post_comments_user_id_fkey(${USER})`).single();
    if (error) return { error: error.message, status: 500 };
    if (post.user_id !== uid) {
      const who = data?.user?.full_name || data?.user?.username || "Someone";
      const what = post.post_type === "question" ? "answered your question" : post.post_type === "checkin" ? "commented on your check-in" : "commented on your post";
      try { await push(post.user_id, { title: `${who} ${what}`, body: content.slice(0, 120) || "📷 Photo", url: `/groups/${post.group_id}`, tag: `gp-${postId}` }); } catch {}
    }
    return { comment: data };
  }

  if (action === "gp_best") {
    if (post.post_type !== "question" || post.user_id !== uid) return { error: "Only the person who asked can pick the best answer.", status: 403 };
    const cid = p.commentId ? String(p.commentId) : null;
    if (cid) {
      const { data: c } = await admin.from("group_post_comments").select("id,user_id").eq("id", cid).eq("post_id", postId).maybeSingle();
      if (!c) return { error: "That answer was deleted.", status: 404 };
      if (c.user_id !== uid) try { await push(c.user_id, { title: "Your answer was picked as the best 🏆", body: String(post.content || "").slice(0, 120), url: `/groups/${post.group_id}`, tag: `gp-best-${postId}` }); } catch {}
    }
    const meta = { ...(post.meta || {}), best_comment_id: cid };
    await admin.from("group_posts").update({ meta }).eq("id", postId);
    return { post: (await hydrate(admin, [(await admin.from("group_posts").select(POST_SELECT).eq("id", postId).single()).data], uid))[0] };
  }

  if (action === "gp_delete_comment") {
    const cid = String(p.commentId || "");
    const { data: c } = await admin.from("group_post_comments").select("id,user_id").eq("id", cid).eq("post_id", postId).maybeSingle();
    if (!c) return { ok: true };
    if (c.user_id !== uid && post.user_id !== uid) return { error: "You can only delete your own comments.", status: 403 };
    await admin.from("group_post_comments").delete().eq("id", cid);
    if (post.meta?.best_comment_id === cid) await admin.from("group_posts").update({ meta: { ...post.meta, best_comment_id: null } }).eq("id", postId);
    return { ok: true };
  }

  return { error: "Unknown action", status: 400 };
}
