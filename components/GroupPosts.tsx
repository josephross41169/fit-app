"use client";
// Group posts: composer (post / poll / question / recipe), filters, the
// pinned weekly check-in, and the post cards. GroupPostCard is also used on
// the home timeline for posts from groups you're in.
// Server side: lib/groupPostsServer.ts (gp_* actions on /api/db).

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { compressImage } from "@/lib/compressImage";
import { uploadPhoto } from "@/lib/uploadPhoto";
import { uploadPhotoDirect } from "@/lib/uploadPhotoDirect";
import { ImagePresets } from "@/lib/imageUrls";
import NameLink from "@/components/NameLink";
import PostDeleteMenu from "@/components/PostDeleteMenu";

const C = {
  card: "#161D19", line: "#2A1F45", field: "#160F28", text: "#F0F0F0", sub: "#9CA3AF",
  mint: "#4A9D6E", green: "#1F5F3F", gold: "#F5A623",
};
const REACTIONS = ["🔥", "💪", "❤️", "👏", "😂"];
const TYPES = [
  { id: "post", label: "Post", icon: "✏️" },
  { id: "checkin", label: "Weekly check-in", icon: "📅" },
  { id: "poll", label: "Poll", icon: "📊" },
  { id: "question", label: "Question", icon: "❓" },
  { id: "recipe", label: "Recipe", icon: "🍳" },
] as const;
const FILTERS = [{ id: "all", label: "All" }, { id: "post", label: "Posts" }, { id: "checkin", label: "Check-ins" }, { id: "poll", label: "Polls" }, { id: "question", label: "Questions" }, { id: "recipe", label: "Recipes" }];
const TAG: Record<string, string> = { checkin: "📅 Check-in", poll: "📊 Poll", question: "❓ Question", recipe: "🍳 Recipe" };

// ── helpers ──────────────────────────────────────────────────────────────────
async function authHeaders(): Promise<Record<string, string>> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  try { const { data } = await supabase.auth.getSession(); if (data.session?.access_token) h.Authorization = `Bearer ${data.session.access_token}`; } catch {}
  return h;
}
export async function gpApi(action: string, payload: any = {}) {
  try {
    const r = await fetch("/api/db", { method: "POST", headers: await authHeaders(), body: JSON.stringify({ action, payload }) });
    return await r.json().catch(() => ({ error: "Something went wrong. Try again." }));
  } catch { return { error: "Couldn't connect. Try again." }; }
}
/** Monday of this week (local), yyyy-mm-dd. */
export function thisWeek(d = new Date()) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
function weekLabel(week: string) {
  const a = new Date(week + "T12:00:00"); const b = new Date(a); b.setDate(b.getDate() + 6);
  const f = (d: Date, m: boolean) => d.toLocaleDateString("en-US", m ? { month: "short", day: "numeric" } : { day: "numeric" });
  return `${f(a, true)}–${a.getMonth() === b.getMonth() ? f(b, false) : f(b, true)}`;
}
function ago(iso: string) {
  const d = new Date(iso); const diff = Date.now() - d.getTime();
  if (diff < 3600000) return `${Math.max(1, Math.floor(diff / 60000))}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function left(iso: string) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "Final results";
  const h = Math.ceil(ms / 3600000);
  return h > 36 ? `Ends in ${Math.ceil(h / 24)} days` : h > 1 ? `Ends in ${h} hours` : "Ends soon";
}
let meCache: Promise<string | null> | null = null;
function useMe() {
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => {
    meCache = meCache || supabase.auth.getSession().then(({ data }) => data.session?.user?.id || null).catch(() => null);
    meCache.then(setMe);
  }, []);
  return me;
}
async function uploadMedia(file: File, uid: string, groupId: string): Promise<{ url: string; type: "photo" | "video" } | null> {
  if (file.type.startsWith("video/")) {
    if (file.size > 50 * 1024 * 1024) { alert("That video is too large. Max 50MB."); return null; }
    const ext = file.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() || "mp4";
    const url = await uploadPhotoDirect(file, "posts", `${uid}/group-posts/${groupId}/${Date.now()}.${ext}`);
    return url ? { url, type: "video" } : null;
  }
  const small = await compressImage(file);
  const url = await uploadPhoto(small, "posts", `${uid}/group-posts/${groupId}/${Date.now()}.jpg`);
  return url ? { url, type: "photo" } : null;
}

const field: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: C.field, border: `1.5px solid ${C.line}`, borderRadius: 12, padding: "10px 12px", fontSize: 14, color: C.text, outline: "none", fontFamily: "inherit" };
const chip = (on: boolean, accent: string): React.CSSProperties => ({
  padding: "7px 12px", borderRadius: 999, border: `1.5px solid ${on ? accent : C.line}`, background: on ? `${accent}33` : "transparent",
  color: on ? "#fff" : C.sub, fontWeight: 800, fontSize: 12.5, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "inherit",
});
const btn = (accent: string, ghost = false): React.CSSProperties => ({
  padding: "9px 18px", borderRadius: 12, border: ghost ? `1.5px solid ${C.line}` : "none", background: ghost ? "transparent" : accent,
  color: ghost ? C.text : "#fff", fontWeight: 800, fontSize: 13, cursor: "pointer", fontFamily: "inherit",
});
const card: React.CSSProperties = { background: C.card, borderRadius: 18, border: `2px solid ${C.line}`, marginBottom: 16, overflow: "hidden" };

function Avatar({ u, size = 40, accent }: { u: any; size?: number; accent: string }) {
  const name = u?.full_name || u?.username || "?";
  return (
    <NameLink username={u?.username} userId={u?.id}>
      <div style={{ width: size, height: size, borderRadius: "50%", background: `linear-gradient(135deg,${accent},${accent}AA)`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: size * 0.32, fontWeight: 900, color: "#fff", flexShrink: 0, overflow: "hidden" }}>
        {u?.avatar_url ? <img src={u.avatar_url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : name.slice(0, 2).toUpperCase()}
      </div>
    </NameLink>
  );
}
function Media({ url, type }: { url?: string | null; type?: string | null }) {
  if (!url) return null;
  if (type === "video" || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url)) return <video src={url} controls preload="metadata" playsInline style={{ width: "100%", maxHeight: 480, display: "block", background: "#000", borderRadius: 12 }} />;
  return <img src={ImagePresets.feed(url)} alt="" loading="lazy" style={{ width: "100%", maxHeight: 520, objectFit: "cover", display: "block", borderRadius: 12 }} />;
}
function Stars({ n, size = 14, onPick }: { n: number; size?: number; onPick?: (n: number) => void }) {
  return (
    <span style={{ display: "inline-flex", gap: onPick ? 6 : 1 }}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} onClick={onPick ? () => onPick(i) : undefined} role={onPick ? "button" : undefined} aria-label={onPick ? `${i} stars` : undefined}
          style={{ fontSize: size, color: i <= n ? C.gold : "#3A3550", cursor: onPick ? "pointer" : "default", lineHeight: 1 }}>★</span>
      ))}
    </span>
  );
}

// ── reactions + comments bar (shared by every post type) ────────────────────
function Social({ post, me, canAct, accent, onChange, answers }: { post: any; me: string | null; canAct: boolean; accent: string; onChange: (p: any) => void; answers?: boolean }) {
  const [picker, setPicker] = useState(false);
  const [open, setOpen] = useState(false);
  const [comments, setComments] = useState<any[] | null>(null);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const isAuthor = me && post.user_id === me;

  const react = async (emoji: string | null) => {
    setPicker(false);
    const r = await gpApi("gp_react", { postId: post.id, emoji });
    if (r.post) onChange(r.post); else if (r.error) alert(r.error);
  };
  const load = async () => { const r = await gpApi("gp_comments", { postId: post.id }); setComments(r.comments || []); };
  const toggle = () => { const next = !open; setOpen(next); if (next && comments == null) load(); };
  const send = async () => {
    if ((!text.trim() && !file) || busy || !me) return;
    setBusy(true);
    let media_url: string | null = null;
    if (file) { const m = await uploadMedia(file, me, post.group_id); if (!m) { setBusy(false); alert("Photo upload failed. Try again."); return; } media_url = m.url; }
    const r = await gpApi("gp_comment", { postId: post.id, content: text, media_url });
    setBusy(false);
    if (r.error) { alert(r.error); return; }
    setComments((c) => [...(c || []), r.comment]); setText(""); setFile(null);
    onChange({ ...post, comment_count: (post.comment_count || 0) + 1 });
  };
  const best = async (cid: string | null) => { const r = await gpApi("gp_best", { postId: post.id, commentId: cid }); if (r.post) onChange(r.post); else if (r.error) alert(r.error); };
  const del = async (cid: string) => {
    const r = await gpApi("gp_delete_comment", { postId: post.id, commentId: cid });
    if (r.error) { alert(r.error); return; }
    setComments((c) => (c || []).filter((x) => x.id !== cid));
    onChange({ ...post, comment_count: Math.max(0, (post.comment_count || 1) - 1), ...(post.meta?.best_comment_id === cid ? { best_answer: null, meta: { ...post.meta, best_comment_id: null } } : {}) });
  };
  const rx = Object.entries(post.reactions || {}) as [string, number][];
  const noun = answers ? "answer" : "comment";

  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", position: "relative" }}>
        {rx.map(([e, n]) => (
          <button key={e} type="button" onClick={() => canAct && react(post.my_reaction === e ? null : e)}
            style={{ ...chip(post.my_reaction === e, accent), padding: "4px 10px", fontSize: 13 }}>{e} {n}</button>
        ))}
        {canAct && (
          <button type="button" onClick={() => setPicker((v) => !v)} aria-label="React" style={{ ...chip(false, accent), padding: "4px 10px", fontSize: 13 }}>{post.my_reaction ? "Change" : "😀 React"}</button>
        )}
        <button type="button" onClick={toggle} style={{ ...chip(open, accent), padding: "4px 10px", fontSize: 13, marginLeft: "auto" }}>
          💬 {post.comment_count || 0} {noun}{post.comment_count === 1 ? "" : "s"}
        </button>
        {picker && (
          <div style={{ position: "absolute", bottom: "110%", left: 0, background: "#0E1311", border: `1.5px solid ${C.line}`, borderRadius: 999, padding: "6px 10px", display: "flex", gap: 6, zIndex: 5 }}>
            {REACTIONS.map((e) => <button key={e} type="button" onClick={() => react(post.my_reaction === e ? null : e)} style={{ background: "none", border: "none", fontSize: 24, cursor: "pointer", padding: 2 }}>{e}</button>)}
          </div>
        )}
      </div>
      {open && (
        <div style={{ marginTop: 12, borderTop: `1px solid ${C.line}`, paddingTop: 12 }}>
          {comments == null ? <div style={{ fontSize: 12.5, color: C.sub }}>Loading…</div> : comments.length === 0 ? <div style={{ fontSize: 12.5, color: C.sub, marginBottom: 8 }}>No {noun}s yet.</div> : null}
          {(comments || []).map((c) => {
            const isBest = post.meta?.best_comment_id === c.id;
            return (
              <div key={c.id} style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <Avatar u={c.user} size={30} accent={accent} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ background: isBest ? "rgba(74,157,110,0.16)" : C.field, border: isBest ? `1.5px solid ${C.mint}` : "none", borderRadius: 12, padding: "7px 11px" }}>
                    {isBest && <div style={{ fontSize: 11, fontWeight: 900, color: C.mint, marginBottom: 2 }}>✓ Best answer</div>}
                    <NameLink username={c.user?.username} userId={c.user?.id} style={{ fontSize: 12.5, fontWeight: 800, color: C.text }}>{c.user?.full_name || c.user?.username || "Member"}</NameLink>
                    {c.content && <div style={{ fontSize: 13.5, color: "#D5DBD8", marginTop: 1, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{c.content}</div>}
                    {c.media_url && <div style={{ marginTop: 6, maxWidth: 260 }}><Media url={c.media_url} /></div>}
                  </div>
                  <div style={{ display: "flex", gap: 12, fontSize: 11.5, color: C.sub, marginTop: 3, paddingLeft: 4 }}>
                    <span>{ago(c.created_at)}</span>
                    {answers && isAuthor && <button type="button" onClick={() => best(isBest ? null : c.id)} style={{ background: "none", border: "none", color: C.mint, fontWeight: 800, fontSize: 11.5, cursor: "pointer", padding: 0 }}>{isBest ? "Unmark best" : "Mark as best"}</button>}
                    {me && (c.user_id === me || isAuthor) && <button type="button" onClick={() => del(c.id)} style={{ background: "none", border: "none", color: C.sub, fontSize: 11.5, cursor: "pointer", padding: 0 }}>Delete</button>}
                  </div>
                </div>
              </div>
            );
          })}
          {canAct && (
            <div>
              {file && <div style={{ fontSize: 12, color: C.sub, marginBottom: 6 }}>📷 {file.name} <button type="button" onClick={() => setFile(null)} style={{ background: "none", border: "none", color: C.sub, cursor: "pointer" }}>✕</button></div>}
              <div style={{ display: "flex", gap: 8 }}>
                <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => { setFile(e.target.files?.[0] || null); e.target.value = ""; }} />
                <button type="button" onClick={() => fileRef.current?.click()} aria-label="Add photo" style={{ ...btn(accent, true), padding: "7px 11px" }}>📷</button>
                <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && send()}
                  placeholder={answers ? "Write an answer" : "Write a comment"} style={{ ...field, borderRadius: 20, padding: "7px 14px", fontSize: 13 }} />
                <button type="button" onClick={send} disabled={busy} style={{ ...btn(accent), padding: "7px 14px", opacity: busy ? 0.6 : 1 }}>{busy ? "…" : "Send"}</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── one post ────────────────────────────────────────────────────────────────
export function GroupPostCard({ post, canAct = true, showGroup = false, accent = C.mint, onChange, onDelete }: {
  post: any; canAct?: boolean; showGroup?: boolean; accent?: string; onChange?: (p: any) => void; onDelete?: () => void;
}) {
  const me = useMe();
  const router = useRouter();
  const [p, setP] = useState(post);
  const [voting, setVoting] = useState(false);
  const [showRecipe, setShowRecipe] = useState(false);
  useEffect(() => setP(post), [post]);
  const change = (n: any) => { const merged = { ...p, ...n, user: n.user || p.user, group: n.group || p.group }; setP(merged); onChange?.(merged); };
  const m = p.meta || {};
  const u = p.user;

  const vote = async (i: number) => {
    if (!canAct || voting) return;
    setVoting(true);
    const r = await gpApi("gp_vote", { postId: p.id, option: i });
    setVoting(false);
    if (r.post) change(r.post); else if (r.error) alert(r.error);
  };

  const ended = p.post_type === "poll" && m.ends_at && Date.parse(m.ends_at) < Date.now();
  const voted = p.poll?.my_vote != null;

  return (
    <div style={card}>
      {showGroup && p.group?.id && (
        <button type="button" onClick={() => router.push(`/groups/${p.group.id}`)}
          style={{ display: "block", width: "100%", textAlign: "left", background: `${accent}1F`, border: "none", borderBottom: `1px solid ${C.line}`, color: C.mint, fontWeight: 800, fontSize: 12, padding: "7px 16px", cursor: "pointer", fontFamily: "inherit" }}>
          👥 in {p.group.name || "your group"} ›
        </button>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 16px 8px" }}>
        <Avatar u={u} accent={accent} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <NameLink username={u?.username} userId={u?.id} style={{ fontWeight: 800, fontSize: 14, color: C.text }}>{u?.full_name || u?.username || "Member"}</NameLink>
            {TAG[p.post_type] && <span style={{ fontSize: 10.5, fontWeight: 800, padding: "2px 8px", borderRadius: 99, background: `${accent}26`, color: "#9FE1CB" }}>{TAG[p.post_type]}</span>}
          </div>
          <div style={{ fontSize: 11.5, color: C.sub }}>{ago(p.created_at)}{p.post_type === "poll" && m.ends_at ? ` · ${left(m.ends_at)}` : ""}</div>
        </div>
        {me && p.user_id === me && (
          <PostDeleteMenu postId={p.id} ownerId={p.user_id} currentUserId={me}
            deleteFn={async () => {
              const r = await fetch("/api/db", { method: "POST", headers: await authHeaders(), body: JSON.stringify({ action: "delete_group_post", payload: { userId: me, postId: p.id } }) });
              const d = await r.json().catch(() => ({}));
              if (!r.ok || d.error) throw new Error(d.error || "Delete failed");
            }}
            onDeleted={() => onDelete?.()} tint={C.sub} surface={C.card} border={C.line} />
        )}
      </div>

      <div style={{ padding: "0 16px 14px" }}>
        {p.post_type === "checkin" && (
          <div style={{ marginBottom: 6 }}>
            <Stars n={m.rating || 0} size={16} />
            {m.win && <div style={{ fontSize: 14, marginTop: 6 }}><b style={{ color: C.mint }}>Win:</b> {m.win}</div>}
            {m.focus && <div style={{ fontSize: 14, marginTop: 3 }}><b style={{ color: C.gold }}>Working on:</b> {m.focus}</div>}
          </div>
        )}

        {p.post_type === "recipe" && (
          <div>
            {p.media_url && <div style={{ marginBottom: 10 }}><Media url={p.media_url} type={p.media_type} /></div>}
            <div style={{ fontWeight: 900, fontSize: 17 }}>{m.title}</div>
            <div style={{ fontSize: 12.5, color: C.sub, marginTop: 2 }}>
              {[m.prep_min ? `${m.prep_min} min` : "", m.servings ? `${m.servings} serving${m.servings === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}
            </div>
            {(m.kcal || m.protein || m.carbs || m.fat) ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                {[["kcal", m.kcal, ""], ["protein", m.protein, "g"], ["carbs", m.carbs, "g"], ["fat", m.fat, "g"]].filter(([, v]) => v).map(([k, v, unit]) => (
                  <span key={k as string} style={{ fontSize: 12, fontWeight: 800, padding: "4px 10px", borderRadius: 99, background: `${accent}26`, color: "#9FE1CB" }}>{v}{unit} {k === "kcal" ? "kcal" : k}</span>
                ))}
              </div>
            ) : null}
            {p.content && <p style={{ fontSize: 14, lineHeight: 1.6, margin: "10px 0 0", whiteSpace: "pre-wrap" }}>{p.content}</p>}
            {(m.ingredients?.length || m.steps?.length) ? (
              <button type="button" onClick={() => setShowRecipe((v) => !v)} style={{ background: "none", border: "none", color: C.mint, fontWeight: 800, fontSize: 13, cursor: "pointer", padding: "10px 0 0" }}>
                {showRecipe ? "Hide recipe ▴" : "View ingredients and steps ▾"}
              </button>
            ) : null}
            {showRecipe && (
              <div style={{ marginTop: 8, background: C.field, borderRadius: 12, padding: "10px 14px" }}>
                {m.ingredients?.length > 0 && <>
                  <div style={{ fontWeight: 900, fontSize: 12.5, color: C.sub, letterSpacing: 0.5 }}>INGREDIENTS</div>
                  <ul style={{ margin: "4px 0 8px", paddingLeft: 18, fontSize: 13.5, lineHeight: 1.6 }}>{m.ingredients.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
                </>}
                {m.steps?.length > 0 && <>
                  <div style={{ fontWeight: 900, fontSize: 12.5, color: C.sub, letterSpacing: 0.5 }}>STEPS</div>
                  <ol style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: 13.5, lineHeight: 1.6 }}>{m.steps.map((x: string, i: number) => <li key={i}>{x}</li>)}</ol>
                </>}
              </div>
            )}
          </div>
        )}

        {p.post_type !== "recipe" && p.content && (
          <p style={{ fontSize: p.post_type === "question" || p.post_type === "poll" ? 15.5 : 14, fontWeight: p.post_type === "question" || p.post_type === "poll" ? 700 : 400, color: C.text, lineHeight: 1.6, margin: "0 0 8px", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{p.content}</p>
        )}
        {p.post_type !== "recipe" && p.media_url && <div style={{ marginBottom: 6 }}><Media url={p.media_url} type={p.media_type} /></div>}

        {p.post_type === "poll" && (
          <div style={{ display: "grid", gap: 8, marginTop: 4 }}>
            {(m.options || []).map((o: string, i: number) => {
              const n = p.poll?.counts?.[i] || 0; const total = p.poll?.total || 0;
              const pct = total ? Math.round((n / total) * 100) : 0;
              const show = voted || ended;
              const mine = p.poll?.my_vote === i;
              return (
                <button key={i} type="button" onClick={() => !ended && vote(i)} disabled={!canAct || !!ended}
                  style={{ position: "relative", overflow: "hidden", textAlign: "left", padding: "10px 12px", borderRadius: 12, border: `1.5px solid ${mine ? C.mint : C.line}`, background: C.field, color: C.text, fontSize: 14, fontWeight: 700, cursor: canAct && !ended ? "pointer" : "default", fontFamily: "inherit" }}>
                  {show && <span style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${pct}%`, background: `${accent}55` }} />}
                  <span style={{ position: "relative", display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span>{mine ? "✓ " : ""}{o}</span>{show && <span>{pct}%</span>}
                  </span>
                </button>
              );
            })}
            <div style={{ fontSize: 12, color: C.sub }}>{p.poll?.total || 0} vote{p.poll?.total === 1 ? "" : "s"}{!voted && !ended && canAct ? " · tap to vote" : voted && !ended ? " · tap another to change" : ""}</div>
          </div>
        )}

        {p.post_type === "question" && p.best_answer && (
          <div style={{ marginTop: 6, background: "rgba(74,157,110,0.14)", border: `1.5px solid ${C.mint}`, borderRadius: 12, padding: "8px 12px" }}>
            <div style={{ fontSize: 11.5, fontWeight: 900, color: C.mint }}>✓ Best answer · {p.best_answer.user?.full_name || p.best_answer.user?.username || "Member"}</div>
            <div style={{ fontSize: 13.5, marginTop: 2, whiteSpace: "pre-wrap" }}>{p.best_answer.content}</div>
          </div>
        )}

        <Social post={p} me={me} canAct={canAct && !!me} accent={accent} onChange={change} answers={p.post_type === "question"} />
      </div>
    </div>
  );
}

// ── weekly check-in (pinned) ────────────────────────────────────────────────
function CheckinCard({ groupId, week, entries, canAct, accent, me, onSaved, onChangeEntry, onDeleteEntry }: {
  groupId: string; week: string; entries: any[]; canAct: boolean; accent: string; me: string | null;
  onSaved: (p: any) => void; onChangeEntry: (p: any) => void; onDeleteEntry: (id: string) => void;
}) {
  const mine = entries.find((e) => e.user_id === me);
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [win, setWin] = useState("");
  const [focus, setFocus] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const start = () => {
    setRating(mine?.meta?.rating || 0); setWin(mine?.meta?.win || ""); setFocus(mine?.meta?.focus || ""); setFile(null); setErr(""); setOpen(true);
  };
  const save = async () => {
    if (!rating) { setErr("Rate your week first."); return; }
    if (!win.trim() && !focus.trim()) { setErr("Share a win or what you're working on."); return; }
    if (!me) return;
    setBusy(true); setErr("");
    let media: { url: string; type: string } | null = mine?.media_url ? { url: mine.media_url, type: mine.media_type || "photo" } : null;
    if (file) { media = await uploadMedia(file, me, groupId); if (!media) { setBusy(false); setErr("Photo upload failed. Try again."); return; } }
    const r = await gpApi("gp_create", { groupId, type: "checkin", media_url: media?.url || null, media_type: media?.type || null, meta: { week, rating, win, focus } });
    setBusy(false);
    if (r.error || !r.post) { setErr(r.error || "Couldn't save. Try again."); return; }
    onSaved(r.post); setOpen(false);
  };

  return (
    <div style={{ ...card, border: `2px solid ${accent}` }}>
      <div style={{ padding: "14px 16px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 900, fontSize: 16 }}>📌 Weekly check-in · {weekLabel(week)}</span>
          <span style={{ marginLeft: "auto", fontSize: 11, fontWeight: 800, padding: "3px 9px", borderRadius: 99, background: `${accent}26`, color: "#9FE1CB" }}>New one every Monday</span>
        </div>
        <div style={{ fontSize: 13, color: C.sub, marginTop: 4 }}>How&apos;d your week go? Rate it, share a win and what you&apos;re working on.</div>

        {canAct && !open && (
          <button type="button" onClick={start} style={{ ...btn(accent), width: "100%", marginTop: 12 }}>{mine ? "Update your check-in" : "Add your check-in"}</button>
        )}
        {open && (
          <div style={{ marginTop: 12, background: C.field, borderRadius: 14, padding: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>Rate your week</div>
            <Stars n={rating} size={30} onPick={(n) => { setRating(n); setErr(""); }} />
            <div style={{ fontSize: 13, fontWeight: 800, margin: "12px 0 6px" }}>Your win</div>
            <input value={win} maxLength={300} onChange={(e) => setWin(e.target.value)} placeholder="Hit 4 workouts" style={{ ...field, background: C.card }} />
            <div style={{ fontSize: 13, fontWeight: 800, margin: "12px 0 6px" }}>What you&apos;re working on</div>
            <input value={focus} maxLength={300} onChange={(e) => setFocus(e.target.value)} placeholder="Getting to bed before 11" style={{ ...field, background: C.card }} />
            <input ref={fileRef} type="file" accept="image/*,video/*" style={{ display: "none" }} onChange={(e) => { setFile(e.target.files?.[0] || null); e.target.value = ""; }} />
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, flexWrap: "wrap" }}>
              <button type="button" onClick={() => fileRef.current?.click()} style={btn(accent, true)}>📷 {file ? "Change photo" : mine?.media_url ? "Replace photo" : "Add photo"}</button>
              {file && <span style={{ fontSize: 12, color: C.sub, overflow: "hidden", textOverflow: "ellipsis", maxWidth: 160, whiteSpace: "nowrap" }}>{file.name}</span>}
              <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                <button type="button" onClick={() => setOpen(false)} style={btn(accent, true)}>Cancel</button>
                <button type="button" onClick={save} disabled={busy} style={{ ...btn(accent), opacity: busy ? 0.6 : 1 }}>{busy ? "Saving…" : "Post check-in"}</button>
              </span>
            </div>
            {err && <div style={{ color: "#F09595", fontSize: 13, marginTop: 8 }}>{err}</div>}
          </div>
        )}
      </div>
      {entries.length === 0 ? (
        <div style={{ padding: "0 16px 16px", fontSize: 13, color: C.sub }}>No check-ins yet this week. Be the first.</div>
      ) : (
        <div style={{ padding: "0 10px 4px" }}>
          {entries.map((e) => (
            <div key={e.id} style={{ marginBottom: 4 }}>
              <GroupPostCard post={e} canAct={canAct} accent={accent} onChange={onChangeEntry} onDelete={() => onDeleteEntry(e.id)} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── composer ────────────────────────────────────────────────────────────────
function Composer({ groupId, accent, me, onPosted, onCheckin }: { groupId: string; accent: string; me: string | null; onPosted: (p: any) => void; onCheckin: () => void }) {
  const [type, setType] = useState<"post" | "poll" | "question" | "recipe">("post");
  const [content, setContent] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [options, setOptions] = useState(["", ""]);
  const [days, setDays] = useState(3);
  const [r, setR] = useState({ title: "", prep_min: "", servings: "", kcal: "", protein: "", carbs: "", fat: "", ingredients: "", steps: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = (f: File | null) => { if (preview) URL.revokeObjectURL(preview); setFile(f); setPreview(f ? URL.createObjectURL(f) : null); };
  const reset = () => { setContent(""); pick(null); setOptions(["", ""]); setDays(3); setR({ title: "", prep_min: "", servings: "", kcal: "", protein: "", carbs: "", fat: "", ingredients: "", steps: "" }); setErr(""); };

  const submit = async () => {
    if (busy || !me) return;
    setErr("");
    if (type === "post" && !content.trim() && !file) return setErr("Write something or add a photo.");
    if (type === "question" && !content.trim()) return setErr("Write your question.");
    if (type === "poll" && !content.trim()) return setErr("Write the poll question.");
    if (type === "poll" && options.filter((o) => o.trim()).length < 2) return setErr("Add at least 2 options.");
    if (type === "recipe" && !r.title.trim()) return setErr("Give the recipe a name.");
    setBusy(true);
    let media: { url: string; type: string } | null = null;
    if (file) { media = await uploadMedia(file, me, groupId); if (!media) { setBusy(false); setErr("Upload failed. Try again."); return; } }
    const meta = type === "poll" ? { options: options.filter((o) => o.trim()), days } : type === "recipe" ? r : {};
    const res = await gpApi("gp_create", { groupId, type, content, media_url: media?.url || null, media_type: media?.type || null, meta });
    setBusy(false);
    if (res.error || !res.post) { setErr(res.error || "Couldn't post. Try again."); return; }
    onPosted(res.post); reset();
  };

  const ph = type === "question" ? "Ask the group anything" : type === "poll" ? "Ask a question" : type === "recipe" ? "Write more info here (optional)" : "Share something with the group";
  const small: React.CSSProperties = { ...field, padding: "8px 10px", fontSize: 13 };

  return (
    <div style={{ ...card, padding: "14px 16px" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {TYPES.map((t) => (
          <button key={t.id} type="button" style={chip(t.id === type, accent)}
            onClick={() => { if (t.id === "checkin") { onCheckin(); return; } setType(t.id); setErr(""); }}>{t.icon} {t.label}</button>
        ))}
      </div>

      {type === "recipe" && (
        <div style={{ display: "grid", gap: 8, marginBottom: 8 }}>
          <input value={r.title} maxLength={120} onChange={(e) => setR({ ...r, title: e.target.value })} placeholder="Recipe name" style={field} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(90px,1fr))", gap: 8 }}>
            {([["prep_min", "Minutes"], ["servings", "Servings"], ["kcal", "Calories"], ["protein", "Protein g"], ["carbs", "Carbs g"], ["fat", "Fat g"]] as const).map(([k, l]) => (
              <input key={k} inputMode="numeric" value={(r as any)[k]} onChange={(e) => setR({ ...r, [k]: e.target.value.replace(/\D/g, "").slice(0, 4) })} placeholder={l} style={small} />
            ))}
          </div>
          <textarea value={r.ingredients} onChange={(e) => setR({ ...r, ingredients: e.target.value })} rows={3} placeholder="Ingredients, one per line" style={{ ...field, resize: "vertical" }} />
          <textarea value={r.steps} onChange={(e) => setR({ ...r, steps: e.target.value })} rows={3} placeholder="Steps, one per line" style={{ ...field, resize: "vertical" }} />
        </div>
      )}

      <textarea value={content} onChange={(e) => setContent(e.target.value)} rows={type === "poll" ? 2 : 3} placeholder={ph}
        style={{ ...field, resize: "vertical", minHeight: type === "poll" ? 52 : 76 }} />

      {type === "poll" && (
        <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
          {options.map((o, i) => (
            <div key={i} style={{ display: "flex", gap: 8 }}>
              <input value={o} maxLength={80} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Option ${i + 1}`} style={small} />
              {options.length > 2 && <button type="button" onClick={() => setOptions(options.filter((_, j) => j !== i))} aria-label="Remove option" style={{ ...btn(accent, true), padding: "6px 12px" }}>✕</button>}
            </div>
          ))}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {options.length < 4 && <button type="button" onClick={() => setOptions([...options, ""])} style={chip(false, accent)}>+ Add option</button>}
            <span style={{ fontSize: 12.5, color: C.sub, marginLeft: "auto" }}>Poll length</span>
            {[1, 3, 7].map((d) => <button key={d} type="button" onClick={() => setDays(d)} style={chip(days === d, accent)}>{d} day{d === 1 ? "" : "s"}</button>)}
          </div>
        </div>
      )}

      {preview && (
        <div style={{ marginTop: 10, position: "relative" }}>
          {file?.type.startsWith("video/") ? <video src={preview} controls style={{ width: "100%", maxHeight: 300, borderRadius: 12 }} /> : <img src={preview} alt="" style={{ width: "100%", maxHeight: 300, objectFit: "cover", borderRadius: 12 }} />}
          <button type="button" onClick={() => pick(null)} style={{ position: "absolute", top: 8, right: 8, padding: "6px 12px", borderRadius: 999, border: "none", background: "rgba(0,0,0,0.7)", color: "#fff", fontWeight: 800, fontSize: 11, cursor: "pointer" }}>✕ Remove</button>
        </div>
      )}

      <input ref={fileRef} type="file" accept={type === "post" ? "image/*,video/*" : "image/*"} style={{ display: "none" }} onChange={(e) => { pick(e.target.files?.[0] || null); e.target.value = ""; }} />
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
        {type !== "poll" && <button type="button" onClick={() => fileRef.current?.click()} style={btn(accent, true)}>📷 {file ? "Change" : type === "post" ? "Photo / video" : "Photo"}</button>}
        <button type="button" onClick={submit} disabled={busy} style={{ ...btn(accent), marginLeft: "auto", padding: "9px 22px", opacity: busy ? 0.6 : 1 }}>
          {busy ? "Posting…" : type === "poll" ? "Post poll" : type === "question" ? "Ask" : type === "recipe" ? "Share recipe" : "Post"}
        </button>
      </div>
      {err && <div style={{ color: "#F09595", fontSize: 13, marginTop: 8 }}>{err}</div>}
    </div>
  );
}

// ── the whole Posts section ─────────────────────────────────────────────────
export default function GroupPosts({ groupId, isMember, accent = C.mint }: { groupId: string; isMember: boolean; accent?: string }) {
  const me = useMe();
  const [filter, setFilter] = useState("all");
  const [posts, setPosts] = useState<any[] | null>(null);
  const [checkins, setCheckins] = useState<any[]>([]);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const checkRef = useRef<HTMLDivElement>(null);
  const week = thisWeek();

  const load = useCallback(async (f: string) => {
    setPosts(null);
    const r = await gpApi("gp_list", { groupId, week, type: f === "all" ? null : f });
    setPosts(r.posts || []); setCheckins(r.checkins || []); setMore(!!r.more);
  }, [groupId, week]);
  useEffect(() => { load(filter); }, [filter, load]);

  const loadMore = async () => {
    if (!posts?.length || loadingMore) return;
    setLoadingMore(true);
    const r = await gpApi("gp_list", { groupId, week, type: filter === "all" ? null : filter, before: posts[posts.length - 1].created_at });
    setLoadingMore(false);
    setPosts([...(posts || []), ...(r.posts || [])]); setMore(!!r.more);
  };
  const upd = (list: any[], p: any) => list.map((x) => (x.id === p.id ? { ...x, ...p } : x));
  const goCheckin = () => { setFilter((f) => (f === "all" || f === "checkin" ? f : "all")); setTimeout(() => checkRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60); };
  const showCheckin = filter === "all" || filter === "checkin";

  return (
    <div>
      {isMember && <Composer groupId={groupId} accent={accent} me={me} onCheckin={goCheckin}
        onPosted={(p) => { if (filter === "all" || filter === p.post_type) setPosts((l) => [p, ...(l || [])]); else setFilter(p.post_type); }} />}

      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4, marginBottom: 14, WebkitOverflowScrolling: "touch" }}>
        {FILTERS.map((f) => <button key={f.id} type="button" onClick={() => setFilter(f.id)} style={chip(filter === f.id, accent)}>{f.label}</button>)}
      </div>

      {showCheckin && (
        <div ref={checkRef} style={{ scrollMarginTop: 80 }}>
          <CheckinCard groupId={groupId} week={week} entries={checkins} canAct={isMember} accent={accent} me={me}
            onSaved={(p) => setCheckins((l) => (l.some((x) => x.id === p.id) ? upd(l, p) : [...l, p]))}
            onChangeEntry={(p) => setCheckins((l) => upd(l, p))}
            onDeleteEntry={(id) => setCheckins((l) => l.filter((x) => x.id !== id))} />
        </div>
      )}

      {filter !== "checkin" && (posts == null ? (
        <div style={{ textAlign: "center", color: C.sub, fontSize: 13, padding: 20 }}>Loading posts…</div>
      ) : posts.length === 0 ? (
        <div style={{ textAlign: "center", padding: 24, background: C.card, borderRadius: 18, border: `2px dashed ${C.line}`, marginBottom: 16 }}>
          <div style={{ fontWeight: 800, fontSize: 14, color: C.mint, marginBottom: 3 }}>{filter === "all" ? "Start the conversation" : `No ${FILTERS.find((f) => f.id === filter)?.label.toLowerCase()} yet`}</div>
          <div style={{ fontSize: 12.5, color: C.sub }}>{isMember ? "Post something, ask a question, or start a poll." : "Join the group to post."}</div>
        </div>
      ) : (
        <>
          {posts.map((p) => (
            <GroupPostCard key={p.id} post={p} canAct={isMember} accent={accent}
              onChange={(n) => setPosts((l) => upd(l || [], n))} onDelete={() => setPosts((l) => (l || []).filter((x) => x.id !== p.id))} />
          ))}
          {more && <div style={{ textAlign: "center", marginBottom: 16 }}><button type="button" onClick={loadMore} disabled={loadingMore} style={btn(accent, true)}>{loadingMore ? "Loading…" : "Load more"}</button></div>}
        </>
      ))}
    </div>
  );
}

/** Posts from the groups I'm in, for the home timeline. */
export function useGroupFeedPosts(enabled: boolean, refreshKey: any = 0) {
  const [posts, setPosts] = useState<any[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    gpApi("gp_feed", { week: thisWeek() }).then((r) => { if (alive && Array.isArray(r.posts)) setPosts(r.posts); });
    return () => { alive = false; };
  }, [enabled, refreshKey]);
  return posts;
}
