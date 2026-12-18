"use client";
// ── app/(app)/post/[id]/page.tsx ─────────────────────────────────────────────
// Single-post detail page. Used as the destination when:
//   • Tapping the comment icon on a Discover card
//   • Tapping a feed post's "View" or shared deep-link
//
// Loads the post + its author + its comments via the /api/db admin route
// (since RLS blocks nested SELECTs from the client).

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useShellParams } from "@/lib/shellRoutes";
import Link from "next/link";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { ImagePresets } from "@/lib/imageUrls";
import { profileHref } from "@/lib/profileLink";
import NameLink from "@/components/NameLink";

const C = {
  bg: "#0E1311",
  card: "#161D19",
  border: "#1B231E",
  text: "#F0F0F0",
  sub: "#9CA3AF",
  purple: "#1F5F3F",
  purpleMid: "#4A9D6E",
  red: "#EF4444",
};

interface Author {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  // Optional — present when the user uploaded a Live Photo / 5-second
  // video as their profile picture. When set, the avatar circle renders
  // <video> instead of <img>.
  avatar_video_url?: string | null;
}

interface Comment {
  id: string;
  user_id: string;
  content: string;
  created_at: string;
  parent_id?: string | null;  // set on replies (top-level comment id)
  users?: Author;  // server returns users (joined) not user
}

interface Post {
  id: string;
  user_id: string;
  caption: string | null;
  media_url: string | null;
  media_urls: string[] | null;
  media_type: 'image' | 'video' | 'photo' | null;
  media_types: ('image' | 'video')[] | null;
  created_at: string;
  likes_count?: number;
  liked?: boolean;
  user?: Author;
  comments?: Comment[];
}

export default function PostDetailPage() {
  const { id } = useShellParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();

  const [post, setPost] = useState<Post | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [commentText, setCommentText] = useState("");
  const [posting, setPosting] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; name: string; username: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [likeBusy, setLikeBusy] = useState(false);

  // ── Load post + comments ────────────────────────────────────────────────
  useEffect(() => {
    if (!id || !user) return;
    let cancelled = false;
    (async () => {
      try {
        // 1. Fetch the post itself
        const { data: postRow, error: postErr } = await supabase
          .from("posts")
          .select("id, user_id, caption, media_url, media_urls, media_type, media_types, media_positions, created_at, likes_count")
          .eq("id", id)
          .single();
        if (postErr || !postRow) throw new Error(postErr?.message || "Post not found.");

        // 2. Fetch the author
        const { data: authorRow } = await supabase
          .from("users")
          .select("id, username, full_name, avatar_url, avatar_video_url")
          .eq("id", postRow.user_id)
          .single();

        // 3. Fetch comments via admin API (RLS blocks direct select)
        const commentsRes = await fetch("/api/db", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "get_post_comments", payload: { postId: id } }),
        });
        const commentsJson = await commentsRes.json();
        const comments: Comment[] = commentsJson.comments || [];

        // 4. Has the viewer liked this?
        const { data: likeRow } = await supabase
          .from("likes")
          .select("post_id")
          .eq("post_id", id)
          .eq("user_id", user.id)
          .maybeSingle();

        if (cancelled) return;
        setPost({
          ...postRow,
          user: authorRow || undefined,
          comments,
          liked: !!likeRow,
        });
      } catch (e: any) {
        if (!cancelled) setError(e?.message || "Could not load post.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [id, user?.id]);

  async function refreshComments() {
    if (!id) return;
    const res = await fetch("/api/db", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "get_post_comments", payload: { postId: id } }),
    });
    const json = await res.json();
    setPost(p => p ? { ...p, comments: json.comments || [] } : p);
  }

  async function handleSubmitComment() {
    if (!commentText.trim() || !user || !id || posting) return;
    setPosting(true);
    try {
      const res = await fetch("/api/db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "post_feed_comment",
          payload: { postId: id, commenterId: user.id, content: commentText.trim(), postOwnerId: post?.user_id, parentId: replyTo?.id || null },
        }),
      });
      const json = await res.json();
      if (json.error) throw new Error(json.error);
      setCommentText("");
      setReplyTo(null);
      // The API returns the full updated comments list — use it directly
      if (Array.isArray(json.comments)) {
        setPost(p => p ? { ...p, comments: json.comments } : p);
      } else {
        await refreshComments();
      }
    } catch (e: any) {
      alert(`Could not post comment: ${e?.message || "unknown error"}`);
    } finally {
      setPosting(false);
    }
  }

  async function handleDeleteComment(commentId: string) {
    if (!user || !confirm("Delete this comment?")) return;
    try {
      const res = await fetch("/api/db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_post_comment",
          payload: { commentId, userId: user.id },
        }),
      });
      const json = await res.json();
      if (json.error) throw new Error(json.error);
      await refreshComments();
    } catch (e: any) {
      alert(`Could not delete: ${e?.message || "unknown error"}`);
    }
  }

  async function handleToggleLike() {
    if (!user || !post || likeBusy) return;
    setLikeBusy(true);
    const wasLiked = !!post.liked;
    // Optimistic update
    setPost(p => p ? { ...p, liked: !wasLiked, likes_count: (p.likes_count || 0) + (wasLiked ? -1 : 1) } : p);
    try {
      if (wasLiked) {
        await supabase.from("likes").delete().eq("post_id", post.id).eq("user_id", user.id);
      } else {
        await supabase.from("likes").insert({ post_id: post.id, user_id: user.id });
      }
    } catch {
      // Revert on failure
      setPost(p => p ? { ...p, liked: wasLiked, likes_count: (p.likes_count || 0) + (wasLiked ? 1 : -1) } : p);
    } finally {
      setLikeBusy(false);
    }
  }

  async function handleDeletePost() {
    if (!post || !user || post.user_id !== user.id) return;
    if (!confirm("Delete this post permanently? This cannot be undone.")) return;
    try {
      const { error } = await supabase.from("posts").delete().eq("id", post.id).eq("user_id", user.id);
      if (error) throw error;
      router.push("/feed");
    } catch (e: any) {
      alert(`Could not delete post: ${e?.message || "unknown error"}`);
    }
  }

  // ── UI ──────────────────────────────────────────────────────────────────
  if (loading) {
    return <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", color: C.sub }}>Loading post...</div>;
  }
  if (error || !post) {
    return (
      <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: 40 }}>
        <div style={{ textAlign: "center", maxWidth: 380 }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>😕</div>
          <div style={{ fontWeight: 900, fontSize: 20, color: C.text, marginBottom: 8 }}>Post not found</div>
          <div style={{ fontSize: 14, color: C.sub, marginBottom: 24 }}>{error || "This post may have been deleted."}</div>
          <Link href="/feed" style={{ display: "inline-block", padding: "12px 24px", borderRadius: 14, background: C.purple, color: "#fff", fontWeight: 700, textDecoration: "none" }}>Back to Feed</Link>
        </div>
      </div>
    );
  }

  const photos: string[] = Array.isArray(post.media_urls) && post.media_urls.length > 0
    ? post.media_urls
    : post.media_url ? [post.media_url] : [];

  // Build per-index type list. Priority: media_types array → single media_type
  // → URL extension sniff. Same fallback chain used by the feed page so old
  // posts without the new column still render correctly.
  const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|qt)(\?|#|$)/i;
  const photoTypes: ('image' | 'video')[] = photos.map((url, i) => {
    const arr = post.media_types;
    if (Array.isArray(arr) && (arr[i] === 'image' || arr[i] === 'video')) return arr[i];
    if (photos.length === 1 && post.media_type === 'video') return 'video';
    if (typeof url === 'string' && VIDEO_EXT_RE.test(url)) return 'video';
    return 'image';
  });

  const isMine = user?.id === post.user_id;
  const createdLabel = new Date(post.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  return (
    <div style={{ minHeight: "100vh", background: C.bg, paddingBottom: 100 }}>
      {/* Header */}
      <div style={{ position: "sticky", top: 0, zIndex: 10, background: "#0E1311", borderBottom: `1px solid ${C.border}`, padding: "calc(var(--safe-top) + 14px) 18px 14px", display: "flex", alignItems: "center", gap: 14 }}>
        <button onClick={() => router.back()} style={{ background: "none", border: "none", color: C.text, fontSize: 18, cursor: "pointer", padding: 0 }}>&larr;</button>
        <div style={{ fontWeight: 800, fontSize: 16, color: C.text }}>Post</div>
      </div>

      <div style={{ maxWidth: 600, margin: "0 auto", padding: "20px 18px" }}>
        {/* Author */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
          {(post.user as any)?.avatar_video_url ? (
            <video src={(post.user as any).avatar_video_url} poster={post.user?.avatar_url || undefined} autoPlay muted loop playsInline preload="metadata"
              style={{ width: 44, height: 44, borderRadius: "50%", objectFit: "cover" }} />
          ) : post.user?.avatar_url ? (
            <img src={post.user.avatar_url} loading="lazy" decoding="async" style={{ width: 44, height: 44, borderRadius: "50%", objectFit: "cover" }} alt="" />
          ) : (
            <div style={{ width: 44, height: 44, borderRadius: "50%", background: `linear-gradient(135deg, ${C.purple}, ${C.purpleMid})`, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, color: "#fff" }}>
              {(post.user?.full_name || "?")[0]}
            </div>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <Link href={profileHref(post.user?.username, (post as any).user_id || (post.user as any)?.id) || "#"} style={{ fontWeight: 800, fontSize: 15, color: C.text, textDecoration: "none" }}>
              {post.user?.full_name || "Unknown"}
            </Link>
            <div style={{ fontSize: 12, color: C.sub }}>@{post.user?.username || "user"} &middot; {createdLabel}</div>
          </div>
          {isMine && (
            <button onClick={handleDeletePost} style={{ background: "transparent", border: `1px solid ${C.border}`, color: C.red, fontSize: 12, fontWeight: 700, padding: "6px 12px", borderRadius: 99, cursor: "pointer" }}>
              Delete
            </button>
          )}
        </div>

        {/* Photos / videos */}
        {photos.length > 0 && (
          <div style={{ borderRadius: 18, overflow: "hidden", marginBottom: 14, background: C.card, maxWidth: "min(100%, calc(78vh * 0.8))", marginLeft: "auto", marginRight: "auto" }}>
            {photos.map((src, i) => (
              photoTypes[i] === 'video' ? (
                <video
                  key={i}
                  src={src}
                  controls
                  autoPlay
                  muted
                  loop
                  preload="metadata"
                  playsInline
                  style={{ width: "100%", aspectRatio: "4 / 5", objectFit: "cover", display: "block", marginBottom: i < photos.length - 1 ? 2 : 0, background: "#000" }}
                />
              ) : (
                // FIT-69: same 4:5 frame as the feed, using the post's saved crop position.
                <img key={i} src={src} style={{ width: "100%", aspectRatio: "4 / 5", objectFit: "cover", objectPosition: `center ${((post as any)?.media_positions?.[i] ?? 50)}%`, display: "block", marginBottom: i < photos.length - 1 ? 2 : 0 }} alt="" />
              )
            ))}
          </div>
        )}

        {/* Caption */}
        {post.caption && (
          <div style={{ fontSize: 15, color: C.text, lineHeight: 1.5, marginBottom: 16, whiteSpace: "pre-wrap" }}>
            {post.caption}
          </div>
        )}

        {/* Like / count row */}
        <div style={{ display: "flex", alignItems: "center", gap: 18, padding: "12px 0", borderTop: `1px solid ${C.border}`, borderBottom: `1px solid ${C.border}`, marginBottom: 18 }}>
          <button onClick={handleToggleLike} disabled={likeBusy} style={{ display: "flex", alignItems: "center", gap: 6, background: "none", border: "none", cursor: likeBusy ? "default" : "pointer", padding: 0, color: post.liked ? C.red : C.sub, fontSize: 14, fontWeight: 700 }}>
            <span style={{ fontSize: 20 }}>{post.liked ? "\u2764\uFE0F" : "\u{1F90D}"}</span>
            {(post.likes_count ?? 0)}
          </button>
          <div style={{ display: "flex", alignItems: "center", gap: 6, color: C.sub, fontSize: 14, fontWeight: 700 }}>
            <span style={{ fontSize: 18 }}>&#128172;</span>
            {(post.comments?.length ?? 0)}
          </div>
        </div>

        {/* Comments */}
        <div className="post-comments" style={{ marginBottom: 100 }}>
          <div style={{ fontWeight: 800, fontSize: 14, color: C.text, marginBottom: 12 }}>
            Comments {(post.comments?.length ?? 0) > 0 && <span style={{ color: C.sub, fontWeight: 600 }}>({post.comments?.length})</span>}
          </div>
          {(post.comments || []).length === 0 ? (
            <div style={{ fontSize: 13, color: C.sub, textAlign: "center", padding: "20px 0" }}>
              No comments yet. Be the first.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {(() => {
                const all = post.comments || [];
                const ids = new Set(all.map(c => c.id));
                const top = all.filter(c => !c.parent_id || !ids.has(c.parent_id));
                const repliesOf = (pid: string) => all.filter(c => c.parent_id === pid);
                const row = (c: Comment, isReply: boolean) => {
                  const isMineComment = c.user_id === user?.id;
                  const sz = isReply ? 26 : 32;
                  return (
                    <div key={c.id} style={{ display: "flex", gap: 10 }}>
                      {(c.users as any)?.avatar_video_url ? (
                        <video src={(c.users as any).avatar_video_url} poster={c.users?.avatar_url || undefined} autoPlay muted loop playsInline preload="metadata"
                          style={{ width: sz, height: sz, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
                      ) : c.users?.avatar_url ? (
                        <img src={c.users?.avatar_url} loading="lazy" decoding="async" style={{ width: sz, height: sz, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} alt="" />
                      ) : (
                        <div style={{ width: sz, height: sz, borderRadius: "50%", background: C.purple, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: isReply ? 11 : 13, flexShrink: 0 }}>
                          {(c.users?.full_name || "?")[0]}
                        </div>
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ background: C.card, borderRadius: 14, padding: "9px 13px", border: `1px solid ${C.border}` }}>
                          <div style={{ fontWeight: 700, fontSize: 13, color: C.text, marginBottom: 3 }}>
                            <NameLink username={c.users?.username} userId={(c as any).user_id || (c.users as any)?.id}>
                              {c.users?.full_name || "Unknown"}
                              <span style={{ color: C.sub, fontWeight: 500, marginLeft: 6 }}>@{c.users?.username || "user"}</span>
                            </NameLink>
                          </div>
                          <div style={{ fontSize: 14, color: C.text, lineHeight: 1.4, whiteSpace: "pre-wrap" }}>{c.content}</div>
                        </div>
                        <div style={{ display: "flex", gap: 12, marginTop: 4, paddingLeft: 4, fontSize: 11, color: C.sub }}>
                          <span>{new Date(c.created_at).toLocaleDateString()}</span>
                          {user && (
                            <button onClick={() => {
                              setReplyTo({ id: c.parent_id && ids.has(c.parent_id) ? c.parent_id : c.id, name: c.users?.full_name || c.users?.username || "them", username: c.users?.username || "" });
                              // Replying to a reply: start with their @handle so it's clear who you mean.
                              if (isReply && c.users?.username && c.user_id !== user.id) setCommentText(t => t.startsWith(`@${c.users!.username}`) ? t : `@${c.users!.username} ${t}`);
                              setTimeout(() => inputRef.current?.focus(), 0);
                            }} style={{ background: "none", border: "none", color: "#4A9D6E", fontSize: 11, cursor: "pointer", fontWeight: 700, padding: 0 }}>
                              Reply
                            </button>
                          )}
                          {isMineComment && (
                            <button onClick={() => handleDeleteComment(c.id)} style={{ background: "none", border: "none", color: C.red, fontSize: 11, cursor: "pointer", fontWeight: 600, padding: 0 }}>
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                };
                return top.map(c => {
                  const reps = repliesOf(c.id);
                  return (
                    <div key={c.id} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {row(c, false)}
                      {reps.length > 0 && (
                        <div style={{ marginLeft: 42, paddingLeft: 12, borderLeft: `2px solid ${C.border}`, display: "flex", flexDirection: "column", gap: 10 }}>
                          {reps.map(r => row(r, true))}
                        </div>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </div>
      </div>

      {/* Compose bar - sticky bottom */}
      {/* On phones the bottom tab bar (71px + safe area) sits at bottom:0, so lift the box above it. */}
      <style>{`@media (max-width: 767px){ .post-compose{ bottom: calc(71px + var(--safe-bottom, 0px)) !important; } .post-comments{ margin-bottom: 190px !important; } }`}</style>
      <div className="post-compose" style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: "rgba(13,13,13,0.96)", backdropFilter: "blur(10px)", borderTop: `1px solid ${C.border}`, padding: "12px 16px", zIndex: 20 }}>
       <div style={{ maxWidth: 600, margin: "0 auto" }}>
        {replyTo && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.sub, marginBottom: 8, paddingLeft: 6 }}>
            <span>Replying to <b style={{ color: C.text }}>{replyTo.name}</b></span>
            <button onClick={() => setReplyTo(null)} aria-label="Cancel reply" style={{ background: "none", border: "none", color: C.sub, cursor: "pointer", fontSize: 14, padding: 0 }}>✕</button>
          </div>
        )}
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <input
          ref={inputRef}
          value={commentText}
          onChange={e => setCommentText(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSubmitComment(); } }}
          placeholder={replyTo ? `Reply to ${replyTo.name}...` : "Add a comment..."}
          style={{
            flex: 1, padding: "11px 16px", borderRadius: 99, border: `1.5px solid ${C.border}`,
            background: C.card, color: C.text, fontSize: 14, outline: "none",
          }}
        />
        <button
          onClick={handleSubmitComment}
          disabled={!commentText.trim() || posting}
          style={{
            background: !commentText.trim() || posting ? C.border : `linear-gradient(135deg, ${C.purple}, ${C.purpleMid})`,
            color: "#fff", border: "none", padding: "11px 18px", borderRadius: 99, fontWeight: 800, fontSize: 13,
            cursor: !commentText.trim() || posting ? "not-allowed" : "pointer",
          }}
        >
          {posting ? "..." : replyTo ? "Reply" : "Post"}
        </button>
        </div>
       </div>
      </div>
    </div>
  );
}
