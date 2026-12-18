"use client";
import { useState, useEffect, useRef, useCallback, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { loadBlockedUsers } from "@/lib/blocks";
import { track } from "@/components/PostHogProvider";
import { ListItemSkeleton, SkeletonStyles } from "@/components/Skeleton";
import NameLink from "@/components/NameLink";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Participant {
  user_id: string;
  users: {
    id: string;
    username: string;
    full_name: string;
    avatar_url: string | null;
  };
}

interface ConversationRow {
  id: string;
  created_at: string;
  conversation_participants: Participant[];
  messages: { content: string; created_at: string; sender_id: string }[];
}

interface Conversation {
  id: string;
  created_at: string;
  otherUser: {
    id: string;
    username: string;
    full_name: string;
    avatar_url: string | null;
  };
  lastMessage: { content: string; created_at: string; sender_id: string } | null;
  unread: boolean;
  group_id?: string | null;
  isGroup?: boolean;
  group?: { id: string; name: string; emoji: string | null; slug: string | null; banner_url?: string | null; creator_id?: string | null } | null;
  // Set on group conversations only — user's role on that group. Owners
  // and moderators can change the group's photo from the chat header.
  myRole?: 'owner' | 'moderator' | 'member' | null;
  // Headcount for groups (so we can show "5 members" in the thread header).
  memberCount?: number;
}

interface Message {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  created_at: string;
  read_at: string | null;
}

interface UserResult {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function initials(name: string) {
  return name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

function formatTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60000) return "now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function AvatarCircle({ name, avatarUrl, avatarVideoUrl, size = 40 }: { name: string; avatarUrl?: string | null; avatarVideoUrl?: string | null; size?: number }) {
  if (avatarVideoUrl) {
    // Moving avatar — loops continuously at this size. The 10s cycle
    // we use on the big profile-page avatar would look glitchy here.
    return (
      <video
        src={avatarVideoUrl}
        poster={avatarUrl || undefined}
        autoPlay muted loop playsInline preload="metadata"
        className="rounded-full object-cover flex-shrink-0"
        style={{ width: size, height: size }}
      />
    );
  }
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        className="rounded-full object-cover flex-shrink-0"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <div
      className="rounded-full flex items-center justify-center flex-shrink-0 font-bold text-white text-sm"
      style={{ width: size, height: size, background: "#1F5F3F" }}
    >
      {initials(name)}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function MessagesPage() {
  return (
    <Suspense fallback={<div style={{ padding: 40, color: "#9CA3AF" }}>Loading...</div>}>
      <MessagesPageInner />
    </Suspense>
  );
}

function MessagesPageInner() {
  const { user } = useAuth();
  // Read ?conv=<id> from URL so navigating in from a profile's "Send DM" button
  // auto-opens that conversation instead of dropping the user on an empty page.
  const searchParams = useSearchParams();
  const initialConvId = searchParams?.get("conv") || null;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(initialConvId);
  const [messages, setMessages] = useState<Message[]>([]);
  // Sender info lookup for the active conversation. Populated when the
  // active conv is a group (so we can show "Liam Pavone" above each
  // message). For DMs we don't bother — name's already in the header.
  const [groupSenders, setGroupSenders] = useState<Record<string, { username: string; full_name: string | null; avatar_url: string | null; avatar_video_url?: string | null }>>({});
  const [inputText, setInputText] = useState("");
  const [loading, setLoading] = useState(true);
  const [showNewModal, setShowNewModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<UserResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [mobileShowThread, setMobileShowThread] = useState(!!initialConvId);

  const [msgPhoto, setMsgPhoto] = useState<File | null>(null);
  const [msgPhotoPreview, setMsgPhotoPreview] = useState<string | null>(null);
  const [msgUploading, setMsgUploading] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Load conversations via server API (bypasses RLS) ───────────────────────
  // loadConversations
  // Accepts a `silent` flag so background polls don't flip the global loading
  // state (which re-layouts the list and causes visible flicker). Only the
  // initial load sets loading=true.
  const loadConversations = useCallback(async (silent: boolean = false) => {
    if (!user) return;
    if (!silent) setLoading(true);
    try {
      // Run conversations fetch and blocked-users fetch in parallel.
      // Previously these were sequential (await get_conversations THEN await
      // loadBlockedUsers), doubling the latency for the first-paint of the
      // sidebar. Both queries are independent so Promise.all is safe.
      const [convsRes, blocks] = await Promise.all([
        fetch('/api/db', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get_conversations', payload: { userId: user.id } }),
        }).then(r => r.json()),
        loadBlockedUsers(user.id),
      ]);

      let next: Conversation[] = convsRes.conversations || [];

      // Filter out conversations with blocked users in either direction.
      // Apple Guideline 1.2: blocked users must not be able to reach the
      // blocker. Server-side would also be wise long-term but client filter
      // is enough for app-store compliance since blocking happens client-side.
      if (blocks.size > 0) {
        next = next.filter(c => c.otherUser?.id && !blocks.has(c.otherUser.id));
      }

      setConversations(prev => {
        // Avoid unnecessary state updates — only swap if the list actually changed.
        // Prevents flicker when polling returns the same data.
        if (prev.length !== next.length) return next;
        const changed = next.some((c: Conversation, i: number) =>
          c.id !== prev[i]?.id ||
          c.last_message !== prev[i]?.last_message ||
          c.last_message_at !== prev[i]?.last_message_at ||
          c.unread_count !== prev[i]?.unread_count
        );
        return changed ? next : prev;
      });
    } finally {
      if (!silent) setLoading(false);
    }
  }, [user]);

  // loadMessages
  // Fetches via server API to bypass RLS. Diffs the result and only swaps
  // state when something actually changed — critical because realtime
  // subscriptions can fire faster than HTTP polls and we don't want to
  // thrash re-renders.
  const loadMessages = useCallback(async (convId: string) => {
    const res = await fetch('/api/db', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'get_messages', payload: { conversationId: convId } }),
    });
    const json = await res.json();
    if (!json.messages) return;
    const next: Message[] = json.messages;
    setMessages(prev => {
      if (prev.length !== next.length) return next;
      // Only compare last message — if it's the same ID, the list is identical.
      // Avoids full-array compare on every poll while catching any append.
      const lastPrev = prev[prev.length - 1];
      const lastNext = next[next.length - 1];
      if (lastPrev?.id === lastNext?.id) return prev; // no change
      return next;
    });
  }, []);

  // ── Realtime subscription ───────────────────────────────────────────────────
  useEffect(() => {
    if (!activeConvId) return;

    // Tear down old channel before subscribing to new one
    if (channelRef.current) {
      channelRef.current.unsubscribe();
    }

    const channel = supabase
      .channel(`messages:${activeConvId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "messages",
          filter: `conversation_id=eq.${activeConvId}`,
        },
        (payload) => {
          const newMsg = payload.new as Message;
          setMessages((prev) => {
            if (prev.find((m) => m.id === newMsg.id)) return prev;
            return [...prev, newMsg];
          });
          // NOTE: previously this also called loadConversations() to refresh
          // the preview snippet in the sidebar. Removed because the 8s silent
          // poll handles that, and calling it here on every message was
          // re-rendering the whole page and causing the "shifting" bug.
        }
      )
      .subscribe();

    channelRef.current = channel;

    return () => {
      channel.unsubscribe();
    };
  }, [activeConvId]); // removed loadConversations from deps — it's no longer called from here

  // ── Realtime handles new messages — no more polling needed here ────────────
  // Removed the 3s setInterval poll: it was causing the "shifting" bug because
  // every poll triggered a messages refetch → state swap → scroll animation,
  // even when nothing changed. The realtime subscription below now does the
  // same job on-demand.

  // ── Scroll to bottom on new messages ───────────────────────────────────────
  // Only scrolls when message COUNT increases (a new message arrived).
  // Previous version used [messages] which fires on every state reference
  // change, causing visible scroll jank during polls.
  const prevMsgCountRef = useRef(0);
  useEffect(() => {
    if (messages.length > prevMsgCountRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    }
    prevMsgCountRef.current = messages.length;
  }, [messages.length]);

  // ── Initial load + silent background refresh ───────────────────────────────
  // Polling at 30s is a fallback for things realtime doesn't cover well:
  // new conversations started by others, unread count drift, server-side
  // edits. New messages in the active conversation are handled instantly
  // by the realtime subscription above, so we don't need an aggressive
  // poll. 30s strikes a balance between data freshness and not hammering
  // the API every few seconds (the previous 8s was overkill given realtime
  // already handles the common case).
  useEffect(() => {
    if (user) {
      loadConversations(false); // initial load shows spinner
      const poll = setInterval(() => loadConversations(true), 30000); // silent every 30s
      return () => clearInterval(poll);
    }
  }, [user, loadConversations]);

  // ── Select conversation ─────────────────────────────────────────────────────
  // Both DMs and group chats open in the same inline thread panel. The
  // get_messages query just loads whatever messages belong to the
  // conversation_id — it doesn't care if it's a group or DM.
  const selectConversation = (conv: Conversation) => {
    setActiveConvId(conv.id);
    loadMessages(conv.id);
    setMobileShowThread(true);
  };

  // Whenever activeConvId changes (including deep-link arrival via ?conv=...),
  // load that thread's messages. selectConversation already does this for the
  // click path; this effect covers the case where we set activeConvId without
  // going through that handler.
  useEffect(() => {
    if (activeConvId) {
      loadMessages(activeConvId);
    }
  }, [activeConvId, loadMessages]);

  // For group conversations, fetch each unique sender's profile so we can
  // show "Liam Pavone" above their messages. Skipped for DMs since the
  // thread header already shows the other person's name. Cached in
  // groupSenders so repeated loads don't refetch known users.
  useEffect(() => {
    const activeConv = conversations.find((c) => c.id === activeConvId);
    if (!activeConv?.isGroup || messages.length === 0) return;
    const knownIds = new Set(Object.keys(groupSenders));
    const missing = Array.from(new Set(messages.map(m => m.sender_id))).filter(id => !knownIds.has(id));
    if (missing.length === 0) return;
    (async () => {
      try {
        const { data } = await supabase
          .from('users')
          .select('id, username, full_name, avatar_url, avatar_video_url')
          .in('id', missing);
        if (data) {
          setGroupSenders(prev => {
            const next = { ...prev };
            for (const u of data as any[]) next[u.id] = u;
            return next;
          });
        }
      } catch (e) { console.error(e); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, activeConvId, conversations]);

  // ── Send message ────────────────────────────────────────────────────────────
  const sendMessage = async () => {
    if ((!inputText.trim() && !msgPhoto) || !activeConvId || !user) return;
    let content = inputText.trim();
    const photoToSend = msgPhoto;
    const previewToSend = msgPhotoPreview;

    setInputText("");
    setMsgPhoto(null);
    setMsgPhotoPreview(null);

    if (photoToSend) {
      setMsgUploading(true);
      try {
        const ext = photoToSend.name.split('.').pop() || 'jpg';
        const path = `dms/${activeConvId}/${Date.now()}.${ext}`;
        const { error: uploadErr } = await supabase.storage
          .from('activity')
          .upload(path, photoToSend, { upsert: true });
        if (!uploadErr) {
          const { data: { publicUrl } } = supabase.storage.from('activity').getPublicUrl(path);
          const photoLine = `[photo]: ${publicUrl}`;
          content = content ? `${content}\n${photoLine}` : photoLine;
        }
      } finally {
        setMsgUploading(false);
      }
    }

    if (!content) return;

    // Optimistically add the message to local state immediately so the UI
    // updates without waiting for the realtime subscription (which may be
    // disabled on the messages table or have latency on free tier).
    // The realtime handler dedupes by id so this is safe.
    const optimisticMsg: Message = {
      id: `temp-${Date.now()}`,
      conversation_id: activeConvId,
      sender_id: user.id,
      content,
      created_at: new Date().toISOString(),
    } as Message;
    setMessages(prev => [...prev, optimisticMsg]);

    const res = await fetch('/api/db', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'send_message', payload: { conversationId: activeConvId, senderId: user.id, content } }),
    });

    // DM activity is a deep-engagement signal — track every send.
    track("message_sent", {
      conversation_id: activeConvId,
      message_length: content.length,
    });

    // Replace the temp message with the real one from the server so future
    // edits/deletes work correctly. If realtime already fired, the dedup will
    // catch it.
    try {
      const json = await res.json();
      if (json?.message) {
        setMessages(prev => {
          const filtered = prev.filter(m => m.id !== optimisticMsg.id);
          if (filtered.find(m => m.id === json.message.id)) return filtered;
          return [...filtered, json.message];
        });
      } else {
        // Fallback: if API didn't return the inserted row, just refetch
        loadMessages(activeConvId);
      }
    } catch {
      loadMessages(activeConvId);
    }

    loadConversations(true); // silent refresh of sidebar previews
  };

  // ── Handle photo selection ───────────────────────────────────────────────────
  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setMsgPhoto(file);
    const reader = new FileReader();
    reader.onload = (ev) => setMsgPhotoPreview(ev.target?.result as string);
    reader.readAsDataURL(file);
    // Reset input so same file can be selected again
    e.target.value = '';
  };

  // ── Search users ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      const { data } = await supabase
        .from("users")
        .select("id, username, full_name, avatar_url, avatar_video_url")
        .ilike("username", `%${searchQuery}%`)
        .neq("id", user?.id ?? "")
        .limit(10);
      setSearchResults((data as UserResult[]) ?? []);
      setSearching(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, user]);

  // ── Start / open conversation ───────────────────────────────────────────────
  const openOrCreateConversation = async (otherUserId: string, otherUser?: UserResult) => {
    if (!user) return;
    setShowNewModal(false);
    setSearchQuery("");
    setSearchResults([]);

    const res = await fetch('/api/db', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create_conversation', payload: { userId: user.id, otherUserId } }),
    });
    const json = await res.json();
    if (json.error) { console.error('create_conversation error:', json.error); return; }

    const convId = json.conversationId;

    // If we already have the other user's info, optimistically add the conversation
    // so we don't depend on loadConversations finishing before setActiveConvId
    if (otherUser) {
      setConversations(prev => {
        if (prev.find(c => c.id === convId)) return prev;
        return [{
          id: convId,
          created_at: new Date().toISOString(),
          otherUser,
          lastMessage: null,
          unread: false,
        }, ...prev];
      });
    }

    setActiveConvId(convId);
    setMessages([]);
    setMobileShowThread(true);
    loadMessages(convId);
    loadConversations(true); // silent background refresh
  };

  const activeConv = conversations.find((c) => c.id === activeConvId);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div
      className="flex h-screen overflow-hidden"
      style={{ background: "#0F1117", color: "#E2E8F0" }}
    >
      {/* ── LEFT PANEL: Conversation list ── */}
      <div
        className={`flex flex-col border-r ${mobileShowThread ? "hidden md:flex" : "flex"} md:flex`}
        style={{
          width: "100%",
          maxWidth: 280,
          minWidth: 280,
          borderColor: "#1E2130",
          background: "#0F1117",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-4 py-4 border-b"
          style={{ borderColor: "#1E2130" }}
        >
          <span className="text-lg font-bold" style={{ color: "#E2E8F0" }}>
            💬 Messages
          </span>
          <button
            onClick={() => setShowNewModal(true)}
            className="text-sm font-semibold px-3 py-1.5 rounded-xl transition-all"
            style={{ background: "#1F5F3F", color: "#fff" }}
          >
            + New
          </button>
        </div>

        {/* Conversation list */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div>
              <SkeletonStyles />
              <ListItemSkeleton count={6} />
            </div>
          ) : conversations.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 px-4 text-center" style={{ color: "#8892A4" }}>
              <div className="text-4xl mb-3">💬</div>
              <p className="text-sm">No conversations yet</p>
              <p className="text-xs mt-1">Start one by clicking + New</p>
            </div>
          ) : (
            conversations.map((conv) => (
              <button
                key={conv.id}
                onClick={() => selectConversation(conv)}
                className="w-full flex items-center gap-3 px-4 py-3 text-left transition-all"
                style={{
                  background: activeConvId === conv.id ? "#161D19" : "transparent",
                  borderLeft: activeConvId === conv.id ? "3px solid #1F5F3F" : "3px solid transparent",
                }}
              >
                <AvatarCircle
                  name={conv.otherUser.full_name || conv.otherUser.username}
                  avatarUrl={conv.otherUser.avatar_url}
                  avatarVideoUrl={(conv.otherUser as any).avatar_video_url}
                  size={44}
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sm truncate" style={{ color: "#E2E8F0" }}>
                      {conv.otherUser.full_name || conv.otherUser.username}
                    </span>
                    {conv.lastMessage && (
                      <span className="text-xs ml-1 flex-shrink-0" style={{ color: "#8892A4" }}>
                        {formatTime(conv.lastMessage.created_at)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between mt-0.5">
                    <span className="text-xs truncate" style={{ color: "#8892A4" }}>
                      {conv.isGroup ? "Group chat" : `@${conv.otherUser.username}`}
                    </span>
                    {conv.unread && (
                      <div
                        className="w-2 h-2 rounded-full flex-shrink-0 ml-1"
                        style={{ background: "#1F5F3F" }}
                      />
                    )}
                  </div>
                  {conv.lastMessage && (
                    <p className="text-xs mt-0.5 truncate" style={{ color: "#8892A4" }}>
                      {conv.lastMessage.sender_id === user?.id ? "You: " : ""}
                      {conv.lastMessage.content}
                    </p>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {/* ── RIGHT PANEL: Active thread ── */}
      <div
        className={`flex flex-col flex-1 ${mobileShowThread ? "flex" : "hidden md:flex"}`}
        style={{ background: "#0F1117" }}
      >
        {activeConv ? (
          <>
            {/* Thread header — different look for DMs vs group chats.
                For groups we show "Group · N members" as the subtitle and,
                for owners/moderators, a small "Change photo" button. */}
            <div
              className="flex items-center gap-3 px-4 py-3 border-b"
              style={{ borderColor: "#1E2130", background: "#0F1117" }}
            >
              <button
                className="md:hidden mr-1"
                onClick={() => setMobileShowThread(false)}
                style={{ color: "#4A9D6E" }}
              >
                ←
              </button>
              {activeConv.isGroup ? (
                <AvatarCircle
                  name={activeConv.otherUser.full_name || activeConv.otherUser.username}
                  avatarUrl={activeConv.otherUser.avatar_url}
                  avatarVideoUrl={(activeConv.otherUser as any).avatar_video_url}
                  size={36}
                />
              ) : (
                <NameLink username={activeConv.otherUser.username} userId={activeConv.otherUser.id}>
                  <AvatarCircle
                    name={activeConv.otherUser.full_name || activeConv.otherUser.username}
                    avatarUrl={activeConv.otherUser.avatar_url}
                    avatarVideoUrl={(activeConv.otherUser as any).avatar_video_url}
                    size={36}
                  />
                </NameLink>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="font-semibold text-sm" style={{ color: "#E2E8F0" }}>
                  {activeConv.isGroup
                    ? (activeConv.otherUser.full_name || activeConv.otherUser.username)
                    : <NameLink username={activeConv.otherUser.username} userId={activeConv.otherUser.id}>{activeConv.otherUser.full_name || activeConv.otherUser.username}</NameLink>}
                </div>
                <div className="text-xs" style={{ color: "#8892A4" }}>
                  {activeConv.isGroup
                    ? `Group · ${activeConv.memberCount ?? 0} member${activeConv.memberCount === 1 ? "" : "s"}`
                    : `@${activeConv.otherUser.username}`}
                </div>
              </div>
              {/* Change photo affordance — only for group owners/mods.
                  Tapping the label opens the hidden file input below. */}
              {activeConv.isGroup && (activeConv.myRole === 'owner' || activeConv.myRole === 'moderator') && activeConv.group && (
                <label
                  htmlFor={`group-photo-${activeConv.group.id}`}
                  style={{
                    fontSize: 11, fontWeight: 700, color: "#4A9D6E",
                    background: "#161D19", border: "1px solid #3D2A6E",
                    padding: "6px 10px", borderRadius: 99, cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  📸 Change
                  <input
                    id={`group-photo-${activeConv.group.id}`}
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file || !activeConv.group) return;
                      try {
                        const { uploadPhoto } = await import('@/lib/uploadPhoto');
                        const { compressImage } = await import('@/lib/compressImage');
                        const reader = new FileReader();
                        reader.onload = async (ev) => {
                          const dataUrl = ev.target!.result as string;
                          const path = `groups/${activeConv.group!.id}/banner.jpg`;
                          const compressed = await compressImage(dataUrl);
                          const url = await uploadPhoto(compressed, 'activity', path);
                          if (url) {
                            const cacheBusted = `${url}?t=${Date.now()}`;
                            await fetch('/api/db', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                action: 'update_group_banner',
                                payload: { groupId: activeConv.group!.id, bannerUrl: cacheBusted, userId: user?.id || null },
                              }),
                            });
                            // Reload conversations so the new image appears immediately.
                            loadConversations();
                          }
                        };
                        reader.readAsDataURL(file);
                      } catch (err) { console.error(err); }
                      e.target.value = "";
                    }}
                  />
                </label>
              )}
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-2">
              {messages.map((msg) => {
                const isMine = msg.sender_id === user?.id;
                // Parse photo from content
                const photoMatch = msg.content.match(/^\[photo\]: (https?:\/\/\S+)(\n|$)/);
                const photoUrl = photoMatch ? photoMatch[1] : null;
                // Parse story_reply
                const storyMatch = msg.content.match(/^\[story_reply\]: (https?:\/\/\S+)(\n|$)/);
                const storyReplyUrl = storyMatch ? storyMatch[1] : null;
                // Parse story_reaction — same format but rendered as a big single emoji
                const reactMatch = msg.content.match(/^\[story_reaction\]: (https?:\/\/\S+)(\n|$)/);
                const storyReactUrl = reactMatch ? reactMatch[1] : null;

                let textContent: string;
                if (storyReactUrl) {
                  textContent = msg.content.replace(/^\[story_reaction\]: https?:\/\/\S+\n?/, '').trim();
                } else if (storyReplyUrl) {
                  textContent = msg.content.replace(/^\[story_reply\]: https?:\/\/\S+\n?/, '').trim();
                } else if (photoUrl) {
                  textContent = msg.content.replace(/^\[photo\]: https?:\/\/\S+\n?/, '').trim();
                } else {
                  textContent = msg.content;
                }

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                  >
                    {/* Sender label — only in groups, only on incoming
                        messages (your own messages are right-aligned + you
                        already know they're yours). Helps distinguish
                        between multiple participants. */}
                    {!isMine && activeConv.isGroup && groupSenders[msg.sender_id] && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4, marginLeft: 4, fontSize: 11, color: "#9CA3AF", fontWeight: 700 }}>
                        {groupSenders[msg.sender_id].avatar_video_url ? (
                          <video
                            src={groupSenders[msg.sender_id].avatar_video_url || ""}
                            poster={groupSenders[msg.sender_id].avatar_url || undefined}
                            autoPlay muted loop playsInline preload="metadata"
                            style={{ width: 18, height: 18, borderRadius: "50%", objectFit: "cover" }}
                          />
                        ) : groupSenders[msg.sender_id].avatar_url ? (
                          <img
                            src={groupSenders[msg.sender_id].avatar_url || ""}
                            alt=""
                            style={{ width: 18, height: 18, borderRadius: "50%", objectFit: "cover" }}
                          />
                        ) : (
                          <div style={{
                            width: 18, height: 18, borderRadius: "50%",
                            background: "linear-gradient(135deg, #1F5F3F, #4A9D6E)",
                            display: "flex", alignItems: "center", justifyContent: "center",
                            fontSize: 9, fontWeight: 800, color: "#fff",
                          }}>
                            {(groupSenders[msg.sender_id].full_name || groupSenders[msg.sender_id].username || "?")[0].toUpperCase()}
                          </div>
                        )}
                        <NameLink username={groupSenders[msg.sender_id].username} userId={msg.sender_id}>{groupSenders[msg.sender_id].full_name || groupSenders[msg.sender_id].username}</NameLink>
                      </div>
                    )}

                    {/* Story-reply / story-reaction header tag */}
                    {(storyReplyUrl || storyReactUrl) && !isMine && (
                      <div style={{ display:"flex", alignItems:"center", gap:6, marginBottom:4, fontSize:11, color:"#4A9D6E", fontWeight:700 }}>
                        <span>↩️</span>
                        <span>{storyReactUrl ? "Reacted to your story" : "Replied to your story"}</span>
                      </div>
                    )}
                    {(storyReplyUrl || storyReactUrl) && isMine && (
                      <div style={{ display:"flex", alignItems:"center", gap:6, marginBottom:4, fontSize:11, color:"#4A9D6E", fontWeight:700 }}>
                        <span>↩️</span>
                        <span>You {storyReactUrl ? "reacted to" : "replied to"} their story</span>
                      </div>
                    )}

                    {/* Reaction render: large emoji + small story tile */}
                    {storyReactUrl ? (
                      <div style={{ display:"flex",alignItems:"center",gap:8 }}>
                        <a href={storyReactUrl} target="_blank" rel="noopener noreferrer">
                          <img src={storyReactUrl} alt=""
                            style={{ width:42, height:56, borderRadius:8, objectFit:"cover",
                              border:"1.5px solid #1B231E" }}/>
                        </a>
                        <div style={{
                          fontSize:36, lineHeight:1,
                          padding:"6px 12px", borderRadius:99,
                          background: isMine ? "rgba(124,58,237,0.18)" : "#161D19",
                          border: `1.5px solid ${isMine ? "#1F5F3F" : "#1B231E"}`,
                        }}>
                          {textContent || "❤️"}
                        </div>
                      </div>
                    ) : (
                      <div
                        className="max-w-xs lg:max-w-md rounded-2xl text-sm overflow-hidden"
                        style={{
                          background: isMine ? "#1F5F3F" : "#161D19",
                          color: isMine ? "#fff" : "#E2E8F0",
                          borderBottomRightRadius: isMine ? 4 : undefined,
                          borderBottomLeftRadius: !isMine ? 4 : undefined,
                        }}
                      >
                        {storyReplyUrl && (
                          <a
                            href={storyReplyUrl} target="_blank" rel="noopener noreferrer"
                            style={{ display:"block", padding:"6px 6px 0", textDecoration:"none" }}
                          >
                            <div style={{
                              display:"flex", alignItems:"center", gap:8,
                              padding:"6px 8px",
                              background: isMine ? "rgba(0,0,0,0.2)" : "rgba(124,58,237,0.15)",
                              border: `1px solid ${isMine ? "rgba(255,255,255,0.2)" : "rgba(124,58,237,0.4)"}`,
                              borderRadius: 10,
                            }}>
                              <img src={storyReplyUrl} alt=""
                                style={{ width:36, height:48, borderRadius:6, objectFit:"cover", flexShrink:0 }}/>
                              <div style={{ fontSize:11, fontWeight:600, opacity:0.85, lineHeight:1.3 }}>
                                {isMine ? "Your reply to" : "Their reply to"}<br/>this story
                              </div>
                            </div>
                          </a>
                        )}
                        {photoUrl && (
                          <img
                            src={photoUrl}
                            alt=""
                            style={{ maxWidth: 220, display: "block", borderRadius: textContent ? "12px 12px 0 0" : 12 }}
                          />
                        )}
                        {textContent && (
                          <div className="px-4 py-2.5">{textContent}</div>
                        )}
                        {!textContent && !photoUrl && !storyReplyUrl && (
                          <div className="px-4 py-2.5">{msg.content}</div>
                        )}
                      </div>
                    )}
                    <span className="text-xs mt-0.5 px-1" style={{ color: "#8892A4" }}>
                      {formatTime(msg.created_at)}
                    </span>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>

            {/* Input bar */}
            <div
              className="border-t px-4 py-3"
              style={{ borderColor: "#1E2130", background: "#0F1117" }}
            >
              {/* Photo preview */}
              {msgPhotoPreview && (
                <div className="flex items-start gap-2 mb-2">
                  <div style={{ position: "relative", display: "inline-block" }}>
                    <img
                      src={msgPhotoPreview}
                      alt="preview"
                      style={{ maxHeight: 80, maxWidth: 120, borderRadius: 10, display: "block" }}
                    />
                    <button
                      onClick={() => { setMsgPhoto(null); setMsgPhotoPreview(null); }}
                      className="absolute top-0 right-0 flex items-center justify-center text-xs font-bold rounded-full"
                      style={{ width: 18, height: 18, background: "#EF4444", color: "#fff", transform: "translate(40%,-40%)", border: "none", cursor: "pointer", lineHeight: 1 }}
                    >✕</button>
                  </div>
                </div>
              )}
              <div className="flex items-center gap-2">
                {/* Hidden file input */}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={handlePhotoSelect}
                />
                {/* Attach button */}
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-all"
                  style={{
                    background: msgPhoto ? "#1F5F3F22" : "#161D19",
                    color: msgPhoto ? "#4A9D6E" : "#8892A4",
                    border: "1px solid #232C27",
                    fontSize: 16,
                    cursor: "pointer",
                  }}
                  title="Attach photo"
                >
                  🖼️
                </button>
                <input
                  type="text"
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  placeholder={msgPhoto ? "Add a caption… (optional)" : "Type a message…"}
                  className="flex-1 rounded-2xl px-4 py-2.5 text-sm outline-none"
                  style={{
                    background: "#161D19",
                    color: "#E2E8F0",
                    border: "1px solid #232C27",
                  }}
                />
                <button
                  onClick={sendMessage}
                  disabled={(!inputText.trim() && !msgPhoto) || msgUploading}
                  className="flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center transition-all"
                  style={{
                    background: (inputText.trim() || msgPhoto) && !msgUploading ? "#1F5F3F" : "#161D19",
                    color: (inputText.trim() || msgPhoto) && !msgUploading ? "#fff" : "#8892A4",
                  }}
                >
                  {msgUploading ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-5 h-5 animate-spin">
                      <circle cx="12" cy="12" r="10" strokeDasharray="31.4" strokeDashoffset="10"/>
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="currentColor" className="w-5 h-5">
                      <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center" style={{ color: "#8892A4" }}>
            <div className="text-6xl mb-4">💬</div>
            <p className="text-lg font-semibold" style={{ color: "#E2E8F0" }}>
              Select a conversation
            </p>
            <p className="text-sm mt-1">to start messaging</p>
          </div>
        )}
      </div>

      {/* ── NEW CONVERSATION MODAL ── */}
      {showNewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.7)" }}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowNewModal(false);
              setSearchQuery("");
              setSearchResults([]);
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-3xl shadow-2xl overflow-hidden"
            style={{ background: "#161D19", border: "1px solid #232C27" }}
          >
            <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: "#232C27" }}>
              <span className="font-bold text-base" style={{ color: "#E2E8F0" }}>
                New Message
              </span>
              <button
                onClick={() => {
                  setShowNewModal(false);
                  setSearchQuery("");
                  setSearchResults([]);
                }}
                style={{ color: "#8892A4" }}
                className="text-lg font-bold hover:opacity-70"
              >
                ✕
              </button>
            </div>

            <div className="px-5 py-4">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by username…"
                autoFocus
                className="w-full rounded-xl px-4 py-2.5 text-sm outline-none"
                style={{
                  background: "#0F1117",
                  color: "#E2E8F0",
                  border: "1px solid #232C27",
                }}
              />
            </div>

            <div className="overflow-y-auto" style={{ maxHeight: 300 }}>
              {searching && (
                <div className="px-5 py-3 text-sm text-center" style={{ color: "#8892A4" }}>
                  Searching…
                </div>
              )}
              {!searching && searchQuery && searchResults.length === 0 && (
                <div className="px-5 py-3 text-sm text-center" style={{ color: "#8892A4" }}>
                  No users found
                </div>
              )}
              {searchResults.map((u) => (
                <button
                  key={u.id}
                  onClick={() => openOrCreateConversation(u.id, u)}
                  className="w-full flex items-center gap-3 px-5 py-3 transition-all"
                  style={{ background: "transparent" }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = "#1F5F3F22")}
                  onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <AvatarCircle name={u.full_name || u.username} avatarUrl={u.avatar_url} avatarVideoUrl={(u as any).avatar_video_url} size={40} />
                  <div className="text-left">
                    <div className="font-semibold text-sm" style={{ color: "#E2E8F0" }}>
                      {u.full_name || u.username}
                    </div>
                    <div className="text-xs" style={{ color: "#8892A4" }}>
                      @{u.username}
                    </div>
                  </div>
                </button>
              ))}
            </div>
            <div className="h-4" />
          </div>
        </div>
      )}
    </div>
  );
}


