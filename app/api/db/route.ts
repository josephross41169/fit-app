import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { detectStrictPRs, buildHistoricalMaxes, recomputeAllPRs, type ActivityLogRow } from '@/lib/prs';
import { recomputeGoalProgress, isGoalComplete, type Goal as GoalType, type ActivityLog as GoalActivityLog } from '@/lib/goals';
// Push notification sender — fire-and-forget. Each notification insert
// site below also calls this so a banner shows up on the recipient's
// device. If VAPID env vars aren't set, sendPushToUser is a no-op.
import { sendPushToUser } from '@/lib/pushServer';
import { XP_FOR_NEXT, type Level } from '@/lib/tiers';
import * as GCH from '@/lib/groupChallenges';
import * as CC from '@/lib/coupleChallenges';
import * as GBD from '@/lib/groupBadgeDefs'
import { crewAction, CREW_ACTIONS } from '@/lib/crewServer';
import { gpAction, GP_ACTIONS } from '@/lib/groupPostsServer';
import { pruneBlocked, userIdFromToken } from '@/lib/blockFilter';
import { disconnect as disconnectWearable } from '@/lib/wearables';

// Mark as dynamic to avoid static collection at build time
export const dynamic = 'force-dynamic';

// Service role — bypasses RLS for trusted server-side operations
// Guard against missing env at build time
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-key-for-build';
const admin = createClient(supabaseUrl, serviceKey);

// ─────────────────────────────────────────────────────────────────────────────
// CORS — the native iOS/Android app calls this API cross-origin from
// `capacitor://localhost`. The browser/WebView blocks the response unless we
// echo back Access-Control-Allow-Origin. We previously relied on root
// middleware.ts for this, but middleware does not reliably apply to these
// API responses in production (the native app reported "NETWORK FAIL /
// Load failed"), so we set the headers directly on every response here and
// answer the OPTIONS preflight in-route. This is self-contained and does not
// depend on middleware running.
// ─────────────────────────────────────────────────────────────────────────────
const ALLOWED_ORIGINS = new Set([
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'https://localhost',
  'https://liveleeapp.com',
  'https://www.liveleeapp.com',
]);

function corsHeaders(req: NextRequest): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  // Echo the caller's origin if allow-listed; fall back to the native shell
  // origin so the app is never blocked even if the Origin header is unusual.
  const allow = ALLOWED_ORIGINS.has(origin) ? origin : 'capacitor://localhost';
  return {
    'Access-Control-Allow-Origin': allow,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Access-Control-Max-Age': '86400',
  };
}

// Attach CORS headers onto a response produced by the handlers below.
function withCors(res: Response, req: NextRequest): Response {
  const headers = corsHeaders(req);
  for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  return res;
}

// Preflight — browsers/WebViews send OPTIONS before a cross-origin request.
export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

/** Haversine distance in miles between two lat/lng points. Used by location
 *  search ranking and the find-or-create dedup guard. Approximation is
 *  accurate within a few feet over ~10mi distances which is plenty for our
 *  1-mile dedup radius. */
function distanceMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3958.8; // Earth radius in miles
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Helper for the For You + Following feeds: takes raw post rows from
// supabase, sorts each post's nested comments chronologically, and hydrates
// the "_liked" boolean per viewer. Used by both the ranked For You feed
// and the simpler followingOnly path so they share consistent shape.
async function hydrateFeedPosts(rows: any[], viewerId: string | undefined, db: any) {
  const sorted = rows.map((p: any) => ({
    ...p,
    comments: (p.comments || []).sort((a: any, b: any) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()),
  }));

  let likedPostIds = new Set<string>();
  if (viewerId && sorted.length > 0) {
    const postIds = sorted.map((p: any) => p.id);
    const { data: likeData } = await db.from('likes')
      .select('post_id').eq('user_id', viewerId).in('post_id', postIds);
    if (likeData) likedPostIds = new Set(likeData.map((l: any) => l.post_id));
  }
  return sorted.map((p: any) => ({ ...p, _liked: likedPostIds.has(p.id) }));
}

function hasFeedPhoto(post: any) {
  const values = [post?.media_urls, post?.media_url, post?.photo_url];
  for (const value of values) {
    if (!value) continue;
    if (Array.isArray(value) && value.some(Boolean)) return true;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed || trimmed === '[]') continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed) && parsed.some(Boolean)) return true;
      } catch {
        return true;
      }
    }
  }
  return false;
}

async function handleGET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action');
    const userId = searchParams.get('userId');

    // ── Get all groups ─────────────────────────────────────────────────────
    if (action === 'get_groups') {
      const { data: groups, error } = await admin
        .from('groups')
        .select('*')
        .order('member_count', { ascending: false });

      if (error) return NextResponse.json({ groups: [] });

      // Check membership for current user
      let memberGroupIds: string[] = [];
      if (userId) {
        const { data: memberships } = await admin
          .from('group_members')
          .select('group_id')
          .eq('user_id', userId);
        memberGroupIds = (memberships || []).map((m: any) => m.group_id);
      }

      // Fetch upcoming events for all groups in two batched queries
      // (one per source table) to avoid N+1. Cutoff is "now minus 24h" to
      // match the per-group page filter so events that started today still
      // show as upcoming.
      const groupIds = (groups || []).map((g: any) => g.id);
      const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      // events table (newer schema)
      const { data: newEvents } = await admin
        .from('events')
        .select('id, title, event_date, date_tbd, group_id')
        .in('group_id', groupIds)
        .eq('is_public', true)
        .or(`event_date.gte.${cutoffIso},date_tbd.eq.true`)
        .order('event_date', { ascending: true });

      // group_events legacy table — column subset chosen to match what the
      // UI ultimately renders (name + date + time)
      const { data: legacyEvents } = await admin
        .from('group_events')
        .select('id, name, event_date, group_id')
        .in('group_id', groupIds)
        .gte('event_date', cutoffIso)
        .order('event_date', { ascending: true });

      // Bucket the soonest upcoming event per group from either source.
      const nextEventByGroup: Record<string, any> = {};
      for (const ev of (newEvents || []) as any[]) {
        if (nextEventByGroup[ev.group_id]) continue; // already have a sooner one
        if (ev.date_tbd) {
          nextEventByGroup[ev.group_id] = { name: ev.title, date: 'TBD', time: '' };
        } else if (ev.event_date) {
          const d = new Date(ev.event_date);
          nextEventByGroup[ev.group_id] = {
            name: ev.title,
            date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
            time: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
          };
        }
      }
      for (const ev of (legacyEvents || []) as any[]) {
        if (nextEventByGroup[ev.group_id]) continue;
        const d = new Date(ev.event_date);
        nextEventByGroup[ev.group_id] = {
          name: ev.name,
          date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          time: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
        };
      }

      const enriched = (groups || []).map((g: any) => ({
        ...g,
        is_member: memberGroupIds.includes(g.id),
        next_event: nextEventByGroup[g.id] || null,
      }));

      return NextResponse.json({ groups: enriched });
    }

    // ── Get single group with full details ─────────────────────────────────
    if (action === 'get_group') {
      const groupId = searchParams.get('groupId');
      if (!groupId) return NextResponse.json({ error: 'Missing groupId' }, { status: 400 });

      // Try UUID lookup first, then slug
      let groupData: any = null;
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (uuidRegex.test(groupId)) {
        const { data } = await admin.from('groups').select('*').eq('id', groupId).single();
        groupData = data;
      }
      if (!groupData) {
        const { data } = await admin.from('groups').select('*').eq('slug', groupId).single();
        groupData = data;
      }
      if (!groupData) return NextResponse.json({ group: null });

      const gid = groupData.id;
      // Private groups: only trust the verified caller (access token), never
      // a userId in the URL, when deciding whether to show members' content.
      const viewerId: string | null = groupData.is_private ? await callerId(req) : userId;

      // Single parallel fan-out for everything that depends on group id.
      // Previously this was split into two sequential blocks (5 queries
      // for posts/events/etc., THEN 2 more for the user's membership +
      // joined challenges), which forced a second round-trip on every
      // group page load. Folding both blocks into one Promise.all cuts
      // ~50-200ms off the cold load.
      const [
        postsRes, eventsRes, challengesRes, notesRes, membersRes,
        memCheckRes, cpRes,
      ] = await Promise.all([
        admin.from('group_posts')
          .select('*, user:users!group_posts_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)')
          .eq('group_id', gid)
          .order('created_at', { ascending: false })
          .limit(20),
        admin.from('group_events')
          .select('*')
          .eq('group_id', gid)
          .order('event_date', { ascending: true }),
        admin.from('challenges')
          .select('*, challenge_participants(user_id, score, users(full_name, username, avatar_url,avatar_video_url))')
          .eq('group_id', gid)
          .order('created_at', { ascending: false }),
        admin.from('community_notes')
          .select('*, user:users!community_notes_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)')
          .eq('group_id', gid)
          .order('created_at', { ascending: false })
          .limit(30),
        admin.from('group_members')
          .select('*, user:users!group_members_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)')
          .eq('group_id', gid)
          .order('joined_at', { ascending: true }),
        // Membership check — only relevant when we have a userId. When
        // unauthenticated, resolve immediately to a no-op shape.
        viewerId
          ? admin.from('group_members')
              .select('role')
              .eq('group_id', gid)
              .eq('user_id', viewerId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
        // User's joined challenges across the whole app — lets the client
        // mark "joined" state on each challenge. Independent of which
        // challenges this group has, so safe to run in parallel.
        viewerId
          ? admin.from('challenge_participants')
              .select('challenge_id')
              .eq('user_id', viewerId)
          : Promise.resolve({ data: [] as any[] }),
      ]);

      const isMember = !!(memCheckRes as any).data;
      const joinedChallengeIds: string[] = ((cpRes as any).data || []).map((r: any) => r.challenge_id);

      // Auto-lock expired challenges. We DON'T await these writes — the
      // response goes back to the client immediately and the writes run
      // in the background. We still flip is_active=false on the local
      // copy so the client sees the correct state right away even though
      // the DB write is in flight.
      const nowIso = new Date().toISOString();
      const expiredChallenges = (challengesRes.data || []).filter((ch: any) =>
        ch.is_active && ch.deadline && ch.deadline < nowIso
      );
      if (expiredChallenges.length > 0) {
        // Fire-and-forget: collect the promises but don't await them.
        // Errors get logged and dropped — the next get_group call will
        // retry the deactivate. This is fine because the local
        // is_active=false flip below makes the client behave as if it
        // already happened.
        Promise.all(expiredChallenges.map((ch: any) =>
          admin.from('challenges').update({ is_active: false }).eq('id', ch.id)
        )).catch((e) => console.error('[get_group] auto-lock failed', e));
        expiredChallenges.forEach((ch: any) => { ch.is_active = false; });
      }

      // Private group + not a member → only the public "cover" (name, photo,
      // description, member count). Plus whether they already asked to join.
      const isOwnerViewer = !!viewerId && (groupData.created_by === viewerId || groupData.creator_id === viewerId);
      // Someone with a pending invite can look around before deciding.
      let invite: { id: string; invited_by: string | null; inviter_name: string } | null = null;
      if (!isMember && !isOwnerViewer) {
        const inviteeId = viewerId || await callerId(req);
        if (inviteeId) {
          try {
            const { data: inv } = await admin.from('group_invites').select('id, inviter_id')
              .eq('group_id', gid).eq('invitee_id', inviteeId).eq('status', 'pending').maybeSingle();
            if (inv) invite = { id: inv.id, invited_by: inv.inviter_id, inviter_name: await userName(inv.inviter_id) };
          } catch { /* table may not exist yet */ }
        }
      }
      const locked = !!groupData.is_private && !isMember && !isOwnerViewer && !invite;
      let joinRequest: string | null = null;
      if (groupData.is_private && viewerId && !isMember) {
        try {
          const { data: jr } = await admin.from('group_join_requests').select('status')
            .eq('group_id', gid).eq('user_id', viewerId).eq('status', 'pending').maybeSingle();
          if (jr) joinRequest = 'pending';
        } catch { /* table may not exist yet */ }
      }

      return NextResponse.json({
        group: groupData,
        posts: locked ? [] : postsRes.data || [],
        events: locked ? [] : eventsRes.data || [],
        challenges: locked ? [] : challengesRes.data || [],
        notes: locked ? [] : notesRes.data || [],
        members: locked ? [] : membersRes.data || [],
        is_member: isMember,
        locked,
        join_request: joinRequest,
        invite,
        joined_challenge_ids: joinedChallengeIds,
      });
    }

    // ── Get leaderboard for a group ────────────────────────────────────────
    if (action === 'get_leaderboard') {
      const groupId = searchParams.get('groupId');
      const challengeId = searchParams.get('challengeId');
      if (!groupId) return NextResponse.json({ leaderboard: [] });

      let query = admin
        .from('leaderboard_entries')
        // Join challenges so we can filter out entries from completed/inactive challenges.
        // `challenges!inner` enforces that the joined row exists — no orphan entries
        // (where the challenge was deleted but leaderboard_entries rows lingered).
        .select('*, user:users!leaderboard_entries_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url), challenge:challenges!inner(id,name,emoji,metric_label,is_active,deadline)')
        .eq('group_id', groupId)
        .eq('challenge.is_active', true)  // hide entries from ended/deleted challenges
        .order('score', { ascending: false })
        .limit(50);

      if (challengeId) {
        query = query.eq('challenge_id', challengeId);
      }

      const { data } = await query;

      // Second-pass filter: drop anything whose challenge deadline has passed.
      // The is_active flag above catches explicit deactivation; this catches
      // time-based expiry where is_active wasn't updated.
      const nowIso = new Date().toISOString();
      const filtered = (data || []).filter((entry: any) =>
        !entry.challenge?.deadline || entry.challenge.deadline > nowIso
      );
      return NextResponse.json({ leaderboard: filtered });
    }

    // ── Get user's joined groups ───────────────────────────────────────────
    if (action === 'get_user_groups') {
      const userId = searchParams.get('userId');
      if (!userId) return NextResponse.json({ groups: [] });
      const { data: memberships } = await admin
        .from('group_members')
        .select('group_id, groups(*)')
        .eq('user_id', userId);
      const groups = (memberships || []).map((m: any) => m.groups).filter(Boolean);
      return NextResponse.json({ groups });
    }

    // ── Get event comments ─────────────────────────────────────────────────
    if (action === 'get_event_comments') {
      const eventId = searchParams.get('eventId');
      const { data: comments } = await admin
        .from('group_event_comments')
        .select('*, users(full_name, username)')
        .eq('event_id', eventId)
        .order('created_at', { ascending: true });
      return NextResponse.json({
        comments: (comments || []).map((c: any) => ({
          user: c.users?.full_name || c.users?.username || 'Anonymous',
          text: c.content,
          time: new Date(c.created_at).toLocaleTimeString(),
        })),
      });
    }

    // ── Get activity comments ──────────────────────────────────────────────
    if (action === 'get_activity_comments') {
      const cardId = searchParams.get('cardId');
      if (!cardId) return NextResponse.json({ comments: [] });
      const { data } = await admin
        .from('activity_comments')
        .select('*, commenter:users!activity_comments_commenter_id_fkey(id,username,full_name,avatar_url,avatar_video_url)')
        .eq('activity_card_id', cardId)
        .order('created_at', { ascending: true });
      return NextResponse.json({ comments: data || [] });
    }

    // ── Get local posts by city ────────────────────────────────────────────
    if (action === 'get_local_posts') {
      const city = searchParams.get('city') || 'Las Vegas';
      const cityKey = city.split(',')[0].trim();
      const { data } = await admin
        .from('posts')
        .select('*, user:users!posts_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url,city)')
        .ilike('location', `%${cityKey}%`)
        .order('created_at', { ascending: false })
        .limit(50);
      return NextResponse.json({ posts: data || [] });
    }

    // ── MODERATION: Get list of users the current user has blocked ─────────
    // Returns user profile info for each blocked user so the settings page
    // can render the list with avatars. Private endpoint — only returns
    // blocks where the caller is the blocker.
    if (action === 'get_blocked_users') {
      if (!userId) return NextResponse.json({ blocked: [] });
      const { data } = await admin
        .from('user_blocks')
        .select('created_at, blocked:users!user_blocks_blocked_id_fkey(id, username, full_name, avatar_url,avatar_video_url)')
        .eq('blocker_id', userId)
        .order('created_at', { ascending: false });
      return NextResponse.json({ blocked: data || [] });
    }

    return NextResponse.json({ error: 'Unknown GET action' }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

// ── Blocking ────────────────────────────────────────────────────────────────
/** Everyone `uid` has blocked plus everyone who has blocked `uid`. */
async function blockedIdsFor(uid: string): Promise<Set<string>> {
  const { data, error } = await admin.from('user_blocks').select('blocker_id, blocked_id')
    .or(`blocker_id.eq.${uid},blocked_id.eq.${uid}`);
  if (error) throw new Error(error.message);
  return new Set((data || []).map((b: any) => b.blocker_id === uid ? b.blocked_id : b.blocker_id));
}
/** Has either person blocked the other? */
async function isBlockedPair(a?: string | null, b?: string | null): Promise<boolean> {
  if (!a || !b || a === b) return false;
  try { return (await blockedIdsFor(a)).has(b); } catch { return false; }
}
/** Phone notification caused by another person — never sent between blocked people. */
async function pushFrom(actorId: string | null | undefined, toId: string, payload: Parameters<typeof sendPushToUser>[1]) {
  if (await isBlockedPair(actorId, toId)) return;
  return sendPushToUser(toId, payload);
}
// These need to show blocked people (Settings → Blocked) or carry the list itself.
const UNFILTERED_ACTIONS = new Set(['get_blocked_users', 'get_block_ids', 'block_user', 'unblock_user', 'delete_account']);
/** Take blocked people out of whatever a handler is about to return. */
async function withoutBlocked(run: Promise<Response>, req: NextRequest, action: string | null): Promise<Response> {
  // The token only decides whose block list to apply, and applying one can only
  // remove data, so it doesn't need verifying here.
  const uid = userIdFromToken((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''));
  if (!uid || !/^[0-9a-f-]{36}$/i.test(uid) || (action && UNFILTERED_ACTIONS.has(action))) return run;
  const [res, blocked] = await Promise.all([run, blockedIdsFor(uid).catch(() => new Set<string>())]);
  if (!res.ok || !blocked.size) return res;
  try {
    return NextResponse.json(pruneBlocked(await res.clone().json(), blocked), { status: res.status });
  } catch { return res; }
}

// Who is actually calling? Reads the Supabase access token the client attaches
// (lib/mobileFetchShim.ts) and verifies it. Returns null if missing/invalid.
async function callerId(req: NextRequest): Promise<string | null> {
  const h = req.headers.get('authorization') || '';
  const token = h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
  if (!token) return null;
  try {
    const { data } = await admin.auth.getUser(token);
    return data?.user?.id ?? null;
  } catch {
    return null;
  }
}

// ── Group helpers (private groups, join requests, group inbox) ─────────────
type GroupRole = 'owner' | 'moderator' | 'member' | null;
async function groupRoleOf(groupId: string, uid: string | null): Promise<GroupRole> {
  if (!uid) return null;
  const { data: g } = await admin.from('groups').select('created_by, creator_id').eq('id', groupId).maybeSingle();
  if (g && (g.created_by === uid || g.creator_id === uid)) return 'owner';
  const { data: m } = await admin.from('group_members').select('role').eq('group_id', groupId).eq('user_id', uid).maybeSingle();
  if (!m) return null;
  return m.role === 'owner' ? 'owner' : (m.role === 'moderator' || m.role === 'admin') ? 'moderator' : 'member';
}
const isGroupStaff = (r: GroupRole) => r === 'owner' || r === 'moderator';
async function groupStaffIds(groupId: string): Promise<string[]> {
  const ids = new Set<string>();
  const { data: g } = await admin.from('groups').select('created_by, creator_id').eq('id', groupId).maybeSingle();
  if (g?.created_by) ids.add(g.created_by);
  if (g?.creator_id) ids.add(g.creator_id);
  const { data: mods } = await admin.from('group_members').select('user_id, role').eq('group_id', groupId).in('role', ['owner', 'moderator', 'admin']);
  (mods || []).forEach((m: any) => ids.add(m.user_id));
  return Array.from(ids);
}
async function userName(uid: string | null): Promise<string> {
  if (!uid) return 'Someone';
  const { data } = await admin.from('users').select('full_name, username').eq('id', uid).maybeSingle();
  return data?.full_name || data?.username || 'Someone';
}
/** Write an entry to the group's own notification feed (best-effort). */
async function logGroupEvent(groupId: string, type: string, actorId: string | null, subjectId: string | null, body: string) {
  try { await admin.from('group_notifications').insert({ group_id: groupId, type, actor_id: actorId, subject_id: subjectId, body }); } catch { /* table may not exist yet */ }
}
/** Add someone to a group as a member: row, first-group badge, member count. */
async function addGroupMember(groupId: string, userId: string): Promise<{ ok: boolean; already?: boolean; error?: string }> {
  const { data: existing } = await admin.from('group_members').select('user_id').eq('group_id', groupId).eq('user_id', userId).maybeSingle();
  if (existing) return { ok: true, already: true };
  const { error } = await admin.from('group_members').insert({ group_id: groupId, user_id: userId, role: 'member' });
  if (error) return { ok: false, error: error.message };
  try {
    const { data: alreadyEarned } = await admin.from('badges').select('id').eq('user_id', userId).eq('badge_id', 'group-member').limit(1).maybeSingle();
    if (!alreadyEarned) await admin.from('badges').insert({ user_id: userId, badge_id: 'group-member', note: 'auto' });
  } catch (e) { console.error('[addGroupMember] badge award failed', e); }
  try {
    const { error: rpcErr } = await admin.rpc('increment_group_member_count', { gid: groupId });
    if (rpcErr) throw rpcErr;
  } catch {
    const { data } = await admin.from('groups').select('member_count').eq('id', groupId).single();
    if (data) await admin.from('groups').update({ member_count: (data.member_count || 0) + 1 }).eq('id', groupId);
  }
  return { ok: true };
}

// Actions that delete accounts or change other people's group membership must
// come from the user named in the payload — otherwise anyone who knows a user
// id could delete that account or kick people out of groups.
const VERIFIED_ACTIONS: Record<string, string> = {
  delete_account: 'userId',
  block_user: 'blockerId',
  unblock_user: 'blockerId',
  set_member_role: 'actorId',
  kick_member: 'actorId',
};

async function handlePOST(req: NextRequest) {
  try {
    const { action, payload } = await req.json();

    if (VERIFIED_ACTIONS[action]) {
      const claimed = payload?.[VERIFIED_ACTIONS[action]];
      const cid = await callerId(req);
      if (!cid || cid !== claimed) {
        return NextResponse.json({ error: 'Not authorized. Please sign in again.' }, { status: 401 });
      }
    }

    if (action === 'award_xp') {
      const { userId, category } = payload || {};
      const allowed = new Set(['workout', 'cardio', 'nutrition', 'wellness', 'feed_post']);
      if (!userId || !allowed.has(category)) {
        return NextResponse.json({ error: 'Missing or invalid XP award fields' }, { status: 400 });
      }

      const xpAmount = 3;
      const { error: insertError } = await admin
        .from('user_xp_log')
        .insert({ user_id: userId, category, xp_amount: xpAmount });

      if (insertError) {
        if (insertError.code === '23505') {
          const { data: profile, error: profileError } = await admin
            .from('users')
            .select('xp_in_level, current_level')
            .eq('id', userId)
            .single();
          if (profileError) {
            console.error('[xp] duplicate award lookup failed:', profileError.message);
            return NextResponse.json({ error: profileError.message }, { status: 500 });
          }
          return NextResponse.json({
            awarded: false,
            newXp: profile?.xp_in_level ?? 0,
            currentLevel: profile?.current_level ?? 1,
            leveledUp: false,
          });
        }

        console.error('[xp] service-role insert failed:', insertError.message, { userId, category });
        return NextResponse.json({ error: insertError.message }, { status: 500 });
      }

      const { data: profile, error: readError } = await admin
        .from('users')
        .select('xp_in_level, current_level')
        .eq('id', userId)
        .single();
      if (readError || !profile) {
        console.error('[xp] profile read failed after insert:', readError?.message, { userId, category });
        return NextResponse.json({ error: readError?.message || 'User profile not found after XP insert' }, { status: 500 });
      }

      // Cap XP at what the next level needs — it doesn't pile up past the
      // threshold while the user finishes that level's challenges.
      const cap = XP_FOR_NEXT[(profile.current_level ?? 1) as Level];
      const raw = (profile.xp_in_level ?? 0) + xpAmount;
      const newXp = cap ? Math.min(raw, cap) : raw;
      const { error: updateError } = await admin
        .from('users')
        .update({ xp_in_level: newXp })
        .eq('id', userId);
      if (updateError) {
        console.error('[xp] xp_in_level update failed:', updateError.message, { userId, category, newXp });
        return NextResponse.json({ error: updateError.message }, { status: 500 });
      }

      return NextResponse.json({
        awarded: true,
        newXp,
        currentLevel: profile.current_level ?? 1,
        leveledUp: false,
      });
    }

    // ── Create or find conversation between two users ──────────────────────
    if (action === 'create_conversation') {
      const { userId, otherUserId } = payload;
      if (!userId || !otherUserId) return NextResponse.json({ error: 'Missing user IDs' }, { status: 400 });

      // Block check: neither party can start a conversation if a block exists
      // in either direction. Returns a clean 403 so the UI can show an error.
      const { data: blockExists } = await admin.from('user_blocks').select('blocker_id')
        .or(`and(blocker_id.eq.${userId},blocked_id.eq.${otherUserId}),and(blocker_id.eq.${otherUserId},blocked_id.eq.${userId})`)
        .limit(1);
      if (blockExists && blockExists.length > 0) {
        return NextResponse.json({ error: 'Cannot start conversation with this user' }, { status: 403 });
      }

      // Check existing shared conversation
      const { data: myConvs } = await admin
        .from('conversation_participants').select('conversation_id').eq('user_id', userId);
      const myIds = (myConvs || []).map((c: any) => c.conversation_id);

      if (myIds.length > 0) {
        const { data: shared } = await admin
          .from('conversation_participants').select('conversation_id')
          .eq('user_id', otherUserId).in('conversation_id', myIds);
        if (shared && shared.length > 0) {
          return NextResponse.json({ conversationId: shared[0].conversation_id, existing: true });
        }
      }

      // Create new
      const { data: conv, error } = await admin.from('conversations').insert({}).select().single();
      if (error || !conv) return NextResponse.json({ error: error?.message }, { status: 500 });

      await admin.from('conversation_participants').insert([
        { conversation_id: conv.id, user_id: userId },
        { conversation_id: conv.id, user_id: otherUserId },
      ]);

      return NextResponse.json({ conversationId: conv.id, existing: false });
    }

    // ── Send message ───────────────────────────────────────────────────────
    if (action === 'send_message') {
      const { conversationId, senderId, content } = payload;

      // Block check: find other participants and verify no block in either
      // direction. Using the server ensures a malicious client can't bypass
      // the client-side block filter on the messages page.
      const { data: otherParts } = await admin
        .from('conversation_participants').select('user_id').eq('conversation_id', conversationId).neq('user_id', senderId);
      if (otherParts && otherParts.length > 0) {
        const otherIds = otherParts.map((p: any) => p.user_id);
        const { data: blockExists } = await admin.from('user_blocks').select('blocker_id')
          .or(`and(blocker_id.eq.${senderId},blocked_id.in.(${otherIds.join(',')})),and(blocker_id.in.(${otherIds.join(',')}),blocked_id.eq.${senderId})`)
          .limit(1);
        if (blockExists && blockExists.length > 0) {
          return NextResponse.json({ error: 'Cannot send message' }, { status: 403 });
        }
      }

      const { data, error } = await admin.from('messages').insert({
        conversation_id: conversationId,
        sender_id: senderId,
        content,
      }).select().single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Create notification for the other participant
      const { data: participants } = await admin
        .from('conversation_participants').select('user_id').eq('conversation_id', conversationId);
      const others = (participants || []).filter((p: any) => p.user_id !== senderId);
      if (others.length > 0) {
        const { data: sender } = await admin.from('users').select('full_name,username').eq('id', senderId).single();
        const senderName = sender?.full_name || sender?.username || 'Someone';
        await admin.from('notifications').insert(others.map((p: any) => ({
          user_id: p.user_id,
          type: 'message',
          from_user_id: senderId,
          reference_id: conversationId,
          body: `${senderName} sent you a message`,
          read: false,
        }))).select(); // ignore errors if table doesn't exist yet

        // Fan out a push to each recipient too. Tag collapses multiple
        // messages from the same conversation into one banner so a
        // chatty thread doesn't pile up dozens of lock-screen alerts.
        for (const p of others) {
          sendPushToUser(p.user_id, {
            title: senderName,
            body: `Sent you a message`,
            url: `/messages`,
            tag: `message:${conversationId}`,
          });
        }
      }

      return NextResponse.json({ message: data });
    }

    // ── Post activity comment ──────────────────────────────────────────────
    // ── Get feed posts (with comments) ──────────────────────────────────────
    // Uses the admin client so the nested comments select isn't filtered by
    // RLS. Without this, the comments come back as empty arrays even when
    // they exist in the DB.
    //
    // When `followingOnly: true` is passed, restrict results to posts from
    // users the viewer follows. Used by the "Following" feed tab.
    if (action === 'get_feed_posts') {
      const { viewerId, page, pageSize, followingOnly } = payload || {};
      const PAGE_SIZE = pageSize || 10;
      const PAGE = page || 0;

      // ── Following-only mode (used by the Following tab) ────────────────
      if (followingOnly) {
        if (!viewerId) return NextResponse.json({ posts: [] });
        const { data: follows } = await admin.from('follows')
          .select('following_id').eq('follower_id', viewerId);
        if (!follows || follows.length === 0) {
          return NextResponse.json({ posts: [] });
        }
        const followingIds = follows.map((f: any) => f.following_id);

        const { data, error } = await admin
          .from('posts')
          .select(`*, users (id, username, full_name, avatar_url,avatar_video_url, logs_last_28_days), comments (id, content, created_at, user_id, users (id, username, full_name, avatar_url,avatar_video_url))`)
          .eq('is_public', true)
          .in('user_id', followingIds)
          .or('post_type.is.null,post_type.neq.achievement')
          .order('created_at', { ascending: false })
          .range(PAGE * PAGE_SIZE, PAGE * PAGE_SIZE + PAGE_SIZE - 1);

        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ posts: await hydrateFeedPosts(data || [], viewerId, admin) });
      }

      // ── For You ranking ─────────────────────────────────────────────────
      // Three priority buckets, chronological within each:
      //   1. Posts from users the viewer follows
      //   2. Posts from users in the viewer's city (excluding follows)
      //   3. Everyone else
      // We over-fetch each bucket so pagination still works as we drain them.
      // Pagination is approximate — at the seams between buckets you may see
      // a "newer" post sandwiched after older ones because the buckets are
      // ranked, not strictly time-ordered. Acceptable tradeoff for a v1.
      let followingIds: string[] = [];
      let viewerCity: string | null = null;
      if (viewerId) {
        const [{ data: follows }, { data: viewer }] = await Promise.all([
          admin.from('follows').select('following_id').eq('follower_id', viewerId),
          admin.from('users').select('city').eq('id', viewerId).single(),
        ]);
        followingIds = (follows || []).map((f: any) => f.following_id);
        viewerCity = viewer?.city || null;
      }

      // Find other users in the same city as the viewer (excluding follows).
      let cityUserIds: string[] = [];
      if (viewerCity) {
        const { data: cityUsers } = await admin
          .from('users')
          .select('id')
          .eq('city', viewerCity)
          .neq('id', viewerId);
        cityUserIds = (cityUsers || [])
          .map((u: any) => u.id)
          .filter((id: string) => !followingIds.includes(id));
      }

      const followingSet = new Set(followingIds);
      const citySet = new Set(cityUserIds);

      // Pull a deep enough window of feed posts to give the bucketing
      // logic something to work with. We don't filter out non-photo posts
      // anymore — Joey wants For You to behave as a chronological-but-
      // ranked feed of EVERYTHING public, not just photo posts.
      const FETCH_LIMIT = Math.max((PAGE + 1) * PAGE_SIZE * 20, 500);
      const { data: allPosts, error: feedErr } = await admin
        .from('posts')
        .select(`*, users (id, username, full_name, avatar_url,avatar_video_url, logs_last_28_days, city), comments (id, content, created_at, user_id, users (id, username, full_name, avatar_url,avatar_video_url))`)
        .eq('is_public', true)
        // Auto-generated PR posts are retired — leave them out so real posts show.
        .or('post_type.is.null,post_type.neq.achievement')
        .order('created_at', { ascending: false })
        .limit(FETCH_LIMIT);

      if (feedErr) {
        console.error('[get_feed_posts] query failed:', feedErr);
        return NextResponse.json({ posts: [] });
      }

      // Score each post: lower number = higher priority in the feed.
      //   0 = the viewer's OWN posts (always at the top of their own For You)
      //   1 = posts from users you follow
      //   2 = posts from users in your city (excluding follows)
      //   3 = everyone else
      // Within each bucket we keep date-descending order (already sorted by
      // the SQL query above). Array.prototype.sort is stable in modern JS so
      // date order within a bucket is preserved.
      const scored = (allPosts || []).map((p: any) => {
        let bucket = 3;
        if (viewerId && p.user_id === viewerId) bucket = 0;
        else if (followingSet.has(p.user_id)) bucket = 1;
        else if (citySet.has(p.user_id)) bucket = 2;
        return { post: p, bucket };
      });

      scored.sort((a, b) => a.bucket - b.bucket);

      const merged = scored.map(s => s.post);
      const pageSlice = merged.slice(PAGE * PAGE_SIZE, PAGE * PAGE_SIZE + PAGE_SIZE);

      return NextResponse.json({ posts: await hydrateFeedPosts(pageSlice, viewerId, admin) });
    }

    // ── Post a comment on a feed post ──────────────────────────────────────
    // Uses the admin client so it bypasses RLS — same pattern as
    // post_activity_comment / banner uploads, since the policy on the
    // comments table is what was blocking direct client inserts.
    // Returns the newly-inserted row AND the full updated comments list for
    // the post so the client can refresh its UI authoritatively (avoids
    // optimistic-state drift bugs).
    if (action === 'post_feed_comment') {
      const { postId, commenterId, content, postOwnerId, parentId } = payload || {};
      if (!postId || !commenterId || !content || !content.trim()) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      const { data: postRow } = await admin.from('posts').select('user_id').eq('id', postId).maybeSingle();
      if (await isBlockedPair(commenterId, postRow?.user_id || postOwnerId)) {
        return NextResponse.json({ error: "You can't comment on this post." }, { status: 403 });
      }
      // Replying to a comment: look up the comment being replied to (must be
      // on the same post). Replies to a reply attach to the top-level comment
      // so threads stay one level deep.
      let parent: any = null;
      if (parentId) {
        const { data: pc } = await admin.from('comments')
          .select('*, users:user_id (username, full_name)').eq('id', parentId).maybeSingle();
        if (pc && pc.post_id === postId) parent = pc;
      }
      const threadRootId = parent ? (parent.parent_id || parent.id) : null;
      let { data: inserted, error } = await admin.from('comments').insert({
        post_id: postId,
        user_id: commenterId,
        content: content.trim(),
        ...(threadRootId ? { parent_id: threadRootId } : {}),
      }).select('*').single();
      // Before the comments.parent_id column exists, fall back to a plain
      // comment that @mentions the person being replied to.
      if (error && threadRootId && /parent_id/i.test(error.message || '')) {
        const handle = parent?.users?.username ? `@${parent.users.username} ` : '';
        ({ data: inserted, error } = await admin.from('comments').insert({
          post_id: postId, user_id: commenterId, content: `${handle}${content.trim()}`,
        }).select('*').single());
      }

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Fetch full updated comments list for this post (with users joined),
      // using the admin client so RLS doesn't filter rows.
      const { data: comments } = await admin.from('comments')
        .select('*, users:user_id (id, username, full_name, avatar_url,avatar_video_url)')
        .eq('post_id', postId)
        .order('created_at', { ascending: true });

      // Notify the person being replied to (best-effort)
      const replyToUserId: string | null = parent?.user_id || null;
      if (replyToUserId && replyToUserId !== commenterId) {
        try {
          const { data: commenter } = await admin.from('users').select('full_name,username').eq('id', commenterId).single();
          const name = commenter?.full_name || commenter?.username || 'Someone';
          const snippet = `${content.trim().slice(0, 60)}${content.trim().length > 60 ? '...' : ''}`;
          await admin.from('notifications').insert({
            user_id: replyToUserId,
            from_user_id: commenterId,
            type: 'reply',
            reference_id: postId,
            body: `${name} replied to your comment: "${snippet}"`,
            read: false,
          });
          pushFrom(commenterId, replyToUserId, {
            title: name,
            body: `Replied: "${snippet}"`,
            url: `/post/${postId}`,
            tag: `post:${postId}`,
          });
        } catch { /* non-fatal */ }
      }

      // Notify the post owner (best-effort) — unless they already got the
      // "replied to your comment" notification above.
      if (postOwnerId && postOwnerId !== commenterId && postOwnerId !== replyToUserId) {
        try {
          const { data: commenter } = await admin.from('users').select('full_name,username').eq('id', commenterId).single();
          const name = commenter?.full_name || commenter?.username || 'Someone';
          const snippet = `${content.trim().slice(0, 60)}${content.trim().length > 60 ? '...' : ''}`;
          await admin.from('notifications').insert({
            user_id: postOwnerId,
            from_user_id: commenterId,
            type: 'comment',
            reference_id: postId,
            body: `${name} commented: "${snippet}"`,
            read: false,
          });
          // Tag on the post so a 20-comment dogpile doesn't fan out
          // into 20 banners — only the latest stays on the lock screen.
          pushFrom(commenterId, postOwnerId, {
            title: name,
            body: `Commented: "${snippet}"`,
            url: `/post/${postId}`,
            tag: `post:${postId}`,
          });
        } catch { /* notifications schema may differ — non-fatal */ }
      }

      return NextResponse.json({ comment: inserted, comments: comments || [] });
    }

    // Fetch all comments for a post (admin client bypasses RLS).
    // Used by /post/[id] detail page and any other detail-style views.
    if (action === 'get_post_comments') {
      const { postId } = payload || {};
      if (!postId) return NextResponse.json({ error: 'Missing postId' }, { status: 400 });
      const { data: comments, error } = await admin.from('comments')
        .select('*, users:user_id (id, username, full_name, avatar_url,avatar_video_url)')
        .eq('post_id', postId)
        .order('created_at', { ascending: true });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ comments: comments || [] });
    }

    // Delete one of your own comments. Server checks ownership before deleting
    // (defense in depth even though RLS would also block someone else's row).
    if (action === 'delete_post_comment') {
      const { commentId, userId } = payload || {};
      if (!commentId || !userId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      // Verify ownership first
      const { data: existing } = await admin.from('comments').select('user_id, post_id').eq('id', commentId).single();
      if (!existing) return NextResponse.json({ error: 'Comment not found' }, { status: 404 });
      if (existing.user_id !== userId) return NextResponse.json({ error: 'Not your comment' }, { status: 403 });
      const { error } = await admin.from('comments').delete().eq('id', commentId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true });
    }

    if (action === 'post_activity_comment') {
      const { cardId, commenterId, content, cardOwnerId } = payload;
      if (!cardId || !commenterId || !content) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      if (await isBlockedPair(commenterId, cardOwnerId)) {
        return NextResponse.json({ error: "You can't comment on this." }, { status: 403 });
      }
      const { data, error } = await admin.from('activity_comments').insert({
        activity_card_id: cardId,
        commenter_id: commenterId,
        content,
      }).select('*, commenter:users!activity_comments_commenter_id_fkey(id,username,full_name,avatar_url,avatar_video_url)').single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Notify the card owner if it's someone else's activity
      if (cardOwnerId && cardOwnerId !== commenterId) {
        const { data: commenter } = await admin.from('users').select('full_name,username').eq('id', commenterId).single();
        const name = commenter?.full_name || commenter?.username || 'Someone';
        const snippet = `${content.slice(0, 60)}${content.length > 60 ? '...' : ''}`;
        await admin.from('notifications').insert({
          user_id: cardOwnerId,
          from_user_id: commenterId,
          type: 'activity_comment',
          reference_id: cardId,
          body: `${name} commented on your activity: "${snippet}"`,
          read: false,
        }).catch(() => {}); // don't fail if notifications table isn't ready yet
        // Activity cards live on the profile page (no dedicated detail
        // page yet) — best-effort destination.
        pushFrom(commenterId, cardOwnerId, {
          title: name,
          body: `Commented on your activity: "${snippet}"`,
          url: `/profile`,
          tag: `activity:${cardId}`,
        });
      }

      // ── @mention notifications in activity comments ─────────────────
      // Parse @usernames out of the comment, look them up, and fire
      // a notification each. Skips:
      //   • the commenter themselves (no self-pings)
      //   • the card owner (already got the activity_comment notif above)
      //   • duplicates within the same comment
      // This was previously only wired up for post comments via the
      // feed page's client-side parser. Activity comments had a plain
      // <input> and no @mention support at all — now they do.
      try {
        const re = /(?:^|\s)@([a-zA-Z0-9_]{2,32})/g;
        const mentioned = new Set<string>();
        let m: RegExpExecArray | null;
        while ((m = re.exec(content)) !== null) {
          mentioned.add(m[1].toLowerCase());
        }
        if (mentioned.size > 0) {
          const { data: foundUsers } = await admin
            .from('users')
            .select('id, username')
            .in('username', Array.from(mentioned));
          const { data: commenter2 } = await admin.from('users').select('full_name,username').eq('id', commenterId).single();
          const senderName = commenter2?.full_name || commenter2?.username || 'Someone';
          const { data: ownerRow } = await admin.from('users').select('username').eq('id', cardOwnerId).maybeSingle();
          const cardOwnerUsername = (ownerRow as any)?.username || '';
          for (const fu of (foundUsers || []) as any[]) {
            // Skip self-mention and skip the card owner (they already got
            // an activity_comment notif — double-notifying is noisy).
            if (fu.id === commenterId) continue;
            if (fu.id === cardOwnerId) continue;
            await admin.from('notifications').insert({
              user_id: fu.id,
              from_user_id: commenterId,
              type: 'mention',
              reference_id: cardId,
              body: `${senderName} mentioned you in a comment`,
              read: false,
            }).catch(() => {});
            // Per-recipient push. Tag scoped to the activity so multiple
            // mentions in the same thread merge into one banner.
            pushFrom(commenterId, fu.id, {
              title: senderName,
              body: `Mentioned you in a comment`,
              // The comment is on the card owner's profile, not yours.
              url: cardOwnerUsername ? `/profile/${cardOwnerUsername}` : `/profile/${cardOwnerId}`,
              tag: `mention:${cardId}`,
            });
          }
        }
      } catch { /* best-effort */ }

      return NextResponse.json({ comment: data });
    }

    // ── Ensure a group has a chat conversation (create if missing) ─────────
    // Called by GroupChat component when an older group's chat trigger
    // didn't fire (groups created before migration-group-chat.sql ran).
    // Idempotent — finds-or-creates and returns the conversation id.
    if (action === 'ensure_group_chat') {
      const { groupId } = payload;
      if (!groupId) return NextResponse.json({ error: 'Missing groupId' }, { status: 400 });
      // Find first
      const { data: existing } = await admin
        .from('conversations')
        .select('id')
        .eq('group_id', groupId)
        .maybeSingle();
      if (existing?.id) return NextResponse.json({ conversationId: existing.id });
      // Create + backfill participants from group_members
      const { data: created, error: cErr } = await admin
        .from('conversations')
        .insert({ group_id: groupId } as any)
        .select('id')
        .single();
      if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 });
      const convId = created.id;
      const { data: members } = await admin
        .from('group_members')
        .select('user_id')
        .eq('group_id', groupId);
      if (Array.isArray(members) && members.length > 0) {
        const rows = members.map((m: any) => ({ conversation_id: convId, user_id: m.user_id }));
        await admin.from('conversation_participants').insert(rows);
      }
      return NextResponse.json({ conversationId: convId });
    }

    // ── Create notification ────────────────────────────────────────────────
    if (action === 'create_notification') {
      const { userId, fromUserId, type, referenceId, body } = payload;
      // Blocked people can't reach each other through notifications.
      if (await isBlockedPair(fromUserId, userId)) return NextResponse.json({ ok: true });
      const { error } = await admin.from('notifications').insert({
        user_id: userId, from_user_id: fromUserId, type, reference_id: referenceId, body, read: false,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      // Generic catch-all. Caller-supplied body is reused as the push
      // body; title is the app name since we don't have a sender name
      // handy at this layer. URL defaults to /feed since the trigger
      // type isn't standardized.
      // Tapping the phone notification opens the right screen (FIT-72:
      // a rival match opens the rivalry, not the feed).
      const pushUrl = type === 'rivalry_matched' ? '/rivals'
        : type === 'buddy_matched' ? '/rivals'
        : '/feed';
      sendPushToUser(userId, {
        title: type === 'rivalry_matched' ? "You've got a rival! 🥊" : 'Livelee',
        body: body || 'You have a new notification',
        url: pushUrl,
      });
      return NextResponse.json({ ok: true });
    }

    // ── Get notifications ──────────────────────────────────────────────────
    if (action === 'get_notifications') {
      const { userId } = payload;
      const { data, error } = await admin
        .from('notifications')
        .select('*, from_user:users!notifications_from_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) return NextResponse.json({ notifications: [] });
      return NextResponse.json({ notifications: data || [] });
    }

    // ── Mark notifications read ────────────────────────────────────────────
    if (action === 'mark_notifications_read') {
      const { userId } = payload;
      await admin.from('notifications').update({ read: true }).eq('user_id', userId).eq('read', false);
      return NextResponse.json({ ok: true });
    }

    // ── Load conversations for a user ─────────────────────────────────────────
    if (action === 'get_conversations') {
      const { userId } = payload;
      const { data: partRows } = await admin
        .from('conversation_participants').select('conversation_id').eq('user_id', userId);
      if (!partRows || partRows.length === 0) return NextResponse.json({ conversations: [] });
      const convIds = partRows.map((p: any) => p.conversation_id);

      // Try the group-aware query first. If the conversations table doesn't
      // have a group_id column yet (migration not run), Supabase returns an
      // error and we fall back to the legacy DM-only query.
      // This keeps the messages page working pre-migration AND gives us
      // group chats post-migration without any code change.
      let convRows: any[] | null = null;
      const groupAware = await admin
        .from('conversations')
        .select(`id, created_at, group_id, group:groups!conversations_group_id_fkey(id,name,emoji,slug,banner_url,creator_id), conversation_participants(user_id, users(id,username,full_name,avatar_url,avatar_video_url)), messages(id,content,created_at,sender_id)`)
        .in('id', convIds);
      if (groupAware.error) {
        // Fall back to legacy schema (no group_id) so DMs still load.
        const legacy = await admin
          .from('conversations')
          .select(`id, created_at, conversation_participants(user_id, users(id,username,full_name,avatar_url,avatar_video_url)), messages(id,content,created_at,sender_id)`)
          .in('id', convIds);
        convRows = legacy.data || [];
      } else {
        convRows = groupAware.data || [];
      }

      // Pre-fetch the user's role for each group they're in. Used so
      // the messages UI can show the "change photo" button to owners
      // and moderators only.
      const groupConvIds = (convRows || []).filter((r: any) => r.group_id).map((r: any) => r.group_id);
      const groupRoleByGroupId = new Map<string, string>();
      if (groupConvIds.length > 0) {
        const { data: roleRows } = await admin
          .from('group_members')
          .select('group_id, role')
          .eq('user_id', userId)
          .in('group_id', groupConvIds);
        for (const r of (roleRows || []) as any[]) {
          groupRoleByGroupId.set(r.group_id, r.role);
        }
      }

      const conversations = (convRows || []).map((row: any) => {
        const msgs = (row.messages || []).sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        const isGroup = !!row.group_id;
        let otherUser: any;
        if (isGroup && row.group) {
          otherUser = {
            id: row.group.id,
            username: row.group.slug || row.group.name,
            full_name: `${row.group.emoji || '💬'} ${row.group.name}`,
            // Use the group's banner image as the chat avatar.
            avatar_url: row.group.banner_url || null,
          };
        } else {
          const other = (row.conversation_participants || []).find((p: any) => p.user_id !== userId);
          otherUser = other?.users || { id:'', username:'Unknown', full_name:'Unknown', avatar_url: null };
        }
        // Member count for groups — useful for the thread header.
        const memberCount = isGroup ? (row.conversation_participants?.length || 0) : 0;
        const myRole = isGroup ? (groupRoleByGroupId.get(row.group_id) || 'member') : null;
        return {
          id: row.id,
          created_at: row.created_at,
          group_id: row.group_id || null,
          group: row.group || null,
          isGroup,
          // Role of the current user on this group (for permission checks
          // in the UI). Null for DMs.
          myRole,
          // Total participant count — surface "5 members" in group chat header.
          memberCount,
          otherUser,
          lastMessage: msgs[0] || null,
          unread: msgs[0] ? msgs[0].sender_id !== userId : false,
        };
      }).sort((a: any, b: any) => {
        const at = a.lastMessage?.created_at || a.created_at;
        const bt = b.lastMessage?.created_at || b.created_at;
        return new Date(bt).getTime() - new Date(at).getTime();
      });
      return NextResponse.json({ conversations });
    }

    // ── Load messages for a conversation ──────────────────────────────────────
    if (action === 'get_messages') {
      const { conversationId } = payload;
      const { data, error } = await admin
        .from('messages').select('*').eq('conversation_id', conversationId)
        .order('created_at', { ascending: true });
      if (error) return NextResponse.json({ messages: [] });
      return NextResponse.json({ messages: data || [] });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // GROUPS ACTIONS
    // ═══════════════════════════════════════════════════════════════════════

    // ── Create group ───────────────────────────────────────────────────────
    if (action === 'create_group') {
      const { userId, name, description, category, emoji, location, meet_frequency, is_online, tags } = payload;
      if (!userId || !name) return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });

      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

      const { data: group, error } = await admin.from('groups').insert({
        name,
        description: description || '',
        category: category || 'General',
        emoji: emoji || '💪',
        location: location || null,
        meet_frequency: meet_frequency || null,
        is_online: is_online || false,
        tags: tags || [],
        member_count: 1,
        created_by: userId,
        creator_id: userId,
        slug,
      }).select().single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Add creator as owner
      await admin.from('group_members').insert({
        group_id: group.id,
        user_id: userId,
        role: 'owner',
      });

      // ── Auto-award the "group-leader" badge ───────────────────────────
      // Single-shot: fires the first time the user creates ANY group.
      // Same idempotency pattern as group-member (read-then-write, no
      // unique constraint on the badges table). Best-effort — failures
      // here don't block group creation.
      try {
        const { data: alreadyEarned } = await admin
          .from('badges')
          .select('id')
          .eq('user_id', userId)
          .eq('badge_id', 'group-leader')
          .limit(1)
          .maybeSingle();
        if (!alreadyEarned) {
          await admin.from('badges').insert({
            user_id: userId,
            badge_id: 'group-leader',
            note: 'auto',
          });
        }
      } catch (e) {
        console.error('[create_group] group-leader badge award failed', e);
      }

      return NextResponse.json({ group });
    }

    // ── Get challenge by invite token (public, no auth required) ──────────
    // Powers the /challenge/[token] landing page. Returns the challenge
    // along with the host group's display info so the page can show
    // "Joey's Crew · Run 50 miles · Started 3 days ago." Returns 404 if
    // the token doesn't exist or has expired.
    if (action === 'get_challenge_by_token') {
      const { token } = payload;
      if (!token || typeof token !== 'string') {
        return NextResponse.json({ error: 'Missing token' }, { status: 400 });
      }
      const { data: chal, error } = await admin
        .from('group_challenges')
        .select(`
          id, title, description, metric, lift_type, target_value, goal,
          duration_days, status, is_group_goal, goal_category, stakes,
          start_date, end_date, created_at, member_count,
          invite_token_expires_at,
          creator_group:creator_group_id(id, name, emoji, member_count, avatar_url,avatar_video_url),
          group:group_id(id, name, emoji, member_count, avatar_url,avatar_video_url)
        `)
        .eq('invite_token', token)
        .maybeSingle();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      if (!chal) return NextResponse.json({ error: 'Challenge not found' }, { status: 404 });
      if (chal.invite_token_expires_at) {
        const exp = new Date(chal.invite_token_expires_at).getTime();
        if (exp < Date.now()) {
          return NextResponse.json({ error: 'Challenge invite has expired' }, { status: 404 });
        }
      }
      const { count: participantCount } = await admin
        .from('group_challenge_members')
        .select('*', { count: 'exact', head: true })
        .eq('challenge_id', chal.id);
      return NextResponse.json({
        challenge: {
          ...chal,
          participant_count: participantCount || 0,
        },
      });
    }

    // ── Join group + challenge via invite token (auth required) ───────────
    // Two-step join: first add the user to the host group (if not already
    // a member), then enroll them in the challenge. Idempotent — calling
    // twice has no effect beyond the first time.
    if (action === 'join_via_challenge_token') {
      const { token, userId } = payload;
      if (!token || !userId) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      const { data: chal, error: chalErr } = await admin
        .from('group_challenges')
        .select('id, group_id, creator_group_id, invite_token_expires_at')
        .eq('invite_token', token)
        .maybeSingle();
      if (chalErr) return NextResponse.json({ error: chalErr.message }, { status: 500 });
      if (!chal) return NextResponse.json({ error: 'Challenge not found' }, { status: 404 });
      if (chal.invite_token_expires_at && new Date(chal.invite_token_expires_at).getTime() < Date.now()) {
        return NextResponse.json({ error: 'Invite has expired' }, { status: 404 });
      }

      const hostGroupId = chal.group_id || chal.creator_group_id;
      if (!hostGroupId) {
        return NextResponse.json({ error: 'Challenge has no host group' }, { status: 500 });
      }

      const { data: existingMember } = await admin
        .from('group_members')
        .select('user_id')
        .eq('group_id', hostGroupId)
        .eq('user_id', userId)
        .maybeSingle();
      let joinedGroup = false;
      if (!existingMember) {
        const { error: memErr } = await admin.from('group_members').insert({
          group_id: hostGroupId,
          user_id: userId,
          role: 'member',
        });
        if (memErr) return NextResponse.json({ error: memErr.message }, { status: 500 });
        joinedGroup = true;
        await admin.rpc('increment_group_member_count', { gid: hostGroupId }).catch(() => {
          admin.from('groups').select('member_count').eq('id', hostGroupId).single()
            .then(({ data }) => {
              if (data) admin.from('groups').update({ member_count: (data.member_count || 0) + 1 }).eq('id', hostGroupId);
            });
        });
      }

      const { data: existingEnroll } = await admin
        .from('group_challenge_members')
        .select('user_id')
        .eq('challenge_id', chal.id)
        .eq('user_id', userId)
        .maybeSingle();
      let joinedChallenge = false;
      if (!existingEnroll) {
        const { error: enrollErr } = await admin.from('group_challenge_members').insert({
          challenge_id: chal.id,
          user_id: userId,
          group_id: hostGroupId,
        });
        if (enrollErr) return NextResponse.json({ error: enrollErr.message }, { status: 500 });
        joinedChallenge = true;
      }

      return NextResponse.json({
        ok: true,
        joinedGroup,
        joinedChallenge,
        groupId: hostGroupId,
        challengeId: chal.id,
      });
    }

    // ── Update goal progress from a single new activity log ────────────────
    // Called immediately after logging a workout/nutrition/wellness entry.
    // Walks all the user's active goals and bumps `current` for each one
    // the log contributes to. Auto-completes any goal that crosses target,
    // optionally creating a feed post.
    if (action === 'update_goals_from_log') {
      const { userId, logId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      // logId is OPTIONAL. When provided we verify the log exists + belongs
      // to the user (sanity check after a save). When omitted we're being
      // called from a deletion path — there's no log to look up, we just
      // need to recompute every active goal from whatever activity_logs
      // remain. Either way, the per-goal recompute below uses the full
      // activity_logs window, so it self-corrects regardless.
      if (logId) {
        const { data: newLog } = await admin
          .from('activity_logs')
          .select('id, user_id, log_type, logged_at, workout_category, workout_type, exercises, cardio, protein_g, carbs_g, fat_g, calories_total')
          .eq('id', logId)
          .eq('user_id', userId)
          .maybeSingle();
        if (!newLog) return NextResponse.json({ error: 'Log not found' }, { status: 404 });
      }

      // Pull all active (incomplete) goals for this user
      const { data: goals } = await admin
        .from('goals')
        .select('*')
        .eq('user_id', userId)
        .eq('is_completed', false);
      if (!goals || goals.length === 0) return NextResponse.json({ ok: true, completed: [] });

      const completedGoals: any[] = [];

      // ── Always recompute from full history ───────────────────────────────
      // Previously we did an incremental delta-add for sum metrics like
      // cardio_distance and workout_count. That works for fresh inserts but
      // breaks when editing: every save of an edited log added the log's
      // CURRENT total to the goal again, so editing a 3 mi run to be 5 mi
      // pushed the goal from 3 → 8 instead of 3 → 5. It also re-added the
      // delta on every photo/note edit, even if no goal-relevant field
      // changed.
      //
      // Recomputing from the full activity_logs window for each goal is
      // self-correcting: the goal's `current` is always exactly what the
      // logs in its window add up to, regardless of how many times this
      // endpoint was called or whether logs were edited / deleted. The
      // extra DB read per goal is cheap; users typically have 1–5 active
      // goals at a time.
      for (const goal of goals as GoalType[]) {
        const { data: windowLogs } = await admin
          .from('activity_logs')
          .select('id, user_id, log_type, logged_at, workout_category, workout_type, exercises, cardio, protein_g, carbs_g, fat_g, calories_total')
          .eq('user_id', userId)
          .gte('logged_at', goal.window_start);

        const newCurrent = recomputeGoalProgress(goal, (windowLogs || []) as GoalActivityLog[]);

        if (newCurrent === goal.current) continue; // no change

        const justCompleted = !goal.is_completed && newCurrent >= goal.target;

        const updateRow: any = { current: newCurrent };
        if (justCompleted) {
          updateRow.is_completed = true;
          updateRow.completed_at = new Date().toISOString();
        }

        await admin.from('goals').update(updateRow).eq('id', goal.id);

        if (justCompleted) {
          completedGoals.push({ ...goal, ...updateRow });
          // Auto-post to feed announcing completion. Caption is short and
          // celebratory; no media. The post is public so followers see it.
          try {
            const caption = `🎯 Goal hit: ${goal.title} — ${newCurrent.toFixed(0)} ${goal.unit}!`;
            const { data: postRow } = await admin.from('posts').insert({
              user_id: userId,
              caption,
              post_type: 'general',
              is_public: true,
            }).select('id').single();
            if (postRow?.id) {
              await admin.from('goals').update({ feed_post_id: postRow.id }).eq('id', goal.id);
            }
          } catch (e) {
            console.error('[goals] auto-post failed', e);
          }
        }
      }

      return NextResponse.json({ ok: true, completed: completedGoals });
    }

    // ── Recompute a single goal's current value from full history ──────────
    // Used when creating a goal (some past logs may already count) or
    // when the user deletes a contributing log.
    if (action === 'recompute_goal') {
      const { goalId } = payload || {};
      if (!goalId) return NextResponse.json({ error: 'Missing goalId' }, { status: 400 });

      const { data: goal } = await admin.from('goals').select('*').eq('id', goalId).maybeSingle();
      if (!goal) return NextResponse.json({ error: 'Goal not found' }, { status: 404 });

      const { data: logs } = await admin
        .from('activity_logs')
        .select('id, user_id, log_type, logged_at, workout_category, workout_type, exercises, cardio, protein_g, carbs_g, fat_g, calories_total')
        .eq('user_id', goal.user_id)
        .gte('logged_at', goal.window_start);

      const newCurrent = recomputeGoalProgress(goal as GoalType, (logs || []) as GoalActivityLog[]);
      const justCompleted = !goal.is_completed && newCurrent >= goal.target;
      const updateRow: any = { current: newCurrent };
      if (justCompleted) {
        updateRow.is_completed = true;
        updateRow.completed_at = new Date().toISOString();
      }
      await admin.from('goals').update(updateRow).eq('id', goalId);

      return NextResponse.json({ ok: true, current: newCurrent, completed: justCompleted });
    }

    // ── Pin / unpin a badge ────────────────────────────────────────────────
    // pinSlot: 1-5 to pin, null to unpin. UI enforces the 5-pin cap.
    if (action === 'pin_badge') {
      const { userId, badgeRowId, pinSlot } = payload || {};
      if (!userId || !badgeRowId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // If pinning to a slot, kick out any other badge in that slot first.
      // This lets the user "swap" pinned badges by re-pinning to an
      // occupied slot, which feels right — explicit "unpin first" is clunky.
      if (pinSlot != null) {
        await admin
          .from('badges')
          .update({ pin_slot: null })
          .eq('user_id', userId)
          .eq('pin_slot', pinSlot)
          .neq('id', badgeRowId);
      }

      const { error } = await admin
        .from('badges')
        .update({ pin_slot: pinSlot })
        .eq('id', badgeRowId)
        .eq('user_id', userId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    // ── Workout buddy: request a match ─────────────────────────────────────
    // Either pops the oldest waiting user with the same (category, tier)
    // and creates a buddy_matches row, OR puts the requester in the queue.
    //
    // tierTargets defines the total to compete on. Two-week window.
    if (action === 'buddy_request_match') {
      const { userId, category, tier } = payload || {};
      if (!userId || !category || !tier) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // Already in an active match for this category? Don't double-match.
      const { data: existingMatch } = await admin
        .from('buddy_matches')
        .select('id')
        .eq('category', category)
        .eq('status', 'active')
        .or(`user_a.eq.${userId},user_b.eq.${userId}`)
        .maybeSingle();
      if (existingMatch) {
        return NextResponse.json({ ok: true, status: 'already_matched', matchId: existingMatch.id });
      }

      // Look for a waiting user with same category+tier (excluding self).
      const { data: waiter } = await admin
        .from('buddy_queue')
        .select('id, user_id')
        .eq('category', category)
        .eq('tier', tier)
        .neq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      // Target metric/value lookup. Mirrors the rivals tier idea but
      // expressed as a 2-week shared total. Keep flat to avoid more DB
      // tables — duplicate of UI table is OK at this size.
      const TARGETS: Record<string, Record<string, { metric: string; value: number; unit: string }>> = {
        running:  { beginner: { metric: 'distance', value: 10,  unit: 'miles'    }, intermediate: { metric: 'distance', value: 25,  unit: 'miles' }, elite: { metric: 'distance', value: 50,  unit: 'miles' } },
        walking:  { beginner: { metric: 'distance', value: 20,  unit: 'miles'    }, intermediate: { metric: 'distance', value: 50,  unit: 'miles' }, elite: { metric: 'distance', value: 100, unit: 'miles' } },
        biking:   { beginner: { metric: 'distance', value: 30,  unit: 'miles'    }, intermediate: { metric: 'distance', value: 100, unit: 'miles' }, elite: { metric: 'distance', value: 200, unit: 'miles' } },
        lifting:  { beginner: { metric: 'count',    value: 6,   unit: 'workouts' }, intermediate: { metric: 'count',    value: 10,  unit: 'workouts' }, elite: { metric: 'count',    value: 14,  unit: 'workouts' } },
        swimming: { beginner: { metric: 'duration', value: 60,  unit: 'min'      }, intermediate: { metric: 'duration', value: 180, unit: 'min'   }, elite: { metric: 'duration', value: 360, unit: 'min'   } },
        rowing:   { beginner: { metric: 'distance', value: 10000, unit: 'meters' }, intermediate: { metric: 'distance', value: 30000, unit: 'meters' }, elite: { metric: 'distance', value: 60000, unit: 'meters' } },
        combat:   { beginner: { metric: 'count',    value: 4,   unit: 'sessions'}, intermediate: { metric: 'count',    value: 8,   unit: 'sessions'}, elite: { metric: 'count',    value: 12,  unit: 'sessions'} },
      };
      const tierConfig = TARGETS[category]?.[tier];
      if (!tierConfig) return NextResponse.json({ error: 'Invalid category/tier' }, { status: 400 });

      if (waiter) {
        // Match found! Create the match and remove the waiter from queue.
        const startsAt = new Date();
        const endsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
        const { data: match, error: matchErr } = await admin
          .from('buddy_matches')
          .insert({
            user_a: waiter.user_id, // they were here first
            user_b: userId,
            category,
            tier,
            target_metric: tierConfig.metric,
            target_value: tierConfig.value,
            target_unit: tierConfig.unit,
            starts_at: startsAt.toISOString(),
            ends_at: endsAt.toISOString(),
            status: 'active',
          })
          .select()
          .single();
        if (matchErr) return NextResponse.json({ error: matchErr.message }, { status: 500 });

        // Remove waiter from queue
        await admin.from('buddy_queue').delete().eq('id', waiter.id);

        // Notify the waiter that they got matched
        try {
          await admin.from('notifications').insert({
            user_id: waiter.user_id,
            from_user_id: userId,
            type: 'buddy_matched',
            reference_id: match.id,
            body: `You've been matched with a workout buddy!`,
          });
          // Push the waiter — they've been queued possibly for hours
          // or days and this is the moment they care most about. Tag
          // by match.id so a rematch (rare) replaces rather than stacks.
          sendPushToUser(waiter.user_id, {
            title: 'Livelee',
            body: `You've been matched with a workout buddy! 💪`,
            url: `/rivals`,
            tag: `buddy:${match.id}`,
          });
        } catch { /* notifications table may not have all fields */ }

        return NextResponse.json({ ok: true, status: 'matched', match });
      } else {
        // No match — add to queue.
        // Upsert because a user may have re-clicked Find Match.
        await admin
          .from('buddy_queue')
          .upsert({ user_id: userId, category, tier }, { onConflict: 'user_id,category,tier' });
        return NextResponse.json({ ok: true, status: 'queued' });
      }
    }

    // ── Workout buddy: cancel queue entry ──────────────────────────────────
    if (action === 'buddy_cancel_queue') {
      const { userId, category, tier } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });
      let q = admin.from('buddy_queue').delete().eq('user_id', userId);
      if (category) q = q.eq('category', category);
      if (tier) q = q.eq('tier', tier);
      await q;
      return NextResponse.json({ ok: true });
    }

    // ── Workout buddy: load all active matches + queue entry ──────────────
    // Returns whatever state the user is in. With multi-buddy support,
    // this now returns ALL active matches the user is in (across different
    // categories — same-category dual matches are still blocked at the
    // matchmaking step).
    //
    // Response shape:
    //   { matches: HydratedMatch[], queue: QueueRow | null }
    //
    // HydratedMatch = a buddy_matches row with user_a/user_b expanded from
    // user IDs to full user objects (id, username, full_name, avatar_url,avatar_video_url).
    //
    // WHY THIS GOES THROUGH THE ADMIN CLIENT: the ad-hoc buddy_matches
    // table was created without a registered foreign-key relationship to
    // users, which means a Postgrest embedded join silently returns null
    // when fetched from a normal client. The admin client bypasses the
    // FK requirement AND any RLS, then we hydrate users via a separate
    // `.in()` query.
    if (action === 'buddy_get_active_match') {
      const { userId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      // 1. Pull every active match this user is in
      const { data: matches } = await admin
        .from('buddy_matches')
        .select('*')
        .eq('status', 'active')
        .or(`user_a.eq.${userId},user_b.eq.${userId}`)
        .order('starts_at', { ascending: false });

      // 2. Hydrate users for ALL matches in one query. Collect every
      //    distinct user ID across all matches (will include the current
      //    user plus every buddy), fetch them once, then attach.
      const allUserIds = new Set<string>();
      (matches || []).forEach((m: any) => {
        if (m.user_a) allUserIds.add(m.user_a);
        if (m.user_b) allUserIds.add(m.user_b);
      });

      let userMap: Record<string, any> = {};
      if (allUserIds.size > 0) {
        const { data: users } = await admin
          .from('users')
          .select('id, username, full_name, avatar_url')
          .in('id', Array.from(allUserIds));
        (users || []).forEach((u: any) => { userMap[u.id] = u; });
      }

      const hydratedMatches = (matches || []).map((m: any) => ({
        ...m,
        user_a: userMap[m.user_a] || null,
        user_b: userMap[m.user_b] || null,
      }));

      // 3. Queue entry (only one active queue at a time per user is
      //    enforced by the matchmaking step).
      const { data: queueRow } = await admin
        .from('buddy_queue')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      // 4. Pull the requesting user's own intake fields. The client uses
      //    these to decide whether to gate the matchmaking flow behind
      //    the intake step. If city, immediate_goal, OR hobbies are
      //    missing, the user must complete the intake before they can
      //    queue for a buddy. Same select shape as get_buddy_profile_card
      //    so the rendering paths can share types.
      const { data: meRow } = await admin
        .from('users')
        .select('id, username, full_name, avatar_url,avatar_video_url, city, bio, current_level, immediate_goal, hobbies')
        .eq('id', userId)
        .maybeSingle();

      // BACKWARD COMPAT: also expose `match` (the most recent one) so
      // any older client code expecting the old single-match shape keeps
      // working during the rollout. Will remove this once all clients
      // are on the new shape.
      return NextResponse.json({
        matches: hydratedMatches,
        match: hydratedMatches[0] || null,
        queue: queueRow || null,
        me: meRow || null,
      });
    }

    // ── Workout buddy: leave (forfeit) an active match ─────────────────────
    // Sets the match status to "ended" so neither user sees it anymore.
    // We don't delete the row — we want the historical record for stats
    // and we may want to add a "past buddies" view later.
    //
    // SAFETY: only the participants can end the match. Non-participants
    // get a 403 even though it'd otherwise just be a no-op.
    if (action === 'buddy_leave_match') {
      const { userId, matchId } = payload || {};
      if (!userId || !matchId) return NextResponse.json({ error: 'Missing userId or matchId' }, { status: 400 });

      const { data: match } = await admin
        .from('buddy_matches')
        .select('id, user_a, user_b, status')
        .eq('id', matchId)
        .maybeSingle();
      if (!match) return NextResponse.json({ error: 'Match not found' }, { status: 404 });
      if (match.user_a !== userId && match.user_b !== userId) {
        return NextResponse.json({ error: 'Not a participant' }, { status: 403 });
      }
      if (match.status !== 'active') {
        // Idempotent — already inactive, nothing to do
        return NextResponse.json({ ok: true, status: match.status });
      }

      const { error: upErr } = await admin
        .from('buddy_matches')
        .update({ status: 'ended', ends_at: new Date().toISOString() })
        .eq('id', matchId);
      if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

      return NextResponse.json({ ok: true, status: 'ended' });
    }

    // ── Workout buddy: update progress from a new log ──────────────────────
    // Called alongside update_goals_from_log. Bumps either user_a_progress
    // or user_b_progress on every active match the user is in.
    if (action === 'buddy_update_from_log') {
      const { userId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // ── Recompute every active match's progress from full history ─────────
      // The previous implementation added the new log's contribution to the
      // existing user_a_progress / user_b_progress. That double-counted on
      // edit (e.g. logging 3 mi then editing to 5 → progress went 3 → 8
      // instead of 3 → 5). It also re-added on every photo/note save.
      //
      // Now we ignore the specific logId and instead pull every workout in
      // the match window matching the match's category/metric, sum them
      // fresh, and write the result. Self-correcting: edits, deletes, and
      // repeat saves all land on the right number.
      const { data: matches } = await admin
        .from('buddy_matches')
        .select('*')
        .eq('status', 'active')
        .or(`user_a.eq.${userId},user_b.eq.${userId}`);

      if (!matches || matches.length === 0) return NextResponse.json({ ok: true });

      const completedMatches: any[] = [];
      for (const match of matches as any[]) {
        // Pull all the user's workout logs in the match window matching the
        // category. We do this once per match — typically there are 1–3
        // active matches per user, so the cost is bounded.
        const { data: logs } = await admin
          .from('activity_logs')
          .select('id, log_type, logged_at, workout_category, workout_duration_min, cardio')
          .eq('user_id', userId)
          .eq('log_type', 'workout')
          .eq('workout_category', match.category)
          .gte('logged_at', match.starts_at)
          .lte('logged_at', match.ends_at);

        let newProgress = 0;
        for (const log of (logs || []) as any[]) {
          if (match.target_metric === 'count') {
            newProgress += 1;
          } else if (match.target_metric === 'distance') {
            const cardio = Array.isArray(log.cardio) ? log.cardio : [];
            for (const c of cardio) {
              const m = parseFloat(String(c?.miles ?? c?.distance ?? 0));
              if (!isNaN(m)) newProgress += m;
            }
          } else if (match.target_metric === 'duration') {
            const cardio = Array.isArray(log.cardio) ? log.cardio : [];
            for (const c of cardio) newProgress += parseFloat(String(c?.duration || 0)) || 0;
            // Fall back to workout-level duration if cardio entries don't
            // carry per-entry duration. Avoids zero-progress on logs that
            // only set workout_duration_min.
            if (!cardio.some((c: any) => c?.duration != null)) {
              newProgress += parseFloat(String(log.workout_duration_min || 0)) || 0;
            }
          }
        }

        const isUserA = match.user_a === userId;
        const currentProgress = isUserA ? match.user_a_progress : match.user_b_progress;
        if (newProgress === currentProgress) continue; // no change

        const updateRow: any = isUserA ? { user_a_progress: newProgress } : { user_b_progress: newProgress };

        // Both users hit target = match completes (both win)
        const otherProgress = isUserA ? match.user_b_progress : match.user_a_progress;
        if (newProgress >= match.target_value && otherProgress >= match.target_value) {
          updateRow.status = 'completed';
          updateRow.completed_at = new Date().toISOString();
          completedMatches.push({ ...match, ...updateRow });
        }

        await admin.from('buddy_matches').update(updateRow).eq('id', match.id);
      }

      return NextResponse.json({ ok: true, completed: completedMatches });
    }

    // ── Recompute all PRs for a user (admin / backfill) ────────────────────
    // Walks the user's complete workout history and rebuilds personal_records
    // from scratch using strict-PR logic. Used by:
    //   1. Backfill migration when this feature first ships
    //   2. Admin tooling if PRs ever get out of sync
    //   3. After a user deletes a workout (now wired in via
    //      fireTrackersAfterDelete on the profile page — that handler
    //      fires update_goals_from_log + the challenge/buddy syncs,
    //      but deliberately does NOT call this PR endpoint; once
    //      earned a PR shouldn't retroactively un-award).
    //
    // Idempotent: safe to call multiple times. Replaces all existing PRs.
    if (action === 'recompute_user_prs') {
      const { userId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      // Pull the user's complete workout history. We only need exercises +
      // logged_at since strict PR logic doesn't care about other fields.
      const { data: logs, error: logsErr } = await admin
        .from('activity_logs')
        .select('id, log_type, logged_at, created_at, workout_category, exercises')
        .eq('user_id', userId)
        .eq('log_type', 'workout');
      if (logsErr) return NextResponse.json({ error: logsErr.message }, { status: 500 });

      const records = recomputeAllPRs((logs || []) as ActivityLogRow[]);

      // Wipe existing PRs and replace. Single atomic-ish swap — there's a
      // brief window where the user has zero PRs visible, but that's fine
      // since this only runs from admin tooling or backfill.
      const { error: delErr } = await admin
        .from('personal_records')
        .delete()
        .eq('user_id', userId);
      if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });

      if (records.length > 0) {
        const rowsToInsert = records.map(r => ({
          user_id: userId,
          exercise_name: r.exercise_name,
          weight: r.weight,
          reps: r.reps,
          volume: r.volume,
          logged_at: r.logged_at,
        }));
        const { error: insErr } = await admin
          .from('personal_records')
          .insert(rowsToInsert);
        if (insErr) return NextResponse.json({ error: insErr.message }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        prsRecorded: records.length,
        message: records.length === 0 ? 'No PRs found in history' : `Recorded ${records.length} PRs`,
      });
    }

    // ── Detect + record PRs from a single new workout log ──────────────────
    // ── Unlock rivalry badges from a new workout log ──────────────────────
    // After a workout is logged, check if this log triggers any badge
    // unlocks for any of the user's active rivalries. Idempotent — won't
    // re-award a badge that already exists for that (rivalry, user, badge)
    // combo because rivalry_badges has a unique constraint.
    //
    // Currently handles:
    //   - first_blood  → first log of the rivalry (by either side)
    //   - early_bird   → 2 consecutive morning workouts during the rivalry
    //   - night_owl    → 2 consecutive late-night workouts during the rivalry
    //   - perfect_week → logged on every calendar day of the rivalry
    //   - quick_strike → logged within 1h after the opponent's log
    //   - comeback     → was behind, then took the lead (history-aware)
    //   - untouchable  → never trailed throughout the rivalry (rivalry-end only)
    //
    // All implemented except 'untouchable' which only makes sense at
    // rivalry-end and we don't have an end-of-rivalry trigger yet.
    if (action === 'unlock_rivalry_badges') {
      const { userId, logId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      // ── TWO MODES ──────────────────────────────────────────────────────────
      // 1. Single-log mode (logId provided): check if THIS specific log
      //    earns any badges. Used by fireTrackers right after a save.
      // 2. Scan-all mode (logId omitted): walk every active rivalry the
      //    user is in, scan every log in the rivalry's window, award any
      //    badges that should have been earned but weren't. Used by the
      //    "force sync all progress" path on page-load to heal stale
      //    state — e.g. badges that didn't unlock because fireTrackers
      //    failed to fire (offline save, JS error, ad blocker, etc).
      //
      // Both modes use the same award logic; scan-all just iterates over
      // all the user's logs in each rivalry instead of one specific log.
      const isScanAll = !logId;

      // 2a. Fetch all active rivalries the user is in
      const { data: rivalries } = await admin
        .from('rivalries')
        .select('id, user_a_id, user_b_id, category, competition_type, started_at, ends_at, status')
        .eq('status', 'active')
        .or(`user_a_id.eq.${userId},user_b_id.eq.${userId}`);

      if (!rivalries || rivalries.length === 0) {
        return NextResponse.json({ ok: true, awarded: [] });
      }

      // 2b. In single-log mode, also pull the specific log we're checking
      let thisLog: any = null;
      if (!isScanAll) {
        const { data } = await admin
          .from('activity_logs')
          .select('id, user_id, log_type, workout_category, logged_at')
          .eq('id', logId)
          .maybeSingle();
        thisLog = data;
        if (!thisLog || thisLog.log_type !== 'workout' || !thisLog.workout_category) {
          return NextResponse.json({ ok: true, awarded: [] });
        }
      }

      const awarded: Array<{ rivalryId: string; badge: string }> = [];

      // Helper: try to insert a badge row. Idempotent — unique constraint
      // on (rivalry_id, user_id, badge_key) silently rejects duplicates.
      // Award helper. Inserts a rivalry_badges row (the per-rivalry
      // record), then ALSO bumps the user's career-tier ladder for that
      // family in the main `badges` table. The career ladder uses the
      // 1/3/9/20/50/100/200/500 thresholds (see RIVAL_LADDER_THRESHOLDS
      // in lib/badges.ts) — every threshold ≤ the user's new total
      // earns a tier badge. Idempotent on both sides:
      //   - rivalry_badges has unique (rivalry_id, user_id, badge_key)
      //   - badges table inserts skip on (user_id, badge_id) duplicate
      const RIVAL_LADDER_THRESHOLDS = [1, 3, 9, 20, 50, 100, 200, 500];
      const tryAward = async (rivalryId: string, badgeUserId: string, badgeKey: string) => {
        const { error } = await admin
          .from('rivalry_badges')
          .insert({
            rivalry_id: rivalryId,
            user_id: badgeUserId,
            badge_key: badgeKey,
            earned_at: new Date().toISOString(),
          });
        if (error) return false;
        awarded.push({ rivalryId, badge: badgeKey });

        // Career-ladder upsert. Count existing rivalry_badges with this
        // badge_key for this user (the row we just inserted is included
        // in the count). Award every threshold tier ≤ count via insert
        // into the regular `badges` table — these tier badges show up
        // in the user's Badges & Awards gallery alongside fitness ladders.
        try {
          const { count } = await admin
            .from('rivalry_badges')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', badgeUserId)
            .eq('badge_key', badgeKey);
          const total = count ?? 0;
          if (total > 0) {
            const tiersToInsert = RIVAL_LADDER_THRESHOLDS
              .filter(t => total >= t)
              .map(t => ({
                user_id: badgeUserId,
                badge_id: `${badgeKey}-${t}`,
                note: 'auto',
              }));
            if (tiersToInsert.length > 0) {
              // Read existing tier rows; only insert missing ones (no
              // unique constraint on user_id+badge_id, so we dedup
              // ourselves to keep this idempotent on retries).
              const { data: existingTiers } = await admin
                .from('badges')
                .select('badge_id')
                .eq('user_id', badgeUserId)
                .in('badge_id', tiersToInsert.map(t => t.badge_id));
              const existingIds = new Set((existingTiers || []).map((r: any) => r.badge_id));
              const fresh = tiersToInsert.filter(t => !existingIds.has(t.badge_id));
              if (fresh.length > 0) {
                await admin.from('badges').insert(fresh).catch((e: any) => {
                  // Non-fatal — the per-rivalry award already landed.
                  console.error('[tryAward] career-ladder insert failed', e);
                });
              }
            }
          }
        } catch (e) {
          // Career-ladder bookkeeping is non-essential. Don't fail the
          // per-rivalry award if it hiccups; next tryAward catches up.
          console.error('[tryAward] career-ladder bookkeeping failed', e);
        }

        return true;
      };

      for (const rivalry of rivalries as any[]) {
        // Filter to category-matching rivalries only. In single-log mode
        // we already know thisLog.workout_category; in scan-all we iterate
        // every category-matching rivalry.
        if (!isScanAll && thisLog.workout_category !== rivalry.category) continue;

        const startedTime = new Date(rivalry.started_at).getTime();
        const endsTime = new Date(rivalry.ends_at).getTime();

        // Skip rivalries whose window doesn't include the single log
        if (!isScanAll) {
          const logTime = new Date(thisLog.logged_at).getTime();
          if (logTime < startedTime || logTime > endsTime) continue;
        }

        const opponentId = rivalry.user_a_id === userId ? rivalry.user_b_id : rivalry.user_a_id;

        // Pull what badges already exist for this rivalry so we can skip
        // the work for ones that are already awarded — it's idempotent
        // anyway but this avoids unnecessary RPC calls.
        const { data: existingBadges } = await admin
          .from('rivalry_badges')
          .select('user_id, badge_key')
          .eq('rivalry_id', rivalry.id);
        const ownsBadge = (badgeKey: string) =>
          (existingBadges || []).some((b: any) => b.user_id === userId && b.badge_key === badgeKey);

        // ── BADGE: first_blood ────────────────────────────────────────────
        // Earliest workout log in the rivalry window by either side. The
        // user who owns that log gets the badge.
        if (!ownsBadge('first_blood')) {
          const { data: earlierLogs } = await admin
            .from('activity_logs')
            .select('id, user_id, logged_at')
            .in('user_id', [rivalry.user_a_id, rivalry.user_b_id])
            .eq('log_type', 'workout')
            .eq('workout_category', rivalry.category)
            .gte('logged_at', rivalry.started_at)
            .lte('logged_at', rivalry.ends_at)
            .order('logged_at', { ascending: true })
            .limit(1);

          const firstLog = earlierLogs?.[0];
          // In single-log mode: only award if the first log IS thisLog
          // (this user is the one who logged first). In scan-all: award
          // if the first log belongs to this user.
          if (firstLog && firstLog.user_id === userId) {
            await tryAward(rivalry.id, userId, 'first_blood');
          }
        }

        // ── BADGE: night_owl ───────────────────────────────────────────────
        // Counterpart to early_bird. Two consecutive calendar days with at
        // least one workout logged at or after 10pm UTC. Same uniqueness
        // approach as early_bird — collect days into a set and look for
        // a delta-of-1 pair. Replaced the old "dominant" badge (Joey
        // dropped it: "I dont like the dominant one").
        if (!ownsBadge('night_owl')) {
          const { data: userLogs } = await admin
            .from('activity_logs')
            .select('logged_at')
            .eq('user_id', userId)
            .eq('log_type', 'workout')
            .gte('logged_at', rivalry.started_at)
            .lte('logged_at', rivalry.ends_at)
            .order('logged_at', { ascending: true });

          const nightDays = new Set<string>();
          for (const log of (userLogs || []) as any[]) {
            const d = new Date(log.logged_at);
            if (d.getUTCHours() >= 22) {
              nightDays.add(`${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`);
            }
          }
          const sortedKeys = Array.from(nightDays).sort();
          let foundConsecutive = false;
          for (let i = 1; i < sortedKeys.length; i++) {
            const a = sortedKeys[i - 1].split('-').map(Number);
            const b = sortedKeys[i].split('-').map(Number);
            const dateA = new Date(Date.UTC(a[0], a[1], a[2]));
            const dateB = new Date(Date.UTC(b[0], b[1], b[2]));
            if (Math.round((dateB.getTime() - dateA.getTime()) / 86400000) === 1) {
              foundConsecutive = true;
              break;
            }
          }
          if (foundConsecutive) {
            await tryAward(rivalry.id, userId, 'night_owl');
          }
        }

        // ── BADGE: perfect_week ────────────────────────────────────────────
        // Logged on EVERY calendar day of the rivalry window. Compute the
        // rivalry's day count by floor-dividing the span in ms by
        // 86_400_000, then count distinct UTC log-days for this user.
        // Award when those match (or exceed). Doesn't require continuous
        // streak across midnight — just one log per UTC day.
        if (!ownsBadge('perfect_week')) {
          const totalMs = endsTime - startedTime;
          const requiredDays = Math.max(1, Math.floor(totalMs / 86_400_000));
          const { data: userLogsForPerfect } = await admin
            .from('activity_logs')
            .select('logged_at')
            .eq('user_id', userId)
            .eq('log_type', 'workout')
            .gte('logged_at', rivalry.started_at)
            .lte('logged_at', rivalry.ends_at);

          const distinctDays = new Set<string>();
          for (const log of (userLogsForPerfect || []) as any[]) {
            const d = new Date(log.logged_at);
            distinctDays.add(`${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`);
          }
          if (distinctDays.size >= requiredDays) {
            await tryAward(rivalry.id, userId, 'perfect_week');
          }
        }

        // ── BADGE: quick_strike ────────────────────────────────────────────
        // Counter-puncher: user logged a workout within 1 hour AFTER an
        // opponent log during the rivalry window. Iterate opponent logs
        // and check whether any user log lands in the (oppT, oppT + 60min]
        // window. First match is enough.
        //
        // Why "after" only: we want to reward RESPONDING to the opponent's
        // log, not coincidence. A user log before the opponent's is just
        // a normal workout.
        if (!ownsBadge('quick_strike')) {
          const [{ data: oppLogs }, { data: userLogsForQS }] = await Promise.all([
            admin
              .from('activity_logs')
              .select('logged_at')
              .eq('user_id', opponentId)
              .eq('log_type', 'workout')
              .gte('logged_at', rivalry.started_at)
              .lte('logged_at', rivalry.ends_at)
              .order('logged_at', { ascending: true }),
            admin
              .from('activity_logs')
              .select('logged_at')
              .eq('user_id', userId)
              .eq('log_type', 'workout')
              .gte('logged_at', rivalry.started_at)
              .lte('logged_at', rivalry.ends_at)
              .order('logged_at', { ascending: true }),
          ]);

          const userTimes = ((userLogsForQS || []) as any[]).map(l => new Date(l.logged_at).getTime());
          let earned = false;
          for (const oppLog of (oppLogs || []) as any[]) {
            const oppT = new Date(oppLog.logged_at).getTime();
            for (const uT of userTimes) {
              if (uT > oppT && uT - oppT <= 3_600_000) { earned = true; break; }
            }
            if (earned) break;
          }
          if (earned) {
            await tryAward(rivalry.id, userId, 'quick_strike');
          }
        }

        // ── BADGE: early_bird ─────────────────────────────────────────────
        // Two consecutive calendar days with at least one workout logged
        // before 11am local time (we use UTC since logged_at is in UTC).
        // Only checks the user's own logs within the rivalry window.
        if (!ownsBadge('early_bird')) {
          const { data: userLogs } = await admin
            .from('activity_logs')
            .select('logged_at')
            .eq('user_id', userId)
            .eq('log_type', 'workout')
            .gte('logged_at', rivalry.started_at)
            .lte('logged_at', rivalry.ends_at)
            .order('logged_at', { ascending: true });

          // Build a sorted list of unique days the user logged a morning
          // workout. A workout counts as "morning" if it's before 11am
          // UTC on its calendar day.
          const morningDays = new Set<string>();
          for (const log of (userLogs || []) as any[]) {
            const d = new Date(log.logged_at);
            if (d.getUTCHours() < 11) {
              morningDays.add(`${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`);
            }
          }
          const sortedKeys = Array.from(morningDays).sort();
          // Look for two consecutive days
          let foundConsecutive = false;
          for (let i = 1; i < sortedKeys.length; i++) {
            const a = sortedKeys[i - 1].split('-').map(Number);
            const b = sortedKeys[i].split('-').map(Number);
            const dateA = new Date(Date.UTC(a[0], a[1], a[2]));
            const dateB = new Date(Date.UTC(b[0], b[1], b[2]));
            if (Math.round((dateB.getTime() - dateA.getTime()) / 86400000) === 1) {
              foundConsecutive = true;
              break;
            }
          }
          if (foundConsecutive) {
            await tryAward(rivalry.id, userId, 'early_bird');
          }
        }

        // ── BADGE: comeback ───────────────────────────────────────────────
        // User was behind at some point, then later took the lead. Computed
        // by replaying the score after each of the user's logs in time
        // order — at each point we ask the RPC for both scores up to that
        // log's timestamp. Tracks `everBehind` then watches for the lead
        // flip.
        //
        // Cost: O(N) RPC calls where N = user's logs in this rivalry.
        // For a 7-day rivalry that's typically <10 calls, fine.
        if (!ownsBadge('comeback')) {
          const { data: userLogsForComeback } = await admin
            .from('activity_logs')
            .select('id, logged_at')
            .eq('user_id', userId)
            .eq('log_type', 'workout')
            .eq('workout_category', rivalry.category)
            .gte('logged_at', rivalry.started_at)
            .lte('logged_at', rivalry.ends_at)
            .order('logged_at', { ascending: true });

          let everBehind = false;
          let comebackEarned = false;
          for (const log of (userLogsForComeback || []) as any[]) {
            const [{ data: myAtT }, { data: theirAtT }] = await Promise.all([
              admin.rpc('compute_rivalry_score', {
                uid: userId,
                p_category: rivalry.category,
                p_metric: rivalry.competition_type,
                p_from: rivalry.started_at,
                p_to: log.logged_at,
              }),
              admin.rpc('compute_rivalry_score', {
                uid: opponentId,
                p_category: rivalry.category,
                p_metric: rivalry.competition_type,
                p_from: rivalry.started_at,
                p_to: log.logged_at,
              }),
            ]);
            const m = Number(myAtT ?? 0);
            const t = Number(theirAtT ?? 0);
            if (m < t) everBehind = true;
            if (everBehind && m > t) { comebackEarned = true; break; }
          }
          if (comebackEarned) {
            await tryAward(rivalry.id, userId, 'comeback');
          }
        }
      }

      return NextResponse.json({ ok: true, awarded });
    }

    // ── Buddy: get enriched profile card data ─────────────────────────────
    // Used by the workout buddy detail view to render a "meeting a new
    // friend" card alongside the progress bars. Pulls everything needed
    // to make the buddy feel like a real person rather than just a name:
    // city, bio, current level, their pinned badges, their most recent
    // badge, and their most recently created active personal goal.
    //
    // Single endpoint returning the union so the client only takes one
    // round-trip when opening a detail view. Best-effort — any sub-query
    // that fails returns null/empty for that field rather than failing
    // the whole call.
    if (action === 'get_buddy_profile_card') {
      const { userId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      // Fan out the four reads in parallel — they're independent.
      const [userRes, badgesRes, recentRes, goalsRes] = await Promise.all([
        admin.from('users')
          .select('id, username, full_name, avatar_url,avatar_video_url, city, bio, current_level, immediate_goal, hobbies')
          .eq('id', userId)
          .maybeSingle(),
        // Pinned badges — pin_slot != null means it's pinned to the
        // user's profile. Sort by pin_slot ascending (slot 0 first).
        admin.from('badges')
          .select('badge_id, year, id, pin_slot, earned_at')
          .eq('user_id', userId)
          .not('pin_slot', 'is', null)
          .order('pin_slot', { ascending: true })
          .limit(6),
        // Most recently earned badge (any badge, pinned or not). Used
        // to surface "Just earned: <badge>" as a conversation starter.
        admin.from('badges')
          .select('badge_id, year, id, earned_at')
          .eq('user_id', userId)
          .order('earned_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        // Top active personal goal — most recently created one that
        // isn't completed and whose window hasn't expired.
        admin.from('goals')
          .select('id, title, emoji, metric, filter, unit, target, current, window_start, window_end')
          .eq('user_id', userId)
          .eq('is_completed', false)
          .order('created_at', { ascending: false })
          .limit(3),
      ]);

      // Filter goals to those still in their window (optimistic on null
      // window_end which means open-ended)
      const nowMs = Date.now();
      const activeGoals = (goalsRes.data || []).filter((g: any) =>
        !g.window_end || new Date(g.window_end).getTime() > nowMs
      );

      return NextResponse.json({
        user: userRes.data || null,
        pinned_badges: badgesRes.data || [],
        recent_badge: recentRes.data || null,
        current_goal: activeGoals[0] || null,
      });
    }

    // ── Backfill workout_category for old logs ─────────────────────────────
    // Older app versions saved cardio entries to activity_logs without
    // setting workout_category. Anything that depends on that column —
    // most notably compute_rivalry_score, which filters on
    // workout_category = 'running' / 'walking' / etc — silently misses
    // those logs. The 4-week stats panel still picks them up because it
    // reads cardio.type directly, which is why users see things like
    // "2.7 mi LONGEST RUN" displayed in the side panel but a 0-0 rivalry
    // score from the same log.
    //
    // This action scans all of a user's workout logs that DON'T have a
    // workout_category, infers it from the log's cardio array (or
    // exercises array as a fallback), and writes the corrected value.
    // Idempotent — only touches rows where the field is currently empty.
    if (action === 'backfill_workout_category') {
      const { userId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      const { data: logs } = await admin
        .from('activity_logs')
        .select('id, cardio, exercises, workout_category')
        .eq('user_id', userId)
        .eq('log_type', 'workout')
        .or('workout_category.is.null,workout_category.eq.');

      if (!logs || logs.length === 0) {
        return NextResponse.json({ ok: true, updated: 0 });
      }

      // Same dictionary inferCategory uses on the client. Kept inline to
      // avoid coupling a server action to a client-side module.
      const cardioCatMap: Record<string, string> = {
        run: 'running', running: 'running', jog: 'running', jogging: 'running',
        walk: 'walking', walking: 'walking', hike: 'walking', hiking: 'walking',
        bike: 'biking', biking: 'biking', cycle: 'biking', cycling: 'biking', ride: 'biking',
        swim: 'swimming', swimming: 'swimming',
        row: 'rowing', rowing: 'rowing', erg: 'rowing',
        box: 'combat', boxing: 'combat', mma: 'combat', combat: 'combat',
      };

      const inferFromLog = (log: any): string | null => {
        const cardio = Array.isArray(log.cardio) ? log.cardio : [];
        const firstCardio = cardio[0];
        const cType = (firstCardio?.type || '').toLowerCase().trim();
        if (cType) {
          if (cardioCatMap[cType]) return cardioCatMap[cType];
          for (const k of Object.keys(cardioCatMap)) {
            if (cType.includes(k)) return cardioCatMap[k];
          }
          return 'other';
        }
        const exercises = Array.isArray(log.exercises) ? log.exercises : [];
        if (exercises.length > 0) return 'lifting';
        return null;
      };

      let updated = 0;
      for (const log of logs as any[]) {
        const inferred = inferFromLog(log);
        if (!inferred) continue;
        const { error } = await admin
          .from('activity_logs')
          .update({ workout_category: inferred })
          .eq('id', log.id);
        if (!error) updated++;
      }

      return NextResponse.json({ ok: true, updated, total_scanned: logs.length });
    }

    // ── Backfill logged_at for today's midnight-timestamp logs ─────────────
    // The profile-page editor used to set logged_at to midnight UTC of the
    // chosen day. For TODAY's workouts that meant 00:00:00 even though
    // the user logged at 3pm. Rivalries / wars filter
    // `WHERE logged_at >= started_at`, and a rivalry started at 2pm
    // would silently exclude the workout because 00:00 < 14:00.
    //
    // Going forward, the editor uses NOW for today (see computeLoggedAt
    // helper in DayCard). For existing rows that already shipped with
    // midnight timestamps, this backfill bumps logged_at up to created_at
    // (the actual save time) when both are on the same calendar day —
    // recovering the original save-time signal without inventing it.
    //
    // Conservative rules to avoid touching legitimately-old logs:
    //   1. logged_at must be exactly 00:00:00 UTC (within the second)
    //   2. created_at and logged_at must be on the SAME calendar day in UTC
    //   3. created_at must be strictly LATER than logged_at
    // Anything that fails (1) was probably set by a different code path
    // and shouldn't be touched. (2) and (3) together mean "this row was
    // logged for today and saved later that same day."
    if (action === 'backfill_today_logged_at') {
      const { userId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      const { data: logs } = await admin
        .from('activity_logs')
        .select('id, logged_at, created_at')
        .eq('user_id', userId);

      if (!logs || logs.length === 0) {
        return NextResponse.json({ ok: true, updated: 0 });
      }

      let updated = 0;
      for (const log of logs as any[]) {
        if (!log.created_at || !log.logged_at) continue;
        const logged = new Date(log.logged_at);
        const created = new Date(log.created_at);

        const isMidnight =
          logged.getUTCHours() === 0 &&
          logged.getUTCMinutes() === 0 &&
          logged.getUTCSeconds() === 0;
        const sameDay =
          logged.getUTCFullYear() === created.getUTCFullYear() &&
          logged.getUTCMonth() === created.getUTCMonth() &&
          logged.getUTCDate() === created.getUTCDate();
        const createdLater = created.getTime() > logged.getTime();

        if (isMidnight && sameDay && createdLater) {
          const { error } = await admin
            .from('activity_logs')
            .update({ logged_at: log.created_at })
            .eq('id', log.id);
          if (!error) updated++;
        }
      }

      return NextResponse.json({ ok: true, updated, total_scanned: logs.length });
    }


    // ── Detect PRs from a new workout log ─────────────────────────────────
    // Called after the client submits a new workout. We re-fetch the user's
    // history (since the client doesn't have it) and run strict detection.
    // Returns the list of PRs detected so the client can show a "🏆 New PR!"
    // celebration.
    if (action === 'detect_prs_from_log') {
      const { userId, logId } = payload || {};
      if (!userId || !logId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // Fetch the new log we're checking
      const { data: newLog, error: newErr } = await admin
        .from('activity_logs')
        .select('id, log_type, logged_at, created_at, workout_category, exercises')
        .eq('id', logId)
        .eq('user_id', userId)
        .maybeSingle();
      if (newErr) return NextResponse.json({ error: newErr.message }, { status: 500 });
      if (!newLog) return NextResponse.json({ error: 'Log not found' }, { status: 404 });

      // Fetch all OTHER workout logs (everything before this one). We'd
      // ideally filter by logged_at < newLog.logged_at but that's fragile
      // when timestamps tie — exclude by id instead.
      const { data: history, error: histErr } = await admin
        .from('activity_logs')
        .select('id, log_type, logged_at, created_at, workout_category, exercises')
        .eq('user_id', userId)
        .eq('log_type', 'workout')
        .neq('id', logId);
      if (histErr) return NextResponse.json({ error: histErr.message }, { status: 500 });

      const historicalMaxes = buildHistoricalMaxes((history || []) as ActivityLogRow[]);
      const detected = detectStrictPRs(newLog as ActivityLogRow, historicalMaxes);

      // Persist any new PRs to personal_records. We also need to delete
      // any prior record for the same exercise — there should only be ONE
      // current PR per (user, exercise). Older PR rows are kept as history
      // by /prs page if needed.
      //
      // Actually — the /prs page reads the FULL history table and groups
      // by exercise client-side, so multiple rows per exercise are fine
      // and represent the user's progression. Just append.
      if (detected.length > 0) {
        const rowsToInsert = detected.map(d => ({
          user_id: userId,
          exercise_name: d.exercise_name,
          weight: d.weight,
          reps: d.reps,
          volume: d.volume,
          logged_at: d.logged_at,
        }));
        const { error: insErr } = await admin
          .from('personal_records')
          .insert(rowsToInsert);
        if (insErr) {
          console.error('[prs] insert failed', insErr);
          // Don't fail the request — PRs are a nice-to-have, the workout
          // log itself was already saved before we got here.
        }
        // Also flag the originating log so the feed/profile badge it. We
        // ignore errors here too — worst case the log doesn't get badged
        // but the PR record itself is in place.
        await admin
          .from('activity_logs')
          .update({ is_pr: true })
          .eq('id', logId)
          .catch((e: any) => { console.error('[prs] mark log failed', e); });
      }

      return NextResponse.json({
        ok: true,
        prs: detected,
      });
    }

    // ── Join group ─────────────────────────────────────────────────────────
    if (action === 'join_group') {
      const { userId, groupId } = payload;
      if (!userId || !groupId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // Private groups can't be joined directly — the person has to send a
      // request (request_join_group) that an owner/moderator approves.
      const { data: gRow } = await admin.from('groups').select('*').eq('id', groupId).maybeSingle();
      if (gRow?.is_private) {
        const { data: already } = await admin.from('group_members').select('user_id').eq('group_id', groupId).eq('user_id', userId).maybeSingle();
        if (already) return NextResponse.json({ ok: true, already: true });
        return NextResponse.json({ error: 'This group is private — send a request to join.', requires_request: true }, { status: 403 });
      }

      const r = await addGroupMember(groupId, userId);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 500 });
      if (!r.already) await logGroupEvent(groupId, 'member_joined', userId, userId, `${await userName(userId)} joined the group`);
      return NextResponse.json({ ok: true, ...(r.already ? { already: true } : {}) });
    }

    // ── Ask to join a private group ────────────────────────────────────────
    if (action === 'request_join_group') {
      const { groupId, message } = payload || {};
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
      if (!groupId) return NextResponse.json({ error: 'Missing groupId' }, { status: 400 });
      const { data: g } = await admin.from('groups').select('*').eq('id', groupId).maybeSingle();
      if (!g) return NextResponse.json({ error: 'Group not found' }, { status: 404 });
      if (await groupRoleOf(groupId, cid)) return NextResponse.json({ status: 'member' });
      if (!g.is_private) {
        const r = await addGroupMember(groupId, cid);
        if (!r.ok) return NextResponse.json({ error: r.error }, { status: 500 });
        await logGroupEvent(groupId, 'member_joined', cid, cid, `${await userName(cid)} joined the group`);
        return NextResponse.json({ status: 'member' });
      }
      const { data: pending } = await admin.from('group_join_requests').select('id')
        .eq('group_id', groupId).eq('user_id', cid).eq('status', 'pending').maybeSingle();
      if (pending) return NextResponse.json({ status: 'pending' });
      const { error } = await admin.from('group_join_requests').insert({
        group_id: groupId, user_id: cid,
        message: typeof message === 'string' ? message.trim().slice(0, 300) || null : null,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const name = await userName(cid);
      await logGroupEvent(groupId, 'join_request', cid, cid, `${name} asked to join`);
      // Let the owner + moderators know (their normal bell + push).
      try {
        const staff = (await groupStaffIds(groupId)).filter(id => id !== cid);
        if (staff.length) {
          await admin.from('notifications').insert(staff.map(uid => ({
            user_id: uid, from_user_id: cid, type: 'group_join_request', reference_id: groupId,
            body: `${name} asked to join ${g.name}`, read: false,
          })));
          staff.forEach(uid => sendPushToUser(uid, { title: g.name, body: `${name} asked to join`, url: `/groups/${groupId}`, tag: `group-req:${groupId}` }));
        }
      } catch { /* non-fatal */ }
      return NextResponse.json({ status: 'pending' });
    }

    // ── Withdraw your own pending request ──────────────────────────────────
    if (action === 'cancel_join_request') {
      const { groupId } = payload || {};
      const cid = await callerId(req);
      if (!cid || !groupId) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
      await admin.from('group_join_requests').delete().eq('group_id', groupId).eq('user_id', cid).eq('status', 'pending');
      return NextResponse.json({ ok: true });
    }

    // ── Group invites ─────────────────────────────────────────────────────
    // Members invite people already on Livelee. Public groups: any member can
    // invite. Private groups: owner/moderators only (an invite skips approval).
    // Table: group_invites (group_id, inviter_id, invitee_id, status).
    if (action === 'group_invite_candidates') {
      const { groupId, q } = payload || {};
      const cid = await callerId(req);
      if (!cid || !groupId) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
      const role = await groupRoleOf(groupId, cid);
      if (!role) return NextResponse.json({ error: 'Join the group to invite people.' }, { status: 403 });
      const query = typeof q === 'string' ? q.trim().replace(/[%,()]/g, '').slice(0, 40) : '';
      let users: any[] = [];
      if (query.length >= 2) {
        const { data } = await admin.from('users').select('id, username, full_name, avatar_url')
          .or(`username.ilike.%${query}%,full_name.ilike.%${query}%`).neq('id', cid).limit(25);
        users = data || [];
      } else {
        // Default list: people you follow.
        const { data: f } = await admin.from('follows').select('following_id').eq('follower_id', cid).limit(200);
        const ids = (f || []).map((r: any) => r.following_id).filter((x: string) => x && x !== cid);
        if (ids.length) {
          const { data } = await admin.from('users').select('id, username, full_name, avatar_url').in('id', ids).limit(200);
          users = data || [];
        }
      }
      // Hide blocked users either way.
      try {
        const { data: blocks } = await admin.from('user_blocks').select('blocker_id, blocked_id')
          .or(`blocker_id.eq.${cid},blocked_id.eq.${cid}`);
        const hidden = new Set((blocks || []).map((b: any) => b.blocker_id === cid ? b.blocked_id : b.blocker_id));
        users = users.filter(u => !hidden.has(u.id));
      } catch { /* table may not exist */ }
      const ids = users.map(u => u.id);
      const [mem, inv] = ids.length ? await Promise.all([
        admin.from('group_members').select('user_id').eq('group_id', groupId).in('user_id', ids),
        admin.from('group_invites').select('invitee_id').eq('group_id', groupId).eq('status', 'pending').in('invitee_id', ids),
      ]) : [{ data: [] }, { data: [] }] as any;
      const memSet = new Set((mem.data || []).map((r: any) => r.user_id));
      const invSet = new Set((inv.data || []).map((r: any) => r.invitee_id));
      const out = users.map(u => ({ ...u, status: memSet.has(u.id) ? 'member' : invSet.has(u.id) ? 'invited' : 'none' }))
        .sort((a, b) => (a.full_name || a.username || '').localeCompare(b.full_name || b.username || ''));
      return NextResponse.json({ users: out, canInvite: !(await admin.from('groups').select('is_private').eq('id', groupId).maybeSingle()).data?.is_private || isGroupStaff(role) });
    }

    if (action === 'invite_to_group') {
      const { groupId, inviteeId } = payload || {};
      const cid = await callerId(req);
      if (!cid || !groupId || !inviteeId) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
      const { data: g } = await admin.from('groups').select('id, name, is_private').eq('id', groupId).maybeSingle();
      if (!g) return NextResponse.json({ error: 'Group not found' }, { status: 404 });
      const role = await groupRoleOf(groupId, cid);
      if (!role || (g.is_private && !isGroupStaff(role))) {
        return NextResponse.json({ error: g.is_private ? 'Only the owner or moderators can invite to a private group.' : 'Join the group to invite people.' }, { status: 403 });
      }
      if (await groupRoleOf(groupId, inviteeId)) return NextResponse.json({ status: 'member' });
      const { data: blocked } = await admin.from('user_blocks').select('blocker_id')
        .or(`and(blocker_id.eq.${cid},blocked_id.eq.${inviteeId}),and(blocker_id.eq.${inviteeId},blocked_id.eq.${cid})`).limit(1);
      if (blocked && blocked.length) return NextResponse.json({ error: 'Cannot invite this user' }, { status: 403 });
      const { error } = await admin.from('group_invites').upsert(
        { group_id: groupId, inviter_id: cid, invitee_id: inviteeId, status: 'pending', created_at: new Date().toISOString() },
        { onConflict: 'group_id,invitee_id' },
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const name = await userName(cid);
      try {
        await admin.from('notifications').insert({
          user_id: inviteeId, from_user_id: cid, type: 'group_invite', reference_id: groupId,
          body: `${name} invited you to join ${g.name}`, read: false,
        });
      } catch { /* non-fatal */ }
      sendPushToUser(inviteeId, { title: g.name, body: `${name} invited you to join the group 💪`, url: `/groups/${groupId}`, tag: `group-invite:${groupId}` });
      return NextResponse.json({ status: 'invited' });
    }

    if (action === 'respond_group_invite') {
      const { groupId, accept } = payload || {};
      const cid = await callerId(req);
      if (!cid || !groupId) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
      const { data: inv } = await admin.from('group_invites').select('id, inviter_id')
        .eq('group_id', groupId).eq('invitee_id', cid).eq('status', 'pending').maybeSingle();
      if (!inv) return NextResponse.json({ error: 'This invite is no longer available.' }, { status: 404 });
      if (!accept) {
        await admin.from('group_invites').update({ status: 'declined' }).eq('id', inv.id);
        return NextResponse.json({ status: 'declined' });
      }
      const r = await addGroupMember(groupId, cid);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 500 });
      await admin.from('group_invites').update({ status: 'accepted' }).eq('id', inv.id);
      // Clear any open join request now that they're in.
      try { await admin.from('group_join_requests').update({ status: 'approved' }).eq('group_id', groupId).eq('user_id', cid).eq('status', 'pending'); } catch {}
      await logGroupEvent(groupId, 'member_joined', cid, cid, `${await userName(cid)} joined the group (invited by ${await userName(inv.inviter_id)})`);
      return NextResponse.json({ status: 'member' });
    }

    // ── Group inbox (owner / moderators): pending requests + group activity ──
    if (action === 'get_group_inbox') {
      const { groupId } = payload || {};
      const cid = await callerId(req);
      if (!groupId || !isGroupStaff(await groupRoleOf(groupId, cid))) {
        return NextResponse.json({ error: 'Only the owner or moderators can see the group inbox.' }, { status: 403 });
      }
      const [reqRes, notRes, seenRes] = await Promise.all([
        admin.from('group_join_requests')
          .select('id, user_id, message, created_at, user:users!group_join_requests_user_id_fkey(id,username,full_name,avatar_url)')
          .eq('group_id', groupId).eq('status', 'pending').order('created_at', { ascending: true }),
        admin.from('group_notifications')
          .select('id, type, body, created_at, actor_id, subject_id, actor:users!group_notifications_actor_id_fkey(id,username,full_name,avatar_url)')
          .eq('group_id', groupId).order('created_at', { ascending: false }).limit(60),
        admin.from('group_members').select('notif_seen_at').eq('group_id', groupId).eq('user_id', cid).maybeSingle(),
      ]);
      if (reqRes.error) return NextResponse.json({ error: reqRes.error.message, setup_needed: true }, { status: 500 });
      const seenAt = (seenRes as any).data?.notif_seen_at ? new Date((seenRes as any).data.notif_seen_at).getTime() : 0;
      const notifs = (notRes.data || []) as any[];
      const unread = notifs.filter(n => new Date(n.created_at).getTime() > seenAt).length;
      return NextResponse.json({ requests: reqRes.data || [], notifications: notifs, unread });
    }

    if (action === 'mark_group_inbox_seen') {
      const { groupId } = payload || {};
      const cid = await callerId(req);
      if (!groupId || !cid) return NextResponse.json({ ok: false });
      await admin.from('group_members').update({ notif_seen_at: new Date().toISOString() }).eq('group_id', groupId).eq('user_id', cid);
      return NextResponse.json({ ok: true });
    }

    // ── Approve / decline a join request (owner / moderators) ──────────────
    if (action === 'decide_join_request') {
      const { requestId, approve } = payload || {};
      const cid = await callerId(req);
      if (!requestId || !cid) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
      const { data: jr } = await admin.from('group_join_requests').select('*').eq('id', requestId).maybeSingle();
      if (!jr) return NextResponse.json({ error: 'Request not found' }, { status: 404 });
      if (!isGroupStaff(await groupRoleOf(jr.group_id, cid))) {
        return NextResponse.json({ error: 'Only the owner or moderators can approve requests.' }, { status: 403 });
      }
      if (jr.status !== 'pending') return NextResponse.json({ ok: true, status: jr.status });
      const status = approve ? 'approved' : 'declined';
      await admin.from('group_join_requests').update({ status, decided_by: cid, decided_at: new Date().toISOString() }).eq('id', requestId);
      const [actor, subject] = await Promise.all([userName(cid), userName(jr.user_id)]);
      const { data: g } = await admin.from('groups').select('name').eq('id', jr.group_id).maybeSingle();
      if (approve) {
        const r = await addGroupMember(jr.group_id, jr.user_id);
        if (!r.ok) return NextResponse.json({ error: r.error }, { status: 500 });
        await logGroupEvent(jr.group_id, 'request_approved', cid, jr.user_id, `${actor} approved ${subject}`);
        try {
          await admin.from('notifications').insert({
            user_id: jr.user_id, from_user_id: cid, type: 'group_approved', reference_id: jr.group_id,
            body: `You're in! Your request to join ${g?.name || 'the group'} was approved`, read: false,
          });
          sendPushToUser(jr.user_id, { title: g?.name || 'Livelee', body: 'Your request to join was approved', url: `/groups/${jr.group_id}`, tag: `group-ok:${jr.group_id}` });
        } catch { /* non-fatal */ }
      } else {
        await logGroupEvent(jr.group_id, 'request_declined', cid, jr.user_id, `${actor} declined ${subject}'s request`);
      }
      return NextResponse.json({ ok: true, status });
    }

    // ── Leave group ────────────────────────────────────────────────────────
    if (action === 'leave_group') {
      const { userId, groupId } = payload;
      if (!userId || !groupId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      await admin.from('group_members').delete().eq('group_id', groupId).eq('user_id', userId);
      await logGroupEvent(groupId, 'member_left', userId, userId, `${await userName(userId)} left the group`);

      // Decrement member_count
      const { data: g } = await admin.from('groups').select('member_count').eq('id', groupId).single();
      if (g && g.member_count > 0) {
        await admin.from('groups').update({ member_count: g.member_count - 1 }).eq('id', groupId);
      }

      return NextResponse.json({ ok: true });
    }

    // ── Set member role (promote/demote) ───────────────────────────────────
    // Owner OR moderator can change roles, with these constraints:
    //   - Cannot set anyone to 'owner' (only one owner, set at create time)
    //   - Cannot change the owner's role (the owner is untouchable)
    //   - newRole must be 'moderator' or 'member'
    // Moderators can promote/demote because the spec says they have most of the
    // owner's powers except deleting the group and removing the owner.
    if (action === 'set_member_role') {
      const { actorId, groupId, targetUserId, newRole } = payload;
      if (!actorId || !groupId || !targetUserId || !newRole) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      if (newRole !== 'moderator' && newRole !== 'member') {
        return NextResponse.json({ error: 'Invalid role. Must be moderator or member.' }, { status: 400 });
      }

      // Look up actor's role in this group
      const { data: actorMembership } = await admin
        .from('group_members')
        .select('role')
        .eq('group_id', groupId)
        .eq('user_id', actorId)
        .maybeSingle();

      if (!actorMembership || (actorMembership.role !== 'owner' && actorMembership.role !== 'moderator')) {
        return NextResponse.json({ error: 'Only owners and moderators can change roles.' }, { status: 403 });
      }

      // Look up target's current role — needed to enforce "owner is untouchable"
      const { data: targetMembership } = await admin
        .from('group_members')
        .select('role')
        .eq('group_id', groupId)
        .eq('user_id', targetUserId)
        .maybeSingle();

      if (!targetMembership) {
        return NextResponse.json({ error: 'Target user is not a member of this group.' }, { status: 404 });
      }
      if (targetMembership.role === 'owner') {
        return NextResponse.json({ error: "The group owner's role cannot be changed." }, { status: 403 });
      }
      if (targetMembership.role === newRole) {
        // No-op — already this role. Return ok so the UI doesn't show an error.
        return NextResponse.json({ ok: true, unchanged: true });
      }

      const { error } = await admin
        .from('group_members')
        .update({ role: newRole })
        .eq('group_id', groupId)
        .eq('user_id', targetUserId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      return NextResponse.json({ ok: true });
    }

    // ── Kick member from group ─────────────────────────────────────────────
    // Owner OR moderator can kick. Constraints:
    //   - Cannot kick the owner (owner is untouchable)
    //   - Cannot kick yourself via this endpoint — use leave_group instead
    if (action === 'kick_member') {
      const { actorId, groupId, targetUserId } = payload;
      if (!actorId || !groupId || !targetUserId) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      if (actorId === targetUserId) {
        return NextResponse.json({ error: 'Use leave_group to remove yourself.' }, { status: 400 });
      }

      const { data: actorMembership } = await admin
        .from('group_members')
        .select('role')
        .eq('group_id', groupId)
        .eq('user_id', actorId)
        .maybeSingle();

      if (!actorMembership || (actorMembership.role !== 'owner' && actorMembership.role !== 'moderator')) {
        return NextResponse.json({ error: 'Only owners and moderators can remove members.' }, { status: 403 });
      }

      const { data: targetMembership } = await admin
        .from('group_members')
        .select('role')
        .eq('group_id', groupId)
        .eq('user_id', targetUserId)
        .maybeSingle();

      if (!targetMembership) {
        return NextResponse.json({ error: 'User is not a member of this group.' }, { status: 404 });
      }
      if (targetMembership.role === 'owner') {
        return NextResponse.json({ error: 'The group owner cannot be removed.' }, { status: 403 });
      }

      const { error: delErr } = await admin
        .from('group_members')
        .delete()
        .eq('group_id', groupId)
        .eq('user_id', targetUserId);
      if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
      await logGroupEvent(groupId, 'member_removed', actorId, targetUserId, `${await userName(actorId)} removed ${await userName(targetUserId)}`);

      // Decrement member_count to keep the displayed count honest.
      const { data: g } = await admin.from('groups').select('member_count').eq('id', groupId).single();
      if (g && g.member_count > 0) {
        await admin.from('groups').update({ member_count: g.member_count - 1 }).eq('id', groupId);
      }

      return NextResponse.json({ ok: true });
    }

    // ── Search locations by name (for the picker) ──────────────────────────
    // Returns a small ranked list. Order: business locations first (verified),
    // then user-pinned spots. Optional `nearLat`/`nearLng` boosts ranking for
    // geographically nearby pins. Limited to 12 results.
    if (action === 'search_locations') {
      const q = (payload?.query || '').trim();
      const nearLat = typeof payload?.nearLat === 'number' ? payload.nearLat : null;
      const nearLng = typeof payload?.nearLng === 'number' ? payload.nearLng : null;
      if (!q) return NextResponse.json({ locations: [] });

      const { data, error } = await admin
        .from('locations')
        .select('id, name, lat, lng, city, kind, business_user_id')
        .ilike('name', `%${q}%`)
        .limit(40);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Client-side ranking: business kind beats user_pin, then by proximity
      // if user's coords were passed. We compute a rough km distance from
      // (lat,lng) — Haversine isn't necessary at this scale.
      let ranked = (data || []) as any[];
      if (nearLat !== null && nearLng !== null) {
        ranked = ranked.map(loc => ({
          ...loc,
          _dist: distanceMiles(loc.lat, loc.lng, nearLat, nearLng),
        }));
        ranked.sort((a, b) => {
          if (a.kind === 'business' && b.kind !== 'business') return -1;
          if (b.kind === 'business' && a.kind !== 'business') return 1;
          return (a._dist ?? 999) - (b._dist ?? 999);
        });
      } else {
        ranked.sort((a, b) => (a.kind === 'business' && b.kind !== 'business') ? -1 : 0);
      }

      return NextResponse.json({ locations: ranked.slice(0, 12) });
    }

    // ── Find or create a user-pinned location ──────────────────────────────
    // Server-side dedup guard. The client also dedups but a race condition
    // between two simultaneous "create" taps could create two pins within
    // the same 1-mile radius — server checks once more before insert.
    if (action === 'find_or_create_location') {
      const { name, lat, lng, city, userId } = payload || {};
      if (!name || typeof lat !== 'number' || typeof lng !== 'number' || !city || !userId) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      const cleanName = String(name).trim().slice(0, 200);
      if (!cleanName) return NextResponse.json({ error: 'Name required' }, { status: 400 });

      // Bounding-box pre-filter: ~1mi at most latitudes is ~0.0145 degrees.
      // We use 0.02 to be safe on diagonal corners, then exact-check in app.
      const DEG_BOX = 0.02;
      const { data: candidates } = await admin
        .from('locations')
        .select('id, name, lat, lng, city, kind, business_user_id')
        .gte('lat', lat - DEG_BOX)
        .lte('lat', lat + DEG_BOX)
        .gte('lng', lng - DEG_BOX)
        .lte('lng', lng + DEG_BOX);

      const existing = (candidates || []).find((c: any) => distanceMiles(c.lat, c.lng, lat, lng) <= 1.0);
      if (existing) {
        return NextResponse.json({ location: existing, reused: true });
      }

      const { data: created, error } = await admin
        .from('locations')
        .insert({ name: cleanName, lat, lng, city: String(city).trim(), kind: 'user_pin', created_by: userId })
        .select('id, name, lat, lng, city, kind, business_user_id')
        .single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ location: created, reused: false });
    }

    // ── Get a single location by id (for rendering chips on feed cards) ────
    if (action === 'get_location') {
      const id = payload?.id || searchParams.get('id');
      if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 });
      const { data, error } = await admin
        .from('locations')
        .select('id, name, lat, lng, city, kind')
        .eq('id', id)
        .maybeSingle();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ location: data });
    }

    // ── Get posts where a user is tagged ──────────────────────────────────
    // Returns posts whose tagged_user_ids array contains the given userId.
    // Used by the "Tagged in" tab on profile pages. We use Postgres array
    // contains operator (cs) to find rows where the array contains the uuid.
    if (action === 'get_tagged_posts') {
      const userId = payload?.userId || searchParams.get('userId');
      const limit = Math.min(parseInt(payload?.limit || searchParams.get('limit') || '30', 10) || 30, 60);
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      // PostgREST contains-array filter syntax: column=cs.{value}
      // For uuid[] columns we wrap the uuid in braces to denote a literal array.
      const { data, error } = await admin
        .from('posts')
        .select('id, user_id, caption, media_url, media_urls, media_type, media_types, media_positions, created_at, likes_count, tagged_user_ids, users:user_id(id, username, full_name, avatar_url,avatar_video_url, city)')
        .contains('tagged_user_ids', [userId])
        .eq('is_public', true)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ posts: data || [] });
    }

    // ── Get community posts for a business profile (Layer 3) ──────────────
    // The organic "people posting about this business" feed. Surfaces posts
    // where the business is either (a) tagged via tagged_user_ids, or (b)
    // @mentioned in the caption by username. Merged + deduped, newest first,
    // excluding the business's own posts.
    if (action === 'get_business_community_posts') {
      const businessId = payload?.businessId;
      const username = String(payload?.username || '').toLowerCase().replace(/^@/, '');
      const limit = Math.min(parseInt(payload?.limit || '30', 10) || 30, 60);
      if (!businessId) return NextResponse.json({ error: 'Missing businessId' }, { status: 400 });

      const SELECT = 'id, user_id, caption, media_url, media_urls, media_type, media_types, media_positions, created_at, likes_count, tagged_user_ids, users:user_id(id, username, full_name, avatar_url, avatar_video_url, city)';

      // 1) Posts that tag this business in tagged_user_ids
      const taggedQ = admin
        .from('posts')
        .select(SELECT)
        .contains('tagged_user_ids', [businessId])
        .eq('is_public', true)
        .order('created_at', { ascending: false })
        .limit(limit);

      // 2) Posts that @mention this business's username in the caption
      const mentionQ = username
        ? admin
            .from('posts')
            .select(SELECT)
            .ilike('caption', `%@${username}%`)
            .eq('is_public', true)
            .order('created_at', { ascending: false })
            .limit(limit)
        : Promise.resolve({ data: [], error: null } as any);

      const [tagged, mentioned] = await Promise.all([taggedQ, mentionQ]);
      if (tagged.error) return NextResponse.json({ error: tagged.error.message }, { status: 500 });

      // Merge + dedupe by id; drop the business's own posts.
      const map = new Map<string, any>();
      for (const p of [...(tagged.data || []), ...((mentioned as any).data || [])]) {
        if (p.user_id !== businessId) map.set(p.id, p);
      }
      const merged = Array.from(map.values())
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .slice(0, limit);
      return NextResponse.json({ posts: merged });
    }

    // ── Create group post ──────────────────────────────────────────────────
    if (action === 'create_group_post') {
      const { userId, groupId, content, media_url, media_type } = payload;
      // Allow media-only posts: require either text OR media. Old check
      // (`!content`) rejected empty-string content even when a photo was
      // attached, which broke photo-only posts.
      if (!userId || !groupId || (!content && !media_url)) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      const insertRow: Record<string, any> = {
        group_id: groupId,
        user_id: userId,
        content: content || '',
        media_url: media_url || null,
      };
      // Only set media_type if it's actually one of the allowed values. Older
      // databases without this column will return a schema cache error — we
      // catch that below and retry without the column.
      if (media_type === 'photo' || media_type === 'video') insertRow.media_type = media_type;

      let { data, error } = await admin.from('group_posts').insert(insertRow)
        .select('*, user:users!group_posts_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)').single();

      // Graceful fallback: if `media_type` column doesn't exist yet, retry
      // without it so deploys don't break before the SQL migration runs.
      if (error && /media_type/i.test(error.message || '')) {
        delete insertRow.media_type;
        const retry = await admin.from('group_posts').insert(insertRow)
          .select('*, user:users!group_posts_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)').single();
        data = retry.data; error = retry.error;
      }

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ post: data });
    }

    // ── Delete group post ───────────────────────────────────────────────────
    // Group posts are created with the service-role client (admin) so they
    // bypass RLS. Deletes must go through the same path: a client-side delete
    // relies on a "delete own posts" RLS policy that isn't guaranteed to exist
    // in every database, and when it's missing the delete silently removes 0
    // rows so the post reappears on the next load. We enforce ownership here.
    if (action === 'delete_group_post') {
      const { userId, postId } = payload;
      if (!userId || !postId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      const { data: postRow } = await admin.from('group_posts').select('user_id').eq('id', postId).single();
      // Already gone — treat as success so the UI can drop it cleanly.
      if (!postRow) return NextResponse.json({ ok: true });
      if (postRow.user_id !== userId) {
        return NextResponse.json({ error: 'You can only delete your own posts' }, { status: 403 });
      }
      const { error } = await admin.from('group_posts').delete().eq('id', postId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    // ── Create group event ─────────────────────────────────────────────────
    if (action === 'create_group_event') {
      const { userId, groupId, name, description, event_date, location, price, emoji } = payload;
      if (!userId || !groupId || !name) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // Only the group owner can create events. Defense in depth — the UI
      // hides this button for non-owners but a curious user could POST directly.
      const { data: groupRow } = await admin.from('groups').select('created_by').eq('id', groupId).single();
      if (!groupRow) return NextResponse.json({ error: 'Group not found' }, { status: 404 });
      if (groupRow.created_by !== userId) {
        return NextResponse.json({ error: 'Only the group owner can create events' }, { status: 403 });
      }

      const { data, error } = await admin.from('group_events').insert({
        group_id: groupId,
        creator_id: userId,
        name,
        description: description || null,
        event_date: event_date || null,
        location: location || null,
        price: price || 'Free',
        emoji: emoji || '📅',
      }).select().single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ event: data });
    }

    // ── Approve a pending group event ──────────────────────────────────────
    // Owner-only action that flips events.approved=true on a pending event
    // submitted by a group member and notifies the submitter that their
    // event is live. Replaces a direct supabase.from('events').update(...)
    // on the group page so we can notify atomically server-side and so
    // all permission checks live in one place.
    //
    // Authorization: caller must be the owner (created_by) of the event's
    // group. Defense in depth — RLS already restricts updates to owner,
    // but we want a clean error message and the notification to fire
    // even when a row-level update would have been a no-op.
    if (action === 'approve_event') {
      const { userId, eventId } = payload || {};
      if (!userId || !eventId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // Load the event to know who submitted it + which group
      const { data: ev } = await admin
        .from('events')
        .select('id, creator_id, group_id, title, approved')
        .eq('id', eventId)
        .maybeSingle();
      if (!ev) return NextResponse.json({ error: 'Event not found' }, { status: 404 });

      // Verify the caller is the group owner
      if ((ev as any).group_id) {
        const { data: g } = await admin.from('groups').select('created_by').eq('id', (ev as any).group_id).single();
        if (!g || (g as any).created_by !== userId) {
          return NextResponse.json({ error: 'Only the group owner can approve events' }, { status: 403 });
        }
      }

      // Idempotent — re-approving an already-approved event is a no-op
      // for the row but still safe to skip the notification spam.
      const wasAlreadyApproved = (ev as any).approved === true;
      if (!wasAlreadyApproved) {
        const { error } = await admin.from('events').update({ approved: true }).eq('id', eventId);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      }

      // Notify the submitter (only if newly approved + not the owner)
      if (!wasAlreadyApproved && (ev as any).creator_id && (ev as any).creator_id !== userId) {
        try {
          const titleSnip = (ev as any).title ? `"${String((ev as any).title).slice(0, 40)}${String((ev as any).title).length > 40 ? '…' : ''}"` : 'your event';
          await admin.from('notifications').insert({
            user_id: (ev as any).creator_id,
            from_user_id: userId,
            type: 'event_approved',
            reference_id: eventId,
            body: `Your event ${titleSnip} was approved and is now live`,
            read: false,
          }).catch(() => {});
          // Push the submitter — they've been waiting for this approval.
          sendPushToUser((ev as any).creator_id, {
            title: 'Livelee',
            body: `Your event ${titleSnip} is approved! 🎉`,
            url: `/events/${eventId}`,
            tag: `event:${eventId}`,
          });
        } catch { /* non-fatal */ }
      }

      return NextResponse.json({ ok: true });
    }

    // ── RSVP event ─────────────────────────────────────────────────────────
    if (action === 'rsvp_event') {
      const { userId, eventId } = payload;
      if (!userId || !eventId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      const { error } = await admin.from('group_event_rsvps').insert({
        event_id: eventId,
        user_id: userId,
      });
      if (error && !error.message.includes('duplicate')) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      // Increment rsvp_count
      const { data: ev } = await admin.from('group_events').select('rsvp_count').eq('id', eventId).single();
      if (ev) {
        await admin.from('group_events').update({ rsvp_count: (ev.rsvp_count || 0) + 1 }).eq('id', eventId);
      }

      // ── Notify event creator ─────────────────────────────────────────
      // Looks up the event's creator and pings them so they see RSVPs
      // accumulating in real time. Skips if the creator IS the rsvp-er
      // (some flows allow self-RSVP). Best-effort — errors don't fail
      // the RSVP itself.
      try {
        // Try the new events table first; fall back to legacy group_events.
        let creatorId: string | null = null;
        let eventTitle: string | null = null;
        const { data: newEv } = await admin
          .from('events')
          .select('creator_id, title')
          .eq('id', eventId)
          .maybeSingle();
        if (newEv) {
          creatorId = (newEv as any).creator_id;
          eventTitle = (newEv as any).title;
        } else {
          const { data: legacyEv } = await admin
            .from('group_events')
            .select('creator_id, name')
            .eq('id', eventId)
            .maybeSingle();
          if (legacyEv) {
            creatorId = (legacyEv as any).creator_id;
            eventTitle = (legacyEv as any).name;
          }
        }
        if (creatorId && creatorId !== userId) {
          const { data: rsvper } = await admin.from('users').select('full_name,username').eq('id', userId).single();
          const name = rsvper?.full_name || rsvper?.username || 'Someone';
          const titleSnip = eventTitle ? `"${eventTitle.slice(0, 40)}${eventTitle.length > 40 ? '…' : ''}"` : 'your event';
          await admin.from('notifications').insert({
            user_id: creatorId,
            from_user_id: userId,
            type: 'event_rsvp',
            reference_id: eventId,
            body: `${name} RSVP'd to ${titleSnip}`,
            read: false,
          }).catch(() => {});
          // Tag by event so 50 people RSVP'ing produces 1 banner, not 50.
          // (User can still see the full list on the event page.)
          pushFrom(userId, creatorId, {
            title: name,
            body: `RSVP'd to ${titleSnip}`,
            url: `/events/${eventId}`,
            tag: `event:${eventId}`,
          });
        }
      } catch { /* notifications schema may differ — non-fatal */ }

      return NextResponse.json({ ok: true });
    }

    // ── Create challenge ───────────────────────────────────────────────────
    if (action === 'create_challenge') {
      const { userId, groupId, name, description, emoji, metric_key, metric_label, metric_unit, difficulty, deadline } = payload;
      if (!userId || !groupId || !name || !metric_label) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      const { data, error } = await admin.from('challenges').insert({
        group_id: groupId,
        creator_id: userId,
        name,
        description: description || null,
        emoji: emoji || '🏆',
        metric_key: metric_key || null,   // null = custom manual; set = auto-tracked
        metric_label,
        metric_unit: metric_unit || null,
        difficulty: difficulty || 'Medium',
        deadline: deadline || null,
        is_active: true,
        participant_count: 0,
      }).select().single();

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ challenge: data });
    }

    // ── Join challenge ─────────────────────────────────────────────────────
    if (action === 'join_challenge') {
      const { userId, challengeId, groupId } = payload;
      if (!userId || !challengeId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      const { error } = await admin.from('challenge_participants').insert({
        challenge_id: challengeId,
        user_id: userId,
        score: 0,
        log_entries: [],
      });
      if (error && !error.message.includes('duplicate')) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }

      // Increment participant_count
      const { data: ch } = await admin.from('challenges').select('participant_count,metric_label').eq('id', challengeId).single();
      if (ch) {
        await admin.from('challenges').update({ participant_count: (ch.participant_count || 0) + 1 }).eq('id', challengeId);
      }

      // Create or update leaderboard entry
      if (groupId) {
        await admin.from('leaderboard_entries').upsert({
          group_id: groupId,
          user_id: userId,
          challenge_id: challengeId,
          score: 0,
          metric_label: ch?.metric_label || '',
          updated_at: new Date().toISOString(),
        }, { onConflict: 'group_id,user_id,challenge_id' });
      }

      // ── Notify challenge creator ─────────────────────────────────────
      // Looks up the challenge to find creator + name. Skips if the
      // joiner IS the creator. Fire-and-forget — a missed notification
      // shouldn't fail the join.
      try {
        const { data: chRow } = await admin
          .from('challenges')
          .select('creator_id, name, group_id')
          .eq('id', challengeId)
          .single();
        if (chRow && (chRow as any).creator_id && (chRow as any).creator_id !== userId) {
          const { data: joiner } = await admin.from('users').select('full_name,username').eq('id', userId).single();
          const name = joiner?.full_name || joiner?.username || 'Someone';
          const chName = (chRow as any).name || 'your challenge';
          const groupIdForUrl = (chRow as any).group_id;
          await admin.from('notifications').insert({
            user_id: (chRow as any).creator_id,
            from_user_id: userId,
            type: 'challenge_join',
            reference_id: challengeId,
            body: `${name} joined ${chName}`,
            read: false,
          }).catch(() => {});
          // Tag by challenge so a flood of joiners doesn't carpet-bomb
          // the creator's lock screen. URL goes to the group page since
          // there's no dedicated challenge page yet.
          pushFrom(userId, (chRow as any).creator_id, {
            title: name,
            body: `Joined ${chName}`,
            url: groupIdForUrl ? `/groups/${groupIdForUrl}` : '/feed',
            tag: `challenge:${challengeId}`,
          });
        }
      } catch { /* non-fatal */ }

      return NextResponse.json({ ok: true });
    }

    // ── Log challenge progress ─────────────────────────────────────────────
    if (action === 'log_challenge_progress') {
      const { userId, challengeId, groupId, value, note } = payload;
      if (!userId || !challengeId || value === undefined) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      // Get existing participant record
      const { data: cp } = await admin.from('challenge_participants')
        .select('score,log_entries')
        .eq('challenge_id', challengeId)
        .eq('user_id', userId)
        .single();

      if (!cp) return NextResponse.json({ error: 'Not a participant' }, { status: 400 });

      const newEntry = { value: Number(value), note: note || '', logged_at: new Date().toISOString() };
      const newEntries = [...(cp.log_entries || []), newEntry];
      const newScore = (cp.score || 0) + Number(value);

      await admin.from('challenge_participants').update({
        score: newScore,
        log_entries: newEntries,
      }).eq('challenge_id', challengeId).eq('user_id', userId);

      // Update leaderboard
      if (groupId) {
        const { data: ch } = await admin.from('challenges').select('metric_label').eq('id', challengeId).single();
        await admin.from('leaderboard_entries').upsert({
          group_id: groupId,
          user_id: userId,
          challenge_id: challengeId,
          score: newScore,
          metric_label: ch?.metric_label || '',
          updated_at: new Date().toISOString(),
        }, { onConflict: 'group_id,user_id,challenge_id' });
      }

      return NextResponse.json({ ok: true, newScore });
    }

    // ── Create community note ──────────────────────────────────────────────
    if (action === 'create_community_note') {
      const { userId, groupId, content, category, media_url, media_type } = payload;
      // Allow notes with only media (no text). Either text OR media is required.
      if (!userId || !groupId || (!content && !media_url)) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });

      const insertRow: Record<string, any> = {
        group_id: groupId,
        user_id: userId,
        content: content || '',
        category: category || 'General',
        likes_count: 0,
      };
      if (media_url) insertRow.media_url = media_url;
      if (media_type === 'photo' || media_type === 'video') insertRow.media_type = media_type;

      let { data, error } = await admin.from('community_notes').insert(insertRow)
        .select('*, user:users!community_notes_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)').single();

      // Graceful fallback if media columns don't exist yet — strip them and retry.
      // Lets deploys ship before the migration runs without 500ing every note save.
      if (error && /(media_url|media_type)/i.test(error.message || '')) {
        delete insertRow.media_url;
        delete insertRow.media_type;
        const retry = await admin.from('community_notes').insert(insertRow)
          .select('*, user:users!community_notes_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url)').single();
        data = retry.data; error = retry.error;
      }

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ note: data });
    }

    // ── Seed groups data (for setup) ───────────────────────────────────────
    if (action === 'seed_groups') {
      const { creatorId, memberIds } = payload;

      // Create "FIT Beta Testers" group
      const slug = 'fit-beta-testers';

      // Check if it already exists
      const { data: existing } = await admin.from('groups').select('id').eq('slug', slug).single();
      if (existing) {
        return NextResponse.json({ ok: true, message: 'Already seeded', groupId: existing.id });
      }

      const { data: group, error: gErr } = await admin.from('groups').insert({
        name: 'FIT Beta Testers',
        description: 'The official group for FIT app beta testers. Share feedback, report bugs, and be part of building something great.',
        category: 'Wellness',
        emoji: '🚀',
        is_online: true,
        tags: ['#BetaTesting', '#FITapp', '#Community'],
        member_count: 1,
        created_by: creatorId,
        slug,
      }).select().single();

      if (gErr || !group) return NextResponse.json({ error: gErr?.message }, { status: 500 });

      const gid = group.id;

      // Add creator as owner
      await admin.from('group_members').insert({ group_id: gid, user_id: creatorId, role: 'owner' });

      // Add additional members
      if (memberIds && memberIds.length > 0) {
        await admin.from('group_members').insert(
          memberIds.map((uid: string) => ({ group_id: gid, user_id: uid, role: 'member' }))
        );
        await admin.from('groups').update({ member_count: 1 + memberIds.length }).eq('id', gid);
      }

      // Add challenge
      const { data: challenge } = await admin.from('challenges').insert({
        group_id: gid,
        creator_id: creatorId,
        name: '30 Day Workout Streak',
        description: 'Work out every day for 30 days. Log each session to track your progress on the leaderboard.',
        emoji: '🔥',
        metric_label: 'Workouts Completed',
        metric_unit: 'sessions',
        difficulty: 'Hard',
        deadline: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        is_active: true,
        participant_count: 1,
      }).select().single();

      if (challenge) {
        // Add creator as participant
        await admin.from('challenge_participants').insert({
          challenge_id: challenge.id,
          user_id: creatorId,
          score: 0,
          log_entries: [],
        });

        // Add leaderboard entry
        await admin.from('leaderboard_entries').insert({
          group_id: gid,
          user_id: creatorId,
          challenge_id: challenge.id,
          score: 0,
          metric_label: 'Workouts Completed',
        });
      }

      // Add event
      await admin.from('group_events').insert({
        group_id: gid,
        creator_id: creatorId,
        name: 'First Beta Testing Session',
        description: 'Our first official beta testing session! We\'ll go through the app together, test all features, and collect feedback.',
        event_date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        location: 'Online via Discord',
        price: 'Free',
        emoji: '🚀',
      });

      return NextResponse.json({ ok: true, groupId: gid });
    }

    // ── Delete group ───────────────────────────────────────────────────────
    if (action === 'delete_group') {
      const { userId, groupId } = payload;
      if (!userId || !groupId) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      const { data: grp } = await admin.from('groups').select('created_by, creator_id').eq('id', groupId).single();
      if (!grp || (grp.created_by !== userId && grp.creator_id !== userId)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
      }
      await admin.from('groups').delete().eq('id', groupId);
      return NextResponse.json({ success: true });
    }

    // ── Add event comment ──────────────────────────────────────────────────
    if (action === 'add_event_comment') {
      const { eventId, userId, text } = payload;
      if (!eventId || !text) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      const { data: user } = await admin.from('users').select('full_name, username').eq('id', userId).single();
      const userName = user?.full_name || user?.username || 'You';
      const { error } = await admin.from('group_event_comments').insert({
        event_id: eventId,
        user_id: userId || null,
        content: text,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true, comment: { user: userName, text, time: 'Just now' } });
    }

    // ── Edit group details (owner / moderator only) ────────────────────────
    // Verifies the caller from their access token, not from the payload.
    if (action === 'update_group') {
      const { groupId, fields } = payload || {};
      if (!groupId || !fields) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
      const { data: g } = await admin.from('groups').select('id, created_by, creator_id').eq('id', groupId).maybeSingle();
      if (!g) return NextResponse.json({ error: 'Group not found' }, { status: 404 });
      let allowed = g.created_by === cid || g.creator_id === cid;
      if (!allowed) {
        const { data: m } = await admin.from('group_members').select('role').eq('group_id', groupId).eq('user_id', cid).maybeSingle();
        allowed = ['owner', 'admin', 'moderator'].includes(String(m?.role || ''));
      }
      if (!allowed) return NextResponse.json({ error: 'Only the group owner or a moderator can edit this group.' }, { status: 403 });

      const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
      const upd: Record<string, any> = {};
      if (fields.name !== undefined) {
        const name = str(fields.name, 60);
        if (!name) return NextResponse.json({ error: 'Group name can’t be empty.' }, { status: 400 });
        upd.name = name;
      }
      if (fields.description !== undefined) upd.description = str(fields.description, 1000) ?? '';
      if (fields.category !== undefined) upd.category = str(fields.category, 30) || 'General';
      if (fields.emoji !== undefined) upd.emoji = str(fields.emoji, 8) || '💪';
      if (fields.location !== undefined) upd.location = str(fields.location, 120) ?? '';
      if (fields.meet_frequency !== undefined) upd.meet_frequency = str(fields.meet_frequency, 80) ?? '';
      if (fields.is_online !== undefined) upd.is_online = !!fields.is_online;
      if (fields.is_private !== undefined) upd.is_private = !!fields.is_private;
      if (Array.isArray(fields.tags)) {
        upd.tags = fields.tags.map((t: any) => String(t || '').trim().replace(/^#*/, '#').slice(0, 30))
          .filter((t: string) => t.length > 1).slice(0, 10);
      }
      const { data: updated, error } = await admin.from('groups').update(upd).eq('id', groupId).select('*').single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ group: updated });
    }

    // ── Update group banner ────────────────────────────────────────────────
    if (action === 'update_group_banner') {
      const { groupId, bannerUrl, userId } = payload;
      if (!groupId || !bannerUrl) return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      await admin.from('groups').update({ banner_url: bannerUrl }).eq('id', groupId);
      return NextResponse.json({ success: true });
    }

    // ── Delete group challenge (bypasses RLS as service role) ────────────
    if (action === 'delete_group_challenge') {
      const { challengeId } = payload;
      if (!challengeId) return NextResponse.json({ error: 'Missing challengeId' }, { status: 400 });

      // Try group_challenges table first (wars + group goals)
      const { data: gcRow } = await admin.from('group_challenges').select('id').eq('id', challengeId).single();
      if (gcRow) {
        // Delete members (ignore errors if table doesn't exist)
        try { await admin.from('group_challenge_members').delete().eq('challenge_id', challengeId); } catch(e) {}
        // Delete media (ignore errors if table doesn't exist)
        try { await admin.from('group_challenge_media').delete().eq('challenge_id', challengeId); } catch(e) {}
        // Delete the challenge itself
        const { error: delErr } = await admin.from('group_challenges').delete().eq('id', challengeId);
        if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
        return NextResponse.json({ success: true });
      }

      // Try challenges table (member challenges)
      const { data: cRow } = await admin.from('challenges').select('id').eq('id', challengeId).single();
      if (cRow) {
        await admin.from('challenge_participants').delete().eq('challenge_id', challengeId);
        const { error } = await admin.from('challenges').delete().eq('id', challengeId);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ success: true });
      }

      return NextResponse.json({ error: 'Challenge not found' }, { status: 404 });
    }

    // ── MODERATION: Report content or user ─────────────────────────────────
    // Creates a row in the reports table. Duplicate reports (same reporter →
    // same target) are treated as success (idempotent) so clicking report
    // twice doesn't error. The actual content stays visible until a human
    // reviews — reports just flag for moderation queue.
    // ── Couples challenge: couple_challenges / couple_challenge_photos ──
    // Invite a partner → they accept → starts 12 AM next day. Every day:
    // 1 cardio + 1 lifting + 1 wellness task (lib/coupleChallenges planDays),
    // checked off from both partners' activity_logs.
    if (typeof action === 'string' && action.startsWith('cc_')) {
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
      const p = payload || {};
      const tzIn = Number.isFinite(Number(p.tz)) ? Math.max(-840, Math.min(840, Number(p.tz))) : 0;
      const userCols = 'id, username, full_name, avatar_url';
      const phaseOf = (c: any) => {
        if (c.status !== 'active' || !c.start_date) return c.status;
        const today = GCH.todayStr(c.tz || 0);
        if (today < c.start_date) return 'upcoming';
        return today > CC.ccEndDate(c) ? 'ended' : 'live';
      };
      const notify = async (to: string, body: string, push: string, refId: string) => {
        try {
          await admin.from('notifications').insert({ user_id: to, from_user_id: cid, type: 'couple_challenge', reference_id: refId, body, read: false });
          pushFrom(cid, to, { title: 'Couples challenge', body: push, url: '/rivals?tab=couples', tag: `cc:${refId}` });
        } catch { /* non-fatal */ }
      };
      const nameOf = async (id: string) => {
        const { data } = await admin.from('users').select('full_name, username').eq('id', id).maybeSingle();
        return (data as any)?.full_name || (data as any)?.username || 'Someone';
      };

      if (action === 'cc_following') {
        const { data: f } = await admin.from('follows').select('following_id').eq('follower_id', cid).limit(1000);
        const ids = (f || []).map((x: any) => x.following_id).filter((x: string) => x && x !== cid);
        if (!ids.length) return NextResponse.json({ users: [] });
        const { data: us } = await admin.from('users').select(userCols).in('id', ids);
        return NextResponse.json({ users: (us || []).sort((a: any, b: any) => String(a.full_name || a.username).localeCompare(String(b.full_name || b.username))) });
      }

      if (action === 'cc_get') {
        const { data: rows, error } = await admin.from('couple_challenges').select('*')
          .or(`inviter_id.eq.${cid},partner_id.eq.${cid}`).in('status', ['invited', 'active'])
          .order('created_at', { ascending: false }).limit(10);
        if (error) return NextResponse.json({ error: error.message, setup_needed: true }, { status: 500 });
        const list = (rows || []) as any[];
        const incoming = list.filter(c => c.status === 'invited' && c.partner_id === cid);
        const current =
          list.find(c => c.status === 'active' && ['live', 'upcoming'].includes(phaseOf(c))) ||
          list.find(c => c.status === 'invited' && c.inviter_id === cid) ||
          list.find(c => c.status === 'active' && phaseOf(c) === 'ended') || null;
        const uids = Array.from(new Set([...incoming, ...(current ? [current] : [])].flatMap(c => [c.inviter_id, c.partner_id])));
        const { data: us } = uids.length ? await admin.from('users').select(userCols).in('id', uids) : { data: [] as any[] };
        const users: Record<string, any> = Object.fromEntries((us || []).map((u: any) => [u.id, u]));
        let cur: any = null;
        if (current) {
          const phase = phaseOf(current);
          cur = { ...current, phase, endDate: current.start_date ? CC.ccEndDate(current) : null };
          if (phase === 'live' || phase === 'ended') {
            const tz = current.tz || 0;
            const today = GCH.todayStr(tz);
            const upTo = Math.max(0, Math.min(current.days, CC.ccDayNum(current, today)));
            const plan = CC.planDays(current, upTo);
            const ids: [string, string] = [current.inviter_id, current.partner_id];
            const fromIso = new Date(GCH.addDays(current.start_date, -1) + 'T00:00:00Z').toISOString();
            const toIso = new Date(GCH.addDays(phase === 'ended' ? cur.endDate : today, 2) + 'T00:00:00Z').toISOString();
            const logs: any[] = [];
            for (let off = 0; off < 10000; off += 1000) {
              const { data: page } = await admin.from('activity_logs').select(CC.CC_LOG_COLUMNS)
                .in('user_id', ids).gte('logged_at', fromIso).lt('logged_at', toIso)
                .order('logged_at', { ascending: true }).range(off, off + 999);
              if (!page?.length) break;
              logs.push(...page);
              if (page.length < 1000) break;
            }
            const met = CC.ccMetrics(logs, tz);
            cur.today = phase === 'live' ? upTo : null;
            cur.days_list = plan.map((tasks, i) => {
              const date = GCH.addDays(current.start_date, i);
              const results = CC.scoreDay(tasks, ids, met[ids[0]]?.[date] || {}, met[ids[1]]?.[date] || {}, i + 1, current.checkins || {});
              return { n: i + 1, date, tasks: results, done: results.filter(r => r.done).length };
            });
          }
          const { data: ph } = await admin.from('couple_challenge_photos').select('id, user_id, day_num, url, caption, created_at')
            .eq('challenge_id', current.id).order('created_at', { ascending: true });
          cur.photos = ph || [];
        }
        return NextResponse.json({ me: cid, users, incoming, current: cur });
      }

      if (action === 'cc_invite') {
        const partnerId = String(p.partnerId || '');
        const intensity = ['chill', 'moderate', 'intense'].includes(p.intensity) ? p.intensity : 'moderate';
        const days = CC.CC_LENGTHS.includes(Number(p.days)) ? Number(p.days) : 14;
        const valid = new Set(CC.CC_ACCESS.map(a => a.id));
        const access = Array.isArray(p.access) ? p.access.filter((a: string) => valid.has(a as any)) : [];
        if (!partnerId || partnerId === cid) return NextResponse.json({ error: 'Pick who to invite.' }, { status: 400 });
        const { data: mine } = await admin.from('couple_challenges').select('*')
          .or(`inviter_id.eq.${cid},partner_id.eq.${cid}`).in('status', ['invited', 'active']);
        if ((mine || []).some((c: any) => (c.status === 'invited' && c.inviter_id === cid) || (c.status === 'active' && phaseOf(c) !== 'ended')))
          return NextResponse.json({ error: "You're already in a couples challenge." }, { status: 400 });
        const { data, error } = await admin.from('couple_challenges').insert({
          inviter_id: cid, partner_id: partnerId, status: 'invited', access, intensity, days, tz: tzIn,
        }).select().single();
        if (error) return NextResponse.json({ error: error.message, setup_needed: true }, { status: 500 });
        const nm = await nameOf(cid);
        await notify(partnerId, `${nm} invited you to a ${days}-day couples challenge`, `${nm} invited you to a ${days}-day couples challenge`, data.id);
        return NextResponse.json({ challenge: data });
      }

      const { data: c } = p.id ? await admin.from('couple_challenges').select('*').eq('id', p.id).maybeSingle() : { data: null } as any;
      if (!c || (c.inviter_id !== cid && c.partner_id !== cid)) return NextResponse.json({ error: 'Challenge not found' }, { status: 404 });
      const other = c.inviter_id === cid ? c.partner_id : c.inviter_id;

      if (action === 'cc_respond') {
        if (c.partner_id !== cid || c.status !== 'invited') return NextResponse.json({ error: 'This invite is no longer open.' }, { status: 400 });
        const nm = await nameOf(cid);
        if (!p.accept) {
          await admin.from('couple_challenges').update({ status: 'declined' }).eq('id', c.id);
          await notify(other, `${nm} declined your couples challenge invite`, `${nm} declined your invite`, c.id);
          return NextResponse.json({ ok: true });
        }
        const { data: busy } = await admin.from('couple_challenges').select('*')
          .or(`inviter_id.eq.${cid},partner_id.eq.${cid}`).eq('status', 'active');
        if ((busy || []).some((x: any) => phaseOf(x) !== 'ended')) return NextResponse.json({ error: "You're already in a couples challenge." }, { status: 400 });
        const start = GCH.addDays(GCH.todayStr(tzIn), 1);
        const { error } = await admin.from('couple_challenges').update({ status: 'active', start_date: start, tz: tzIn, accepted_at: new Date().toISOString() }).eq('id', c.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        await notify(other, `${nm} accepted your couples challenge. It starts at midnight.`, `${nm} accepted! Your challenge starts at midnight.`, c.id);
        try {
          const otherNm = await nameOf(other);
          await admin.from('feed_events').insert([
            { user_id: c.inviter_id, kind: 'challenge', ref_id: c.id, title: `Couples challenge with ${c.inviter_id === cid ? otherNm : nm}`, emoji: '💞', detail: `${c.days}-day couples challenge · starts tomorrow` },
            { user_id: c.partner_id, kind: 'challenge', ref_id: c.id, title: `Couples challenge with ${c.partner_id === cid ? otherNm : nm}`, emoji: '💞', detail: `${c.days}-day couples challenge · starts tomorrow` },
          ]);
        } catch {}
        return NextResponse.json({ ok: true, start_date: start });
      }

      if (action === 'cc_cancel') {
        if (c.status === 'invited' && c.inviter_id !== cid) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
        await admin.from('couple_challenges').update({ status: c.status === 'invited' ? 'cancelled' : (phaseOf(c) === 'ended' ? 'done' : 'quit') }).eq('id', c.id);
        if (c.status === 'active' && phaseOf(c) !== 'ended') {
          const nm = await nameOf(cid);
          await notify(other, `${nm} ended your couples challenge`, `${nm} ended your couples challenge`, c.id);
        }
        return NextResponse.json({ ok: true });
      }

      if (action === 'cc_check') {
        // Tap-to-check tasks (e.g. reading) — today only, your own part.
        if (c.status !== 'active' || phaseOf(c) !== 'live') return NextResponse.json({ error: 'The challenge isn\'t running.' }, { status: 400 });
        const dayNum = CC.ccDayNum(c, GCH.todayStr(c.tz || 0));
        const task = CC.planDays(c, dayNum)[dayNum - 1]?.find(t => t.id === p.task);
        if (!task?.manual) return NextResponse.json({ error: 'That one checks itself off when you log it.' }, { status: 400 });
        const checks = { ...(c.checkins || {}) };
        const k = CC.checkKey(dayNum, task.id, cid);
        if (checks[k]) delete checks[k]; else checks[k] = true;
        const { error } = await admin.from('couple_challenges').update({ checkins: checks }).eq('id', c.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true, checked: !!checks[k] });
      }

      if (action === 'cc_photo_add') {
        if (c.status !== 'active' || phaseOf(c) !== 'live') return NextResponse.json({ error: 'Photos can be added while the challenge is running.' }, { status: 400 });
        const url = String(p.url || '');
        if (!/^https:\/\//.test(url)) return NextResponse.json({ error: 'Bad photo' }, { status: 400 });
        const dayNum = CC.ccDayNum(c, GCH.todayStr(c.tz || 0));
        const { data, error } = await admin.from('couple_challenge_photos').insert({
          challenge_id: c.id, user_id: cid, day_num: dayNum, url, caption: p.caption ? String(p.caption).slice(0, 200) : null,
        }).select().single();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ photo: data });
      }

      if (action === 'cc_photo_delete') {
        await admin.from('couple_challenge_photos').delete().eq('id', p.photoId).eq('challenge_id', c.id).eq('user_id', cid);
        return NextResponse.json({ ok: true });
      }

      if (action === 'cc_collage') {
        const idsIn = Array.isArray(p.photoIds) ? p.photoIds.map(String).slice(0, 16) : [];
        await admin.from('couple_challenges').update({ collage_photo_ids: idsIn }).eq('id', c.id);
        return NextResponse.json({ ok: true });
      }

      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }

    // ── Feed events: "X started a challenge / set a goal" ──
    // Shown on the For You + Following timelines, only to people who follow
    // the user (plus the user themselves).
    if (action === 'get_feed_events') {
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ events: [] });
      const { data: fl } = await admin.from('follows').select('following_id').eq('follower_id', cid);
      const ids = Array.from(new Set([cid, ...((fl || []).map((f: any) => f.following_id))]));
      const since = new Date(Date.now() - 14 * 86400000).toISOString();
      const { data, error } = await admin.from('feed_events')
        .select('id, user_id, kind, title, emoji, detail, photo, created_at, users:user_id(id, username, full_name, avatar_url)')
        .in('user_id', ids.slice(0, 1000)).gte('created_at', since)
        .order('created_at', { ascending: false }).limit(30);
      if (error) return NextResponse.json({ events: [] });
      return NextResponse.json({ events: data || [] });
    }
    if (action === 'feed_event_goal') {
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
      const { data: g } = await admin.from('goals').select('id, user_id, title, emoji, target, unit, window_end, is_public')
        .eq('id', payload?.goalId).eq('user_id', cid).maybeSingle();
      if (!g || g.is_public === false) return NextResponse.json({ ok: false });
      const unit = g.unit === 'miles' ? 'mi' : (g.unit || '');
      const by = g.window_end ? ` by ${new Date(g.window_end).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : '';
      const detail = g.target ? `Goal: ${Number(g.target).toLocaleString()}${unit ? ' ' + unit : ''}${by}` : null;
      await admin.from('feed_events').insert({ user_id: cid, kind: 'goal', ref_id: g.id, title: g.title, emoji: g.emoji || '🎯', detail });
      return NextResponse.json({ ok: true });
    }

    // ── Group posts (polls, questions, recipes, check-ins) — lib/groupPostsServer.ts
    if (typeof action === 'string' && GP_ACTIONS.has(action)) {
      const cid = await callerId(req);
      const out: any = await gpAction(action, payload, cid, admin, sendPushToUser);
      const status = out?.status && out?.error ? out.status : 200;
      if (out && 'status' in out) delete out.status;
      return NextResponse.json(out, { status });
    }

    // ── Accountability groups ("crews") — see lib/crewServer.ts ────────────
    if (typeof action === 'string' && CREW_ACTIONS.has(action)) {
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
      const out: any = await crewAction(action, payload, cid, admin, sendPushToUser);
      const status = out?.status && out?.error ? out.status : 200;
      if (out && 'status' in out) delete out.status;
      return NextResponse.json(out, { status });
    }

    // Share an earned badge with followers (FIT-86). Only your own, earned badge.
    if (action === 'feed_event_badge') {
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
      const rowId = String(payload?.badgeRowId || '');
      const { data: row } = await admin.from('badges').select('id, badge_id').eq('id', rowId).eq('user_id', cid).maybeSingle();
      if (!row) return NextResponse.json({ error: "You haven't earned this badge yet." }, { status: 400 });
      const { data: dup } = await admin.from('feed_events').select('id').eq('user_id', cid).eq('kind', 'badge').eq('ref_id', row.id).limit(1).maybeSingle();
      if (dup) return NextResponse.json({ ok: true, already: true });
      const clip = (v: any, n: number) => (typeof v === 'string' ? v.slice(0, n) : null);
      const img = typeof payload?.image === 'string' && payload.image.startsWith('/badges/') ? payload.image : null;
      const { error } = await admin.from('feed_events').insert({
        user_id: cid, kind: 'badge', ref_id: row.id,
        title: clip(payload?.title, 80) || 'New badge', emoji: clip(payload?.emoji, 8) || '🏅',
        detail: clip(payload?.detail, 140), photo: img,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    // ── Solo challenges (Goals tab): solo_challenges / solo_challenge_checkins ──
    // 75 Hard & friends, done on your own. Same daily-checklist engine as group
    // challenges: tasks tick themselves from activity_logs; manual ones by tap.
    // Strict challenges (75 Hard…) restart at day 1 after a missed day.
    if (typeof action === 'string' && action.startsWith('solo_')) {
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
      const p = payload || {};
      const tz = Number.isFinite(Number(p.tz)) ? Math.max(-840, Math.min(840, Number(p.tz))) : 0;
      const today = GCH.todayStr(tz);
      const asRow = (c: any): GCH.ChallengeRow => ({ ...c, group_id: '', kind: 'daily', target: null, description: null, created_by: c.user_id });

      if (action === 'solo_list') {
        const { data: rows, error } = await admin.from('solo_challenges').select('*').eq('user_id', cid)
          .order('created_at', { ascending: false }).limit(30);
        if (error) return NextResponse.json({ error: error.message, setup_needed: true }, { status: 500 });
        const list = (rows || []) as any[];
        if (!list.length) return NextResponse.json({ challenges: [], today });
        const ids = list.map(c => c.id);
        const { data: chk } = await admin.from('solo_challenge_checkins').select('challenge_id, day, task').in('challenge_id', ids);
        const started = list.filter(c => c.start_date <= today);
        let days: Record<string, GCH.DayMetrics> = {};
        if (started.length) {
          const from = started.reduce((a, c) => (c.start_date < a ? c.start_date : a), started[0].start_date);
          const fromIso = new Date(GCH.addDays(from, -1) + 'T00:00:00Z').toISOString();
          const toIso = new Date(GCH.addDays(today, 2) + 'T00:00:00Z').toISOString();
          const fetchLogs = async (cols: string) => {
            const logs: any[] = [];
            for (let off = 0; off < 10000; off += 1000) {
              const { data: page, error: e } = await admin.from('activity_logs').select(cols)
                .eq('user_id', cid).gte('logged_at', fromIso).lt('logged_at', toIso)
                .order('logged_at', { ascending: true }).range(off, off + 999);
              if (e) return { logs, error: e };
              if (!page?.length) break;
              logs.push(...page);
              if (page.length < 1000) break;
            }
            return { logs, error: null as any };
          };
          let r = await fetchLogs(GCH.SOLO_LOG_COLUMNS);
          // is_outdoor column not added yet → read without it
          if (r.error) r = await fetchLogs(GCH.LOG_COLUMNS + ', photo_url');
          if (r.error) r = await fetchLogs(GCH.LOG_COLUMNS);
          days = GCH.metricsByUserDay(r.logs, tz)[cid] || {};
        }
        const out: any[] = [];
        for (const c0 of list) {
          let c = c0;
          const checks = new Set<string>((chk || []).filter((k: any) => k.challenge_id === c.id).map((k: any) => `${k.day}|${k.task}`));
          let status = GCH.statusOf(c, today);
          let r = status === 'upcoming' ? null : GCH.scoreDaily(asRow(c), days, checks, today);
          let restarted = false;
          // Strict + missed a day → start over the day after the miss.
          if (c.strict && r?.lastBreak && status === 'live') {
            const newStart = GCH.addDays(r.lastBreak, 1);
            const restarts = (Number(c.restarts) || 0) + 1;
            await admin.from('solo_challenges').update({ start_date: newStart, restarts }).eq('id', c.id);
            c = { ...c, start_date: newStart, restarts };
            restarted = true;
            status = GCH.statusOf(c, today);
            r = GCH.scoreDaily(asRow(c), days, checks, today);
          }
          const dayNum = Math.min(c.days, GCH.daysBetween(c.start_date, today) + 1);
          const tasks = (c.tasks || []).map((t: any) => {
            const st = r?.today.find(x => x.id === t.id);
            return { ...t, done: !!st?.done, auto: !!st?.auto, value: st?.value ?? 0, target: st?.target ?? GCH.taskMin(t, c.start_date, today) };
          });
          out.push({
            id: c.id, preset: c.preset, name: c.name, emoji: c.emoji, days: c.days, strict: c.strict,
            start_date: c.start_date, endDate: GCH.endDate(c), status, dayNum,
            completedDays: r?.completedDays || 0, streak: r?.streak || 0, restarts: Number(c.restarts) || 0,
            restarted, tasks, finished: status === 'ended' && (r?.completedDays || 0) >= c.days,
          });
        }
        return NextResponse.json({ challenges: out, today });
      }

      if (action === 'solo_start') {
        const pre = GCH.SOLO_PRESET_BY_ID[p.preset];
        if (!pre) return NextResponse.json({ error: 'Unknown challenge' }, { status: 400 });
        const start = p.startDate === 'tomorrow' ? GCH.addDays(today, 1) : today;
        const { data: mine } = await admin.from('solo_challenges').select('id, start_date, days').eq('user_id', cid).eq('preset', pre.id);
        if ((mine || []).some((c: any) => GCH.endDate(c) >= today)) return NextResponse.json({ error: `You're already doing ${pre.name}.` }, { status: 400 });
        const { data, error } = await admin.from('solo_challenges').insert({
          user_id: cid, preset: pre.id, name: pre.name, emoji: pre.emoji, tasks: pre.tasks,
          start_date: start, days: pre.days, strict: pre.strict, restarts: 0,
        }).select().single();
        if (error) return NextResponse.json({ error: error.message, setup_needed: true }, { status: 500 });
        // Let followers know (timeline card). Ignore errors if the table is missing.
        try {
          await admin.from('feed_events').insert({
            user_id: cid, kind: 'challenge', ref_id: data.id, title: pre.name, emoji: pre.emoji,
            detail: start === today ? `${pre.days}-day challenge · Day 1 today` : `${pre.days}-day challenge · starts tomorrow`,
            photo: pre.photo || null,
          });
        } catch {}
        return NextResponse.json({ challenge: data });
      }

      const { data: c } = p.challengeId
        ? await admin.from('solo_challenges').select('*').eq('id', p.challengeId).eq('user_id', cid).maybeSingle()
        : { data: null } as any;
      if (!c) return NextResponse.json({ error: 'Challenge not found' }, { status: 404 });

      if (action === 'solo_checkin') {
        const { task } = p;
        const t = (c.tasks || []).find((x: any) => x.id === task);
        if (!t?.manual) return NextResponse.json({ error: 'That one checks itself off when you log it.' }, { status: 400 });
        const d = p.day && /^\d{4}-\d{2}-\d{2}$/.test(p.day) ? p.day : today;
        if (d > today || d < GCH.addDays(today, -1) || d < c.start_date || d > GCH.endDate(c)) return NextResponse.json({ error: 'You can only check off today.' }, { status: 400 });
        const { data: existing } = await admin.from('solo_challenge_checkins').select('task').eq('challenge_id', c.id).eq('day', d).eq('task', task).maybeSingle();
        if (existing) {
          await admin.from('solo_challenge_checkins').delete().eq('challenge_id', c.id).eq('day', d).eq('task', task);
          return NextResponse.json({ ok: true, checked: false });
        }
        const { error } = await admin.from('solo_challenge_checkins').insert({ challenge_id: c.id, day: d, task });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true, checked: true });
      }

      if (action === 'solo_quit') {
        const { error } = await admin.from('solo_challenges').delete().eq('id', c.id).eq('user_id', cid);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true });
      }

      return NextResponse.json({ error: 'Unknown challenge action' }, { status: 400 });
    }

    // ── Group challenges (v2): gchallenges / gchallenge_members / gchallenge_checkins ──
    // Owner + moderators create; anyone in the group joins before it starts;
    // staff can add people any time. Scores are computed here from activity_logs.
    if (typeof action === 'string' && action.startsWith('gch_')) {
      const cid = await callerId(req);
      const p = payload || {};
      const tz = Number.isFinite(Number(p.tz)) ? Math.max(-840, Math.min(840, Number(p.tz))) : 0;
      const today = GCH.todayStr(tz);
      const loadChallenge = async (id: string) => {
        const { data } = await admin.from('gchallenges').select('*').eq('id', id).maybeSingle();
        return data as GCH.ChallengeRow | null;
      };

      // Photos/videos for a past goal or challenge (FIT-79): what members
      // posted or logged with a photo during its dates, plus anything
      // uploaded to the challenge itself.
      if (action === 'gch_media') {
        const { groupId, challengeId, start, end } = p;
        if (!groupId || !start || !end) return NextResponse.json({ items: [] });
        const role = await groupRoleOf(groupId, cid);
        if (!role) {
          const { data: g } = await admin.from('groups').select('is_private').eq('id', groupId).maybeSingle();
          if (g?.is_private) return NextResponse.json({ items: [] });
        }
        const ids = (Array.isArray(p.userIds) ? p.userIds : []).map(String).slice(0, 200);
        const fromIso = new Date(start).toISOString();
        const toIso = new Date(new Date(end).getTime() + 86400000).toISOString();
        const userCols = 'id, username, full_name, avatar_url';
        const isVid = (u: string) => /\.(mp4|mov|webm|m4v)(\?|$)/i.test(u);
        const items: any[] = [];
        if (challengeId) {
          const { data: cm } = await admin.from('group_challenge_media').select('media_url, media_type, caption, created_at, user_id').eq('challenge_id', challengeId);
          for (const m of cm || []) if (m.media_url) items.push({ url: m.media_url, type: m.media_type === 'video' || isVid(m.media_url) ? 'video' : 'photo', userId: m.user_id, at: m.created_at, caption: m.caption || null });
        }
        if (ids.length) {
          const [{ data: posts }, { data: logs }] = await Promise.all([
            admin.from('posts').select('user_id, caption, media_url, media_urls, media_types, created_at').in('user_id', ids)
              .gte('created_at', fromIso).lt('created_at', toIso).eq('is_public', true).order('created_at', { ascending: true }).limit(200),
            admin.from('activity_logs').select('user_id, photo_url, notes, logged_at').in('user_id', ids).not('photo_url', 'is', null)
              .gte('logged_at', fromIso).lt('logged_at', toIso).order('logged_at', { ascending: true }).limit(200),
          ]);
          for (const po of posts || []) {
            const urls: string[] = Array.isArray(po.media_urls) && po.media_urls.length ? po.media_urls : po.media_url ? [po.media_url] : [];
            urls.forEach((u, i) => items.push({ url: u, type: (Array.isArray(po.media_types) && po.media_types[i] === 'video') || isVid(u) ? 'video' : 'photo', userId: po.user_id, at: po.created_at, caption: po.caption || null }));
          }
          for (const l of logs || []) items.push({ url: l.photo_url, type: isVid(l.photo_url) ? 'video' : 'photo', userId: l.user_id, at: l.logged_at, caption: null });
        }
        const seen = new Set<string>();
        const out = items.filter(i => i.url && !seen.has(i.url) && seen.add(i.url)).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(0, 120);
        const uids = Array.from(new Set(out.map(i => i.userId).filter(Boolean)));
        const { data: us } = uids.length ? await admin.from('users').select(userCols).in('id', uids) : { data: [] as any[] };
        const users = Object.fromEntries((us || []).map((u: any) => [u.id, u]));
        return NextResponse.json({ items: out.map(i => ({ ...i, user: users[i.userId] || null })) });
      }

      // Group badges, in detail (FIT-80): totals, every tier with the date it
      // was earned and who pushed it over, and contributors most → least.
      // Rebuilt from members' cardio logs since each one joined the group.
      if (action === 'gch_badges') {
        const { groupId } = p;
        if (!groupId) return NextResponse.json({ badges: [] });
        const role = await groupRoleOf(groupId, cid);
        if (!role) {
          const { data: g } = await admin.from('groups').select('is_private').eq('id', groupId).maybeSingle();
          if (g?.is_private) return NextResponse.json({ badges: [] });
        }
        const { data: mem } = await admin.from('group_members').select('user_id, joined_at').eq('group_id', groupId);
        const joined: Record<string, string> = {};
        for (const m of mem || []) joined[m.user_id] = m.joined_at || '1970-01-01T00:00:00Z';
        const ids = Object.keys(joined);
        const cats = Array.from(new Set(GBD.GROUP_BADGES.map(d => d.category)));
        const logs: any[] = [];
        if (ids.length) {
          const minJoin = Object.values(joined).sort()[0];
          for (let off = 0; off < 50000; off += 1000) {
            const { data: page } = await admin.from('activity_logs').select('user_id, logged_at, workout_category, cardio')
              .in('user_id', ids.slice(0, 500)).eq('log_type', 'workout').in('workout_category', cats)
              .gte('logged_at', minJoin).order('logged_at', { ascending: true }).range(off, off + 999);
            if (!page?.length) break;
            logs.push(...page);
            if (page.length < 1000) break;
          }
        }
        const badges = GBD.GROUP_BADGES.map(def => {
          const per: Record<string, number> = {};
          const history: { tier: number; at: string; userId: string }[] = [];
          let total = 0, tier = 0;
          for (const l of logs) {
            if (l.workout_category !== def.category || !joined[l.user_id] || l.logged_at < joined[l.user_id]) continue;
            const v = (Array.isArray(l.cardio) ? l.cardio : []).reduce((a: number, c: any) => a + GBD.cardioValue(def, c), 0);
            if (!v) continue;
            per[l.user_id] = (per[l.user_id] || 0) + v;
            total += v;
            const t = GBD.tierForTotal(def, total);
            while (tier < t) { tier++; history.push({ tier, at: l.logged_at, userId: l.user_id }); }
          }
          const contributors = Object.entries(per).map(([userId, value]) => ({ userId, value })).sort((a, b) => b.value - a.value);
          return { metric: def.metric, total, tier, history, contributors };
        });
        const uids = Array.from(new Set(badges.flatMap(b => [...b.contributors.map(c => c.userId), ...b.history.map(h => h.userId)])));
        const { data: us } = uids.length ? await admin.from('users').select('id, username, full_name, avatar_url').in('id', uids) : { data: [] as any[] };
        return NextResponse.json({ badges, users: Object.fromEntries((us || []).map((u: any) => [u.id, u])) });
      }

      if (action === 'gch_list') {
        const { groupId } = p;
        if (!groupId) return NextResponse.json({ error: 'Missing groupId' }, { status: 400 });
        const role = await groupRoleOf(groupId, cid);
        if (!role) {
          const { data: g } = await admin.from('groups').select('is_private').eq('id', groupId).maybeSingle();
          if (g?.is_private) return NextResponse.json({ challenges: [], role: null, today });
        }
        const { data: rows, error } = await admin.from('gchallenges').select('*').eq('group_id', groupId)
          .order('start_date', { ascending: false }).limit(30);
        if (error) return NextResponse.json({ error: error.message, setup_needed: true }, { status: 500 });
        const list = (rows || []) as GCH.ChallengeRow[];
        if (!list.length) return NextResponse.json({ challenges: [], role, today });
        const ids = list.map(c => c.id);
        const [{ data: mem }, { data: chk }] = await Promise.all([
          admin.from('gchallenge_members').select('challenge_id, user_id, joined_at, user:users!gchallenge_members_user_id_fkey(id, username, full_name, avatar_url)').in('challenge_id', ids),
          admin.from('gchallenge_checkins').select('challenge_id, user_id, day, task').in('challenge_id', ids),
        ]);
        const memberIds = Array.from(new Set((mem || []).map((m: any) => m.user_id)));
        // Logs only for challenges that have started.
        const started = list.filter(c => c.start_date <= today);
        let metrics: Record<string, Record<string, GCH.DayMetrics>> = {};
        if (started.length && memberIds.length) {
          const from = started.reduce((a, c) => (c.start_date < a ? c.start_date : a), started[0].start_date);
          const to = started.reduce((a, c) => { const e = GCH.endDate(c); return e > a ? e : a; }, from);
          const fromIso = new Date(new Date(GCH.addDays(from, -1) + 'T00:00:00Z').getTime()).toISOString();
          const toIso = new Date(new Date(GCH.addDays(to, 2) + 'T00:00:00Z').getTime()).toISOString();
          // Page through (Supabase caps a single response at 1000 rows).
          const logs: any[] = [];
          for (let off = 0; off < 20000; off += 1000) {
            const { data: page } = await admin.from('activity_logs').select(GCH.LOG_COLUMNS)
              .in('user_id', memberIds).gte('logged_at', fromIso).lt('logged_at', toIso)
              .order('logged_at', { ascending: true }).range(off, off + 999);
            if (!page?.length) break;
            logs.push(...page);
            if (page.length < 1000) break;
          }
          metrics = GCH.metricsByUserDay(logs, tz);
        }
        const out = list.map(c => {
          const status = GCH.statusOf(c, today);
          const members = (mem || []).filter((m: any) => m.challenge_id === c.id);
          const board = members.map((m: any) => {
            const u = m.user || {};
            const base = { userId: m.user_id, name: u.full_name || u.username || 'Member', username: u.username || null, avatarUrl: u.avatar_url || null };
            if (status === 'upcoming') return { ...base, score: 0 };
            if (c.kind === 'points') {
              const r = GCH.scorePoints(c, metrics[m.user_id], today);
              return { ...base, score: r.points, breakdown: r.breakdown };
            }
            const checks = new Set<string>((chk || []).filter((k: any) => k.challenge_id === c.id && k.user_id === m.user_id).map((k: any) => `${k.day}|${k.task}`));
            const r = GCH.scoreDaily(c, metrics[m.user_id], checks, today);
            return { ...base, score: c.strict ? r.streak : r.completedDays, completedDays: r.completedDays, streak: r.streak, restarts: r.restarts, todayTasks: r.today };
          }).sort((a: any, b: any) => (b.score - a.score) || ((b.completedDays || 0) - (a.completedDays || 0)) || a.name.localeCompare(b.name));
          return { ...c, status, endDate: GCH.endDate(c), memberCount: members.length, joined: !!cid && members.some((m: any) => m.user_id === cid), board };
        });
        return NextResponse.json({ challenges: out, role, today });
      }

      if (action === 'gch_create') {
        const { groupId, name, emoji, description, kind, preset, tasks, target, startDate, days, strict } = p;
        if (!groupId || !isGroupStaff(await groupRoleOf(groupId, cid))) return NextResponse.json({ error: 'Only the owner or moderators can create challenges.' }, { status: 403 });
        const nm = String(name || '').trim().slice(0, 80);
        if (!nm) return NextResponse.json({ error: 'Give the challenge a name.' }, { status: 400 });
        if (kind !== 'points' && kind !== 'daily') return NextResponse.json({ error: 'Bad challenge kind' }, { status: 400 });
        const nDays = Math.round(Number(days));
        if (!(nDays >= 1 && nDays <= 365)) return NextResponse.json({ error: 'Length must be 1–365 days.' }, { status: 400 });
        const start = /^\d{4}-\d{2}-\d{2}$/.test(String(startDate || '')) ? String(startDate) : today;
        if (start < today) return NextResponse.json({ error: 'Start date can’t be in the past.' }, { status: 400 });
        let cleanTasks: any[] = [];
        if (kind === 'points') {
          cleanTasks = (Array.isArray(tasks) ? tasks : [])
            .filter((t: any) => t && GCH.TASK_BY_KEY[t.key])
            .map((t: any) => ({ key: t.key, points: Math.max(0, Math.min(1000, Number(t.points) || 0)) }))
            .filter((t: any, i: number, arr: any[]) => arr.findIndex(x => x.key === t.key) === i)
            .slice(0, 12);
          if (!cleanTasks.length) return NextResponse.json({ error: 'Add at least one task.' }, { status: 400 });
        } else {
          const pre = GCH.PRESET_BY_ID[preset];
          if (!pre || pre.kind !== 'daily') return NextResponse.json({ error: 'Unknown preset' }, { status: 400 });
          cleanTasks = pre.tasks;
        }
        const { data, error } = await admin.from('gchallenges').insert({
          group_id: groupId, created_by: cid, name: nm, emoji: String(emoji || '🏆').slice(0, 8),
          description: description ? String(description).slice(0, 500) : null,
          kind, preset: preset || null, tasks: cleanTasks,
          target: target != null && Number(target) > 0 ? Number(target) : null,
          start_date: start, days: nDays, strict: kind === 'daily' ? !!strict : false,
        }).select().single();
        if (error) return NextResponse.json({ error: error.message, setup_needed: true }, { status: 500 });
        // Creator is in automatically.
        await admin.from('gchallenge_members').insert({ challenge_id: data.id, user_id: cid, added_by: cid });
        await logGroupEvent(groupId, 'challenge_created', cid, null, `${await userName(cid)} started the challenge “${nm}”`);
        return NextResponse.json({ challenge: data });
      }

      const c = p.challengeId ? await loadChallenge(p.challengeId) : null;
      if (!c) return NextResponse.json({ error: 'Challenge not found' }, { status: 404 });
      const role = await groupRoleOf(c.group_id, cid);
      const status = GCH.statusOf(c, today);

      if (action === 'gch_join' || action === 'gch_leave') {
        if (!cid || !role) return NextResponse.json({ error: 'Join the group first.' }, { status: 403 });
        if (status !== 'upcoming') return NextResponse.json({ error: action === 'gch_join' ? 'This challenge already started — ask the owner or a moderator to add you.' : 'You can’t leave once it has started.' }, { status: 400 });
        if (action === 'gch_leave') {
          await admin.from('gchallenge_members').delete().eq('challenge_id', c.id).eq('user_id', cid);
          return NextResponse.json({ ok: true });
        }
        const { error } = await admin.from('gchallenge_members').upsert({ challenge_id: c.id, user_id: cid, added_by: cid }, { onConflict: 'challenge_id,user_id', ignoreDuplicates: true });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true });
      }

      if (action === 'gch_add_member') {
        const uid = p.userId;
        if (!isGroupStaff(role)) return NextResponse.json({ error: 'Only the owner or moderators can add people.' }, { status: 403 });
        if (!uid || !(await groupRoleOf(c.group_id, uid))) return NextResponse.json({ error: 'That person isn’t in this group.' }, { status: 400 });
        if (status === 'ended') return NextResponse.json({ error: 'This challenge is over.' }, { status: 400 });
        const { error } = await admin.from('gchallenge_members').upsert({ challenge_id: c.id, user_id: uid, added_by: cid }, { onConflict: 'challenge_id,user_id', ignoreDuplicates: true });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        if (uid !== cid) {
          const who = await userName(cid);
          admin.from('notifications').insert({ user_id: uid, from_user_id: cid, type: 'challenge_join', reference_id: c.id, body: `${who} added you to the challenge “${c.name}”`, read: false }).then(() => {}, () => {});
          pushFrom(cid, uid, { title: `${c.emoji} ${c.name}`, body: `${who} added you to this challenge`, url: `/groups/${c.group_id}`, tag: `gch-${c.id}` }).catch(() => {});
        }
        return NextResponse.json({ ok: true });
      }

      if (action === 'gch_checkin') {
        const { task, day } = p;
        if (!cid) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
        const { data: me } = await admin.from('gchallenge_members').select('user_id').eq('challenge_id', c.id).eq('user_id', cid).maybeSingle();
        if (!me) return NextResponse.json({ error: 'You’re not in this challenge.' }, { status: 403 });
        const t = (c.tasks || []).find((x: any) => x.id === task);
        if (c.kind !== 'daily' || !t?.manual) return NextResponse.json({ error: 'That task can’t be checked off by hand.' }, { status: 400 });
        const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today;
        // Today, or yesterday (in case you forgot before midnight).
        if (d > today || d < GCH.addDays(today, -1) || d < c.start_date || d > GCH.endDate(c)) return NextResponse.json({ error: 'You can only check off today.' }, { status: 400 });
        const { data: existing } = await admin.from('gchallenge_checkins').select('task').eq('challenge_id', c.id).eq('user_id', cid).eq('day', d).eq('task', task).maybeSingle();
        if (existing) {
          await admin.from('gchallenge_checkins').delete().eq('challenge_id', c.id).eq('user_id', cid).eq('day', d).eq('task', task);
          return NextResponse.json({ ok: true, checked: false });
        }
        const { error } = await admin.from('gchallenge_checkins').insert({ challenge_id: c.id, user_id: cid, day: d, task });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true, checked: true });
      }

      if (action === 'gch_delete') {
        if (!isGroupStaff(role)) return NextResponse.json({ error: 'Only the owner or moderators can delete challenges.' }, { status: 403 });
        const { error } = await admin.from('gchallenges').delete().eq('id', c.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ ok: true });
      }

      return NextResponse.json({ error: 'Unknown challenge action' }, { status: 400 });
    }

    if (action === 'report_content') {
      const { reporterId, targetType, targetId, reason, details } = payload;
      if (!reporterId || !targetType || !targetId || !reason) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }

      const { error } = await admin.from('reports').upsert({
        reporter_id: reporterId,
        target_type: targetType,
        target_id: targetId,
        reason,
        details: details || null,
      }, { onConflict: 'reporter_id,target_type,target_id' });

      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true });
    }

    // Ids of everyone in a block with the caller, either direction. The app
    // uses it to hide them everywhere (lib/mobileFetchShim.ts).
    if (action === 'get_block_ids') {
      const cid = await callerId(req);
      if (!cid) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 });
      return NextResponse.json({ ids: Array.from(await blockedIdsFor(cid)) });
    }

    // ── MODERATION: Block a user ─────────────────────────────────────────
    // Upserts a block row. Idempotent so blocking twice is harmless.
    // Also auto-unfollows in both directions — blocked users shouldn't
    // stay in follow relationships since they're effectively invisible.
    if (action === 'block_user') {
      const { blockerId, blockedId, reason } = payload;
      if (!blockerId || !blockedId) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      if (blockerId === blockedId) {
        return NextResponse.json({ error: 'Cannot block yourself' }, { status: 400 });
      }

      const { error } = await admin.from('user_blocks').upsert({
        blocker_id: blockerId,
        blocked_id: blockedId,
        reason: reason || null,
      }, { onConflict: 'blocker_id,blocked_id' });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Unfollow in both directions. Safe to fail — the block is what matters.
      await admin.from('follows')
        .delete()
        .or(`and(follower_id.eq.${blockerId},following_id.eq.${blockedId}),and(follower_id.eq.${blockedId},following_id.eq.${blockerId})`);

      // End anything that pairs the two of them, otherwise a hidden rivalry or
      // couple link would stop the blocker from starting a new one.
      const pair = `and(user_a_id.eq.${blockerId},user_b_id.eq.${blockedId}),and(user_a_id.eq.${blockedId},user_b_id.eq.${blockerId})`;
      const ends = await Promise.all([
        admin.from('rivalries').update({ status: 'cancelled' }).eq('status', 'active').or(pair),
        admin.from('couples').update({ status: 'ended' }).in('status', ['active', 'pending']).or(pair),
      ]);
      ends.forEach(r => { if (r.error) console.error('[block_user] ending pairing failed:', r.error.message); });

      return NextResponse.json({ success: true });
    }

    // ── MODERATION: Unblock a user ───────────────────────────────────────
    if (action === 'unblock_user') {
      const { blockerId, blockedId } = payload;
      if (!blockerId || !blockedId) {
        return NextResponse.json({ error: 'Missing fields' }, { status: 400 });
      }
      const { error } = await admin.from('user_blocks')
        .delete()
        .eq('blocker_id', blockerId)
        .eq('blocked_id', blockedId);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true });
    }

    // ── Delete account (soft delete) ──────────────────────────────────────────
    // Apple requires in-app account deletion. We anonymize PII but keep the
    // user row so foreign keys (posts, badges, messages they sent) don't
    // cascade-delete. After 30 days a scheduled purge can hard-delete if
    // desired. Username is also added to reserved_usernames so nobody can
    // re-register the handle and impersonate.
    //
    // Important: public.users.id FKs auth.users ON DELETE CASCADE. If we
    // delete the auth user here, the cascade wipes our just-anonymized row.
    // Instead we ban the auth user (sets banned_until = far future) which
    // prevents login while preserving the auth row. The frontend's signOut
    // clears the session cookie.
    if (action === 'delete_account') {
      const { userId, reason } = payload;
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });

      // 1. Grab the user's current handle so we can reserve it
      const { data: u, error: uErr } = await admin
        .from('users')
        .select('username')
        .eq('id', userId)
        .single();
      if (uErr || !u) return NextResponse.json({ error: 'User not found' }, { status: 404 });

      // 2. Erase workouts, food, wellness, body and coaching data first. If the
      //    main log can't be erased we stop here, so the person can try again
      //    instead of being told their data is gone when it isn't.
      const { error: logErr } = await admin.from('activity_logs').delete().eq('user_id', userId);
      if (logErr) {
        console.error('[delete_account] activity_logs:', logErr.message);
        return NextResponse.json({ error: "We couldn't erase your data just now. Nothing was changed. Please try again." }, { status: 500 });
      }
      await Promise.all((['garmin', 'whoop'] as const).map(p => disconnectWearable(userId, p).catch(() => {})));
      const PERSONAL_TABLES = [
        'weight_logs', 'sleep_logs', 'personal_records', 'goals',
        'ai_plans', 'ai_coach_profiles', 'ai_notes',
        'saved_foods', 'saved_supplements', 'workout_templates',
        'solo_challenge_checkins', 'solo_challenges',
        'wearable_connections', 'connected_devices',
        'push_subscriptions', 'native_push_tokens',
        'buddy_queue', 'rivalry_queue', 'crew_goals', 'crew_members', 'stories',
      ];
      const failed: string[] = [];
      for (const t of PERSONAL_TABLES) {
        const { error } = await admin.from(t).delete().eq('user_id', userId);
        // A table that was never created has nothing to erase.
        if (error && !/does not exist|could not find the table/i.test(error.message)) {
          console.error(`[delete_account] ${t}:`, error.message);
          failed.push(t);
        }
      }
      if (failed.length) {
        return NextResponse.json({ error: "Some of your data couldn't be erased yet. Please try again, or email support@liveleeapp.com." }, { status: 500 });
      }

      // 3. Reserve the username permanently so nobody can impersonate
      await admin.from('reserved_usernames').upsert({
        username: u.username,
        original_user_id: userId,
        reason: 'account_deleted',
      }, { onConflict: 'username' });

      // 4. Anonymize PII on the user row. The user stays in the table
      //    (so FKs hold) but identifying info is wiped. Display name becomes
      //    "Deleted User" everywhere their posts/comments appear.
      const anonHandle = `deleted_${userId.slice(0, 8)}`;
      const { error: updErr } = await admin
        .from('users')
        .update({
          username: anonHandle,
          full_name: 'Deleted User',
          bio: null,
          avatar_url: null,
          banner_url: null,
          is_private: true,
          deleted_at: new Date().toISOString(),
          deleted_reason: reason || null,
        })
        .eq('id', userId);
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      // Clear the remaining personal details one at a time, so a column that
      // doesn't exist in this database can't stop the others.
      const PERSONAL_COLUMNS: Record<string, any> = {
        email: `deleted+${userId}@deleted.fit`,
        birth_date: null, city: null, body_weight_lbs: null, nutrition_goals: null,
        avatar_video_url: null, highlights: null, highlight_box: null, highlight_albums: null,
        profile_song: null, favorite_brands: null, rival_prompt_answers: null,
        fitness_goal: null, activity_level: null, focus_areas: null, equipment_access: null,
        crew_opt_in: false,
      };
      for (const [col, val] of Object.entries(PERSONAL_COLUMNS)) {
        const { error } = await admin.from('users').update({ [col]: val }).eq('id', userId);
        if (error && !/column|schema cache/i.test(error.message)) console.error(`[delete_account] users.${col}:`, error.message);
      }

      // 5. Free up the original email for re-registration. We swap the auth
      //    user's email to a placeholder so the original is reusable, then
      //    ban the auth row to prevent the deleted account from logging in.
      //    This way: original email can sign up again as a fresh account,
      //    old data stays (anonymized) for content integrity.
      try {
        const placeholderEmail = `deleted+${userId}@deleted.fit`;
        await admin.auth.admin.updateUserById(userId, {
          email: placeholderEmail,
          ban_duration: '876000h', // 100 years — defense in depth
        });
      } catch (authErr: any) {
        console.error('[delete_account] auth update failed (non-fatal):', authErr);
      }

      return NextResponse.json({ success: true });
    }

    // ── Stories ────────────────────────────────────────────────────────────
    // Get all active stories (last 24h) — returns 1 row per user with their
    // most recent story. The feed rail shows one ring per user; tap to see
    // their newest story.
    if (action === 'get_active_stories') {
      const { viewerId } = payload || {};
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: rows, error } = await admin
        .from('stories')
        .select('id, user_id, media_url, media_type, caption, created_at')
        .gte('created_at', since)
        .order('created_at', { ascending: false });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });

      // Dedupe to most recent per user
      const seen = new Set<string>();
      const latestPerUser: any[] = [];
      for (const r of rows || []) {
        if (seen.has(r.user_id)) continue;
        seen.add(r.user_id);
        latestPerUser.push(r);
      }

      // Hydrate with user info (username, avatar, full_name, avatar_video_url)
      const userIds = latestPerUser.map(s => s.user_id);
      const { data: users } = userIds.length
        ? await admin.from('users').select('id, username, full_name, avatar_url, avatar_video_url').in('id', userIds)
        : { data: [] };
      const userMap = Object.fromEntries((users || []).map((u: any) => [u.id, u]));

      // Move the viewer's own story to the front so it shows up first in the rail
      const enriched = latestPerUser.map(s => ({
        ...s,
        username: userMap[s.user_id]?.username ?? 'unknown',
        full_name: userMap[s.user_id]?.full_name ?? null,
        avatar_url: userMap[s.user_id]?.avatar_url ?? null,
        // Pass through the video URL so the story card can render a
        // moving profile picture. Falls back to the still avatar_url
        // when null.
        avatar_video_url: userMap[s.user_id]?.avatar_video_url ?? null,
        is_you: s.user_id === viewerId,
      }));
      enriched.sort((a, b) => {
        if (a.is_you && !b.is_you) return -1;
        if (!a.is_you && b.is_you) return 1;
        return 0;
      });

      return NextResponse.json({ stories: enriched });
    }

    // Get all stories from a single user (last 24h) — used for the viewer
    // when a user has multiple stories queued up.
    if (action === 'get_user_stories') {
      const { userId } = payload || {};
      if (!userId) return NextResponse.json({ error: 'Missing userId' }, { status: 400 });
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await admin
        .from('stories')
        .select('id, user_id, media_url, media_type, caption, created_at')
        .eq('user_id', userId)
        .gte('created_at', since)
        .order('created_at', { ascending: true });
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ stories: data || [] });
    }

    // Post a new story. The client uploads the photo first via uploadPhoto
    // helper and passes the public URL in here.
    if (action === 'post_story') {
      const { userId, mediaUrl, mediaType, caption } = payload || {};
      if (!userId || !mediaUrl) return NextResponse.json({ error: 'Missing userId or mediaUrl' }, { status: 400 });
      const { data, error } = await admin.from('stories').insert({
        user_id: userId,
        media_url: mediaUrl,
        media_type: mediaType || 'image',
        caption: caption || null,
      }).select().single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ story: data });
    }

    // Delete one of your own stories
    if (action === 'delete_my_story') {
      const { userId, storyId } = payload || {};
      if (!userId || !storyId) return NextResponse.json({ error: 'Missing userId or storyId' }, { status: 400 });
      const { error } = await admin.from('stories').delete()
        .eq('id', storyId).eq('user_id', userId); // user_id check enforces ownership
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

// CORS wrappers — run the handler, then attach CORS headers to whatever
// response it produced (success or error) so the native app is never blocked.
export async function GET(req: NextRequest) {
  const action = new URL(req.url).searchParams.get('action');
  return withCors(await withoutBlocked(handleGET(req), req, action), req);
}

export async function POST(req: NextRequest) {
  const body = await req.clone().json().catch(() => null);
  return withCors(await withoutBlocked(handlePOST(req), req, body?.action || null), req);
}
