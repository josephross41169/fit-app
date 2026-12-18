"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useShellParams } from "@/lib/shellRoutes";
import Link from "next/link";
import GroupInviteSheet from "@/components/GroupInviteSheet";
import { supabase } from "@/lib/supabase";
import { TRACKED_METRICS, metricsByCategory } from "@/lib/trackedMetrics";
import { compressImage } from "@/lib/compressImage";
import { uploadPhoto } from "@/lib/uploadPhoto";
import { uploadPhotoDirect } from "@/lib/uploadPhotoDirect";
import { ImagePresets } from "@/lib/imageUrls";
import { shareWithToast } from "@/lib/share";
import { forceSyncAllProgress } from "@/lib/syncProgress";
import { syncGroupChallengeProgressFor } from "@/lib/groupGoalSync";
import GroupHighlights from "@/components/GroupHighlights";
import GroupBadges from "@/components/GroupBadges";
import GroupChallenges from "@/components/GroupChallenges";
import GroupActivityFeed from "@/components/GroupActivityFeed";
import PostDeleteMenu from "@/components/PostDeleteMenu";
import { profileHref } from "@/lib/profileLink";
import GroupHistory from "@/components/GroupHistory";

// ── UserAvatar ─────────────────────────────────────────────────────────────
// Robust avatar with initials fallback. The previous inline implementation
// rendered initials BEHIND the image so a successfully-loaded blank/
// transparent image (which Supabase placeholder URLs sometimes serve)
// would cover the initials and produce a "blank circle" — exactly what
// users were reporting in the war scoreboard. This version flips the
// logic: initials show by default, image only renders after `onLoad`
// confirms it actually has dimensions. If the image fails to load OR
// loads as a tiny placeholder (< 16px in either axis), we treat it as
// missing and stick with initials. Either way, you always see SOMETHING.
function UserAvatar({
  user, size, color, fontSize,
}: {
  user: { full_name?: string | null; username?: string | null; avatar_url?: string | null } | null | undefined;
  size: number;
  color: string;
  fontSize?: number;
}) {
  const [imgOk, setImgOk] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const initials = ((user?.full_name || user?.username || "?").trim()[0] || "?").toUpperCase();
  const avatarUrl = (user?.avatar_url || "").trim();
  const showImg = !!avatarUrl && imgOk && !imgFailed;
  return (
    <div style={{
      width: size, height: size, borderRadius: "50%", flexShrink: 0,
      overflow: "hidden",
      background: `linear-gradient(135deg, ${color}, ${color}99)`,
      display: "flex", alignItems: "center", justifyContent: "center",
      fontSize: fontSize ?? Math.round(size * 0.42),
      fontWeight: 900, color: "#fff",
      position: "relative" as const,
    }}>
      {/* Initials always rendered. Hidden via opacity (not display) when
          a real image overlays them, so layout doesn't shift. */}
      <span style={{ opacity: showImg ? 0 : 1, lineHeight: 1 }}>{initials}</span>
      {avatarUrl && !imgFailed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          // Use the raw avatar URL rather than ImagePresets.avatarSm.
          // The latter routes through Supabase's `/render/image/public/`
          // transformation endpoint, which only works when the project
          // has image transformations enabled AND the bucket isn't
          // gated by RLS quirks. The plain `/object/public/` URL just
          // serves the file. Rivals page uses raw URLs and renders
          // avatars correctly, so we match that behaviour here.
          src={avatarUrl}
          loading="lazy"
          decoding="async"
          alt=""
          onLoad={(e) => {
            const img = e.currentTarget as HTMLImageElement;
            // Reject tiny / placeholder images. naturalWidth of 0 means
            // the image errored at the protocol level despite no error
            // event firing (rare but happens with bad Supabase MIME
            // types). Anything under 16px in either dimension is almost
            // certainly a placeholder, not a real avatar.
            if (img.naturalWidth >= 16 && img.naturalHeight >= 16) {
              setImgOk(true);
            } else {
              setImgFailed(true);
            }
          }}
          onError={() => setImgFailed(true)}
          style={{
            position: "absolute", inset: 0,
            width: "100%", height: "100%", objectFit: "cover",
            // Hide until verified — prevents the brief flash of a half-
            // loaded image covering the initials.
            opacity: imgOk ? 1 : 0,
          }}
        />
      )}
    </div>
  );
}

const C = {
  blue:"#1F5F3F", blueLight:"#160F28", blueMid:"#2A1F45",
  gold:"#F5A623", text:"#F0F0F0", sub:"#9CA3AF", white:"#161D19", bg:"#0E1311",
  dark:"#0E1311", darkCard:"#161D19", darkBorder:"#232C27", darkSub:"#8892A4",
};

// Send the signed-in user's token with our own API calls so the server can
// verify who's asking (needed for private groups and the group inbox).
async function authHeaders(): Promise<Record<string, string>> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
  } catch { return {}; }
}
async function groupApi(action: string, payload: any): Promise<any> {
  const res = await fetch("/api/db", { method: "POST", headers: { "Content-Type": "application/json", ...(await authHeaders()) }, body: JSON.stringify({ action, payload }) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok && !json.error) json.error = "Something went wrong — try again.";
  return json;
}

const CATEGORY_COLORS: Record<string,string> = {
  "Running":"#1F5F3F","Strength":"#1F5F3F","Yoga":"#1F5F3F","HIIT":"#EF4444",
  "Bodybuilding":"#F5A623","Nutrition":"#1F5F3F","Wellness":"#1F5F3F","Calisthenics":"#1F5F3F",
  "General":"#1F5F3F",
};

// ── Full group data (mock fallback) ────────────────────────────────────────────
const ALL_GROUPS: Record<string, any> = {
  "lv-morning-runners": {
    name:"LV Morning Runners", category:"Running", emoji:"🏃", members:284, isLocal:true,
    city:"Las Vegas, NV", meetFrequency:"Every Saturday 6AM", location:"Red Rock Canyon Trailhead",
    tags:["#Running","#LasVegas","#5K","#TrailRun"],
    description:"Las Vegas's most active morning run crew. All paces welcome — whether you're doing a casual jog or training for a marathon. We meet weekly at Red Rock and host monthly races. No one gets left behind, and everyone gets celebrated.",
    recentPhoto:"https://images.unsplash.com/photo-1476480862126-209bfaa8edc8?w=1200&q=80",
    events:[
      { id:"1", name:"Saturday 5K", date:"Mar 29", time:"6:00 AM", emoji:"🏃", price:"Free", description:"Weekly group run at Red Rock Canyon. All paces welcome. Meet at the lower trailhead.", comments:[] },
      { id:"3", name:"Monthly Trail Race", date:"Apr 12", time:"7:00 AM", emoji:"🏅", price:"$15", description:"Official timed trail race through Red Rock. 5K and 10K distances available.", comments:[] },
    ],
    posts:[
      { id:"1", user:"Kayla Nguyen", avatar:"KN", time:"2h ago", content:"6 miles done this morning! Red Rock at sunrise is something else entirely 🏔️", likes:34, photo:"https://images.unsplash.com/photo-1551632811-561732d1e306?w=600&q=80" },
      { id:"2", user:"Diego Reyes", avatar:"DR", time:"1d ago", content:"New PR on the Saturday loop — 24:12 🔥 Training is paying off.", likes:58, photo:null },
    ],
    members_list:[
      { avatar:"KN", name:"Kayla Nguyen", role:"Organizer", rank:1, points:2840 },
      { avatar:"DR", name:"Diego Reyes", role:"Top Member", rank:2, points:2100 },
      { avatar:"MB", name:"Marcus Bell", role:"Top Member", rank:3, points:1890 },
    ],
    leaderboard:[
      { avatar:"DR", name:"Diego Reyes", score:"42 runs", metric:"Miles This Month", value:"186 mi", rank:1 },
      { avatar:"KN", name:"Kayla Nguyen", score:"38 runs", metric:"Miles This Month", value:"172 mi", rank:2 },
      { avatar:"MB", name:"Marcus Bell", score:"31 runs", metric:"Miles This Month", value:"148 mi", rank:3 },
    ],
    challenges:[
      { id:"1", name:"5 Minute Mile Club", emoji:"⚡", desc:"Run a sub-5 minute mile and post your proof.", participants:12, deadline:"Apr 30", difficulty:"Elite", badge:"⚡" },
      { id:"2", name:"100 Mile March", emoji:"🏅", desc:"Log 100 miles in March. Every run counts.", participants:47, deadline:"Mar 31", difficulty:"Hard", badge:"💯" },
    ],
    notes:[
      { id:"1", user:"Kayla Nguyen", avatar:"KN", time:"3h ago", category:"Workout", content:"My go-to pre-run warmup: 5 min walk → 20 leg swings → 10 hip circles → easy jog for 5 min.", likes:24 },
      { id:"2", user:"Diego Reyes", avatar:"DR", time:"1d ago", category:"Recipe", content:"Post-run recovery smoothie 🥤 Banana + almond milk + 2 scoops protein + frozen mango.", likes:41 },
    ],
  },
  "summerlin-iron-club": {
    name:"Summerlin Iron Club", category:"Strength", emoji:"🏋️", members:156, isLocal:true,
    city:"Las Vegas, NV", meetFrequency:"Mon / Wed / Fri 5:30AM", location:"24 Hour Fitness · Summerlin",
    tags:["#Powerlifting","#Summerlin","#Strength"],
    description:"Serious lifters who show up early and push each other. Powerlifting-focused with a supportive community vibe.",
    recentPhoto:"https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=1200&q=80",
    events:[
      { id:"2", name:"Max Out Monday", date:"Mar 31", time:"5:30 AM", emoji:"💪", price:"Free", description:"Weekly 1RM attempts. Squat, bench, deadlift. Spotters provided.", comments:[] },
    ],
    posts:[
      { id:"1", user:"Jake Morrison", avatar:"JM", time:"3h ago", content:"New bench PR today — 225 for 5 clean reps. The Iron Club energy in the early morning is unmatched 💪", likes:47, photo:"https://images.unsplash.com/photo-1581009146145-b5ef050c2e1e?w=600&q=80" },
    ],
    members_list:[
      { avatar:"JM", name:"Jake Morrison", role:"Organizer", rank:1, points:3200 },
      { avatar:"MD", name:"Mike Davis", role:"Top Member", rank:2, points:2800 },
    ],
    leaderboard:[
      { avatar:"MD", name:"Mike Davis", score:"315 squat", metric:"Best Lift This Month", value:"405 deadlift", rank:1 },
      { avatar:"JM", name:"Jake Morrison", score:"225 bench", metric:"Best Lift This Month", value:"385 deadlift", rank:2 },
    ],
    challenges:[
      { id:"1", name:"1000 Pound Club", emoji:"🏆", desc:"Total your squat + bench + deadlift to 1000 lbs or more in a single session.", participants:8, deadline:"Jun 1", difficulty:"Elite", badge:"🏆" },
    ],
    notes:[
      { id:"1", user:"Jake Morrison", avatar:"JM", time:"5h ago", category:"Workout", content:"Current push day: Bench 5x5 → Incline DB 4x10 → Cable flies 3x15.", likes:38 },
    ],
  },
  "vegas-yoga-collective": {
    name:"Vegas Yoga Collective", category:"Yoga", emoji:"🧘", members:412, isLocal:true,
    city:"Las Vegas, NV", meetFrequency:"Every Sunday 8AM", location:"Sunset Park · Las Vegas",
    tags:["#Yoga","#Wellness","#LasVegas","#Mindfulness"],
    description:"Free community yoga every Sunday in the park. All levels, all ages, all bodies. Mats provided for beginners.",
    recentPhoto:"https://images.unsplash.com/photo-1506629082955-511b1aa562c8?w=1200&q=80",
    events:[
      { id:"5", name:"Sunday Flow", date:"Mar 30", time:"8:00 AM", emoji:"🧘", price:"Free", description:"60 minute vinyasa flow for all levels. Mats and blocks provided.", comments:[] },
    ],
    posts:[
      { id:"1", user:"Maya Torres", avatar:"MT", time:"4h ago", content:"Last Sunday was our biggest turnout yet — 60+ people in the park 🌿", likes:112, photo:"https://images.unsplash.com/photo-1518310383802-640c2de311b2?w=600&q=80" },
    ],
    members_list:[
      { avatar:"MT", name:"Maya Torres", role:"Organizer", rank:1, points:4200 },
      { avatar:"PS", name:"Priya Sharma", role:"Top Member", rank:2, points:2800 },
    ],
    leaderboard:[
      { avatar:"MT", name:"Maya Torres", score:"52 sessions", metric:"Sessions This Month", value:"60 hrs total", rank:1 },
      { avatar:"PS", name:"Priya Sharma", score:"38 sessions", metric:"Sessions This Month", value:"42 hrs total", rank:2 },
    ],
    challenges:[
      { id:"1", name:"30-Day Morning Practice", emoji:"🌅", desc:"Practice yoga every morning for 30 days, even if just 10 minutes.", participants:84, deadline:"Apr 30", difficulty:"Medium", badge:"🌅" },
    ],
    notes:[
      { id:"1", user:"Maya Torres", avatar:"MT", time:"2h ago", category:"Mindset", content:"When I'm anxious I do box breathing: inhale 4 counts, hold 4, exhale 4, hold 4.", likes:89 },
    ],
  },
  "lv-hiit-squad": {
    name:"LV HIIT Squad", category:"HIIT", emoji:"🔥", members:198, isLocal:true,
    city:"Las Vegas, NV", meetFrequency:"Tue / Thu 6PM", location:"Springs Preserve · Las Vegas",
    tags:["#HIIT","#LasVegas","#Bootcamp","#Cardio"],
    description:"High intensity, zero judgment. Outdoor bootcamp sessions that leave you completely gassed.",
    recentPhoto:"https://images.unsplash.com/photo-1549060279-7e168fcee0c2?w=1200&q=80",
    events:[
      { id:"4", name:"Thursday Burnout", date:"Mar 27", time:"6:00 PM", emoji:"🔥", price:"Free", description:"45 minute HIIT circuit. Burpees, box jumps, sprint intervals. Bring water.", comments:[] },
    ],
    posts:[
      { id:"1", user:"Marcus Bell", avatar:"MB", time:"5h ago", content:"Tuesday's session was absolutely brutal and I loved every second. Thursday we go again 🔥", likes:34, photo:null },
    ],
    members_list:[
      { avatar:"MB", name:"Marcus Bell", role:"Organizer", rank:1, points:3100 },
      { avatar:"DR", name:"Diego Reyes", role:"Top Member", rank:2, points:2400 },
    ],
    leaderboard:[
      { avatar:"MB", name:"Marcus Bell", score:"28 sessions", metric:"Calories Burned", value:"18,400 cal", rank:1 },
      { avatar:"DR", name:"Diego Reyes", score:"24 sessions", metric:"Calories Burned", value:"15,800 cal", rank:2 },
    ],
    challenges:[
      { id:"1", name:"Spring Shred 30", emoji:"🌱", desc:"30 days of consecutive HIIT workouts. Miss a day and start over.", participants:34, deadline:"Apr 30", difficulty:"Hard", badge:"🌱" },
    ],
    notes:[
      { id:"1", user:"Marcus Bell", avatar:"MB", time:"1h ago", category:"Workout", content:"My HIIT protocol: 40 sec on / 20 sec off. Round 1: burpees, mountain climbers, jump squats.", likes:45 },
    ],
  },
  "global-gains-community": {
    name:"Global Gains Community", category:"Bodybuilding", emoji:"💪", members:48200, isLocal:false, trending:true,
    tags:["#Bodybuilding","#Gains","#Worldwide"],
    description:"The internet's most supportive bodybuilding community. Post your lifts, get form checks, share progress, and get hyped by 48,000 people who actually get it.",
    recentPhoto:"https://images.unsplash.com/photo-1581009146145-b5ef050c2e1e?w=1200&q=80",
    events:[
      { id:"8", name:"Weekly Check-In Thread", date:"Every Monday", time:"All Day", emoji:"📊", price:"Free", description:"Post your weekly progress photo, current lifts, and goals for the week.", comments:[] },
    ],
    posts:[
      { id:"1", user:"Chris B.", avatar:"CB", time:"1h ago", content:"Prep week 8. Coming in tighter than I've ever been. 💪", likes:2840, photo:"https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=600&q=80" },
    ],
    members_list:[
      { avatar:"CB", name:"Chris B.", role:"Top Contributor", rank:1, points:48200 },
      { avatar:"MT", name:"Maya T.", role:"Moderator", rank:2, points:31500 },
    ],
    leaderboard:[
      { avatar:"CB", name:"Chris B.", score:"284 posts", metric:"Community Points", value:"48,200 pts", rank:1 },
      { avatar:"JK", name:"Jordan Kim", score:"198 posts", metric:"Community Points", value:"31,500 pts", rank:2 },
    ],
    challenges:[
      { id:"1", name:"1000 Pound Club", emoji:"🏆", desc:"Total your squat + bench + deadlift to 1000 lbs or more. Post the video.", participants:312, deadline:"Jun 1", difficulty:"Elite", badge:"🏆" },
    ],
    notes:[
      { id:"1", user:"Chris B.", avatar:"CB", time:"2h ago", category:"Workout", content:"Current chest split: Flat bench 5x5 → Incline DB press 4x10 → Pec deck 4x15.", likes:1240 },
    ],
  },
};

["women-who-lift","macro-masters","mindful-movement-collective","5k-to-marathon","calisthenics-worldwide"].forEach(id => {
  if (!ALL_GROUPS[id]) {
    ALL_GROUPS[id] = {
      name: id.replace(/-/g," ").replace(/\b\w/g,(l:string)=>l.toUpperCase()),
      category:"Wellness", emoji:"💪", members:0, isLocal:false,
      tags:[], description:"Group details coming soon.",
      recentPhoto:"https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=1200&q=80",
      events:[], posts:[], members_list:[], leaderboard:[], challenges:[], notes:[],
    };
  }
});

// ── EventCard ─────────────────────────────────────────────────────────────────
function EventCard({ event, catColor, commentInputs, setCommentInputs, eventComments, addEventComment, onRSVP, rsvped }: {
  event: any; catColor: string;
  commentInputs: Record<string,string>;
  setCommentInputs: React.Dispatch<React.SetStateAction<Record<string,string>>>;
  eventComments: Record<string,{user:string;avatar?:string;text:string;time:string}[]>;
  addEventComment: (id:string) => void;
  onRSVP?: (id:string) => void;
  rsvped?: boolean;
}) {
  const [showComments, setShowComments] = useState(false);
  const comments = eventComments[event.id] || [];
  const darkCard = "#161D19", darkBorder = "#232C27", darkSub = "#8892A4", gold = "#F5A623";

  // Format event date
  const dateDisplay = event.event_date
    ? new Date(event.event_date).toLocaleDateString('en-US', { month:'short', day:'numeric' })
    : event.date || 'TBD';
  const timeDisplay = event.event_date
    ? new Date(event.event_date).toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' })
    : event.time || '';

  return (
    <div style={{ background:darkCard, borderRadius:16, border:`1px solid ${darkBorder}`, marginBottom:12, overflow:"hidden" }}>
      <div style={{ padding:"13px 14px", cursor:"pointer" }} onClick={() => setShowComments(s=>!s)}>
        <div style={{ display:"flex", alignItems:"center", gap:12 }}>
          <div style={{ width:44, height:44, borderRadius:12, background:`linear-gradient(135deg,${catColor},${catColor}CC)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:20, flexShrink:0 }}>{event.emoji || '📅'}</div>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ display:"flex", alignItems:"center", gap:6, flexWrap:"wrap" }}>
              <div style={{ fontWeight:800, fontSize:13, color:"#E2E8F0", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{event.name}</div>
              {/* Visibility chip — only renders for events from the new
                  events table (legacy group_events doesn't track is_public).
                  🌎 = "open event" surfaced on the city discovery feed.
                  🔒 = group only. Lets the owner verify their toggle
                  choice without opening the event detail page. */}
              {event._isNewEvent && (
                <span
                  title={event.is_public ? "Open event — also on city discovery" : "Group only"}
                  style={{
                    fontSize: 9,
                    fontWeight: 700,
                    padding: "2px 7px",
                    borderRadius: 99,
                    background: event.is_public ? "rgba(124,58,237,0.18)" : "rgba(255,255,255,0.08)",
                    color: event.is_public ? "#4A9D6E" : darkSub,
                    border: `1px solid ${event.is_public ? "#1F5F3F55" : darkBorder}`,
                    whiteSpace: "nowrap" as const,
                    flexShrink: 0,
                  }}
                >
                  {event.is_public ? "🌎 Open" : "🔒 Group"}
                </span>
              )}
              {event._pending && (
                <span
                  title="Pending the group admin's approval — only you can see it until it's approved."
                  style={{ fontSize: 9, fontWeight: 700, padding: "2px 7px", borderRadius: 99, background: "rgba(245,166,35,0.18)", color: "#F5A623", border: "1px solid rgba(245,166,35,0.45)", whiteSpace: "nowrap" as const, flexShrink: 0 }}
                >
                  ⏳ Pending review
                </span>
              )}
            </div>
            <div style={{ fontSize:11, color:darkSub, marginTop:2 }}>📅 {dateDisplay} · ⏰ {timeDisplay}</div>
            <div style={{ fontSize:11, fontWeight:700, color:gold, marginTop:1 }}>{event.price || 'Free'}</div>
          </div>
          <div style={{ display:"flex", flexDirection:"column", alignItems:"flex-end", gap:4 }}>
            {onRSVP && (
              <button onClick={e => { e.stopPropagation(); onRSVP(event.id); }} style={{ padding:"4px 10px", borderRadius:8, border:"none", background:rsvped?catColor+"33":"rgba(255,255,255,0.1)", color:rsvped?catColor:"#E2E8F0", fontWeight:700, fontSize:10, cursor:"pointer" }}>
                {rsvped ? "✓ RSVP'd" : "RSVP"}
              </button>
            )}
            {event.rsvp_count > 0 && <div style={{ fontSize:10, color:darkSub }}>{event.rsvp_count} going</div>}
            <div style={{ color:darkSub, fontSize:12 }}>{showComments?"▲":"▼"}</div>
          </div>
        </div>
        {event.description && <p style={{ fontSize:11, color:darkSub, lineHeight:1.5, marginTop:8, marginBottom:0 }}>{event.description}</p>}
        {event._isNewEvent && (
          <Link href={`/events/${event.id}`} onClick={e => e.stopPropagation()} style={{ display:"inline-block", marginTop:8, fontSize:11, color:"#4A9D6E", textDecoration:"none", fontWeight:700 }}>
            View full event page →
          </Link>
        )}
      </div>
      {showComments && (
        <div style={{ borderTop:`1px solid ${darkBorder}`, padding:"10px 14px" }}>
          {comments.length > 0 && (
            <div style={{ marginBottom:8 }}>
              {comments.map((c,i) => (
                <div key={i} style={{ display:"flex", gap:8, marginBottom:6 }}>
                  <div style={{ width:26, height:26, borderRadius:"50%", background:catColor, display:"flex", alignItems:"center", justifyContent:"center", fontSize:9, fontWeight:900, color:"#fff", flexShrink:0 }}>{c.avatar || 'U'}</div>
                  <div style={{ flex:1, background:"#1B231E", borderRadius:10, padding:"7px 10px" }}>
                    <span style={{ fontSize:11, fontWeight:700, color:"#E2E8F0" }}>{c.user} </span>
                    <span style={{ fontSize:11, color:darkSub }}>{c.text}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div style={{ display:"flex", gap:6 }}>
            <input value={commentInputs[event.id]||""} onChange={e=>setCommentInputs(p=>({...p,[event.id]:e.target.value}))} onKeyDown={e=>e.key==="Enter"&&addEventComment(event.id)} placeholder="Add a comment..." style={{ flex:1, background:"#1B231E", border:`1px solid ${darkBorder}`, borderRadius:20, padding:"7px 12px", fontSize:11, color:"#E2E8F0", outline:"none", fontFamily:"inherit" }} />
            <button onClick={()=>addEventComment(event.id)} style={{ padding:"7px 12px", borderRadius:20, background:catColor, border:"none", color:"#fff", fontSize:11, fontWeight:700, cursor:"pointer" }}>Post</button>
          </div>
        </div>
      )}
    </div>
  );
}

const DIFFICULTY_COLORS: Record<string,string> = {
  "Beginner":"#1F5F3F", "Medium":"#4A9D6E", "Hard":"#F5A623", "Elite":"#EF4444", "Legendary":"#1F5F3F",
};
const NOTE_CATEGORY_COLORS: Record<string,string> = {
  "Workout":"#1F5F3F", "Recipe":"#1F5F3F", "Mindset":"#4A9D6E", "General":"#F5A623", "Tip":"#1F5F3F",
};
const EMOJI_OPTIONS = ["💪","🏃","🧘","🔥","🏋️","🥗","🌿","🤸","🏅","⚡","🌱","🦾","🏆","🚀","📅","🎯"];

// ─────────────────────────────────────────────────────────────────────────────
// WEEKLY GROUP CHALLENGE COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

const WEEKLY_CHALLENGE_GOAL = 50;

const MOCK_WEEKLY_MEMBERS = [
  { name: "Jake Morrison",   avatar: "JM", workouts: 5, today: true  },
  { name: "Mike Davis",      avatar: "MD", workouts: 4, today: false },
  { name: "Sarah Chen",      avatar: "SC", workouts: 4, today: true  },
  { name: "Diego Reyes",     avatar: "DR", workouts: 3, today: false },
  { name: "Kayla Nguyen",    avatar: "KN", workouts: 3, today: true  },
];

function WeeklyChallengeSection({ groupName, catColor }: { groupName: string; catColor: string }) {
  const [showChallenge, setShowChallenge] = useState(true);
  const [challengeSent, setChallengeSent] = useState(false);

  // Derive totals from mock
  const teamTotal = MOCK_WEEKLY_MEMBERS.reduce((s, m) => s + m.workouts, 0);
  const progressPct = Math.min(100, Math.round((teamTotal / WEEKLY_CHALLENGE_GOAL) * 100));

  // Days remaining (mock: it's Wednesday so 4 days left)
  const daysRemaining = 4;

  const pulse = `
    @keyframes weeklyGlow {
      0%   { box-shadow: 0 0 14px 2px #1F5F3F44; }
      50%  { box-shadow: 0 0 28px 8px #1F5F3F77; }
      100% { box-shadow: 0 0 14px 2px #1F5F3F44; }
    }
    @keyframes progressFill {
      0%   { opacity: 0.7; }
      50%  { opacity: 1; }
      100% { opacity: 0.7; }
    }
    @keyframes countUp {
      from { transform: scale(0.85); opacity: 0; }
      to   { transform: scale(1);    opacity: 1; }
    }
  `;

  return (
    <div style={{ marginBottom: 24 }}>
      <style>{pulse}</style>

      {/* Section header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
        <div style={{ fontWeight: 900, fontSize: 16, color: "#F0F0F0", display: "flex", alignItems: "center", gap: 8 }}>
          ⚔️ Weekly Challenge
          <span style={{
            background: "#1F5F3F22", color: "#4A9D6E",
            fontSize: 10, fontWeight: 800, padding: "3px 9px", borderRadius: 99,
            border: "1px solid #1F5F3F44",
          }}>
            {daysRemaining}d left
          </span>
        </div>
        <button
          onClick={() => setShowChallenge(s => !s)}
          style={{
            background: "transparent", border: "none",
            color: "#9CA3AF", fontSize: 12, cursor: "pointer", fontWeight: 700,
          }}
        >
          {showChallenge ? "Collapse ▲" : "Expand ▼"}
        </button>
      </div>

      {showChallenge && (
        <div style={{
          background: "linear-gradient(135deg, #1A1230, #120A28)",
          borderRadius: 20, border: "2px solid #1F5F3F44",
          overflow: "hidden",
          animation: "weeklyGlow 3s ease-in-out infinite",
        }}>

          {/* Top card: team score + days remaining */}
          <div style={{
            background: "linear-gradient(135deg, #1E3D34, #1A0D3E)",
            padding: "18px 20px",
            display: "flex", alignItems: "center", gap: 16,
          }}>
            <div style={{ textAlign: "center", minWidth: 80 }}>
              <div style={{ fontSize: 40, fontWeight: 900, color: "#fff", animation: "countUp 0.6s ease-out" }}>
                {teamTotal}
              </div>
              <div style={{ fontSize: 10, color: "rgba(255,255,255,0.7)", fontWeight: 700, textTransform: "uppercase", letterSpacing: 1 }}>
                Team Workouts
              </div>
            </div>

            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                <span style={{ fontSize: 12, color: "rgba(255,255,255,0.8)", fontWeight: 700 }}>
                  Weekly Goal: {WEEKLY_CHALLENGE_GOAL} workouts
                </span>
                <span style={{ fontSize: 12, color: "#4A9D6E", fontWeight: 800 }}>
                  {progressPct}%
                </span>
              </div>
              {/* Progress bar */}
              <div style={{ height: 12, background: "rgba(255,255,255,0.1)", borderRadius: 99, overflow: "hidden" }}>
                <div style={{
                  height: "100%",
                  width: `${progressPct}%`,
                  background: progressPct >= 100
                    ? "linear-gradient(90deg, #1F5F3F, #4A9D6E)"
                    : progressPct >= 60
                    ? "linear-gradient(90deg, #1F5F3F, #9D5CF0)"
                    : "linear-gradient(90deg, #EF4444, #F87171)",
                  borderRadius: 99,
                  transition: "width 0.8s ease",
                  animation: "progressFill 2s ease-in-out infinite",
                }} />
              </div>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginTop: 5 }}>
                {WEEKLY_CHALLENGE_GOAL - teamTotal > 0
                  ? `${WEEKLY_CHALLENGE_GOAL - teamTotal} more to hit the goal 🎯`
                  : "🏆 Goal smashed! Keep going!"}
              </div>
            </div>

            {/* Days remaining badge */}
            <div style={{
              background: "rgba(255,255,255,0.1)", borderRadius: 14,
              padding: "10px 14px", textAlign: "center", flexShrink: 0,
              border: "1px solid rgba(255,255,255,0.15)",
            }}>
              <div style={{ fontSize: 24, fontWeight: 900, color: daysRemaining <= 2 ? "#EF4444" : "#fff" }}>
                {daysRemaining}
              </div>
              <div style={{ fontSize: 9, color: "rgba(255,255,255,0.6)", fontWeight: 700, textTransform: "uppercase" }}>
                days left
              </div>
            </div>
          </div>

          {/* Member leaderboard */}
          <div style={{ padding: "16px 20px" }}>
            <div style={{ fontWeight: 800, fontSize: 11, color: "#9CA3AF", marginBottom: 12, textTransform: "uppercase", letterSpacing: 0.8 }}>
              Member Contributions This Week
            </div>

            {MOCK_WEEKLY_MEMBERS.map((member, idx) => {
              const memberPct = Math.round((member.workouts / WEEKLY_CHALLENGE_GOAL) * 100);
              const rankColors = ["#FFD700", "#C0C0C0", "#CD7F32"];
              const rankEmojis = ["🥇", "🥈", "🥉"];
              return (
                <div key={member.avatar} style={{
                  display: "flex", alignItems: "center", gap: 12,
                  padding: "10px 0",
                  borderBottom: idx < MOCK_WEEKLY_MEMBERS.length - 1 ? "1px solid #1E3D3433" : "none",
                }}>
                  {/* Rank */}
                  <div style={{ width: 28, textAlign: "center", flexShrink: 0 }}>
                    {idx < 3
                      ? <span style={{ fontSize: 16 }}>{rankEmojis[idx]}</span>
                      : <span style={{ fontSize: 12, fontWeight: 800, color: "#9CA3AF" }}>#{idx + 1}</span>
                    }
                  </div>

                  {/* Avatar */}
                  <div style={{
                    width: 36, height: 36, borderRadius: "50%",
                    background: `linear-gradient(135deg, #1F5F3F, #9D5CF0)`,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontSize: 11, fontWeight: 900, color: "#fff", flexShrink: 0,
                    border: member.today ? "2px solid #1F5F3F" : "2px solid transparent",
                    position: "relative",
                  }}>
                    {member.avatar}
                    {member.today && (
                      <div style={{
                        position: "absolute", bottom: -2, right: -2,
                        width: 12, height: 12, borderRadius: "50%",
                        background: "#1F5F3F", border: "2px solid #1A1230",
                        boxShadow: "0 0 6px #1F5F3F",
                      }} />
                    )}
                  </div>

                  {/* Name + bar */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: "#F0F0F0" }}>{member.name}</span>
                      <span style={{ fontSize: 12, fontWeight: 800, color: idx === 0 ? "#FFD700" : "#9CA3AF" }}>
                        {member.workouts} workouts
                      </span>
                    </div>
                    <div style={{ height: 5, background: "#1E3D3455", borderRadius: 99, overflow: "hidden" }}>
                      <div style={{
                        height: "100%",
                        width: `${memberPct}%`,
                        background: idx === 0
                          ? "linear-gradient(90deg, #FFD700, #FBB040)"
                          : idx < 3
                          ? "linear-gradient(90deg, #1F5F3F, #9D5CF0)"
                          : "#1F5F3F88",
                        borderRadius: 99,
                        transition: "width 0.6s ease",
                      }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Challenge Another Group button */}
          <div style={{ padding: "0 20px 20px", display: "flex", gap: 10 }}>
            <button
              onClick={() => setChallengeSent(s => !s)}
              style={{
                flex: 1,
                padding: "12px",
                borderRadius: 13, border: "none",
                background: challengeSent
                  ? "rgba(124,58,237,0.15)"
                  : "linear-gradient(135deg, #1F5F3F, #9D5CF0)",
                color: challengeSent ? "#4A9D6E" : "#fff",
                fontWeight: 800, fontSize: 14, cursor: "pointer",
                transition: "all 0.2s",
                boxShadow: challengeSent ? "none" : "0 4px 18px #1F5F3F55",
              }}
            >
              {challengeSent ? "⚔️ Challenge Sent — Waiting for Response..." : "⚔️ Challenge Another Group"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ─── Loading skeleton ───────────────────────────────────────────────────────
// Renders a shimmer placeholder matching the group page layout (banner,
// header card, tab bar, content cards) while data is loading. Replaces
// the previous "Loading group..." text which made the page feel slow
// even though most of the load time is network. The structure becomes
// visible instantly so it FEELS like the page loaded fast.
function GroupSkeleton() {
  const shimmer: React.CSSProperties = {
    background: "linear-gradient(90deg, #1A1230 0%, #1B231E 50%, #1A1230 100%)",
    backgroundSize: "200% 100%",
    animation: "skeletonShimmer 1.4s ease-in-out infinite",
  };
  return (
    <div style={{ background: "#0E1311", minHeight: "100vh", paddingBottom: 80 }}>
      <style jsx global>{`
        @keyframes skeletonShimmer {
          0%   { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
      `}</style>
      {/* Banner */}
      <div style={{ ...shimmer, height: 200, width: "100%" }} />
      <div style={{ maxWidth: 1280, margin: "0 auto", padding: "20px 16px" }}>
        {/* Group header card */}
        <div style={{ ...shimmer, height: 110, borderRadius: 18, marginTop: -40, marginBottom: 16 }} />
        {/* Tabs row */}
        <div style={{ display: "flex", gap: 10, marginBottom: 18 }}>
          {[0, 1, 2, 3].map(i => (
            <div key={i} style={{ ...shimmer, height: 38, flex: 1, borderRadius: 12 }} />
          ))}
        </div>
        {/* Content cards */}
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {[0, 1, 2].map(i => (
            <div key={i} style={{ ...shimmer, height: 140, borderRadius: 16 }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export default function GroupPage() {
  const { id } = useShellParams<{ id:string }>();
  const router = useRouter();

  // ── "Preview as" (owners / admins only) ──
  // ?preview=member or ?preview=visitor shows the page the way a regular
  // member or a non-member sees it. Display only: the server still checks
  // real permissions for every action.
  const [previewAs] = useState<null | "member" | "visitor">(() => {
    if (typeof window === "undefined") return null;
    const v = new URLSearchParams(window.location.search).get("preview");
    return v === "member" || v === "visitor" ? v : null;
  });
  const [realStaff, setRealStaff] = useState(false);
  const [previewMenu, setPreviewMenu] = useState(false);
  const setPreview = (v: null | "member" | "visitor") => {
    const u = new URL(window.location.href);
    if (v) u.searchParams.set("preview", v); else u.searchParams.delete("preview");
    window.location.href = u.toString();
  };

  // ── DB State ──
  const [dbGroup, setDbGroup] = useState<any>(null);
  const [dbPosts, setDbPosts] = useState<any[]>([]);
  const [dbEvents, setDbEvents] = useState<any[]>([]);
  // Pending event submissions awaiting owner approval. Only loaded + shown
  // to the group's owner. Members see only approved events; owner sees both.
  const [pendingEvents, setPendingEvents] = useState<any[]>([]);
  const [dbChallenges, setDbChallenges] = useState<any[]>([]);
  const [dbNotes, setDbNotes] = useState<any[]>([]);
  const [dbMembers, setDbMembers] = useState<any[]>([]);
  const [dbLeaderboard, setDbLeaderboard] = useState<any[]>([]);
  const [isMemberDB, setIsMemberDB] = useState(false);
  // Private groups
  const [serverLocked, setServerLocked] = useState(false);
  // Pending invite for the viewer ({ inviter_name }) — lets them preview the
  // group and shows Join / Decline. inviteOpen = the "Invite" sheet.
  const [groupInvite, setGroupInvite] = useState<{ id: string; inviter_name: string } | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [joinRequest, setJoinRequest] = useState<string | null>(null);
  // Group inbox (owner / moderators)
  const [inboxOpen, setInboxOpen] = useState(false);
  const [inbox, setInbox] = useState<{ requests: any[]; notifications: any[]; unread: number; error?: string } | null>(null);
  const [inboxBusy, setInboxBusy] = useState<string | null>(null);
  const [isOwnerDB, setIsOwnerDB] = useState(false);
  // True when the current user has role='moderator' in this group.
  // Mirrors isOwnerDB pattern. Used everywhere isOwnerOrMod is checked.
  const [isModDB, setIsModDB] = useState(false);
  // Local mirror of the group's highlights array. Initialized from
  // dbGroup.highlights once the group loads, then optimistically updated
  // when the owner/mod saves new highlights via GroupHighlights.
  const [groupHighlights, setGroupHighlights] = useState<string[]>([]);
  const [joinedChallengeIdsDB, setJoinedChallengeIdsDB] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [rsvpedEvents, setRsvpedEvents] = useState<Set<string>>(new Set());

  // ── UI State ──
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  // Top-level section — collapses the 7-tab clutter into 3 parents. Each
  // parent owns a set of sub-tabs that drive the existing `tab` state.
  // We keep `tab` independent so the giant switch-render code below
  // doesn't have to change. Parent → default sub-tab map:
  //   social     → posts  (also: notes, events, members)
  //   board      → leaderboard (no sub-tabs, just shown directly)
  //   challenges → challenges  (also: war, goals)
  const [section, setSection] = useState<"social"|"board"|"challenges">("social");
  const [tab, setTab] = useState<"activity"|"posts"|"leaderboard"|"challenges"|"notes"|"events"|"members"|"war"|"goals">("activity");
  // "All members" sheet (search + full list), opened from the sidebar / Members stat.
  const [showMembers, setShowMembers] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  // Past/Active toggle for Wars + Challenges sub-tabs. Goals already had
  // its own. This unifies the pattern across all three challenge types.
  const [warHistoryTab, setWarHistoryTab] = useState<"active"|"past">("active");
  const [goalsHistoryTab, setGoalsHistoryTab] = useState<"active"|"past">("active");
  // Past goals & challenges open as their own full page (FIT-79).
  const [showGroupHistory, setShowGroupHistory] = useState(false);
  const [openGoalId, setOpenGoalId] = useState<string | null>(null);
  const goalSyncedFor = useRef<string | null>(null);
  const [postLikes, setPostLikes] = useState<Record<string,number>>({});
  const [likedPosts, setLikedPosts] = useState<Record<string,boolean>>({});
  const [noteText, setNoteText] = useState("");
  const [noteCategory, setNoteCategory] = useState("General");
  // Note media — photo (data URL after compression) and/or video (File + blob URL).
  // Same dual-state pattern as posts. Notes had no media support at all before
  // this — just text. Now they accept either a photo or a video, not both.
  const [notePhotoDataUrl, setNotePhotoDataUrl] = useState<string | null>(null);
  const [noteVideoFile, setNoteVideoFile] = useState<File | null>(null);
  const [noteVideoPreviewUrl, setNoteVideoPreviewUrl] = useState<string | null>(null);
  const noteMediaInputRef = useRef<HTMLInputElement>(null);
  const [noteSubmitting, setNoteSubmitting] = useState(false);
  const [localNotes, setLocalNotes] = useState<any[]>([]);
  const [eventComments, setEventComments] = useState<Record<string,{user:string;text:string;time:string}[]>>({});

  // ── War / Challenge state ──
  const [warChallenges, setWarChallenges] = useState<any[]>([]);
  const [warLoading, setWarLoading] = useState(false);
  const [expandedChallenge, setExpandedChallenge] = useState<string|null>(null);
  const [showCreateWar, setShowCreateWar] = useState(false);
  const [warForm, setWarForm] = useState({ title:"", description:"", metric:"miles_run", lift_type:"", duration_days:7, goal:0, stakes:"" });
  const [warSelectedMembers, setWarSelectedMembers] = useState<string[]>([]);
  const [warSaving, setWarSaving] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [warPosted, setWarPosted] = useState(false);
  const [openBoardChallenges, setOpenBoardChallenges] = useState<any[]>([]);
  const [openBoardTab, setOpenBoardTab] = useState<"ours"|"discover">("ours");
  const [challengeSubTab, setChallengeSubTab] = useState<"internal"|"wars">("internal");
  const [challengeViewTab, setChallengeViewTab] = useState<"active"|"completed">("active");
  const [groupGoals, setGroupGoals] = useState<any[]>([]);
  const [showGoalModal, setShowGoalModal] = useState(false);
  const [goalForm, setGoalForm] = useState<{title:string;metric:string;target:number;duration_days:number;category:'fitness'|'wellness'}>({ title:"", metric:"miles_run", target:0, duration_days:7, category:"fitness" });
  const [goalSaving, setGoalSaving] = useState(false);
  const [commentInputs, setCommentInputs] = useState<Record<string,string>>({});
  const [joinedChallenges, setJoinedChallenges] = useState<Record<string,boolean>>({});
  const [shareCopied, setShareCopied] = useState(false);
  const [postComments, setPostComments] = useState<Record<string, {user:string; avatar:string; text:string; time:string}[]>>({});
  const [postCommentInputs, setPostCommentInputs] = useState<Record<string,string>>({});
  const [expandedPostComments, setExpandedPostComments] = useState<Record<string,boolean>>({});
  const [noteLikes, setNoteLikes] = useState<Record<string,number>>({});

  // ── Post form state ──
  const [postContent, setPostContent] = useState("");
  const [postSubmitting, setPostSubmitting] = useState(false);
  // Photo attached to a group post — base64 data URL preview before upload
  const [postPhotoDataUrl, setPostPhotoDataUrl] = useState<string | null>(null);
  const postPhotoInputRef = useRef<HTMLInputElement>(null);
  // Video support: kept separate from photo so the preview path stays simple.
  // Photos are stored as base64 data URLs (cheap, lets us reuse compressImage).
  // Videos are kept as Files + blob URLs because base64-ing a video would
  // pile MB into memory and JSON. The submit path branches on which is set.
  const [postVideoFile, setPostVideoFile] = useState<File | null>(null);
  const [postVideoPreviewUrl, setPostVideoPreviewUrl] = useState<string | null>(null);

  // ── Create Event modal ──
  const [showEventModal, setShowEventModal] = useState(false);
  const [eventForm, setEventForm] = useState({ name:'', description:'', date:'', time:'', location:'', price:'Free', emoji:'📅' });
  const [eventSubmitting, setEventSubmitting] = useState(false);

  // ── Member management modal state ──
  // Tracks which member's action menu is currently open (by user_id). Only one
  // open at a time. Closed when null. Owner/mods see the menu; everyone else
  // doesn't get the kebab button at all.
  const [memberActionsFor, setMemberActionsFor] = useState<string | null>(null);
  // Disables action buttons during the API call so users can't double-click.
  const [memberActionBusy, setMemberActionBusy] = useState(false);

  // ── Create Challenge modal ──
  const [showChallengeModal, setShowChallengeModal] = useState(false);
  const [challengeForm, setChallengeForm] = useState({ name:'', description:'', emoji:'🏆', metric_key:'', metric_label:'', metric_unit:'', difficulty:'Medium', deadline:'' });
  const [challengeSubmitting, setChallengeSubmitting] = useState(false);

  // ── Log Progress modal ──
  const [logProgressChallenge, setLogProgressChallenge] = useState<any>(null);
  const [logValue, setLogValue] = useState('');
  const [logNote, setLogNote] = useState('');
  const [logSubmitting, setLogSubmitting] = useState(false);
  const [challengeScores, setChallengeScores] = useState<Record<string,number>>({});

  // ── More menu / Delete group ──
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  // ── Edit mode (owner / moderator): one button turns every editable bit of
  // the page into inputs; a bar at the bottom saves or cancels. ──────────────
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<any>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState("");
  const startEditing = () => {
    const g: any = dbGroup || {};
    setDraft({
      name: g.name || "", description: g.description || "", category: g.category || "General",
      emoji: g.emoji || "💪", location: g.location || "", meet_frequency: g.meet_frequency || "",
      is_online: !!g.is_online, tags: (g.tags || []).join(", "), is_private: !!g.is_private,
    });
    setEditError(""); setEditing(true); setShowMoreMenu(false);
  };
  const cancelEditing = () => { setEditing(false); setDraft(null); setEditError(""); };
  const saveEditing = async () => {
    if (!draft || !(dbGroup as any)?.id) return;
    if (!draft.name.trim()) { setEditError("Group name can’t be empty."); return; }
    setSavingEdit(true); setEditError("");
    try {
      const res = await fetch("/api/db", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_group", payload: { groupId: (dbGroup as any).id, fields: (() => {
          const f: any = { ...draft, tags: String(draft.tags || "").split(/[,\n]/).map((t: string) => t.trim()).filter(Boolean) };
          // Only send privacy when it actually changed.
          if (!!draft.is_private === !!(dbGroup as any)?.is_private) delete f.is_private;
          return f;
        })() } }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) { setEditError(json.error || "Couldn’t save — try again."); return; }
      setDbGroup((g: any) => ({ ...g, ...json.group }));
      setEditing(false); setDraft(null);
    } catch (e: any) {
      setEditError(e?.message || "Couldn’t save — try again.");
    } finally { setSavingEdit(false); }
  };
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // ── Banner upload ──
  const [bannerUploading, setBannerUploading] = useState(false);

  // ── Note replies ──
  const [noteReplies, setNoteReplies] = useState<Record<string, {user:string; avatar:string; text:string; time:string}[]>>({});
  const [noteReplyInputs, setNoteReplyInputs] = useState<Record<string,string>>({});
  const [expandedNoteReplies, setExpandedNoteReplies] = useState<Record<string,boolean>>({});

  // ── Load data on mount ──
  useEffect(() => {
    // loadGroupData already fetches the current user inline via
    // supabase.auth.getUser(). Calling it a second time here was firing
    // a duplicate auth check on every page mount. We instead set
    // currentUser from inside loadGroupData itself.
    if (!id || id === "_") return; // wait for the real id (app shell)
    loadGroupData();
  }, [id]);

  async function loadGroupData() {
    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      // Mirror auth user into local state so the rest of the page (which
      // reads `currentUser`) stays consistent. Used to be a separate
      // getUser() call in the mounting useEffect — combined here to
      // avoid duplicate auth round-trips.
      setCurrentUser(user);
      const params = new URLSearchParams({ action: 'get_group', groupId: id as string });
      if (user) params.append('userId', user.id);
      const res = await fetch(`/api/db?${params}`, { headers: await authHeaders() });
      const data = await res.json();

      if (data.group) {
        setServerLocked(!!data.locked);
        setJoinRequest(data.join_request || null);
        setGroupInvite(data.invite || null);
        setDbGroup(data.group);
        setDbPosts(data.posts || []);
        // Hydrate highlights array. Newer schemas have a `highlights` jsonb
        // column on groups; older ones don't, so we treat missing as empty.
        const rawHighlights = (data.group as any).highlights;
        setGroupHighlights(Array.isArray(rawHighlights) ? rawHighlights : []);

        // Old group_events from API + new events from public.events table.
        // Both are merged so legacy events keep displaying alongside new ones.
        // We filter out PAST events (>24h old) so the events tab doesn't fill
        // up with stale stuff. Events with no date set (date_tbd) always show.
        // FIT-67: keep an event in "Upcoming" until it's actually over.
        //  • no date (TBD)   → always show
        //  • has an end time → show until that end time passes
        //  • no end time     → show until the END OF ITS START DAY
        const isUpcoming = (dateStr: string | null | undefined, endStr?: string | null) => {
          if (!dateStr) return true;
          const now = Date.now();
          if (endStr) return new Date(endStr).getTime() > now;
          const endOfDay = new Date(dateStr);
          endOfDay.setHours(23, 59, 59, 999);
          return endOfDay.getTime() > now;
        };

        const legacyEvents = ((data.events || []) as any[])
          .filter((e: any) => isUpcoming(e.event_date, e.end_date));

        // ── Parallel fan-out ───────────────────────────────────────────
        // Steps 3-5 below all depend on `data.group.id` but NOT on each
        // other. Previously they ran sequentially which made the page take
        // 4 round-trips to finish loading. Running them in Promise.all
        // collapses them to a single round-trip's worth of latency.
        const isOwner = !!(user && data.group.created_by === user.id);
        const [newEventsResult, pendingResult, lbDataResult] = await Promise.all([
          // Approved events for this group — pulls BOTH public + private
          // events. The group page is the canonical place members go to
          // see what's coming up, so the is_public column shouldn't gate
          // visibility here. is_public's only job is whether the event
          // ALSO appears on the city-wide /discover feed; it isn't a
          // member-vs-non-member access gate.
          supabase
            .from("events_with_counts")
            .select("id, title, description, category, event_date, end_date, date_tbd, location_name, price, image_url, going_count, approved, is_public, creator_id")
            .eq("group_id", data.group.id)
            // Show every approved event, PLUS the viewer's own events even if
            // still pending review — so an event you just created never silently
            // vanishes from the group's Upcoming Events. (FIT-60)
            .or(user ? `approved.is.null,approved.eq.true,creator_id.eq.${user.id}` : "approved.is.null,approved.eq.true")
            .order("event_date", { ascending: true }),
          // Pending events (only fetched if user is owner — non-owners get [])
          isOwner
            ? supabase
                .from("events")
                .select("id, title, description, category, event_date, date_tbd, location_name, price, image_url, creator_id, users:creator_id (id, username, full_name, avatar_url, avatar_video_url)")
                .eq("group_id", data.group.id)
                .eq("approved", false)
                .order("created_at", { ascending: false })
            : Promise.resolve({ data: [] as any[] }),
          // Leaderboard removed with challenges — no fetch needed.
          Promise.resolve({ leaderboard: [] as any[] }),
        ]);

        const newEvents = (newEventsResult as any).data;
        const pending = (pendingResult as any).data;

        // Adapt new-schema rows to the shape the existing EventCard expects.
        // Filter out past events here too (date_tbd events are kept since
        // they have no date to compare).
        const adapted = (newEvents || [])
          .filter((e: any) => e.date_tbd || isUpcoming(e.event_date, e.end_date))
          .map((e: any) => ({
            id: e.id,
            name: e.title,
            description: e.description,
            event_date: e.date_tbd ? null : e.event_date,
            location: e.location_name,
            price: e.price,
            emoji: "📅",
            rsvp_count: e.going_count,
            image_url: e.image_url,
            // Pass through so the card can show 🌎 / 🔒 — members can
            // tell at a glance whether the event is also on the city
            // discovery feed.
            is_public: e.is_public,
            // _pending: event exists but hasn't been approved yet. _mine: the
            // viewer created it. Used to show a "Pending review" chip on your
            // own un-approved events (others don't see those rows at all).
            _pending: e.approved === false,
            _mine: !!(user && e.creator_id === user.id),
            _isNewEvent: true, // flag so card knows to link to /events/[id]
          }));
        setDbEvents([...adapted, ...legacyEvents]);
        setPendingEvents(pending || []);
        setDbLeaderboard(lbDataResult.leaderboard || []);

        setDbChallenges(data.challenges || []);
        setDbNotes(data.notes || []);
        setDbMembers(data.members || []);
        setJoinedChallengeIdsDB(data.joined_challenge_ids || []);
        const realOwner = !!(data.group && user && data.group.created_by === user.id);
        // Determine if current user is a moderator. The members list returned by
        // get_group includes role for every member, so we just look ourselves up.
        const myRow = user && Array.isArray(data.members) ? data.members.find((m: any) => (m.user_id || m.user?.id) === user.id) : null;
        const realMod = myRow?.role === 'moderator';
        setRealStaff(realOwner || realMod);
        if (previewAs && (realOwner || realMod)) {
          // Preview: drop admin powers and pretend to be a member / visitor.
          setIsOwnerDB(false);
          setIsModDB(false);
          setIsMemberDB(previewAs === "member");
          setJoined(previewAs === "member");
        } else {
          setIsMemberDB(data.is_member || false);
          setJoined(data.is_member || false);
          setIsOwnerDB(realOwner);
          setIsModDB(realMod);
        }

        // Init challenge scores from joined challenges
        const scores: Record<string, number> = {};
        (data.joined_challenge_ids || []).forEach((cid: string) => { scores[cid] = 0; });
        setChallengeScores(scores);

        // ── Background: event comments ─────────────────────────────────
        // Comments are only visible inside the events tab. We DON'T await
        // this — the page is "loaded" without comments. They populate in
        // the background and are ready by the time the user (maybe) clicks
        // into the events tab. Removed from the critical-path load.
        if (data.events?.length > 0) {
          (async () => {
            const commentMap: Record<string, any[]> = {};
            await Promise.all((data.events as any[]).map(async (ev: any) => {
              try {
                const cRes = await fetch(`/api/db?action=get_event_comments&eventId=${ev.id}`);
                const cData = await cRes.json();
                if (cData.comments?.length > 0) commentMap[ev.id] = cData.comments;
              } catch {}
            }));
            if (Object.keys(commentMap).length > 0) setEventComments(commentMap);
          })();
        }
      }
    } catch {
      // Fall through to mock data
    } finally {
      setLoading(false);
    }
  }

  // Use DB group if available, otherwise fall back to mock
  const mockGroup = ALL_GROUPS[id as string];
  const group = dbGroup ? {
    name: dbGroup.name,
    category: dbGroup.category || 'General',
    emoji: dbGroup.emoji || '💪',
    // FIT-68: the stored member_count can be stale (e.g. 0 for a brand-new
    // group whose only member is the owner). Never show fewer than the members
    // we actually loaded; for large groups whose list is truncated, fall back
    // to the stored count if it's higher.
    members: Math.max(dbMembers.length, dbGroup.member_count || 0),
    isLocal: !dbGroup.is_online,
    city: dbGroup.location || 'Online',
    meetFrequency: dbGroup.meet_frequency || '',
    location: dbGroup.location || '',
    tags: dbGroup.tags || [],
    description: dbGroup.description || '',
    recentPhoto: dbGroup.banner_url || 'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=1200&q=80',
    events: dbEvents,
    posts: dbPosts,
    members_list: dbMembers,
    leaderboard: dbLeaderboard,
    challenges: dbChallenges,
    notes: dbNotes,
    _dbId: dbGroup.id,
    _isOwner: !(previewAs && realStaff) && currentUser && dbGroup.created_by === currentUser?.id,
  } : mockGroup;


  // ── Load war challenges (must be hook, before any conditional returns) ────────
  const loadWarChallenges = useCallback(async () => {
    const dbId = (dbGroup as any)?.id;
    if (!dbId) return;
    setWarLoading(true);
    try {
      // Run the two independent queries in parallel: this group's
      // challenges AND the open challenges from other groups. Previously
      // they ran sequentially, doubling the latency for the wars panel.
      const [{ data, error }, { data: openData }] = await Promise.all([
        supabase
          .from("group_challenges")
          .select(`*,
            creator_group:creator_group_id(id,name,emoji),
            opponent_group:opponent_group_id(id,name,emoji),
            winner_group:winner_group_id(id,name),
            group_challenge_members(user_id,group_id,contribution,weight_entry,weight_submitted),
            group_challenge_media(id,media_url,media_type,caption,created_at,user_id)`)
          .or(`creator_group_id.eq.${dbId},opponent_group_id.eq.${dbId}`)
          .neq("is_group_goal", true)
          .order("created_at", { ascending: false }),
        supabase
          .from("group_challenges")
          .select(`*, creator_group:creator_group_id(id,name,emoji)`)
          .eq("status", "open")
          .neq("creator_group_id", dbId)
          .order("created_at", { ascending: false }),
      ]);

      let challenges = error ? [] : (data || []);
      if (error) console.error("loadWarChallenges error:", error.message);

      // Fetch user profiles for all members across all challenges. This
      // must come after the main query since we need the user IDs from
      // the response. Still parallel-safe with setting open challenges.
      const allUserIds = [...new Set(
        challenges.flatMap((c:any) =>
          (c.group_challenge_members||[]).map((m:any) => m.user_id).filter(Boolean)
        )
      )];

      if (allUserIds.length > 0) {
        const { data: users } = await supabase
          .from("users")
          .select("id,username,full_name,avatar_url,avatar_video_url")
          .in("id", allUserIds);

        const userMap: Record<string,any> = {};
        (users||[]).forEach((u:any) => { userMap[u.id] = u; });

        // Attach user data to each member
        challenges = challenges.map((c:any) => ({
          ...c,
          group_challenge_members: (c.group_challenge_members||[]).map((m:any) => ({
            ...m,
            users: userMap[m.user_id] || null,
          }))
        }));
      }

      setWarChallenges(challenges);
      setOpenBoardChallenges(openData || []);
    } catch(e) { console.error("loadWarChallenges exception:", e); }
    setWarLoading(false);
  }, [dbGroup, tab]);

  useEffect(() => {
    // Only fetch wars/challenges data when the user actually navigates to
    // a tab that needs it. Previously this ran as soon as dbGroup was set,
    // even if the user was on the overview tab and would never see the
    // wars panel. Saves a query on initial group page load.
    //
    // Also kick off the self-healing progress sync when the war tab opens.
    // Wars used to silently skip auto-tracking (the
    // syncGroupChallengeProgressFor function explicitly returned early
    // for non-goal challenges), so existing wars have stale
    // contribution numbers from before the fix shipped. Firing the sync
    // here recomputes every member's contribution from full history.
    // Idempotent — safe to call on every tab switch.
    if ((dbGroup as any)?.id) loadWarChallenges();
    if ((dbGroup as any)?.id && tab === "war" && currentUser?.id) forceSyncAllProgress(currentUser.id);
  }, [dbGroup, tab, loadWarChallenges, currentUser?.id]);

  // ── Group Goals hook (must be before early returns) ─────────────────────────
  const loadGroupGoals = useCallback(async () => {
    const dbId = (dbGroup as any)?.id;
    if (!dbId) return;
    try {
      // Load ALL challenges for this group, filter client-side
      // Specify foreign key explicitly to avoid ambiguous relationship error
      const { data, error } = await supabase
        .from("group_challenges")
        .select(`*, group_challenge_members(user_id,contribution,users!group_challenge_members_user_id_fkey(id,username,full_name,avatar_url,avatar_video_url))`)
        .eq("creator_group_id", dbId)
        .order("created_at", { ascending: false });
      if (error) {
        // Try without the join if still failing — kept the warn since
        // this is a real error path worth keeping in production logs.
        console.warn("Retrying without user join:", error.message);
        const { data: simple, error: e2 } = await supabase
          .from("group_challenges")
          .select(`*, group_challenge_members(user_id,contribution)`)
          .eq("creator_group_id", dbId)
          .order("created_at", { ascending: false });
        if (!e2) {
          setGroupGoals((simple || []).filter((c:any) => c.is_group_goal === true));
        }
        return;
      }
      const goals = (data || []).filter((c:any) => c.is_group_goal === true);
      setGroupGoals(goals);
    } catch(e) { console.error("loadGroupGoals exception:", e); }
  }, [dbGroup]);

  useEffect(() => {
    if ((dbGroup as any)?.id) loadGroupGoals();
  }, [tab, dbGroup, loadGroupGoals]);

  // Once per visit, recompute *your* contribution to this group's goals from
  // your logs (catches anything logged before the goal existed in the
  // window, edits, Apple Health imports), then reload the goal list.
  useEffect(() => {
    const gid = (dbGroup as any)?.id; const uid = currentUser?.id;
    if (!gid || !uid || goalSyncedFor.current === gid) return;
    goalSyncedFor.current = gid;
    syncGroupChallengeProgressFor(uid).then(() => loadGroupGoals()).catch(() => {});
  }, [dbGroup, currentUser?.id, loadGroupGoals]);

  // Owner / moderators: load the group inbox once so the button can show a count.
  useEffect(() => {
    const gid = (dbGroup as any)?.id;
    if (!gid || !(isOwnerDB || isModDB)) return;
    groupApi("get_group_inbox", { groupId: gid })
      .then(r => setInbox({ requests: r.requests || [], notifications: r.notifications || [], unread: r.unread || 0, error: r.error }))
      .catch(() => {});
  }, [(dbGroup as any)?.id, isOwnerDB, isModDB]);

  if (!loading && !group && id && id !== "_") {
    return (
      <div style={{ background:C.bg, minHeight:"100vh", display:"flex", alignItems:"center", justifyContent:"center", padding:40 }}>
        <div style={{ background:C.white, borderRadius:24, border:`2px solid ${C.blueMid}`, padding:"48px 40px", maxWidth:440, width:"100%", textAlign:"center" }}>
          <div style={{ fontSize:48, marginBottom:16 }}>🤝</div>
          <div style={{ fontWeight:900, fontSize:20, color:C.text, marginBottom:8 }}>Group not found</div>
          <button onClick={() => router.push("/connect")} style={{ color:"#4A9D6E", fontWeight:700, fontSize:14, background:"none", border:"none", cursor:"pointer" }}>← Back to Connect</button>
        </div>
      </div>
    );
  }

  if (loading || !group) {
    return <GroupSkeleton />;
  }

  const catColor = CATEGORY_COLORS[(editing && draft ? draft.category : group.category)] ?? C.blue;
  const editInput: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0E1311", border: "1.5px dashed #1F5F3F", borderRadius: 10, padding: "9px 12px", color: "#F0F0F0", fontSize: 14, outline: "none", fontFamily: "inherit", marginTop: 6 };
  const editLabel: React.CSSProperties = { display: "flex", flexDirection: "column", fontSize: 12, fontWeight: 800, color: "#F0F0F0" };
  // Owner-or-moderator check. Both roles can:
  //   - Create/edit/delete challenges and goals
  //   - Approve pending events
  //   - Kick members + promote/demote moderators
  // Only the owner can:
  //   - Delete the group itself
  //   - Be untouchable (no one can kick/demote the owner)
  // The previous version of this var ignored the actual moderator role from the
  // DB and only checked owner — that's why mods couldn't perform admin actions.
  const isOwnerOrMod = group._isOwner || isOwnerDB || isModDB;
  const isPrivateGroup = !!(dbGroup as any)?.is_private;
  // Private + not a member (and not staff) → only the cover and About show.
  const locked = isPrivateGroup && !isMemberDB && !isOwnerOrMod && !groupInvite && (serverLocked || !joined);
  const isAnyMember = !!(isMemberDB || isOwnerDB || isModDB);
  // Private groups: only owner/mods can invite (an invite skips approval).
  const canInvite = !!(dbGroup as any)?.id && (isPrivateGroup ? isOwnerOrMod : isAnyMember);
  const respondInvite = async (accept: boolean) => {
    if (!(dbGroup as any)?.id || inviteBusy) return;
    setInviteBusy(true);
    try {
      const r = await groupApi("respond_group_invite", { groupId: (dbGroup as any).id, accept });
      if (r.error) { alert(r.error); return; }
      setGroupInvite(null);
      if (accept) { setJoined(true); setIsMemberDB(true); }
      loadGroupData();
    } finally { setInviteBusy(false); }
  };
  const loadInbox = async () => {
    if (!(dbGroup as any)?.id) return;
    const r = await groupApi("get_group_inbox", { groupId: (dbGroup as any).id });
    setInbox({ requests: r.requests || [], notifications: r.notifications || [], unread: r.unread || 0, error: r.error });
  };
  const openInbox = async () => {
    setInboxOpen(true); setShowMoreMenu(false);
    await loadInbox();
    groupApi("mark_group_inbox_seen", { groupId: (dbGroup as any)?.id }).catch(() => {});
    setInbox(i => i ? { ...i, unread: 0 } : i);
  };
  const decideRequest = async (reqId: string, approve: boolean) => {
    setInboxBusy(reqId);
    try {
      const r = await groupApi("decide_join_request", { requestId: reqId, approve });
      if (r.error) { alert(r.error); return; }
      await loadInbox();
      if (approve) loadGroupData();
    } finally { setInboxBusy(null); }
  };

  // Approve a pending event submission. Flips approved=true so it shows up
  // in the public events list. Pulls the approved row out of the pending
  // queue + reloads the page's event list.
  const approvePendingEvent = async (eventId: string) => {
    if (!isOwnerDB) return;
    if (!currentUser) return;
    try {
      // Route through the server action so the submitter gets a
      // notification atomically. The server validates ownership too;
      // RLS would block a direct update from a non-owner, but going
      // through the action gives us one place to do the notify +
      // permission check.
      const res = await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'approve_event',
          payload: { userId: currentUser.id, eventId },
        }),
      });
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error || 'Approval failed');
      // Optimistic: pull from pending list, will refresh on next nav
      setPendingEvents(prev => prev.filter(e => e.id !== eventId));
      // Reload the page-level events list so the approved one appears immediately
      const dbId = group._dbId;
      if (dbId) {
        const { data: newEvents } = await supabase
          .from("events_with_counts")
          .select("id, title, description, category, event_date, end_date, date_tbd, location_name, price, image_url, going_count, approved")
          .eq("group_id", dbId)
          .eq("is_public", true)
          .or("approved.is.null,approved.eq.true")
          .order("event_date", { ascending: true });
        const isUpcoming = (dateStr: string | null | undefined, endStr?: string | null) => {
          if (!dateStr) return true;
          const now = Date.now();
          if (endStr) return new Date(endStr).getTime() > now;
          const endOfDay = new Date(dateStr);
          endOfDay.setHours(23, 59, 59, 999);
          return endOfDay.getTime() > now;
        };
        const adapted = (newEvents || [])
          .filter((e: any) => e.date_tbd || isUpcoming(e.event_date, e.end_date))
          .map((e: any) => ({
            id: e.id,
            name: e.title,
            description: e.description,
            event_date: e.date_tbd ? null : e.event_date,
            location: e.location_name,
            price: e.price,
            emoji: "📅",
            rsvp_count: e.going_count,
            image_url: e.image_url,
            _isNewEvent: true,
          }));
        setDbEvents(prev => [...adapted, ...prev.filter((p:any) => !p._isNewEvent)]);
      }
    } catch (e: any) {
      alert(`Couldn't approve: ${e?.message || "unknown error"}`);
    }
  };

  // Reject a pending event submission. Hard-delete since it never went live —
  // no comments, RSVPs, or other dependencies to worry about.
  const rejectPendingEvent = async (eventId: string) => {
    if (!isOwnerDB) return;
    if (!confirm("Reject this event? It will be permanently deleted.")) return;
    try {
      const { error } = await supabase.from("events").delete().eq("id", eventId);
      if (error) throw error;
      setPendingEvents(prev => prev.filter(e => e.id !== eventId));
    } catch (e: any) {
      alert(`Couldn't reject: ${e?.message || "unknown error"}`);
    }
  };

  const createGroupGoal = async () => {
    const dbId = group._dbId || (dbGroup as any)?.id;
    if (!dbId || !currentUser) return;
    // Goals are admin-only. Hard-stop here if the user isn't the group owner —
    // the modal is gated server-side too, but we don't want to ever submit if
    // somehow opened.
    if (!isOwnerOrMod) {
      alert("Only the group's admin can set group goals.");
      setShowGoalModal(false);
      return;
    }
    if (!goalForm.title.trim()) return alert("Add a title");
    if (goalForm.target <= 0) return alert("Set a target number");

    // Enforce 1-active-goal-per-category. Any active goal in the same
    // category blocks creation — owner has to delete the old one first.
    // Goals without a category set (legacy) are treated as fitness so the
    // limit applies to them too. A goal whose end_date has passed is treated
    // as ended (same rule the Active/Past tabs use), so an expired goal no
    // longer blocks creating a new one in that category. (FIT-57)
    const now = new Date();
    const activeInCategory = groupGoals.filter((g: any) =>
      g.status === 'active' && (!g.end_date || new Date(g.end_date) > now) && (g.goal_category || 'fitness') === goalForm.category
    );
    if (activeInCategory.length > 0) {
      alert(`This group already has an active ${goalForm.category} goal. Delete it first to set a new one.`);
      return;
    }

    setGoalSaving(true);
    try {
      const end = new Date();
      end.setDate(end.getDate() + goalForm.duration_days);
      const insertRow: Record<string, any> = {
        creator_group_id: dbId,
        title: goalForm.title,
        metric: goalForm.metric,
        goal: goalForm.target,
        duration_days: goalForm.duration_days,
        end_date: end.toISOString(),
        status: "active",
        is_group_goal: true,
        member_count: dbMembers.length,
        goal_category: goalForm.category,
      };
      let { data: goal, error } = await supabase.from("group_challenges").insert(insertRow).select().single();

      // Graceful retry if goal_category column doesn't exist yet — let the
      // goal save anyway so the feature works before the migration is run.
      if (error && /goal_category/i.test(error.message || '')) {
        delete insertRow.goal_category;
        const retry = await supabase.from("group_challenges").insert(insertRow).select().single();
        goal = retry.data; error = retry.error;
      }

      if (error) {
        if (error.message?.includes("schema cache") || error.message?.includes("column")) {
          alert("Missing DB columns. Run in Supabase SQL Editor:\n\nALTER TABLE group_challenges ADD COLUMN IF NOT EXISTS goal numeric DEFAULT 0;\nALTER TABLE group_challenges ADD COLUMN IF NOT EXISTS is_group_goal boolean DEFAULT false;\nALTER TABLE group_challenges ADD COLUMN IF NOT EXISTS description text;\nALTER TABLE group_challenges ADD COLUMN IF NOT EXISTS stakes text;\nALTER TABLE group_challenges ADD COLUMN IF NOT EXISTS goal_category text DEFAULT 'fitness';");
          setGoalSaving(false); return;
        }
        throw error;
      }
      // Auto-enroll ALL group members
      if (goal && dbMembers.length > 0) {
        await supabase.from("group_challenge_members").insert(
          dbMembers.map((m:any) => ({
            challenge_id: (goal as any).id,
            user_id: m.user_id || m.id,
            group_id: dbId,
          }))
        );
      }
      setShowGoalModal(false);
      setGoalForm({ title:"", metric:"miles_run", target:0, duration_days:7, category:"fitness" });
      await loadGroupGoals();
      // Goals live on the main group page now — stay there.
    } catch(e:any) { console.error(e); alert("Error: " + e.message); }
    setGoalSaving(false);
  };

  // ── Delete group goal ───────────────────────────────────────────────────────
  const deleteGroupGoal = async (goalId: string) => {
    if (!window.confirm("Delete this? This cannot be undone.")) return;
    try {
      const res = await fetch("/api/db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_group_challenge",
          payload: { challengeId: goalId, userId: currentUser?.id }
        }),
      });
      const result = await res.json();
      if (result.error) {
        alert("API error: " + result.error);
        return;
      }
      // Remove from all local state and reload
      setGroupGoals(prev => prev.filter(g => g.id !== goalId));
      setWarChallenges(prev => prev.filter((c:any) => c.id !== goalId));
    } catch(e:any) { alert("Error: " + e.message); }
  };

  // ── Delete member challenge ──────────────────────────────────────────────────
  const deleteMemberChallenge = async (chalId: string) => {
    if (!window.confirm("Delete this challenge? This cannot be undone.")) return;
    try {
      const res = await fetch("/api/db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_group_challenge",
          payload: { challengeId: chalId, userId: currentUser?.id }
        }),
      });
      const result = await res.json();
      if (result.error) {
        // Fallback: try direct supabase delete
        await supabase.from("group_challenge_members").delete().eq("challenge_id", chalId);
        const { error } = await supabase.from("group_challenges").delete().eq("id", chalId);
        if (error) { alert("Error deleting: " + error.message); return; }
      }
      window.location.reload();
    } catch(e:any) { alert("Error: " + e.message); }
  };

  // ── Create challenge ─────────────────────────────────────────────────────────
  const createWarChallenge = async () => {
    const dbId = group._dbId;
    if (!dbId || !currentUser) return;
    // Wars are admin-only. Hard-stop here if the user isn't the group owner.
    if (!isOwnerOrMod) {
      alert("Only the group's admin can start a war.");
      setShowCreateWar(false);
      return;
    }
    if (!warForm.title.trim()) return alert("Add a title");
    if (warSelectedMembers.length === 0) return alert("Select at least 1 team member");
    if (warForm.metric === "weight_lifted" && !warForm.lift_type) return alert("Select a lift type");
    setWarSaving(true);
    try {
      const { data: chal, error } = await supabase.from("group_challenges").insert({
        creator_group_id: dbId,
        title: warForm.title,
        metric: warForm.metric,
        lift_type: warForm.metric === "weight_lifted" ? warForm.lift_type : null,
        duration_days: warForm.duration_days,
        member_count: warSelectedMembers.length,
        status: "open",
      }).select().single();
      if (error) throw error;
      await supabase.from("group_challenge_members").insert(
        warSelectedMembers.map(uid => ({ challenge_id: chal.id, user_id: uid, group_id: dbId }))
      );
      setShowCreateWar(false);
      setWarForm({ title:"", description:"", metric:"miles_run", lift_type:"", duration_days:7, goal:0, stakes:"" });
      setWarSelectedMembers([]);
      setWarPosted(true);
      setTimeout(() => setWarPosted(false), 5000);
      await loadWarChallenges();
    } catch(e) { console.error(e); alert("Error creating challenge"); }
    setWarSaving(false);
  };

  // ── Upload media to challenge ─────────────────────────────────────────────────
  const uploadWarMedia = async (chalId: string, file: File) => {
    if (!currentUser) return;
    const dbId = group._dbId;
    setUploadingMedia(true);
    try {
      const path = `challenges/${chalId}/${currentUser.id}-${Date.now()}.jpg`;
      const { error: upErr } = await supabase.storage.from("activity").upload(path, file, { upsert: true });
      if (upErr) throw upErr;
      const { data: { publicUrl } } = supabase.storage.from("activity").getPublicUrl(path);
      await supabase.from("group_challenge_media").insert({
        challenge_id: chalId, user_id: currentUser.id, group_id: dbId,
        media_url: publicUrl, media_type: "photo",
      });
      loadWarChallenges();
    } catch(e) { console.error(e); alert("Upload failed"); }
    setUploadingMedia(false);
  };

  // ── Accept open challenge ────────────────────────────────────────────────────
  const acceptWarChallenge = async (chal: any) => {
    const dbId = group._dbId || (dbGroup as any)?.id;
    if (!dbId || !currentUser) {
      alert("Unable to accept — please make sure you are logged in and this is your group.");
      return;
    }
    try {
      const start = new Date();
      const end = new Date(start); end.setDate(end.getDate() + (chal.duration_days || 7));
      const { error } = await supabase.from("group_challenges").update({
        opponent_group_id: dbId,
        status: "active",
        start_date: start.toISOString(),
        end_date: end.toISOString(),
      }).eq("id", chal.id);
      if (error) { console.error(error); alert("Error accepting challenge: " + error.message); return; }

      // Add accepting group members as challenge participants
      const acceptingMembers = dbMembers.slice(0, chal.member_count || 1);
      if (acceptingMembers.length > 0) {
        await supabase.from("group_challenge_members").insert(
          acceptingMembers.map((m: any) => ({
            challenge_id: chal.id,
            user_id: m.user_id || m.id,
            group_id: dbId,
          }))
        );
      }

      // Switch to Our Wars tab to see the active challenge
      setOpenBoardTab("ours");
      await loadWarChallenges();
    } catch(e: any) {
      console.error(e);
      alert("Something went wrong: " + e.message);
    }
  };

  // ── Submit weight entry ───────────────────────────────────────────────────────
  const submitWeightEntry = async (chalId: string, value: number) => {
    if (!currentUser) return;
    await supabase.from("group_challenge_members")
      .update({ weight_entry: value, weight_submitted: true })
      .eq("challenge_id", chalId).eq("user_id", currentUser.id);
    loadWarChallenges();
  };

  // ── Merged notes (DB + local) ──
  const allNotes = [
    ...dbNotes.map((n: any) => ({
      id: n.id, user: n.user?.full_name || n.user?.username || 'Unknown',
      avatar: (n.user?.full_name || n.user?.username || 'U').slice(0,2).toUpperCase(),
      avatarUrl: n.user?.avatar_url || null,
      avatarVideoUrl: n.user?.avatar_video_url || null,
      time: new Date(n.created_at).toLocaleDateString(), category: n.category, content: n.content, likes: n.likes_count || 0,
      // Carry media through. Detect type from URL extension when the column
      // is missing (legacy notes won't have media_type set).
      media_url: n.media_url || null,
      media_type: (n.media_type as 'photo' | 'video' | null)
        || (n.media_url && /\.(mp4|mov|webm|m4v)(\?|$)/i.test(n.media_url) ? 'video' : (n.media_url ? 'photo' : null)),
    })),
    ...localNotes,
  ];

  // ── Merged posts (DB + local) ──
  const allPosts = dbPosts.map((p: any) => ({
    id: p.id, userId: p.user_id || p.user?.id || null, user: p.user?.full_name || p.user?.username || 'Unknown',
    avatar: (p.user?.full_name || p.user?.username || 'U').slice(0,2).toUpperCase(),
    avatarUrl: p.user?.avatar_url || null,
      avatarVideoUrl: p.user?.avatar_video_url || null,
    time: new Date(p.created_at).toLocaleDateString(), content: p.content, likes: p.likes_count || 0,
    photo: p.media_url || null,
    // mediaType drives whether the renderer uses <img> or <video>. Posts saved
    // before media_type column existed will be null → fall back to detecting
    // by URL extension so old posts still render correctly.
    mediaType: (p.media_type as 'photo' | 'video' | null)
      || (p.media_url && /\.(mp4|mov|webm|m4v)(\?|$)/i.test(p.media_url) ? 'video' : (p.media_url ? 'photo' : null)),
  }));

  // Use mock posts as fallback if no DB posts
  const displayPosts = allPosts.length > 0 ? allPosts : (mockGroup?.posts || []);
  const displayEvents = dbEvents.length > 0 ? dbEvents : (mockGroup?.events || []);
  const displayChallenges = dbChallenges.length > 0 ? dbChallenges : (mockGroup?.challenges || []);
  const displayLeaderboard = dbLeaderboard.length > 0
    ? dbLeaderboard.map((e: any, i: number) => ({
        rank: i + 1,
        avatar: (e.user?.full_name || e.user?.username || 'U').slice(0,2).toUpperCase(),
        avatarUrl: e.user?.avatar_url || null,
      avatarVideoUrl: e.user?.avatar_video_url || null,
        name: e.user?.full_name || e.user?.username || 'Unknown',
        username: e.user?.username || null,
        userId: e.user_id || e.user?.id || null,
        score: `${e.score} ${e.metric_label || ''}`,
        metric: e.metric_label || '',
        value: `${e.score} pts`,
        challengeId: e.challenge_id || null,
        challengeName: e.challenge?.name || e.metric_label || 'Challenge',
        challengeEmoji: e.challenge?.emoji || '🏆',
      }))
    : (mockGroup?.leaderboard || []);

  // Group leaderboard entries by challengeId
  const leaderboardByChallengeMap = displayLeaderboard.reduce((acc: Record<string, {name:string;emoji:string;entries:any[]}>, entry: any) => {
    const key = entry.challengeId || 'general';
    if (!acc[key]) {
      acc[key] = { name: entry.challengeName || 'Challenge', emoji: entry.challengeEmoji || '🏆', entries: [] };
    }
    acc[key].entries.push(entry);
    return acc;
  }, {} as Record<string, {name:string;emoji:string;entries:any[]}>);

  // Re-rank within each challenge group
  Object.values(leaderboardByChallengeMap).forEach((group: any) => {
    group.entries.sort((a: any, b: any) => b.score - a.score);
    group.entries.forEach((e: any, i: number) => { e.rank = i + 1; });
  });

  const leaderboardGroups = Object.entries(leaderboardByChallengeMap);
  const displayMembers = dbMembers.length > 0
    ? dbMembers.map((m: any, i: number) => ({
        rank: i + 1,
        avatar: (m.user?.full_name || m.user?.username || 'U').slice(0,2).toUpperCase(),
        avatarUrl: m.user?.avatar_url || null,
      avatarVideoUrl: m.user?.avatar_video_url || null,
        name: m.user?.full_name || m.user?.username || 'Unknown',
        username: m.user?.username || null,
        userId: m.user_id || null,
        role: m.role === 'owner' ? 'Organizer' : m.role === 'moderator' ? 'Moderator' : 'Member',
        // Raw role from DB ('owner' | 'moderator' | 'member'). Needed by the
        // member-action menu to decide which buttons to show (e.g. you can't
        // promote a moderator further; you can't demote a member).
        roleRaw: (m.role as 'owner' | 'moderator' | 'member') || 'member',
        // True when this row is the currently-logged-in user. The menu hides
        // self-actions (use Leave Group instead, can't kick or demote yourself).
        isYou: !!(currentUser && (m.user_id || m.user?.id) === currentUser.id),
        points: 0,
      }))
    : (mockGroup?.members_list || []);

  // ── Event helpers ──
  async function addEventComment(eventId: string) {
    const text = commentInputs[eventId]?.trim();
    if (!text) return;
    // Optimistic update
    setEventComments(prev => ({ ...prev, [eventId]: [...(prev[eventId] || []), { user:"You", avatar: (currentUser?.email || 'Y').slice(0,2).toUpperCase(), text, time:"Just now" }] }));
    setCommentInputs(prev => ({ ...prev, [eventId]: "" }));
    // Persist
    if (currentUser) {
      fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add_event_comment', payload: { eventId, userId: currentUser.id, text } }),
      }).catch(console.error);
    }
  }

  async function handleRSVP(eventId: string) {
    if (rsvpedEvents.has(eventId)) return;
    setRsvpedEvents(prev => new Set([...prev, eventId]));
    if (currentUser && group._dbId) {
      await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rsvp_event', payload: { userId: currentUser.id, eventId } }),
      });
    }
  }

  // ── Member management (mod tools) ──────────────────────────────────────
  // Promote a member to moderator OR demote a moderator back to member.
  // Server enforces all the permission rules — this is just the client wrapper.
  // After success we re-fetch group data so the members list reflects the new
  // role and isModDB updates if you just changed your own role.
  async function setMemberRole(targetUserId: string, newRole: 'moderator' | 'member') {
    if (!currentUser || !group?._dbId || memberActionBusy) return;
    setMemberActionBusy(true);
    try {
      const res = await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_member_role',
          payload: { actorId: currentUser.id, groupId: group._dbId, targetUserId, newRole },
        }),
      });
      const data = await res.json();
      if (data.error) {
        alert(data.error);
        return;
      }
      // Optimistic local update — patch the member row in dbMembers so the
      // badge changes instantly without waiting for a refetch.
      setDbMembers(prev => prev.map((m: any) => {
        const mid = m.user_id || m.user?.id;
        return mid === targetUserId ? { ...m, role: newRole } : m;
      }));
      // If the user changed their own role to/from moderator, sync isModDB
      if (targetUserId === currentUser.id) setIsModDB(newRole === 'moderator');
      setMemberActionsFor(null);
    } catch (err: any) {
      alert(`Couldn't update role: ${err?.message || 'unknown error'}`);
    } finally {
      setMemberActionBusy(false);
    }
  }

  // Remove a member from the group. Server blocks attempts to kick the owner
  // and attempts to self-kick (use leave_group for that).
  async function kickMember(targetUserId: string, targetName: string) {
    if (!currentUser || !group?._dbId || memberActionBusy) return;
    if (!window.confirm(`Remove ${targetName} from the group? They'll lose access immediately.`)) return;
    setMemberActionBusy(true);
    try {
      const res = await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'kick_member',
          payload: { actorId: currentUser.id, groupId: group._dbId, targetUserId },
        }),
      });
      const data = await res.json();
      if (data.error) {
        alert(data.error);
        return;
      }
      // Drop the member from the local list and decrement member count
      setDbMembers(prev => prev.filter((m: any) => (m.user_id || m.user?.id) !== targetUserId));
      setMemberActionsFor(null);
    } catch (err: any) {
      alert(`Couldn't remove member: ${err?.message || 'unknown error'}`);
    } finally {
      setMemberActionBusy(false);
    }
  }

  // ── Join group ──
  async function handleJoinGroup() {
    if (joining) return;

    // Toggle: if already joined, leave instead. Owners can't leave their own
    // group — they must delete it (which is a separate flow).
    if (joined) {
      if (isOwnerDB) {
        alert("You're the group owner. Delete the group from the ··· menu instead.");
        return;
      }
      if (!confirm("Leave this group? You can rejoin anytime.")) return;
      setJoining(true);
      try {
        if (currentUser && group._dbId) {
          await fetch('/api/db', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'leave_group', payload: { userId: currentUser.id, groupId: group._dbId } }),
          });
          setIsMemberDB(false);
          setJoined(false);
        }
      } finally {
        setJoining(false);
      }
      return;
    }

    // Private group → send (or withdraw) a request instead of joining.
    if ((dbGroup as any)?.is_private && currentUser && group._dbId) {
      if (joinRequest === "pending") {
        if (!confirm("Withdraw your request to join?")) return;
        setJoining(true);
        try { await groupApi("cancel_join_request", { groupId: group._dbId }); setJoinRequest(null); }
        finally { setJoining(false); }
        return;
      }
      setJoining(true);
      try {
        const r = await groupApi("request_join_group", { groupId: group._dbId });
        if (r.error) { alert(r.error); return; }
        if (r.status === "member") { await loadGroupData(); return; }
        setJoinRequest("pending");
      } finally { setJoining(false); }
      return;
    }

    setJoining(true);
    try {
      if (currentUser && group._dbId) {
        await fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'join_group', payload: { userId: currentUser.id, groupId: group._dbId } }),
        });
        setIsMemberDB(true);

        // Auto-enroll in any active group goals
        try {
          const { data: activeGoals } = await supabase
            .from("group_challenges")
            .select("id")
            .eq("creator_group_id", group._dbId)
            .eq("is_group_goal", true)
            .eq("status", "active");

          if (activeGoals && activeGoals.length > 0) {
            // Insert member entries (ignore conflicts if already enrolled)
            await supabase.from("group_challenge_members").upsert(
              activeGoals.map((g:any) => ({
                challenge_id: g.id,
                user_id: currentUser.id,
                group_id: group._dbId,
                contribution: 0,
              })),
              { onConflict: "challenge_id,user_id", ignoreDuplicates: true }
            );
          }
        } catch(e) { console.error("Goal auto-enroll error:", e); }
      }
      setJoined(true);
    } finally {
      setJoining(false);
    }
  }

  // ── Submit post ──
  // Allow either text alone OR text + media OR media alone (text optional when media attached).
  async function submitPost() {
    const hasContent = postContent.trim().length > 0;
    const hasPhoto = !!postPhotoDataUrl;
    const hasVideo = !!postVideoFile;
    if ((!hasContent && !hasPhoto && !hasVideo) || postSubmitting) return;
    setPostSubmitting(true);
    try {
      // Upload media first (if any). If upload fails, show alert and abort —
      // we don't want to silently post text-only when the user attached media.
      let mediaUrl: string | null = null;
      let mediaType: 'photo' | 'video' | null = null;
      if (hasVideo && postVideoFile) {
        // Videos: direct-to-Supabase upload. Path MUST start with the user's UUID
        // for the RLS policy to allow the write. See lib/migration-posts-bucket-rls.sql.
        const ext = postVideoFile.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() || 'mp4';
        const path = `${currentUser?.id}/group-posts/${group._dbId || 'mock'}/${Date.now()}.${ext}`;
        mediaUrl = await uploadPhotoDirect(postVideoFile, 'posts', path);
        if (!mediaUrl) {
          alert("Video upload failed. Try again or remove the video.");
          setPostSubmitting(false);
          return;
        }
        mediaType = 'video';
      } else if (hasPhoto && postPhotoDataUrl) {
        // Images: keep using /api/upload — compressed JPEGs are tiny.
        const path = `${currentUser?.id}/group-posts/${group._dbId || 'mock'}/${Date.now()}.jpg`;
        mediaUrl = await uploadPhoto(postPhotoDataUrl, 'posts', path);
        if (!mediaUrl) {
          alert("Photo upload failed. Try again or remove the photo.");
          setPostSubmitting(false);
          return;
        }
        mediaType = 'photo';
      }

      if (currentUser && group._dbId) {
        const res = await fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create_group_post', payload: { userId: currentUser.id, groupId: group._dbId, content: postContent || '', media_url: mediaUrl, media_type: mediaType } }),
        });
        const data = await res.json();
        if (data.post) {
          // Push the raw API row into dbPosts. The allPosts mapping above
          // already knows how to extract user.full_name + user.avatar_url
          // from this shape — previously we were pre-mapping into a flat
          // object that lost the user data, causing posts to render as
          // "Unknown" with no avatar.
          setDbPosts(prev => [data.post, ...prev]);
        }
      } else {
        // Mock add (no DB) — used when group isn't a DB-backed group
        setDbPosts(prev => [{
          id: String(Date.now()),
          content: postContent,
          likes_count: 0,
          media_url: mediaUrl,
          media_type: mediaType,
          created_at: new Date().toISOString(),
          user: {
            id: currentUser?.id,
            full_name: (currentUser as any)?.profile?.full_name || (currentUser as any)?.profile?.username || 'You',
            username: (currentUser as any)?.profile?.username || 'you',
            avatar_url: (currentUser as any)?.profile?.avatar_url || null,
          },
        }, ...prev]);
      }
      setPostContent("");
      setPostPhotoDataUrl(null);
      if (postVideoPreviewUrl) URL.revokeObjectURL(postVideoPreviewUrl);
      setPostVideoFile(null);
      setPostVideoPreviewUrl(null);
      if (postPhotoInputRef.current) postPhotoInputRef.current.value = "";
    } finally {
      setPostSubmitting(false);
    }
  }

  // Pick + compress + preview a photo for the next post.
  async function onPickPostPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;

    // Branch: video files skip compression and go straight through. We use a
    // blob URL for the preview so the UI doesn't have to read the whole video
    // into a base64 string. Cap at 50MB — the Supabase free-tier per-file limit.
    if (f.type.startsWith("video/")) {
      if (f.size > 50 * 1024 * 1024) {
        alert(`That video is too large (${(f.size / 1024 / 1024).toFixed(1)}MB). Max 50MB. Trim it down or use a shorter clip.`);
        return;
      }
      // Clear any prior photo so the preview shows the new video instead
      setPostPhotoDataUrl(null);
      // Revoke any previous blob URL to avoid leaking
      if (postVideoPreviewUrl) URL.revokeObjectURL(postVideoPreviewUrl);
      const blobUrl = URL.createObjectURL(f);
      setPostVideoFile(f);
      setPostVideoPreviewUrl(blobUrl);
      return;
    }

    try {
      // Clear video state if user is replacing with a photo
      if (postVideoPreviewUrl) URL.revokeObjectURL(postVideoPreviewUrl);
      setPostVideoFile(null);
      setPostVideoPreviewUrl(null);
      // compressImage returns a File; convert to data URL for preview
      const compressed = await compressImage(f, 1600, 0.82);
      const reader = new FileReader();
      reader.onload = () => setPostPhotoDataUrl(typeof reader.result === 'string' ? reader.result : null);
      reader.readAsDataURL(compressed);
    } catch (err) {
      console.error("Photo compress error:", err);
      alert("Couldn't process that photo. Try a different one.");
    }
  }

  // ── Submit event ──
  async function submitEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!eventForm.name.trim() || eventSubmitting) return;
    setEventSubmitting(true);
    try {
      if (currentUser && group._dbId) {
        const eventDate = eventForm.date && eventForm.time ? new Date(`${eventForm.date}T${eventForm.time}`).toISOString() : null;
        const res = await fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create_group_event', payload: { userId: currentUser.id, groupId: group._dbId, name: eventForm.name, description: eventForm.description, event_date: eventDate, location: eventForm.location, price: eventForm.price, emoji: eventForm.emoji } }),
        });
        const data = await res.json();
        if (data.event) setDbEvents(prev => [...prev, data.event]);
      }
      setShowEventModal(false);
      setEventForm({ name:'', description:'', date:'', time:'', location:'', price:'Free', emoji:'📅' });
    } finally {
      setEventSubmitting(false);
    }
  }

  // ── Submit challenge ──
  async function submitChallenge(e: React.FormEvent) {
    e.preventDefault();
    // metric_label is always required (either user-typed for custom, or auto-filled from catalog)
    if (!challengeForm.name.trim() || !challengeForm.metric_label.trim() || challengeSubmitting) return;
    setChallengeSubmitting(true);
    try {
      if (currentUser && group._dbId) {
        const res = await fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create_challenge', payload: { userId: currentUser.id, groupId: group._dbId, ...challengeForm, deadline: challengeForm.deadline || null } }),
        });
        const data = await res.json();
        if (data.challenge) setDbChallenges(prev => [...prev, data.challenge]);
      }
      setShowChallengeModal(false);
      setChallengeForm({ name:'', description:'', emoji:'🏆', metric_key:'', metric_label:'', metric_unit:'', difficulty:'Medium', deadline:'' });
    } finally {
      setChallengeSubmitting(false);
    }
  }

  // ── Join challenge ──
  async function handleJoinChallenge(ch: any) {
    const chId = ch.id;
    if (joinedChallenges[chId] || joinedChallengeIdsDB.includes(chId)) return;
    setJoinedChallenges(p => ({...p,[chId]:true}));
    if (currentUser && group._dbId) {
      await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'join_challenge', payload: { userId: currentUser.id, challengeId: chId, groupId: group._dbId } }),
      });
      setJoinedChallengeIdsDB(prev => [...prev, chId]);
    }
  }

  // ── Log progress ──
  async function submitLogProgress() {
    if (!logValue || logSubmitting || !logProgressChallenge) return;
    setLogSubmitting(true);
    try {
      if (currentUser && group._dbId) {
        const res = await fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'log_challenge_progress', payload: { userId: currentUser.id, challengeId: logProgressChallenge.id, groupId: group._dbId, value: Number(logValue), note: logNote } }),
        });
        const data = await res.json();
        if (data.newScore !== undefined) {
          setChallengeScores(p => ({...p,[logProgressChallenge.id]:data.newScore}));
        }
      }
      setLogProgressChallenge(null);
      setLogValue('');
      setLogNote('');
      // Refresh leaderboard
      if (group._dbId) {
        const lbRes = await fetch(`/api/db?action=get_leaderboard&groupId=${group._dbId}`);
        const lbData = await lbRes.json();
        setDbLeaderboard(lbData.leaderboard || []);
      }
    } finally {
      setLogSubmitting(false);
    }
  }

  // Media picker for notes — branches the same way posts do (photo gets
  // compressed to a data URL, video kept as File + blob URL for preview).
  async function onPickNoteMedia(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.type.startsWith("video/")) {
      if (f.size > 50 * 1024 * 1024) {
        alert(`That video is too large (${(f.size / 1024 / 1024).toFixed(1)}MB). Max 50MB. Trim it down or use a shorter clip.`);
        return;
      }
      setNotePhotoDataUrl(null);
      if (noteVideoPreviewUrl) URL.revokeObjectURL(noteVideoPreviewUrl);
      const blobUrl = URL.createObjectURL(f);
      setNoteVideoFile(f);
      setNoteVideoPreviewUrl(blobUrl);
      return;
    }
    try {
      if (noteVideoPreviewUrl) URL.revokeObjectURL(noteVideoPreviewUrl);
      setNoteVideoFile(null);
      setNoteVideoPreviewUrl(null);
      const compressed = await compressImage(f, 1600, 0.82);
      const reader = new FileReader();
      reader.onload = () => setNotePhotoDataUrl(typeof reader.result === 'string' ? reader.result : null);
      reader.readAsDataURL(compressed);
    } catch (err) {
      console.error("Note photo compress error:", err);
      alert("Couldn't process that photo. Try a different one.");
    }
  }

  // ── Submit note ──
  async function submitNote() {
    const text = noteText.trim();
    const hasPhoto = !!notePhotoDataUrl;
    const hasVideo = !!noteVideoFile;
    // Allow note with only media (no text) — useful for sharing a quick clip
    // or photo without forcing a caption.
    if (!text && !hasPhoto && !hasVideo) return;
    if (noteSubmitting) return;
    setNoteSubmitting(true);

    // ALWAYS add locally first for instant feedback. Local note carries the
    // preview URL so the user sees their media in the feed immediately even
    // before the DB roundtrip finishes.
    const localId = String(Date.now());
    const localMediaUrl = hasVideo ? noteVideoPreviewUrl : notePhotoDataUrl;
    const localMediaType: 'photo' | 'video' | null = hasVideo ? 'video' : hasPhoto ? 'photo' : null;
    const newLocal = {
      id: localId,
      user: "You",
      avatar: (currentUser?.email || currentUser?.user_metadata?.full_name || 'Y').slice(0,2).toUpperCase(),
      time: "Just now",
      category: noteCategory,
      content: text,
      likes: 0,
      media_url: localMediaUrl,
      media_type: localMediaType,
    };
    setLocalNotes(prev => [...prev, newLocal]);

    // Snapshot the media we need to upload, then clear inputs immediately so
    // the form resets without making the user wait for the upload.
    const photoToUpload = notePhotoDataUrl;
    const videoToUpload = noteVideoFile;
    setNoteText("");
    setNotePhotoDataUrl(null);
    setNoteVideoFile(null);
    if (noteVideoPreviewUrl) {
      URL.revokeObjectURL(noteVideoPreviewUrl);
      setNoteVideoPreviewUrl(null);
    }
    if (noteMediaInputRef.current) noteMediaInputRef.current.value = "";

    try {
      // Upload media if present. If upload fails, the local note stays
      // visible so the user isn't blocked, and we don't try to persist.
      let mediaUrl: string | null = null;
      let mediaType: 'photo' | 'video' | null = null;
      if (videoToUpload) {
        // Direct-to-Supabase. Path starts with the user UUID for RLS — see
        // lib/migration-posts-bucket-rls.sql.
        const ext = videoToUpload.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() || 'mp4';
        const path = `${currentUser?.id}/group-notes/${group._dbId || 'mock'}/${Date.now()}.${ext}`;
        mediaUrl = await uploadPhotoDirect(videoToUpload, 'posts', path);
        mediaType = mediaUrl ? 'video' : null;
      } else if (photoToUpload) {
        const path = `${currentUser?.id}/group-notes/${group._dbId || 'mock'}/${Date.now()}.jpg`;
        mediaUrl = await uploadPhoto(photoToUpload, 'posts', path);
        mediaType = mediaUrl ? 'photo' : null;
      }

      // Try to persist to DB in background
      if (currentUser && group._dbId) {
        const res = await fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create_community_note', payload: { userId: currentUser.id, groupId: group._dbId, content: text, category: noteCategory, media_url: mediaUrl, media_type: mediaType } }),
        });
        const data = await res.json();
        if (data.note) {
          // Replace local note with DB note (now with persisted media URL)
          const n = data.note;
          setLocalNotes(prev => prev.filter(ln => ln.id !== localId));
          setDbNotes(prev => [{
            id: n.id,
            user: { full_name: n.user?.full_name, username: n.user?.username, avatar_url: n.user?.avatar_url },
            created_at: n.created_at,
            category: n.category,
            content: n.content,
            likes_count: 0,
            media_url: n.media_url,
            media_type: n.media_type,
          }, ...prev]);
        }
      }
    } catch {
      // Keep the local note so the user's content isn't lost
    } finally {
      setNoteSubmitting(false);
    }
  }

  function togglePostLike(postId: string, baseLikes: number) {
    setLikedPosts(p => ({ ...p, [postId]: !p[postId] }));
    setPostLikes(p => ({ ...p, [postId]: likedPosts[postId] ? baseLikes : baseLikes + 1 }));
  }

  /** Share or copy a link to this group. Native share sheet on mobile,
   *  clipboard fallback on desktop. Was previously clipboard-only.
   *  Builds URL from window.location.origin so it works on prod and
   *  preview deployments without baking the domain in. Delegates to
   *  the universal share helper. */
  async function shareGroup() {
    if (typeof window === 'undefined') return;
    await shareWithToast(
      {
        url: window.location.href,
        title: `${group?.name || "Group"} on Livelee`,
        text: `Check out ${group?.name || "this group"} on Livelee`,
      },
      setShareCopied
    );
  }

  function submitPostComment(postId: string) {
    const text = postCommentInputs[postId]?.trim();
    if (!text) return;
    const initials = (currentUser?.email || 'Y').slice(0, 2).toUpperCase();
    setPostComments(prev => ({
      ...prev,
      [postId]: [...(prev[postId] || []), { user: 'You', avatar: initials, text, time: 'Just now' }],
    }));
    setPostCommentInputs(prev => ({ ...prev, [postId]: '' }));
  }

  async function handleDeleteGroup() {
    if (!group._dbId || !currentUser) return;
    setDeleting(true);
    try {
      const res = await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_group', payload: { userId: currentUser.id, groupId: group._dbId } }),
      });
      const data = await res.json();
      if (!data.error) {
        router.push('/connect');
      }
    } finally {
      setDeleting(false);
      setDeleteConfirm(false);
    }
  }

  // Resize an image File to a canvas at the given dimensions, return a new Blob.
  // Uses object-fit: cover behavior — fills the box, crops overflow, no distortion.
  async function resizeImageFile(file: File, targetW: number, targetH: number): Promise<Blob | null> {
    return new Promise(resolve => {
      const objectUrl = URL.createObjectURL(file);
      const img = new window.Image();
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext("2d");
          if (!ctx) { URL.revokeObjectURL(objectUrl); resolve(null); return; }

          // Fill the target box, cropping to maintain aspect ratio (object-fit: cover)
          const srcRatio = img.naturalWidth / img.naturalHeight;
          const dstRatio = targetW / targetH;
          let sx = 0, sy = 0, sW = img.naturalWidth, sH = img.naturalHeight;
          if (srcRatio > dstRatio) {
            // source is wider than dest — crop sides
            sW = img.naturalHeight * dstRatio;
            sx = (img.naturalWidth - sW) / 2;
          } else {
            // source is taller than dest — crop top/bottom
            sH = img.naturalWidth / dstRatio;
            sy = (img.naturalHeight - sH) / 2;
          }

          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, sx, sy, sW, sH, 0, 0, targetW, targetH);

          canvas.toBlob(blob => {
            URL.revokeObjectURL(objectUrl);
            resolve(blob);
          }, "image/jpeg", 0.9);
        } catch {
          URL.revokeObjectURL(objectUrl);
          resolve(null);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(objectUrl); resolve(null); };
      img.src = objectUrl;
    });
  }

  async function handleBannerUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !group._dbId) return;
    setBannerUploading(true);
    try {
      // Auto-resize to a standard banner size (1600×600).
      // This way every banner has consistent dimensions regardless of source image.
      const resizedBlob = await resizeImageFile(file, 1600, 600);
      const uploadBody: Blob = resizedBlob ?? file; // fall back to raw file if canvas fails

      // Always save as .jpg since we're outputting JPEG from the canvas
      const path = `groups/${group._dbId}/banner.jpg`;
      const { error: uploadError } = await supabase.storage.from('activity').upload(path, uploadBody, {
        upsert: true,
        contentType: "image/jpeg",
      });
      if (uploadError) {
        console.error('Banner upload error:', uploadError);
        // Surface the actual error so we can debug — RLS policy, size limit, etc.
        alert(`Upload failed: ${uploadError.message || JSON.stringify(uploadError)}`);
        setBannerUploading(false);
        return;
      }
      const { data: { publicUrl } } = supabase.storage.from('activity').getPublicUrl(path);
      // Append a timestamp to bust the browser cache when a new banner replaces an old one
      const cacheBustedUrl = `${publicUrl}?t=${Date.now()}`;
      const dbRes = await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_group_banner', payload: { groupId: group._dbId, bannerUrl: cacheBustedUrl, userId: currentUser?.id || null } }),
      });
      const dbData = await dbRes.json().catch(() => ({}));
      if (dbData?.error) {
        console.error('DB update error:', dbData.error);
        alert(`Saved image but couldn't update group: ${dbData.error}`);
      }
      await loadGroupData();
    } catch (err: any) {
      console.error('Banner upload failed:', err);
      alert(`Banner upload error: ${err?.message || String(err)}`);
    } finally {
      setBannerUploading(false);
      e.target.value = ""; // allow re-selecting the same file
    }
  }

  function submitNoteReply(noteId: string) {
    const text = noteReplyInputs[noteId]?.trim();
    if (!text) return;
    const initials = (currentUser?.email || 'Y').slice(0, 2).toUpperCase();
    setNoteReplies(prev => ({
      ...prev,
      [noteId]: [...(prev[noteId] || []), { user: 'You', avatar: initials, text, time: 'Just now' }],
    }));
    setNoteReplyInputs(prev => ({ ...prev, [noteId]: '' }));
  }

  return (
    <div style={{ background:C.bg, minHeight:"100vh", paddingBottom:80, overflowX:"hidden", maxWidth:"100vw" }}>
      <style jsx global>{`
        .groups-desktop-sidebar { display: block; }
        .groups-mobile-tab-content { display: none; }
        @media (max-width: 767px) {
          .groups-layout {
            flex-direction: column !important;
            padding: 0 !important;
            gap: 0 !important;
            max-width: 100vw !important;
            overflow-x: hidden !important;
          }
          .groups-layout > * { max-width: 100% !important; }
          .groups-left { padding: 12px !important; width: 100% !important; box-sizing: border-box !important; }
          .groups-desktop-sidebar { display: none !important; }
          .groups-mobile-tab-content { display: block; }
          .groups-action-bar { flex-wrap: wrap !important; gap: 8px !important; }
          .groups-action-bar button { font-size: 13px !important; padding: 10px 14px !important; }
          .groups-tabs button { font-size: 10px !important; padding: 7px 1px !important; }
          .group-hero-banner { height: 220px !important; }
        }
        @media (min-width: 768px) {
          .groups-mobile-tabs-extra { display: none !important; }
        }
      `}</style>

      {/* Preview as member / visitor (owners and admins) */}
      {realStaff && (
        <div style={{ position:"sticky", top:"var(--safe-top)", zIndex:60, display:"flex", justifyContent:"center", padding:"8px 12px", background: previewAs ? "#3A2A08" : "transparent", borderBottom: previewAs ? "1px solid #6B5A1E" : "none" }}>
          {previewAs ? (
            <div style={{ display:"flex", alignItems:"center", gap:12, flexWrap:"wrap", justifyContent:"center" }}>
              <span style={{ fontSize:13, fontWeight:800, color:"#FDE68A" }}>👁 Previewing as {previewAs === "member" ? "a member" : "someone who hasn't joined"}</span>
              <button onClick={() => setPreview(previewAs === "member" ? "visitor" : "member")} style={{ fontSize:12, fontWeight:800, padding:"7px 12px", borderRadius:10, border:"1px solid #6B5A1E", background:"transparent", color:"#FDE68A", cursor:"pointer", minHeight:36 }}>Switch to {previewAs === "member" ? "non-member" : "member"}</button>
              <button onClick={() => setPreview(null)} style={{ fontSize:12, fontWeight:900, padding:"7px 12px", borderRadius:10, border:"none", background:"#F5A623", color:"#1A1205", cursor:"pointer", minHeight:36 }}>Exit preview</button>
            </div>
          ) : (
            <div style={{ position:"relative", marginLeft:"auto" }}>
              <button onClick={() => setPreviewMenu(o => !o)} aria-expanded={previewMenu} style={{ fontSize:12, fontWeight:800, padding:"7px 12px", borderRadius:10, border:"1px solid #2A3A2A", background:"#141B17", color:"#9DB0A6", cursor:"pointer", minHeight:36 }}>👁 Preview as ▾</button>
              {previewMenu && (
                <div style={{ position:"absolute", right:0, top:"110%", background:"#141B17", border:"1px solid #2A3A2A", borderRadius:12, overflow:"hidden", minWidth:200, zIndex:70 }}>
                  <button onClick={() => setPreview("member")} style={{ display:"block", width:"100%", textAlign:"left", padding:"12px 14px", background:"transparent", border:"none", color:"#F0F0F0", fontSize:13, fontWeight:700, cursor:"pointer" }}>A member (no admin powers)</button>
                  <button onClick={() => setPreview("visitor")} style={{ display:"block", width:"100%", textAlign:"left", padding:"12px 14px", background:"transparent", border:"none", borderTop:"1px solid #2A3A2A", color:"#F0F0F0", fontSize:13, fontWeight:700, cursor:"pointer" }}>Someone who hasn't joined</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Old Create Event modal removed — "+ Event" button now links to /events/new?group_id=X */}

      {/* ── Create Group Goal Modal ── */}
      {showGoalModal && (
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.85)",zIndex:200,
          display:"flex",alignItems:"flex-end",justifyContent:"center"}}
          onClick={e=>{if(e.target===e.currentTarget)setShowGoalModal(false);}}>
          <div style={{background:"#111118",borderRadius:"24px 24px 0 0",width:"100%",
            maxWidth:560,maxHeight:"85vh",overflowY:"auto",padding:"24px 20px 48px"}}>
            <div style={{fontWeight:900,fontSize:20,color:"#F0F0F0",marginBottom:4}}>🎯 Set Group Goal</div>
            <div style={{fontSize:12,color:"#6B7280",marginBottom:20}}>Everyone in the group is automatically enrolled and works toward this together.</div>

            <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:5,textTransform:"uppercase" as const}}>Goal Title</label>
            <input value={goalForm.title} onChange={e=>setGoalForm(f=>({...f,title:e.target.value}))}
              placeholder="e.g. Run 100 miles this month"
              style={{width:"100%",background:"#0A0A0F",border:"1px solid #1B231E",borderRadius:10,
                padding:"10px 12px",fontSize:14,color:"#F0F0F0",outline:"none",
                boxSizing:"border-box" as const,marginBottom:14}}/>

            {/* Category selector — Fitness vs Wellness. Switching swaps the
                metric grid below. Default metric flips so the selected metric
                is always valid for the chosen category. */}
            <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:8,textTransform:"uppercase" as const}}>Category</label>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
              {([
                {key:"fitness" as const,  icon:"💪",label:"Fitness"},
                {key:"wellness" as const, icon:"🌿",label:"Wellness"},
              ]).map(c=>(
                <button key={c.key} onClick={()=>setGoalForm(f=>({
                  ...f,
                  category:c.key,
                  // Reset to a sensible default metric for the new category
                  metric: c.key === 'fitness' ? 'miles_run' : 'wellness_sessions',
                  target: 0,
                }))} style={{
                  padding:"12px 8px",borderRadius:10,cursor:"pointer",fontSize:13,fontWeight:800,
                  border:`1.5px solid ${goalForm.category===c.key?"#1F5F3F":"#1B231E"}`,
                  background:goalForm.category===c.key?"rgba(124,58,237,0.2)":"transparent",
                  color:goalForm.category===c.key?"#fff":"#6B7280",
                }}><span style={{fontSize:16,marginRight:6}}>{c.icon}</span>{c.label}</button>
              ))}
            </div>

            <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:8,textTransform:"uppercase" as const}}>What Are We Tracking?</label>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8,marginBottom:14}}>
              {/* Fitness metrics — keys match groupGoalSync.ts so auto-tracking
                  from activity_logs actually works. We renamed `miles_cycled`
                  → `miles_biked` and `total_workouts` → `workouts` to match
                  the sync lib (the old keys silently never tracked). */}
              {(goalForm.category === 'fitness' ? [
                {key:"miles_run",     icon:"🏃",label:"Miles Run"},
                {key:"miles_walked",  icon:"🚶",label:"Miles Walked"},
                {key:"miles_biked",   icon:"🚴",label:"Miles Biked"},
                {key:"miles_swum",    icon:"🏊",label:"Miles Swum"},
                {key:"runs",          icon:"🏃‍♂️",label:"Runs"},
                {key:"workouts",      icon:"💪",label:"Workouts"},
                {key:"lift_sessions", icon:"🏋️",label:"Lifts"},
                {key:"yoga_sessions", icon:"🧘‍♀️",label:"Yoga"},
                {key:"total_minutes", icon:"⏱️",label:"Minutes"},
              ] : [
                {key:"meditation_sessions", icon:"🧘",label:"Meditations"},
                {key:"cold_plunges",        icon:"❄️",label:"Cold Plunges"},
                {key:"sauna_sessions",      icon:"🔥",label:"Sauna"},
                {key:"wellness_sessions",   icon:"🌿",label:"Any Wellness"},
                {key:"nutrition_logs",      icon:"🥗",label:"Meals Logged"},
                {key:"total_minutes",       icon:"⏱️",label:"Minutes"},
              ]).map(m=>(
                <button key={m.key} onClick={()=>setGoalForm(f=>({...f,metric:m.key,target:0}))} style={{
                  padding:"10px 6px",borderRadius:10,cursor:"pointer",fontSize:11,fontWeight:700,
                  border:`1.5px solid ${goalForm.metric===m.key?"#1F5F3F":"#1B231E"}`,
                  background:goalForm.metric===m.key?"rgba(124,58,237,0.2)":"transparent",
                  color:goalForm.metric===m.key?"#fff":"#6B7280",
                }}><div style={{fontSize:20,marginBottom:3}}>{m.icon}</div>{m.label}</button>
              ))}
            </div>

            <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:5,textTransform:"uppercase" as const}}>
              {/* Unit hint adapts to the picked metric. */}
              Team Target {(()=>{
                const m = goalForm.metric;
                if (m.startsWith('miles_')) return '(miles)';
                if (m === 'total_minutes') return '(minutes)';
                if (m === 'workouts' || m === 'runs' || m === 'lift_sessions' || m === 'yoga_sessions') return '(sessions)';
                if (m === 'meditation_sessions' || m === 'cold_plunges' || m === 'sauna_sessions' || m === 'wellness_sessions') return '(sessions)';
                if (m === 'nutrition_logs') return '(meals)';
                return '';
              })()}
            </label>
            <input type="number" min="1" value={goalForm.target||""}
              onChange={e=>setGoalForm(f=>({...f,target:parseFloat(e.target.value)||0}))}
              placeholder="e.g. 100"
              style={{width:"100%",background:"#0A0A0F",border:"1px solid #1B231E",borderRadius:10,
                padding:"10px 12px",fontSize:14,color:"#F0F0F0",outline:"none",
                boxSizing:"border-box" as const,marginBottom:14}}/>

            <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:8,textTransform:"uppercase" as const}}>Duration</label>
            <div style={{display:"flex",gap:8,marginBottom:20,flexWrap:"wrap" as const}}>
              {[7,14,30,60].map(d=>(
                <button key={d} onClick={()=>setGoalForm(f=>({...f,duration_days:d}))} style={{
                  padding:"8px 16px",borderRadius:20,fontSize:13,fontWeight:700,cursor:"pointer",
                  border:`1px solid ${goalForm.duration_days===d?"#1F5F3F":"#1B231E"}`,
                  background:goalForm.duration_days===d?"#1B231E":"transparent",
                  color:goalForm.duration_days===d?"#fff":"#6B7280",
                }}>{d} days</button>
              ))}
            </div>

            <button onClick={createGroupGoal} disabled={goalSaving} style={{
              width:"100%",padding:"13px 0",borderRadius:14,border:"none",
              background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
              color:"#fff",fontWeight:800,fontSize:15,cursor:"pointer",
            }}>{goalSaving?"Setting Goal...":"🎯 Set Group Goal"}</button>
            <button onClick={()=>setShowGoalModal(false)} style={{
              width:"100%",marginTop:10,padding:"11px 0",borderRadius:14,
              border:"1px solid #1B231E",background:"transparent",
              color:"#6B7280",fontWeight:700,fontSize:14,cursor:"pointer",
            }}>Cancel</button>
          </div>
        </div>
      )}

      {/* ── Create Challenge Modal ── */}
      {showChallengeModal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.6)", zIndex:1000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }} onClick={() => setShowChallengeModal(false)}>
          <div style={{ background:"#161D19", borderRadius:24, border:"1px solid #232C27", width:"100%", maxWidth:460, padding:"24px", maxHeight:"90vh", overflowY:"auto" }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight:900, fontSize:16, color:"#E2E8F0", marginBottom:16 }}>⚡ Create Challenge</div>
            <form onSubmit={submitChallenge}>
              {/* Emoji */}
              <div style={{ marginBottom:12 }}>
                <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>Emoji</label>
                <div style={{ display:"flex", flexWrap:"wrap", gap:5 }}>
                  {["🏆","🔥","⚡","🌱","💪","🏅","🤸","🎯","🌅","💀","🥇","🚀"].map(em => (
                    <button key={em} type="button" onClick={() => setChallengeForm(p=>({...p,emoji:em}))}
                      style={{ width:36, height:36, borderRadius:8, border:`2px solid ${challengeForm.emoji===em?"#1F5F3F":"#232C27"}`, background:challengeForm.emoji===em?"rgba(124,58,237,0.2)":"transparent", fontSize:18, cursor:"pointer" }}>
                      {em}
                    </button>
                  ))}
                </div>
              </div>
              {/* Name + Description — always free-text */}
              {[
                { label:"Challenge Name *", key:"name", placeholder:"e.g. 30 Day Workout Streak" },
                { label:"Description", key:"description", placeholder:"What's this challenge about?" },
              ].map(f => (
                <div key={f.key} style={{ marginBottom:12 }}>
                  <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>{f.label}</label>
                  <input value={(challengeForm as any)[f.key]} onChange={e => setChallengeForm(p=>({...p,[f.key]:e.target.value}))} placeholder={f.placeholder}
                    style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"9px 12px", fontSize:13, color:"#E2E8F0", outline:"none", fontFamily:"inherit", boxSizing:"border-box" }} />
                </div>
              ))}

              {/* ── Metric picker — dropdown of auto-tracked metrics + custom option ── */}
              {/* Picking an auto-tracked metric fills in metric_label/metric_unit so those */}
              {/* fields aren't needed — that's why we only show them when "custom" is picked. */}
              <div style={{ marginBottom:12 }}>
                <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>What to Track *</label>
                <select
                  value={challengeForm.metric_key || ""}
                  onChange={e => {
                    const key = e.target.value;
                    if (key === "") {
                      // Custom (manual) → clear key, let user fill free-text fields
                      setChallengeForm(p => ({ ...p, metric_key: "", metric_label: "", metric_unit: "" }));
                    } else {
                      // Auto-tracked → auto-fill label and unit from catalog
                      const metric = TRACKED_METRICS.find(m => m.key === key);
                      setChallengeForm(p => ({
                        ...p,
                        metric_key: key,
                        metric_label: metric?.label || "",
                        metric_unit: metric?.unit || "",
                      }));
                    }
                  }}
                  style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"9px 12px", fontSize:13, color:"#E2E8F0", outline:"none", fontFamily:"inherit" }}>
                  <option value="">📝 Custom (manual logging)</option>
                  {Object.entries(metricsByCategory()).map(([cat, metrics]) => (
                    <optgroup key={cat} label={`⚡ ${cat.charAt(0).toUpperCase() + cat.slice(1)}`}>
                      {metrics.map(m => (
                        <option key={m.key} value={m.key}>{m.emoji}  {m.label} ({m.unit})</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <div style={{ fontSize:11, color:"#8892A4", marginTop:6, lineHeight:1.4 }}>
                  {challengeForm.metric_key
                    ? "⚡ Auto-tracked from members' activity logs — no manual logging needed."
                    : "📝 Members log their own progress with the built-in logger."}
                </div>
              </div>

              {/* Only shown for custom (manual) challenges — auto-tracked ones get these from the catalog */}
              {!challengeForm.metric_key && (
                <>
                  <div style={{ marginBottom:12 }}>
                    <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>Metric Label *</label>
                    <input value={challengeForm.metric_label} onChange={e => setChallengeForm(p=>({...p,metric_label:e.target.value}))} placeholder="e.g. Acts of Service, Journal Entries"
                      style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"9px 12px", fontSize:13, color:"#E2E8F0", outline:"none", fontFamily:"inherit", boxSizing:"border-box" }} />
                  </div>
                  <div style={{ marginBottom:12 }}>
                    <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>Unit (optional)</label>
                    <input value={challengeForm.metric_unit} onChange={e => setChallengeForm(p=>({...p,metric_unit:e.target.value}))} placeholder="e.g. entries, acts, hours"
                      style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"9px 12px", fontSize:13, color:"#E2E8F0", outline:"none", fontFamily:"inherit", boxSizing:"border-box" }} />
                  </div>
                </>
              )}
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:12 }}>
                <div>
                  <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>Difficulty</label>
                  <select value={challengeForm.difficulty} onChange={e => setChallengeForm(p=>({...p,difficulty:e.target.value}))}
                    style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"9px 12px", fontSize:13, color:"#E2E8F0", outline:"none", fontFamily:"inherit" }}>
                    {["Beginner","Medium","Hard","Elite"].map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>Deadline</label>
                  <input type="date" value={challengeForm.deadline} onChange={e => setChallengeForm(p=>({...p,deadline:e.target.value}))}
                    style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"9px 12px", fontSize:13, color:"#E2E8F0", outline:"none", fontFamily:"inherit", boxSizing:"border-box" }} />
                </div>
              </div>
              <div style={{ display:"flex", gap:10 }}>
                <button type="button" onClick={() => setShowChallengeModal(false)} style={{ flex:1, padding:"10px", borderRadius:10, border:"1px solid #232C27", background:"transparent", color:"#8892A4", fontWeight:700, cursor:"pointer" }}>Cancel</button>
                <button type="submit" disabled={challengeSubmitting} style={{ flex:2, padding:"10px", borderRadius:10, border:"none", background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)", color:"#fff", fontWeight:800, fontSize:13, cursor:"pointer", opacity:challengeSubmitting?0.7:1 }}>
                  {challengeSubmitting ? "Creating..." : "Create Challenge"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Log Progress Modal ── */}
      {logProgressChallenge && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.6)", zIndex:1000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }} onClick={() => setLogProgressChallenge(null)}>
          <div style={{ background:"#161D19", borderRadius:24, border:"1px solid #232C27", width:"100%", maxWidth:360, padding:"24px" }} onClick={e => e.stopPropagation()}>
            <div style={{ fontWeight:900, fontSize:16, color:"#E2E8F0", marginBottom:4 }}>📊 Log Progress</div>
            <div style={{ fontSize:12, color:"#8892A4", marginBottom:16 }}>Challenge: {logProgressChallenge.name}</div>
            <div style={{ marginBottom:12 }}>
              <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>Add {logProgressChallenge.metric_label || logProgressChallenge.metric_label || 'Progress'} {logProgressChallenge.metric_unit ? `(${logProgressChallenge.metric_unit})` : ''}</label>
              <input type="number" min="0" step="any" value={logValue} onChange={e => setLogValue(e.target.value)} placeholder="0"
                style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"10px 12px", fontSize:18, color:"#E2E8F0", outline:"none", fontFamily:"inherit", fontWeight:800, textAlign:"center", boxSizing:"border-box" }} />
            </div>
            <div style={{ marginBottom:16 }}>
              <label style={{ fontSize:11, color:"#8892A4", fontWeight:700, display:"block", marginBottom:5 }}>Note (optional)</label>
              <input value={logNote} onChange={e => setLogNote(e.target.value)} placeholder="e.g. Morning workout, felt great!"
                style={{ width:"100%", background:"#1B231E", border:"1px solid #232C27", borderRadius:10, padding:"9px 12px", fontSize:13, color:"#E2E8F0", outline:"none", fontFamily:"inherit", boxSizing:"border-box" }} />
            </div>
            {challengeScores[logProgressChallenge.id] !== undefined && (
              <div style={{ textAlign:"center", fontSize:12, color:"#8892A4", marginBottom:12 }}>
                Current score: <strong style={{ color:catColor }}>{challengeScores[logProgressChallenge.id]}</strong> {logProgressChallenge.metric_unit || ''}
              </div>
            )}
            <div style={{ display:"flex", gap:10 }}>
              <button onClick={() => setLogProgressChallenge(null)} style={{ flex:1, padding:"10px", borderRadius:10, border:"1px solid #232C27", background:"transparent", color:"#8892A4", fontWeight:700, cursor:"pointer" }}>Cancel</button>
              <button onClick={submitLogProgress} disabled={!logValue || logSubmitting} style={{ flex:2, padding:"10px", borderRadius:10, border:"none", background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)", color:"#fff", fontWeight:800, fontSize:13, cursor:"pointer", opacity:(!logValue||logSubmitting)?0.5:1 }}>
                {logSubmitting ? "Saving..." : "Log Progress 💪"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete Confirm Modal ── */}
      {deleteConfirm && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.6)", zIndex:1001, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:"#161D19", borderRadius:20, padding:"28px 24px", maxWidth:380, width:"100%", textAlign:"center", border:"1px solid #232C27" }}>
            <div style={{ fontSize:36, marginBottom:12 }}>🗑️</div>
            <div style={{ fontWeight:900, fontSize:18, color:"#F0F0F0", marginBottom:8 }}>Delete this group?</div>
            <div style={{ fontSize:13, color:"#9CA3AF", marginBottom:20 }}>This will permanently delete the group and all its posts, events, and challenges. This cannot be undone.</div>
            <div style={{ display:"flex", gap:10 }}>
              <button onClick={() => setDeleteConfirm(false)} style={{ flex:1, padding:"12px", borderRadius:12, border:`1.5px solid #2A3A2A`, background:"transparent", color:"#9CA3AF", fontWeight:700, cursor:"pointer" }}>Cancel</button>
              <button onClick={handleDeleteGroup} disabled={deleting} style={{ flex:1, padding:"12px", borderRadius:12, border:"none", background:"#EF4444", color:"#fff", fontWeight:800, cursor:"pointer", opacity:deleting?0.7:1 }}>
                {deleting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── All members sheet (search + scroll) ── */}
      {showMembers && (() => {
        const q = memberQuery.trim().toLowerCase();
        const filteredMembers = q ? displayMembers.filter((m:any) => (m.name||"").toLowerCase().includes(q) || (m.username||"").toLowerCase().includes(q)) : displayMembers;
        return (
          <div onClick={() => { setShowMembers(false); setMemberQuery(""); }} style={{ position:"fixed", inset:0, zIndex:9000, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", padding:12 }}>
            <div onClick={e => e.stopPropagation()} role="dialog" aria-label="All members" style={{ background:C.bg, border:`1px solid ${C.darkBorder}`, borderRadius:22, width:"100%", maxWidth:520, maxHeight:"90vh", display:"flex", flexDirection:"column", overflow:"hidden" }}>
              <div style={{ padding:"14px 16px 10px", borderBottom:`1px solid ${C.darkBorder}`, flexShrink:0 }}>
                <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:10 }}>
                  <div>
                    <div style={{ fontWeight:900, fontSize:17, color:C.text }}>👥 Members</div>
                    <div style={{ fontSize:12, color:C.sub }}>{displayMembers.length} total{isOwnerOrMod ? " · tap ⋯ to manage" : ""}</div>
                  </div>
                  <button onClick={() => { setShowMembers(false); setMemberQuery(""); }} aria-label="Close" style={{ width:36, height:36, borderRadius:"50%", border:"none", background:"#232C27", color:C.text, fontSize:18, cursor:"pointer" }}>×</button>
                </div>
                <input autoFocus value={memberQuery} onChange={e => setMemberQuery(e.target.value)} placeholder="Search members…"
                  style={{ width:"100%", boxSizing:"border-box", padding:"11px 14px", borderRadius:12, border:`1.5px solid ${C.darkBorder}`, background:C.white, color:C.text, fontSize:14, outline:"none" }} />
              </div>
              <div style={{ overflowY:"auto", padding:"12px 14px" }}>
                {filteredMembers.length === 0 && <div style={{ textAlign:"center", color:C.sub, fontSize:13, padding:"24px 0" }}>No members match “{memberQuery}”</div>}
              {filteredMembers.map((m:any, i:number) => {
                // Show the action kebab only when the current user is owner/mod
                // AND the target row isn't (a) themselves or (b) the group owner.
                const canManageThis = isOwnerOrMod && !m.isYou && m.roleRaw !== 'owner';
                const menuOpen = memberActionsFor === m.userId;
                return (
                  <div key={i} style={{ background:C.white, borderRadius:14, border:`2px solid ${C.blueMid}`, marginBottom:10, padding:"14px 16px", display:"flex", alignItems:"center", gap:12, position:"relative" }}>
                    {/* Tapping the body navigates to profile */}
                    <div onClick={() => { const h = profileHref(m.username, m.userId); if (h) router.push(h); }}
                      onMouseEnter={() => m.username && router.prefetch(`/profile/${m.username}`)}
                      onPointerEnter={() => m.username && router.prefetch(`/profile/${m.username}`)}
                      style={{ display:"flex", alignItems:"center", gap:12, flex:1, minWidth:0, cursor:"pointer" }}>
                      <div style={{ width:14, fontSize:11, fontWeight:900, color:C.sub, flexShrink:0, textAlign:"center" }}>#{m.rank}</div>
                      <div style={{ width:44, height:44, borderRadius:"50%", background:`linear-gradient(135deg,${catColor},${catColor}AA)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:14, fontWeight:900, color:"#fff", flexShrink:0, overflow:"hidden" }}>{m.avatarUrl ? <img src={m.avatarUrl} loading="lazy" decoding="async" alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/> : m.avatar}</div>
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontWeight:800, fontSize:14, color:C.text }}>{m.name}</div>
                        <div style={{ fontSize:11, color:m.role==="Organizer"||m.role==="Moderator"?catColor:C.sub, fontWeight:m.role==="Organizer"?700:400 }}>{m.role}</div>
                      </div>
                      {m.points > 0 && <div style={{ fontSize:13, fontWeight:800, color:catColor, flexShrink:0 }}>{m.points?.toLocaleString()} pts</div>}
                    </div>
                    {/* Owner/mod-only kebab button. Sits at the row's right edge. */}
                    {canManageThis && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setMemberActionsFor(menuOpen ? null : m.userId); }}
                        aria-label="Member actions"
                        style={{ width:32, height:32, borderRadius:8, border:`1px solid ${C.blueMid}`, background:"transparent", color:C.text, fontWeight:900, fontSize:16, cursor:"pointer", flexShrink:0, lineHeight:1 }}
                      >⋯</button>
                    )}
                    {/* Floating action menu — promote/demote/kick. Renders to the
                        right edge below the button. Click-away backdrop closes it. */}
                    {menuOpen && (
                      <>
                        <div onClick={() => setMemberActionsFor(null)} style={{ position:"fixed", inset:0, zIndex:40 }}/>
                        <div style={{ position:"absolute", right:8, top:60, zIndex:41, background:"#161D19", border:`1px solid #232C27`, borderRadius:12, padding:6, minWidth:180, boxShadow:"0 10px 30px rgba(0,0,0,0.6)" }}>
                          {m.roleRaw === 'member' && (
                            <button disabled={memberActionBusy} onClick={(e) => { e.stopPropagation(); setMemberRole(m.userId, 'moderator'); }}
                              style={{ display:"block", width:"100%", padding:"9px 12px", background:"transparent", border:"none", borderRadius:8, color:"#E2E8F0", fontSize:13, fontWeight:600, textAlign:"left", cursor: memberActionBusy ? "wait" : "pointer" }}>
                              ⬆️ Promote to moderator
                            </button>
                          )}
                          {m.roleRaw === 'moderator' && (
                            <button disabled={memberActionBusy} onClick={(e) => { e.stopPropagation(); setMemberRole(m.userId, 'member'); }}
                              style={{ display:"block", width:"100%", padding:"9px 12px", background:"transparent", border:"none", borderRadius:8, color:"#E2E8F0", fontSize:13, fontWeight:600, textAlign:"left", cursor: memberActionBusy ? "wait" : "pointer" }}>
                              ⬇️ Demote to member
                            </button>
                          )}
                          <button disabled={memberActionBusy} onClick={(e) => { e.stopPropagation(); kickMember(m.userId, m.name); }}
                            style={{ display:"block", width:"100%", padding:"9px 12px", background:"transparent", border:"none", borderRadius:8, color:"#FCA5A5", fontSize:13, fontWeight:600, textAlign:"left", cursor: memberActionBusy ? "wait" : "pointer" }}>
                            🚫 Remove from group
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}

              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Group inbox (owner / moderators) ── */}
      {inboxOpen && (
        <div onClick={() => setInboxOpen(false)} style={{ position:"fixed", inset:0, zIndex:9500, background:"rgba(0,0,0,0.7)", display:"flex", alignItems:"center", justifyContent:"center", padding:12 }}>
          <div onClick={e => e.stopPropagation()} role="dialog" aria-label="Group inbox"
            style={{ background:"#161D19", border:"1px solid #232C27", borderRadius:22, width:"100%", maxWidth:520, maxHeight:"88vh", display:"flex", flexDirection:"column", overflow:"hidden" }}>
            <div style={{ display:"flex", alignItems:"center", gap:10, padding:"14px 16px", borderBottom:"1px solid #232C27" }}>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:900, fontSize:17, color:"#F0F0F0" }}>🔔 Group inbox</div>
                <div style={{ fontSize:12, color:"#9CA3AF" }}>{group.name} · only owners and moderators see this</div>
              </div>
              <button onClick={() => setInboxOpen(false)} aria-label="Close" style={{ width:36, height:36, borderRadius:"50%", border:"none", background:"#232C27", color:"#F0F0F0", fontSize:18, cursor:"pointer" }}>×</button>
            </div>
            <div style={{ overflowY:"auto", padding:16, display:"flex", flexDirection:"column", gap:16 }}>
              {!inbox ? (
                <div style={{ color:"#9CA3AF", fontSize:13, textAlign:"center", padding:20 }}>Loading…</div>
              ) : inbox.error ? (
                <div style={{ color:"#FCA5A5", fontSize:13, textAlign:"center", padding:20 }}>Couldn’t load the inbox: {inbox.error}</div>
              ) : (<>
                <div>
                  <div style={{ fontSize:11, fontWeight:800, color:"#9CA3AF", letterSpacing:0.6, textTransform:"uppercase", marginBottom:8 }}>
                    Join requests {inbox.requests.length > 0 && <span style={{ color:"#EF4444" }}>· {inbox.requests.length}</span>}
                  </div>
                  {inbox.requests.length === 0 ? (
                    <div style={{ fontSize:13, color:"#6B7280", padding:"10px 12px", border:"1px dashed #2A3A2A", borderRadius:12 }}>
                      {isPrivateGroup ? "No one is waiting right now." : "Your group is public, so people join without asking. Make it private in ✏️ Edit Group to approve members first."}
                    </div>
                  ) : inbox.requests.map((r: any) => (
                    <div key={r.id} style={{ display:"flex", alignItems:"center", gap:10, background:"#0E1311", border:"1px solid #232C27", borderRadius:14, padding:"10px 12px", marginBottom:8 }}>
                      <div onClick={() => r.user?.username && router.push(`/profile/${r.user.username}`)} style={{ width:40, height:40, borderRadius:"50%", overflow:"hidden", flexShrink:0, background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)", display:"flex", alignItems:"center", justifyContent:"center", color:"#fff", fontWeight:900, cursor:"pointer" }}>
                        {r.user?.avatar_url ? <img src={r.user.avatar_url} alt="" style={{ width:"100%", height:"100%", objectFit:"cover" }}/> : (r.user?.full_name || r.user?.username || "?")[0]?.toUpperCase()}
                      </div>
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontWeight:800, fontSize:14, color:"#F0F0F0", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{r.user?.full_name || r.user?.username || "Someone"}</div>
                        <div style={{ fontSize:11, color:"#9CA3AF" }}>@{r.user?.username || "user"} · {new Date(r.created_at).toLocaleDateString(undefined, { month:"short", day:"numeric" })}</div>
                        {r.message && <div style={{ fontSize:12, color:"#C7D2CC", marginTop:3 }}>“{r.message}”</div>}
                      </div>
                      <button disabled={inboxBusy === r.id} onClick={() => decideRequest(r.id, false)} style={{ padding:"7px 12px", borderRadius:10, border:"1px solid #3A2A2A", background:"transparent", color:"#FCA5A5", fontWeight:800, fontSize:12, cursor:"pointer" }}>Decline</button>
                      <button disabled={inboxBusy === r.id} onClick={() => decideRequest(r.id, true)} style={{ padding:"7px 12px", borderRadius:10, border:"none", background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)", color:"#fff", fontWeight:900, fontSize:12, cursor:"pointer" }}>{inboxBusy === r.id ? "…" : "Approve"}</button>
                    </div>
                  ))}
                </div>
                <div>
                  <div style={{ fontSize:11, fontWeight:800, color:"#9CA3AF", letterSpacing:0.6, textTransform:"uppercase", marginBottom:8 }}>Group activity</div>
                  {inbox.notifications.length === 0 ? (
                    <div style={{ fontSize:13, color:"#6B7280", padding:"10px 12px", border:"1px dashed #2A3A2A", borderRadius:12 }}>Joins, leaves and approvals will show up here.</div>
                  ) : inbox.notifications.map((n: any) => (
                    <div key={n.id} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 4px", borderBottom:"1px solid #1B231E" }}>
                      <span style={{ fontSize:16, width:22, textAlign:"center", flexShrink:0 }}>
                        {({ join_request:"🙋", request_approved:"✅", request_declined:"🚫", member_joined:"👋", member_left:"🚪", member_removed:"⛔" } as Record<string,string>)[n.type] || "🔔"}
                      </span>
                      <div style={{ flex:1, minWidth:0, fontSize:13, color:"#E2E8F0" }}>{n.body}</div>
                      <span style={{ fontSize:11, color:"#6B7280", flexShrink:0 }}>{new Date(n.created_at).toLocaleDateString(undefined, { month:"short", day:"numeric" })}</span>
                    </div>
                  ))}
                </div>
              </>)}
            </div>
          </div>
        </div>
      )}

      {/* Edit-mode save bar — stays at the bottom while you scroll the page */}
      {editing && draft && (
        <div style={{ position:"fixed", left:0, right:0, bottom:0, zIndex:300, background:"rgba(14,19,17,0.97)", backdropFilter:"blur(8px)", borderTop:"1px solid #2A3A2A", padding:"12px 16px calc(12px + env(safe-area-inset-bottom))" }}>
          <div style={{ maxWidth:760, margin:"0 auto", display:"flex", alignItems:"center", gap:10, flexWrap:"wrap" }}>
            <div style={{ flex:1, minWidth:180 }}>
              <div style={{ fontWeight:900, fontSize:14, color:"#F0F0F0" }}>✏️ Editing group</div>
              <div style={{ fontSize:12, color: editError ? "#FCA5A5" : "#9CA3AF" }}>{editError || "Change anything with a dashed outline, then save."}</div>
            </div>
            <button onClick={cancelEditing} disabled={savingEdit} style={{ padding:"10px 18px", borderRadius:12, background:"transparent", border:"1.5px solid #2A3A2A", color:"#9CA3AF", fontWeight:800, fontSize:14, cursor:"pointer" }}>Cancel</button>
            <button onClick={saveEditing} disabled={savingEdit} style={{ padding:"10px 22px", borderRadius:12, background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)", border:"none", color:"#fff", fontWeight:900, fontSize:14, cursor:savingEdit?"wait":"pointer", opacity:savingEdit?0.7:1 }}>{savingEdit ? "Saving…" : "Save changes"}</button>
          </div>
        </div>
      )}
      {editing && <style>{`body{padding-bottom:96px}`}</style>}

      {/* ── Hero Banner ── */}
      {/* Constrained to maxWidth 1200 to match the rest of the page layout —
          this prevents the banner image from being upscaled past its native
          resolution on desktop (which was making it look pixelated). */}
      <div className="group-hero-banner" style={{ width:"100%", maxWidth:1200, margin:"0 auto", height:340, position:"relative", overflow:"hidden" }}>
        <img src={ImagePresets.feed(group.recentPhoto)} loading="lazy" decoding="async" alt="" style={{ width:"100%", height:"100%", objectFit:"cover", display:"block" }} />
        <div style={{ position:"absolute", inset:0, background:"linear-gradient(to bottom, rgba(0,0,0,0.15) 0%, rgba(0,0,0,0.78) 100%)" }} />
        {bannerUploading && (
          <div style={{ position:"absolute", inset:0, background:"rgba(0,0,0,0.5)", display:"flex", alignItems:"center", justifyContent:"center", zIndex:10 }}>
            <div style={{ color:"#fff", fontWeight:700 }}>Uploading...</div>
          </div>
        )}
        <button onClick={() => router.back()} style={{ position:"absolute", top:20, left:20, background:"rgba(0,0,0,0.4)", border:"1.5px solid rgba(255,255,255,0.3)", borderRadius:12, color:"#fff", fontSize:13, fontWeight:700, padding:"8px 14px", cursor:"pointer", backdropFilter:"blur(6px)" }}>
          ← Back
        </button>
        {editing && draft ? (
          <select value={draft.category} onChange={e => setDraft((d: any) => ({ ...d, category: e.target.value }))} aria-label="Category"
            style={{ position:"absolute", top:20, right:20, background:catColor, borderRadius:99, padding:"6px 12px", fontSize:12, fontWeight:800, color:"#fff", border:"2px dashed rgba(255,255,255,0.7)", cursor:"pointer" }}>
            {Object.keys(CATEGORY_COLORS).map(c => <option key={c} value={c} style={{ color:"#000" }}>{c}</option>)}
          </select>
        ) : (
          <div style={{ position:"absolute", top:20, right:20, background:catColor, borderRadius:99, padding:"5px 14px", fontSize:12, fontWeight:800, color:"#fff" }}>
            {group.emoji} {group.category}
          </div>
        )}
        {isOwnerOrMod && (
          <button onClick={() => document.getElementById('banner-upload')?.click()} style={{ position:"absolute", bottom:24, right:20, background:"rgba(0,0,0,0.5)", border:"1.5px solid rgba(255,255,255,0.4)", borderRadius:10, color:"#fff", fontSize:12, fontWeight:700, padding:"7px 14px", cursor:"pointer", backdropFilter:"blur(4px)" }}>
            📷 Change Photo
          </button>
        )}
        <input id="banner-upload" type="file" accept="image/*" style={{ display:"none" }} onChange={handleBannerUpload} />
        <div style={{ position:"absolute", bottom:24, left:28, right:isOwnerOrMod?160:28 }}>
          {editing && draft ? (
            <input value={draft.name} maxLength={60} onChange={e => setDraft((d: any) => ({ ...d, name: e.target.value }))} aria-label="Group name" placeholder="Group name"
              style={{ display:"block", width:"100%", maxWidth:520, fontWeight:900, fontSize:24, color:"#fff", background:"rgba(0,0,0,0.45)", border:"2px dashed rgba(255,255,255,0.7)", borderRadius:12, padding:"6px 12px", marginBottom:8, outline:"none" }} />
          ) : (
            <div style={{ fontWeight:900, fontSize:26, color:"#fff", textShadow:"0 2px 8px rgba(0,0,0,0.5)", marginBottom:8 }}>{group.name}</div>
          )}
          <div style={{ display:"flex", gap:14, alignItems:"center", flexWrap:"wrap" }}>
            <span style={{ background:"rgba(255,255,255,0.15)", backdropFilter:"blur(4px)", borderRadius:99, padding:"4px 12px", color:"rgba(255,255,255,0.95)", fontSize:12, fontWeight:700 }}>
              👥 {(group.members || 0).toLocaleString()} members
            </span>
            {isPrivateGroup && (
              <span style={{ background:"rgba(0,0,0,0.45)", backdropFilter:"blur(4px)", borderRadius:99, padding:"4px 12px", color:"#fff", fontSize:12, fontWeight:800 }}>
                🔒 Private
              </span>
            )}
            {group.isLocal ? (
              <span style={{ background:"rgba(255,255,255,0.15)", backdropFilter:"blur(4px)", borderRadius:99, padding:"4px 12px", color:"rgba(255,255,255,0.95)", fontSize:12, fontWeight:700 }}>
                📍 {group.city}
              </span>
            ) : (
              <span style={{ background:"rgba(255,255,255,0.15)", backdropFilter:"blur(4px)", borderRadius:99, padding:"4px 12px", color:"rgba(255,255,255,0.95)", fontSize:12, fontWeight:700 }}>
                🌍 Online · Worldwide
              </span>
            )}
          </div>
        </div>
      </div>

      {/* ── Main two-column layout ── */}
      <div className="groups-layout" style={{ maxWidth:1200, margin:"0 auto", padding:"24px 24px", display:"flex", gap:40, alignItems:"flex-start" }}>

        {/* ══ LEFT: Main content ══ */}
        <div className="groups-left" style={{ flex:1, minWidth:0 }}>

          {/* Invited: preview the group, then Join or Decline */}
          {groupInvite && !isAnyMember && (
            <div style={{ border:"1.5px solid #4A9D6E", background:"linear-gradient(135deg,#12291D,#111811)", borderRadius:16, padding:14, marginBottom:18 }}>
              <div style={{ fontWeight:900, fontSize:15, color:"#F0F0F0" }}>{groupInvite.inviter_name} invited you to join</div>
              <div style={{ fontSize:13, color:"#9CA3AF", fontWeight:700, marginTop:2 }}>Look around first, then decide.</div>
              <div style={{ display:"flex", gap:8, marginTop:12, flexWrap:"wrap" }}>
                <button onClick={() => respondInvite(true)} disabled={inviteBusy} style={{ flex:1, minWidth:110, padding:"11px 14px", borderRadius:12, border:"none", background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)", color:"#fff", fontWeight:900, fontSize:14, cursor:"pointer", opacity:inviteBusy?0.7:1 }}>Join group</button>
                <button onClick={() => document.getElementById("group-preview")?.scrollIntoView({ behavior:"smooth", block:"start" })} style={{ flex:1, minWidth:110, padding:"11px 14px", borderRadius:12, border:"1.5px solid #1B231E", background:"#111", color:"#F0F0F0", fontWeight:800, fontSize:14, cursor:"pointer" }}>👀 View group</button>
                <button onClick={() => respondInvite(false)} disabled={inviteBusy} style={{ padding:"11px 14px", borderRadius:12, border:"1.5px solid #1B231E", background:"transparent", color:"#9CA3AF", fontWeight:800, fontSize:14, cursor:"pointer" }}>Decline</button>
              </div>
            </div>
          )}
          <div id="group-preview" />

          {inviteOpen && (dbGroup as any)?.id && (
            <GroupInviteSheet groupId={(dbGroup as any).id} groupName={group?.name || "group"} onClose={() => setInviteOpen(false)} onShareLink={shareGroup} />
          )}
          {!(tab === "challenges" || tab === "war") && (<>
          {/* Action buttons */}
          <div className="groups-action-bar" style={{ display:"flex", gap:12, marginBottom:20 }}>
            <button onClick={handleJoinGroup} disabled={joining} title={joined ? (isOwnerDB ? "Owner of this group" : "Click to leave") : "Click to join"} style={{ padding:"12px 32px", borderRadius:13, border:"none", background:joined?"rgba(124,58,237,0.12)":"linear-gradient(135deg,#1F5F3F,#4A9D6E)", color:joined?"#4A9D6E":"#fff", fontWeight:800, fontSize:15, cursor:joining?"not-allowed":"pointer", boxShadow:joined?"none":"0 4px 16px rgba(124,58,237,0.35)", transition:"all 0.15s", opacity:joining?0.7:1 }}>
              {joining ? "Working..." : joined ? (isOwnerDB ? "✓ Owner" : "✓ Joined") : isPrivateGroup ? (joinRequest === "pending" ? "⏳ Requested" : "🔒 Request to Join") : "Join Group"}
            </button>
            <button onClick={shareGroup} style={{ padding:"12px 22px", borderRadius:13, background:shareCopied ? `rgba(124,58,237,0.1)` : C.white, border:`2px solid ${shareCopied ? "#1F5F3F" : C.blueMid}`, color:shareCopied ? "#4A9D6E" : C.sub, fontWeight:700, fontSize:14, cursor:"pointer", transition:"all 0.2s" }}>
              {shareCopied ? "✓ Copied!" : "Share"}
            </button>
            {canInvite && (
              <button onClick={() => setInviteOpen(true)} style={{ padding:"12px 22px", borderRadius:13, background:C.white, border:`2px solid #1F5F3F`, color:"#4A9D6E", fontWeight:800, fontSize:14, cursor:"pointer" }}>
                ＋ Invite
              </button>
            )}
            {isOwnerOrMod && dbGroup && !editing && (
              <button onClick={startEditing} style={{ padding:"12px 22px", borderRadius:13, background:C.white, border:`2px solid #1F5F3F`, color:"#4A9D6E", fontWeight:800, fontSize:14, cursor:"pointer" }}>
                ✏️ Edit Group
              </button>
            )}
            {isOwnerOrMod && dbGroup && (
              <button onClick={openInbox} aria-label="Group inbox" style={{ position:"relative", padding:"12px 18px", borderRadius:13, background:C.white, border:`2px solid ${C.blueMid}`, color:C.sub, fontWeight:800, fontSize:14, cursor:"pointer" }}>
                🔔 Inbox
                {inbox && (inbox.requests.length + inbox.unread) > 0 && (
                  <span style={{ position:"absolute", top:-7, right:-7, minWidth:20, height:20, padding:"0 5px", borderRadius:99, background:"#EF4444", color:"#fff", fontSize:11, fontWeight:900, display:"flex", alignItems:"center", justifyContent:"center", boxSizing:"border-box" }}>
                    {Math.min(99, inbox.requests.length + inbox.unread)}
                  </span>
                )}
              </button>
            )}
            <div style={{ position:"relative" }}>
              <button onClick={() => setShowMoreMenu(p => !p)} style={{ padding:"12px 18px", borderRadius:13, background:C.white, border:`2px solid ${C.blueMid}`, color:C.sub, fontWeight:700, fontSize:14, cursor:"pointer" }}>···</button>
              {showMoreMenu && (
                <div style={{ position:"absolute", top:"110%", right:0, background:"#fff", borderRadius:12, border:`1.5px solid ${C.blueMid}`, boxShadow:"0 8px 32px rgba(0,0,0,0.12)", zIndex:200, minWidth:160, overflow:"hidden" }}>
                  {isOwnerDB && (
                    <button onClick={() => { setDeleteConfirm(true); setShowMoreMenu(false); }}
                      style={{ width:"100%", padding:"13px 18px", background:"none", border:"none", color:"#EF4444", fontWeight:700, fontSize:14, cursor:"pointer", textAlign:"left" }}>
                      🗑️ Delete Group
                    </button>
                  )}
                  {!isOwnerDB && joined && (
                    <button onClick={() => { setShowMoreMenu(false); handleJoinGroup(); }}
                      style={{ width:"100%", padding:"13px 18px", background:"none", border:"none", color:"#EF4444", fontWeight:700, fontSize:14, cursor:"pointer", textAlign:"left" }}>
                      🚪 Leave Group
                    </button>
                  )}
                  <button onClick={() => setShowMoreMenu(false)}
                    style={{ width:"100%", padding:"13px 18px", background:"none", border:"none", color:C.sub, fontWeight:700, fontSize:14, cursor:"pointer", textAlign:"left" }}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* About card — redesigned to feel less like a wall of text and
              more like a profile page for the group. Hero header up top
              with the group's emoji + category + founded-date pill, then
              the description, then a 4-up live stats row, then the meta
              info (location / meet schedule / tags) only when set. */}
          {(() => {
            // Stats are computed inline so they refresh when posts/events
            // change without us needing dedicated state. Cheap — these
            // are tiny arrays.
            const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
            const postsThisMonth = (dbPosts || []).filter((p: any) => {
              const t = new Date(p.created_at).getTime();
              return !isNaN(t) && t >= monthAgo;
            }).length;
            const liveWarCount = (warChallenges || []).filter((c: any) => c.status === "active" && (!c.end_date || new Date(c.end_date).getTime() > Date.now())).length;
            const upcomingEvents = (dbEvents || []).length; // already filtered upstream
            const founded = (dbGroup as any)?.created_at
              ? new Date((dbGroup as any).created_at).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
              : null;

            return (
              <div style={{
                background: C.white,
                borderRadius: 20,
                border: `2px solid ${C.blueMid}`,
                padding: 0, // padding handled by inner sections so the gradient header runs edge-to-edge
                marginBottom: 20,
                overflow: 'hidden',
              }}>
                {/* Hero band — group emoji, category, founded date */}
                <div style={{
                  background: `linear-gradient(135deg, ${catColor}22, ${catColor}05)`,
                  borderBottom: `1px solid ${C.blueMid}`,
                  padding: '16px 22px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                }}>
                  <div style={{
                    width: 52, height: 52, borderRadius: 14,
                    background: `${catColor}22`, border: `1px solid ${catColor}55`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 28, flexShrink: 0,
                  }}>{editing && draft ? draft.emoji : (group.emoji || '💪')}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                      <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', color: catColor, background: `${catColor}18`, border: `1px solid ${catColor}33`, padding: '2px 8px', borderRadius: 99 }}>
                        {group.category || 'General'}
                      </span>
                      {founded && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: C.sub, background: C.blueLight, border: `1px solid ${C.blueMid}`, padding: '2px 8px', borderRadius: 99 }}>
                          📅 Since {founded}
                        </span>
                      )}
                    </div>
                    <div style={{ fontWeight: 800, fontSize: 14, color: C.text }}>About this group</div>
                    {editing && draft && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 8 }} aria-label="Group icon">
                        {["💪","🏃","🧘","🔥","🏋️","🥗","🌿","🤸","🏅","⚡","🌱","🦾","🏆","🚀","❤️","🧠"].map(em => (
                          <button key={em} type="button" onClick={() => setDraft((d: any) => ({ ...d, emoji: em }))}
                            style={{ width: 32, height: 32, borderRadius: 9, fontSize: 17, cursor: 'pointer', background: draft.emoji === em ? `${catColor}33` : 'transparent', border: `1.5px solid ${draft.emoji === em ? catColor : C.blueMid}` }}>{em}</button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Description prose */}
                {editing && draft ? (
                  <div style={{ padding: '16px 22px 4px' }}>
                    <textarea value={draft.description} maxLength={1000} rows={4} placeholder="What's this group about?"
                      onChange={e => setDraft((d: any) => ({ ...d, description: e.target.value }))}
                      style={{ ...editInput, resize: 'vertical', lineHeight: 1.6 }} />
                  </div>
                ) : group.description && (
                  <div style={{ padding: '16px 22px 4px' }}>
                    <p style={{ fontSize: 14, color: C.sub, lineHeight: 1.7, margin: 0 }}>{group.description}</p>
                  </div>
                )}

                {/* 4-up live stats row. Each tile is a snapshot of how
                    active the group is right now — encourages members to
                    contribute and shows newcomers it's not a dead group. */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: 1,
                  background: C.blueMid,
                  margin: '12px 0 0',
                  borderTop: `1px solid ${C.blueMid}`,
                  borderBottom: ((group.location || group.meetFrequency || (group.tags && group.tags.length > 0))) ? `1px solid ${C.blueMid}` : 'none',
                }}>
                  {[
                    { v: group.members ?? 0,        label: 'Members',    icon: '👥' },
                    { v: postsThisMonth,            label: 'Posts/mo',   icon: '💬' },
                    { v: liveWarCount,              label: 'Wars',       icon: '⚔️' },
                    { v: upcomingEvents,            label: 'Events',     icon: '📅' },
                  ].map((s, i) => (
                    <div key={i} onClick={s.label === 'Members' && !locked ? () => setShowMembers(true) : undefined}
                      style={{ background: C.white, padding: '12px 6px', textAlign: 'center', cursor: s.label === 'Members' ? 'pointer' : 'default' }}>
                      <div style={{ fontSize: 16, marginBottom: 2 }}>{s.icon}</div>
                      <div style={{ fontWeight: 900, fontSize: 18, color: C.text, lineHeight: 1 }}>{s.v}</div>
                      <div style={{ fontSize: 10, fontWeight: 700, color: C.sub, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 4 }}>{s.label}</div>
                    </div>
                  ))}
                </div>

                {/* Meta info — only renders sections that have data so we
                    don't show "Meets: " with an empty value. The whole
                    block is hidden if NOTHING below has a value. */}
                {editing && draft ? (
                  <div style={{ padding: '14px 22px 18px', display: 'grid', gap: 12 }}>
                    <label style={editLabel}>🗓️ Meets
                      <input value={draft.meet_frequency} maxLength={80} placeholder="e.g. Every Saturday 8AM"
                        onChange={e => setDraft((d: any) => ({ ...d, meet_frequency: e.target.value }))} style={editInput} />
                    </label>
                    <label style={editLabel}>📍 Location
                      <input value={draft.location} maxLength={120} placeholder={draft.is_online ? "Online" : "City or meeting spot"}
                        onChange={e => setDraft((d: any) => ({ ...d, location: e.target.value }))} style={editInput} />
                    </label>
                    <label style={{ ...editLabel, flexDirection: 'row', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                      <input type="checkbox" checked={draft.is_online} onChange={e => setDraft((d: any) => ({ ...d, is_online: e.target.checked }))} style={{ width: 18, height: 18, accentColor: '#1F5F3F' }} />
                      🌍 Online group (members anywhere)
                    </label>
                    <label style={{ ...editLabel, flexDirection: 'row', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
                      <input type="checkbox" checked={!!draft.is_private} onChange={e => setDraft((d: any) => ({ ...d, is_private: e.target.checked }))} style={{ width: 18, height: 18, accentColor: '#1F5F3F', marginTop: 1 }} />
                      <span>🔒 Private group
                        <span style={{ display: 'block', fontWeight: 500, color: C.sub, marginTop: 2 }}>People have to request to join, and you or a moderator approve them. Only members see posts, activity, goals and members.</span>
                      </span>
                    </label>
                    <label style={editLabel}>🏷️ Tags <span style={{ fontWeight: 500, color: C.sub }}>(comma separated, up to 10)</span>
                      <input value={draft.tags} placeholder="#Running, #LasVegas"
                        onChange={e => setDraft((d: any) => ({ ...d, tags: e.target.value }))} style={editInput} />
                    </label>
                  </div>
                ) : (group.location || group.meetFrequency || (group.tags && group.tags.length > 0)) && (
                  <div style={{ padding: '14px 22px 16px' }}>
                    {group.meetFrequency && (
                      <div style={{ display: 'flex', gap: 8, fontSize: 13, color: C.sub, marginBottom: 6 }}>
                        <span>🗓️</span><span><strong style={{ color: C.text, fontWeight: 700 }}>Meets:</strong> {group.meetFrequency}</span>
                      </div>
                    )}
                    {group.location && (
                      <div style={{ display: 'flex', gap: 8, fontSize: 13, color: C.sub, marginBottom: group.tags && group.tags.length > 0 ? 10 : 0 }}>
                        <span>📍</span><span><strong style={{ color: C.text, fontWeight: 700 }}>Location:</strong> {group.location}</span>
                      </div>
                    )}
                    {group.tags && group.tags.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {group.tags.map((t: string) => (
                          <span key={t} style={{ background: C.blueLight, color: "#4A9D6E", fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 99, border: `1px solid ${C.blueMid}` }}>{t}</span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {locked && (
            <div style={{ background:C.white, border:`2px solid ${C.blueMid}`, borderRadius:20, padding:"28px 22px", textAlign:"center", marginBottom:20 }}>
              <div style={{ fontSize:40, marginBottom:8 }}>🔒</div>
              <div style={{ fontWeight:900, fontSize:18, color:C.text, marginBottom:6 }}>This group is private</div>
              <div style={{ fontSize:14, color:C.sub, lineHeight:1.6, maxWidth:420, margin:"0 auto 16px" }}>
                {joinRequest === "pending"
                  ? "Your request is in. You'll get a notification when the owner or a moderator approves it."
                  : "Request to join to see posts, member activity, goals and who's in the group."}
              </div>
              {currentUser && (
                <button onClick={handleJoinGroup} disabled={joining} style={{ padding:"12px 28px", borderRadius:13, border: joinRequest === "pending" ? `2px solid ${C.blueMid}` : "none", background: joinRequest === "pending" ? "transparent" : "linear-gradient(135deg,#1F5F3F,#4A9D6E)", color: joinRequest === "pending" ? C.sub : "#fff", fontWeight:800, fontSize:15, cursor:"pointer" }}>
                  {joining ? "Working..." : joinRequest === "pending" ? "⏳ Requested — tap to withdraw" : "🔒 Request to Join"}
                </button>
              )}
            </div>
          )}

          {!locked && (<>
          {/* Group badges on phones — right under "About this group", above
              the photos. Desktop shows them in the sidebar instead. */}
          {dbGroup?.id && (
            <div className="groups-mobile-tab-content" style={{ marginBottom: 20 }}>
              <GroupBadges
                groupId={dbGroup.id}
                isOwner={isOwnerDB}
                hiddenBadges={Array.isArray(dbGroup.hidden_group_badges) ? dbGroup.hidden_group_badges : []}
                onHiddenChange={(next) => setDbGroup((g: any) => g ? { ...g, hidden_group_badges: next } : g)}
              />
            </div>
          )}

          {/* Group highlights — 27-slot photo grid curated by owners/mods.
              Photos are pulled from the group's posts, notes, and war
              media via the group-photos API. Members see read-only.
              Hidden until we know who's logged in (avoid a flash of
              empty state for unauthenticated viewers). */}
          {dbGroup?.id && (
            <div style={{ marginBottom: 20 }}>
              <GroupHighlights
                groupId={dbGroup.id}
                groupName={group.name}
                highlights={groupHighlights}
                role={isOwnerDB ? "owner" : isModDB ? "moderator" : "member"}
                currentUserId={currentUser?.id || null}
                onSaved={(urls) => setGroupHighlights(urls)}
              />
            </div>
          )}

          {/* ── GOALS (sub-tab inside Challenges section) ──
              Standalone view of group goals with Active/Past toggle.
              Reuses the same `groupGoals` state and modal as the embedded
              version inside the Challenges tab — it's just presented on
              its own here for users who want to drill into goals without
              the Member Challenges noise. */}
          {dbGroup?.id && (() => {
            const GMETRICS: Record<string,{label:string;icon:string;unit:string}> = {
              miles_run:{label:"Miles Run",icon:"🏃",unit:"mi"},
              miles_walked:{label:"Miles Walked",icon:"🚶",unit:"mi"},
              miles_biked:{label:"Miles Biked",icon:"🚴",unit:"mi"},
              miles_swum:{label:"Miles Swum",icon:"🏊",unit:"mi"},
              runs:{label:"Runs",icon:"🏃‍♂️",unit:"runs"},
              workouts:{label:"Workouts",icon:"💪",unit:"workouts"},
              lift_sessions:{label:"Lift Sessions",icon:"🏋️",unit:"sessions"},
              yoga_sessions:{label:"Yoga Sessions",icon:"🧘‍♀️",unit:"sessions"},
              total_minutes:{label:"Total Minutes",icon:"⏱️",unit:"min"},
              meditation_sessions:{label:"Meditations",icon:"🧘",unit:"sessions"},
              cold_plunges:{label:"Cold Plunges",icon:"❄️",unit:"sessions"},
              sauna_sessions:{label:"Sauna Sessions",icon:"🔥",unit:"sessions"},
              wellness_sessions:{label:"Wellness Sessions",icon:"🌿",unit:"sessions"},
              nutrition_logs:{label:"Meals Logged",icon:"🥗",unit:"meals"},
            };
            // A goal counts as "ended" once its status is no longer active OR its
            // end date has passed. Previously the split looked at status only, so a
            // goal whose deadline passed stayed in the Active tab forever (nothing
            // flips its status when the date rolls by). Now it moves to Past
            // automatically the moment its end_date is in the past. (FIT-57)
            const now = new Date();
            const goalEnded = (g: any) => g.status !== "active" || (!!g.end_date && new Date(g.end_date) <= now);
            const activeGoals = groupGoals.filter(g => !goalEnded(g));
            const pastGoals   = groupGoals.filter(g => goalEnded(g));

            return (
              <div style={{ background:C.white, borderRadius:20, border:`2px solid ${C.blueMid}`, padding:"16px 18px", marginBottom:20 }}>
                {showGroupHistory && (
                  <GroupHistory groupId={dbGroup.id} pastGoals={pastGoals}
                    metricMeta={(m: string) => GMETRICS[m] || GMETRICS.workouts}
                    onClose={() => setShowGroupHistory(false)} />
                )}
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14,gap:10}}>
                  <div style={{fontWeight:900,fontSize:18,color:"#F0F0F0"}}>🎯 Group Goals</div>
                  {isOwnerOrMod && (
                    <button onClick={() => setShowGoalModal(true)} style={{
                      padding:"8px 14px",borderRadius:12,border:"none",
                      background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
                      color:"#fff",fontWeight:700,fontSize:13,cursor:"pointer",
                    }}>+ Set Goal</button>
                  )}
                </div>

                {/* Active/Past toggle */}
                <div style={{display:"flex",gap:6,marginBottom:14,background:"#161D19",borderRadius:10,padding:3}}>
                  {([
                    {key:"active",label:`⚡ Active (${activeGoals.length})`},
                    {key:"past",  label:`🏁 Past goals & challenges ›`},
                  ] as const).map(t=>(
                    <button key={t.key} onClick={()=> t.key === "past" ? setShowGroupHistory(true) : setGoalsHistoryTab("active")} style={{
                      flex:1,padding:"7px 6px",borderRadius:7,border:"none",cursor:"pointer",
                      fontWeight:700,fontSize:11,
                      background:goalsHistoryTab===t.key?"linear-gradient(135deg,#1F5F3F,#4A9D6E)":"transparent",
                      color:goalsHistoryTab===t.key?"#fff":"#6B7280",
                    }}>{t.label}</button>
                  ))}
                </div>

                {(goalsHistoryTab === "active" ? activeGoals : pastGoals).length === 0 ? (
                  <div style={{textAlign:"center",padding:"14px 16px 6px",color:"#6B7280"}}>
                    <div style={{fontSize:28,marginBottom:6}}>🎯</div>
                    <div style={{fontWeight:700,fontSize:16,color:"#F0F0F0",marginBottom:8}}>
                      {goalsHistoryTab === "active" ? "No active goals" : "No past goals"}
                    </div>
                    {goalsHistoryTab === "active" && (
                      isOwnerOrMod
                        ? <div style={{fontSize:13}}>Tap + Set Goal to start one for the group.</div>
                        : <div style={{fontSize:13}}>Owners can set goals here.</div>
                    )}
                  </div>
                ) : (
                  (goalsHistoryTab === "active" ? activeGoals : pastGoals).map((goal: any) => {
                    const meta = GMETRICS[goal.metric] || GMETRICS.workouts;
                    const target = goal.goal || 0;
                    // Compute current progress by summing all members' contributions
                    // (same source the Challenges/Active tab uses). The legacy
                    // `creator_score` field only tracked the goal-creator's solo
                    // progress and ignored everyone else, which is why this tab
                    // used to show 0 even when contributions existed.
                    const members = goal.group_challenge_members || [];
                    const current = members.reduce((s: number, m: any) => s + (m.contribution || 0), 0);
                    const top3 = [...members]
                      .sort((a: any, b: any) => (b.contribution || 0) - (a.contribution || 0))
                      .slice(0, 3);
                    const pct = target > 0 ? Math.min(100, (current / target) * 100) : 0;
                    const isComplete = goalEnded(goal);
                    return (
                      <div key={goal.id} style={{
                        background: isComplete ? "rgba(124,58,237,0.08)" : "linear-gradient(135deg,rgba(124,58,237,0.18),rgba(167,139,250,0.06))",
                        borderRadius:16, padding:"14px 16px",
                        border:`1px solid ${isComplete ? "#4A9D6E" : "#1F5F3F"}`,
                        marginBottom:10,
                      }}>
                        <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10,marginBottom:8}}>
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{fontWeight:900,fontSize:15,color:"#F0F0F0"}}>{goal.title}</div>
                            <div style={{fontSize:11,color:"#9CA3AF",marginTop:2,display:"flex",alignItems:"center",gap:6}}>
                              <span>{meta.icon} {meta.label}</span>
                              {goal.end_date && (
                                <span>· {isComplete ? "Ended" : "Ends"} {new Date(goal.end_date).toLocaleDateString(undefined,{month:"short",day:"numeric"})}</span>
                              )}
                            </div>
                          </div>
                          <div style={{fontSize:13,fontWeight:900,color:isComplete?"#4A9D6E":"#4A9D6E",flexShrink:0,textAlign:"right" as const}}>
                            <div>{Math.round(current * 100) / 100}/{target} {meta.unit}</div>
                            {target > 0 && (
                              <div style={{fontSize:10,color:"#6B7280",fontWeight:600,marginTop:1}}>{Math.round(pct)}%</div>
                            )}
                          </div>
                        </div>
                        <div style={{height:6,background:"#0E1311",borderRadius:99,overflow:"hidden"}}>
                          <div style={{
                            height:"100%", width:`${pct}%`,
                            background: isComplete ? "#4A9D6E" : "linear-gradient(90deg,#1F5F3F,#4A9D6E)",
                            borderRadius:99,
                          }}/>
                        </div>

                        {/* Contributors — like the group badges: a short preview,
                            tap to see everyone ranked most → least. */}
                        {(() => {
                          const ranked = [...members].filter((m: any) => (m.contribution || 0) > 0)
                            .sort((a: any, b: any) => (b.contribution || 0) - (a.contribution || 0));
                          const isOpen = openGoalId === goal.id;
                          const shown = isOpen ? ranked : ranked.slice(0, 3);
                          const maxContrib = ranked[0]?.contribution || 1;
                          const since = new Date(goal.start_date || goal.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
                          return (
                            <div style={{marginTop:12,paddingTop:10,borderTop:"1px solid rgba(255,255,255,0.06)"}}>
                              <button onClick={() => setOpenGoalId(isOpen ? null : goal.id)}
                                style={{width:"100%",display:"flex",alignItems:"center",justifyContent:"space-between",background:"none",border:"none",padding:0,marginBottom:ranked.length ? 8 : 0,cursor:"pointer"}}>
                                <span style={{fontSize:10,fontWeight:700,color:"#6B7280",textTransform:"uppercase" as const,letterSpacing:1}}>
                                  🏅 {isOpen ? "Who contributed" : "Top Contributors"}{ranked.length ? ` · ${ranked.length}` : ""}
                                </span>
                                <span style={{fontSize:11,fontWeight:800,color:"#4A9D6E"}}>{isOpen ? "Hide" : ranked.length > 3 ? `See all ${ranked.length} ›` : ranked.length ? "Details ›" : ""}</span>
                              </button>
                              {ranked.length === 0 ? (
                                <div style={{fontSize:12,color:"#9CA3AF",marginTop:4}}>
                                  No one has logged toward this yet — {meta.label.toLowerCase()} logged since {since} count.
                                </div>
                              ) : shown.map((m: any, i: number) => {
                                const u = m.users;
                                const contrib = m.contribution || 0;
                                return (
                                  <div key={m.user_id || i} onClick={() => u?.username && router.push(`/profile/${u.username}`)}
                                    style={{display:"flex",alignItems:"center",gap:10,marginBottom:8,cursor:u?.username?"pointer":"default"}}>
                                    <span style={{fontSize:i<3?14:12,fontWeight:900,width:20,textAlign:"center" as const,flexShrink:0,color:"#9CA3AF"}}>
                                      {i===0?"🥇":i===1?"🥈":i===2?"🥉":i+1}
                                    </span>
                                    <div style={{width:28,height:28,borderRadius:"50%",flexShrink:0,overflow:"hidden",
                                      background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
                                      display:"flex",alignItems:"center",justifyContent:"center",fontWeight:900,fontSize:11,color:"#fff"}}>
                                      {u?.avatar_url
                                        ? <img src={u.avatar_url} loading="lazy" decoding="async" style={{width:"100%",height:"100%",objectFit:"cover"}} alt=""/>
                                        : (u?.full_name||u?.username||"?")[0]?.toUpperCase()}
                                    </div>
                                    <div style={{flex:1,minWidth:0}}>
                                      <div style={{fontWeight:700,fontSize:12,color:"#F0F0F0",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                                        {u?.full_name||u?.username||"Member"}
                                      </div>
                                      <div style={{height:3,background:"rgba(255,255,255,0.08)",borderRadius:99,marginTop:2,overflow:"hidden"}}>
                                        <div style={{height:"100%",width:`${Math.round((contrib/maxContrib)*100)}%`,
                                          background:i===0?"#F5A623":"#1F5F3F",borderRadius:99}}/>
                                      </div>
                                    </div>
                                    <span style={{fontSize:11,fontWeight:800,color:i===0?"#F5A623":"#4A9D6E",flexShrink:0,textAlign:"right" as const}}>
                                      {Math.round(contrib * 100) / 100} {meta.unit}
                                      {isOpen && current > 0 && <span style={{display:"block",fontSize:9,color:"#6B7280",fontWeight:700}}>{Math.round((contrib/current)*100)}% of total</span>}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          );
                        })()}

                        {isOwnerOrMod && goal.status === "active" && (
                          <div style={{display:"flex",justifyContent:"flex-end",marginTop:8}}>
                            <button onClick={() => deleteGroupGoal(goal.id)} style={{
                              padding:"5px 10px",borderRadius:8,border:"1px solid rgba(239,68,68,0.3)",
                              background:"rgba(239,68,68,0.08)",color:"#EF4444",
                              fontWeight:700,fontSize:11,cursor:"pointer",
                            }}>🗑 Delete</button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            );
          })()}

          {/* Challenges (owner/mods create; members join) — between Goals and Wars. */}
          {dbGroup?.id && (
            <GroupChallenges
              groupId={dbGroup.id}
              isStaff={!!(isOwnerDB || isModDB)}
              isMember={!!(isMemberDB || isOwnerDB || isModDB)}
              currentUserId={currentUser?.id || null}
              members={displayMembers.map((m: any) => ({ userId: m.userId, name: m.name, username: m.username, avatarUrl: m.avatarUrl }))}
            />
          )}

          {/* Challenges & Wars — its own box that opens a separate screen. */}
          <button onClick={() => { setTab("war"); if (typeof window !== "undefined") window.scrollTo(0, 0); }}
            style={{ width:"100%", display:"flex", alignItems:"center", gap:14, textAlign:"left", background:C.white, border:`2px solid ${C.blueMid}`, borderRadius:20, padding:"16px 18px", marginBottom:20, cursor:"pointer", color:C.text }}>
            <span style={{ width:48, height:48, borderRadius:14, background:`${catColor}22`, border:`1px solid ${catColor}55`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:24, flexShrink:0 }}>⚔️</span>
            <span style={{ flex:1, minWidth:0 }}>
              <span style={{ display:"block", fontWeight:900, fontSize:16 }}>Group Wars</span>
              <span style={{ display:"block", fontSize:12, color:C.sub, marginTop:2 }}>
                {(() => { const n = (warChallenges || []).filter((c: any) => c.status === "active" && (!c.end_date || new Date(c.end_date).getTime() > Date.now())).length; return n ? `${n} live war${n === 1 ? "" : "s"}` : "Take on other groups"; })()}
              </span>
            </span>
            <span style={{ color:catColor, fontSize:26, fontWeight:300 }}>›</span>
          </button>

          {/* Main tabs */}
          <div className="groups-tabs" style={{ display:"flex", gap:4, marginBottom:20, background:C.white, borderRadius:14, padding:4, border:`2px solid ${C.blueMid}` }}>
            {([
              { key:"activity",    label:"📋 Activity" },
              { key:"posts",       label:"📸 Posts" },
            ] as const).map(t => (
              <button key={t.key} onClick={() => setTab(t.key)} style={{
                flex:1, padding:"11px 4px", borderRadius:10, border:"none",
                background: tab===t.key ? `linear-gradient(135deg,${catColor},${catColor}CC)` : "transparent",
                color: tab===t.key ? "#fff" : C.sub,
                fontWeight:800, fontSize:13, cursor:"pointer", transition:"all 0.15s", whiteSpace:"nowrap",
              }}>{t.label}</button>
            ))}
          </div>

          {/* ── ACTIVITY (members' daily activity cards) ── */}
          {tab === "activity" && (
            <GroupActivityFeed accent={catColor} members={displayMembers.map((m: any) => ({ userId: m.userId, name: m.name, username: m.username, avatarUrl: m.avatarUrl, avatar: m.avatar }))} />
          )}

          </>)}
          </>)}

          {!locked && (<>
          {/* ── CHALLENGES & WARS screen ── */}
          {(tab === "challenges" || tab === "war") && (
            <>
              <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:14 }}>
                <button onClick={() => { setTab("activity"); if (typeof window !== "undefined") window.scrollTo(0, 0); }}
                  style={{ background:"none", border:"none", color:catColor, fontWeight:800, fontSize:15, cursor:"pointer", padding:"6px 0" }}>‹ {group.name || "Group"}</button>
                <div style={{ flex:1, textAlign:"center", fontWeight:900, fontSize:18, color:C.text, marginRight:60 }}>⚔️ Group Wars</div>
              </div>
            </>
          )}

          {/* ── POSTS ── */}
          {tab==="posts" && (
            <div>
              {/* Post form */}
              {joined && (
                <div style={{ background:C.white, borderRadius:18, border:`2px solid ${C.blueMid}`, padding:"14px 18px", marginBottom:18 }}>
                  <textarea value={postContent} onChange={e => setPostContent(e.target.value)}
                    placeholder="Share something with the group..."
                    style={{ width:"100%", background:C.blueLight, border:`1.5px solid ${C.blueMid}`, borderRadius:12, padding:"12px 14px", fontSize:13, color:C.text, resize:"vertical", minHeight:80, fontFamily:"inherit", outline:"none", boxSizing:"border-box" }} />

                  {/* Photo preview — shown only when one is attached. Tap "Remove" to clear. */}
                  {postPhotoDataUrl && (
                    <div style={{ marginTop:10, position:"relative", borderRadius:12, overflow:"hidden", border:`1.5px solid ${C.blueMid}` }}>
                      <img src={ImagePresets.feed(postPhotoDataUrl)} loading="lazy" decoding="async" alt="Post preview" style={{ width:"100%", maxHeight:320, objectFit:"cover", display:"block" }} />
                      <button
                        onClick={() => { setPostPhotoDataUrl(null); if (postPhotoInputRef.current) postPhotoInputRef.current.value = ""; }}
                        style={{ position:"absolute", top:8, right:8, padding:"6px 12px", borderRadius:999, border:"none", background:"rgba(0,0,0,0.7)", color:"#fff", fontWeight:800, fontSize:11, cursor:"pointer" }}>
                        ✕ Remove
                      </button>
                    </div>
                  )}
                  {/* Video preview — uses the blob URL set in onPickPostPhoto.
                      We render with controls so the user can verify the right
                      clip uploaded. */}
                  {postVideoPreviewUrl && (
                    <div style={{ marginTop:10, position:"relative", borderRadius:12, overflow:"hidden", border:`1.5px solid ${C.blueMid}`, background:"#000" }}>
                      <video src={postVideoPreviewUrl} controls style={{ width:"100%", maxHeight:320, display:"block" }} />
                      <button
                        onClick={() => {
                          if (postVideoPreviewUrl) URL.revokeObjectURL(postVideoPreviewUrl);
                          setPostVideoFile(null);
                          setPostVideoPreviewUrl(null);
                          if (postPhotoInputRef.current) postPhotoInputRef.current.value = "";
                        }}
                        style={{ position:"absolute", top:8, right:8, padding:"6px 12px", borderRadius:999, border:"none", background:"rgba(0,0,0,0.7)", color:"#fff", fontWeight:800, fontSize:11, cursor:"pointer" }}>
                        ✕ Remove
                      </button>
                    </div>
                  )}

                  {/* Hidden file input — triggered by the 📷 button below.
                      Accepts both images and videos; onPickPostPhoto branches
                      on file.type to handle each. */}
                  <input
                    ref={postPhotoInputRef}
                    type="file"
                    accept="image/*,video/*"
                    onChange={onPickPostPhoto}
                    style={{ display:"none" }}
                  />

                  <div style={{ marginTop:10, display:"flex", alignItems:"center", gap:10 }}>
                    <button
                      onClick={() => postPhotoInputRef.current?.click()}
                      disabled={postSubmitting}
                      style={{ padding:"9px 14px", borderRadius:12, border:`1.5px solid ${C.blueMid}`, background:C.blueLight, color:C.text, fontWeight:800, fontSize:13, cursor:"pointer", display:"flex", alignItems:"center", gap:6 }}>
                      📷 {postPhotoDataUrl || postVideoPreviewUrl ? "Change" : "Add photo / video"}
                    </button>
                    <button onClick={submitPost} disabled={(!postContent.trim() && !postPhotoDataUrl && !postVideoFile) || postSubmitting}
                      style={{ marginLeft:"auto", padding:"9px 22px", borderRadius:12, border:"none", background:`linear-gradient(135deg,${catColor},${catColor}CC)`, color:"#fff", fontWeight:800, fontSize:13, cursor:"pointer", opacity:((!postContent.trim()&&!postPhotoDataUrl&&!postVideoFile)||postSubmitting)?0.6:1 }}>
                      {postSubmitting ? "Posting..." : "Post"}
                    </button>
                  </div>
                </div>
              )}
              {displayPosts.map((post:any) => (
                <div key={post.id} style={{ background:C.white, borderRadius:18, border:`2px solid ${C.blueMid}`, marginBottom:18, overflow:"hidden" }}>
                  <div style={{ display:"flex", alignItems:"center", gap:12, padding:"14px 18px 10px" }}>
                    <div style={{ width:44, height:44, borderRadius:"50%", background:`linear-gradient(135deg,${catColor},${catColor}AA)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:13, fontWeight:900, color:"#fff", flexShrink:0, overflow:"hidden" }}>
                      {post.avatarUrl ? <img src={post.avatarUrl} loading="lazy" decoding="async" alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/> : post.avatar}
                    </div>
                    <div style={{ flex:1 }}>
                      <div style={{ fontWeight:800, fontSize:14, color:C.text }}>{post.user}</div>
                      <div style={{ fontSize:11, color:C.sub }}>{post.time}</div>
                    </div>
                    <PostDeleteMenu
                      postId={post.id}
                      ownerId={post.userId}
                      currentUserId={currentUser?.id}
                      deleteFn={async () => {
                        const res = await fetch('/api/db', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ action: 'delete_group_post', payload: { userId: currentUser?.id, postId: post.id } }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok || data.error) throw new Error(data.error || 'Delete failed');
                      }}
                      onDeleted={() => setDbPosts(prev => prev.filter((x:any) => x.id !== post.id))}
                      tint={C.sub}
                      surface={C.white}
                      border={C.blueMid}
                    />
                  </div>
                  {post.photo && post.mediaType === 'video' ? (
                    <div style={{ width:"100%", background:"#000", overflow:"hidden" }}>
                      <video src={post.photo} controls preload="metadata" playsInline
                        style={{ width:"100%", maxHeight:480, display:"block" }} />
                    </div>
                  ) : post.photo ? (
                    <div style={{ width:"100%", aspectRatio:"4/3", overflow:"hidden" }}>
                      <img src={ImagePresets.feed(post.photo)} loading="lazy" decoding="async" alt="" style={{ width:"100%", height:"100%", objectFit:"cover" }} />
                    </div>
                  ) : null}
                  <div style={{ padding:"10px 18px 14px" }}>
                    <p style={{ fontSize:14, color:C.text, lineHeight:1.65, margin:"0 0 10px" }}>{post.content}</p>
                    <div style={{ display:"flex", alignItems:"center", gap:14 }}>
                      <button onClick={() => togglePostLike(post.id, post.likes || post.likes_count || 0)} style={{ display:"flex", alignItems:"center", gap:5, background:"none", border:"none", cursor:"pointer", padding:0 }}>
                        <svg viewBox="0 0 24 24" fill={likedPosts[post.id]?"#FF6B6B":"none"} stroke={likedPosts[post.id]?"#FF6B6B":C.sub} strokeWidth="2" style={{ width:20,height:20 }}>
                          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
                        </svg>
                        <span style={{ fontSize:13, fontWeight:700, color:likedPosts[post.id]?"#FF6B6B":C.sub }}>{(postLikes[post.id] ?? (post.likes || post.likes_count || 0)).toLocaleString()}</span>
                      </button>
                      <button onClick={() => setExpandedPostComments(p => ({...p, [post.id]: !p[post.id]}))} style={{ display:"flex", alignItems:"center", gap:5, background:"none", border:"none", cursor:"pointer", padding:0 }}>
                        <svg viewBox="0 0 24 24" fill="none" stroke={C.sub} strokeWidth="2" style={{ width:20,height:20 }}>
                          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                        </svg>
                        <span style={{ fontSize:13, fontWeight:700, color:C.sub }}>{(postComments[post.id]||[]).length}</span>
                      </button>
                    </div>
                    {expandedPostComments[post.id] && (
                      <div style={{ marginTop:12, borderTop:`1px solid ${C.blueMid}`, paddingTop:12 }}>
                        {(postComments[post.id]||[]).map((c,i) => (
                          <div key={i} style={{ display:"flex", gap:8, marginBottom:8 }}>
                            <div style={{ width:28, height:28, borderRadius:"50%", background:`linear-gradient(135deg,${catColor},${catColor}AA)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:9, fontWeight:900, color:"#fff", flexShrink:0 }}>{c.avatar}</div>
                            <div style={{ flex:1, background:C.blueLight, borderRadius:12, padding:"7px 10px" }}>
                              <span style={{ fontSize:11, fontWeight:800, color:C.text }}>{c.user} </span>
                              <span style={{ fontSize:12, color:C.sub }}>{c.text}</span>
                            </div>
                          </div>
                        ))}
                        <div style={{ display:"flex", gap:8, marginTop:4 }}>
                          <input
                            value={postCommentInputs[post.id]||''}
                            onChange={e => setPostCommentInputs(p => ({...p,[post.id]:e.target.value}))}
                            onKeyDown={e => e.key==='Enter' && submitPostComment(post.id)}
                            placeholder="Write a comment..."
                            style={{ flex:1, background:C.blueLight, border:`1.5px solid ${C.blueMid}`, borderRadius:20, padding:"7px 14px", fontSize:12, color:C.text, outline:"none", fontFamily:"inherit" }}
                          />
                          <button onClick={() => submitPostComment(post.id)} style={{ padding:"7px 14px", borderRadius:20, border:"none", background:`linear-gradient(135deg,${catColor},${catColor}CC)`, color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer" }}>Post</button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {displayPosts.length === 0 && (
                <div style={{ textAlign:"center", padding:"24px", background:C.white, borderRadius:18, border:`2px dashed ${C.blueMid}` }}>
                  <div style={{ fontSize:24, marginBottom:6 }}>📸</div>
                  <div style={{ fontWeight:700, fontSize:13, color:"#4A9D6E", marginBottom:3 }}>No posts yet</div>
                  <div style={{ fontSize:12, color:C.sub }}>Be the first to post in this group!</div>
                </div>
              )}
            </div>
          )}

          {/* ── LEADERBOARD ── */}
          {tab==="leaderboard" && (
            <div>
              {/* Group Badges — the desktop sidebar shows these, but that
                  sidebar is hidden on mobile, so render them here under the
                  Board section on phones (hidden on desktop to avoid dupes). */}
              {dbGroup?.id && (
                <div className="groups-mobile-tab-content" style={{ marginBottom: 16 }}>
                  <GroupBadges
                    groupId={dbGroup.id}
                    isOwner={isOwnerDB}
                    hiddenBadges={Array.isArray(dbGroup.hidden_group_badges) ? dbGroup.hidden_group_badges : []}
                    onHiddenChange={(next) => setDbGroup((g: any) => g ? { ...g, hidden_group_badges: next } : g)}
                  />
                </div>
              )}
              {displayLeaderboard.length === 0 ? (
                <div style={{ background:C.white, borderRadius:18, border:`2px solid ${C.blueMid}`, padding:"24px", textAlign:"center" }}>
                  <div style={{ fontSize:24, marginBottom:8 }}>🏆</div>
                  <div style={{ fontWeight:700, fontSize:13, color:"#4A9D6E", marginBottom:3 }}>No leaderboard entries yet</div>
                  <div style={{ fontSize:12, color:C.sub }}>Join a challenge to get ranked!</div>
                </div>
              ) : leaderboardGroups.length === 1 ? (
                // Single challenge — show flat list
                <div style={{ background:C.white, borderRadius:18, border:`2px solid ${C.blueMid}`, overflow:"hidden", marginBottom:16 }}>
                  <div style={{ background:`linear-gradient(135deg,${catColor},${catColor}CC)`, padding:"16px 20px" }}>
                    <div style={{ fontWeight:900, fontSize:16, color:"#fff" }}>🏆 {group.name} Leaderboard</div>
                    <div style={{ fontSize:12, color:"rgba(255,255,255,0.85)", marginTop:3 }}>Updated in real-time · Based on challenge scores</div>
                  </div>
                  <div style={{ padding:"8px 0" }}>
                    {leaderboardGroups[0][1].entries.map((entry:any) => {
                      const entryHref = profileHref(entry.username, entry.userId);
                      return (
                      <div key={`${entry.challengeId}-${entry.rank}`} style={{ display:"flex", alignItems:"center", gap:14, padding:"14px 20px", borderBottom:`1px solid ${C.blueLight}`, cursor:"pointer" }}
                        onClick={() => entryHref && router.push(entryHref)}
                        onMouseEnter={() => entryHref && router.prefetch(entryHref)}
                        onPointerEnter={() => entryHref && router.prefetch(entryHref)}>
                        <div style={{ width:32, height:32, borderRadius:"50%", background:entry.rank<=3?`linear-gradient(135deg,${["#F5A623","#9E9E9E","#CD7F32"][entry.rank-1]},${["#FFD700","#BDBDBD","#E8A87C"][entry.rank-1]})`:"#1A2A1A", display:"flex", alignItems:"center", justifyContent:"center", fontWeight:900, fontSize:13, color:entry.rank<=3?"#fff":C.sub, flexShrink:0 }}>
                          {entry.rank <= 3 ? ["🥇","🥈","🥉"][entry.rank-1] : `#${entry.rank}`}
                        </div>
                        <div style={{ width:44, height:44, borderRadius:"50%", background:`linear-gradient(135deg,${catColor},${catColor}AA)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:13, fontWeight:900, color:"#fff", flexShrink:0, overflow:"hidden" }}>
                          {(entry as any).avatarUrl ? <img src={(entry as any).avatarUrl} loading="lazy" decoding="async" style={{width:"100%",height:"100%",objectFit:"cover"}} alt=""/> : entry.avatar}
                        </div>
                        <div style={{ flex:1 }}>
                          <div style={{ fontWeight:800, fontSize:14, color:C.text }}>{entry.name}</div>
                          <div style={{ fontSize:11, color:C.sub, marginTop:2 }}>{entry.score}</div>
                        </div>
                        <div style={{ textAlign:"right" }}>
                          <div style={{ fontWeight:900, fontSize:14, color:catColor }}>{entry.value}</div>
                          <div style={{ fontSize:10, color:C.sub, marginTop:1 }}>{entry.metric}</div>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                // Multiple challenges — show per-challenge sections
                leaderboardGroups.map(([challengeKey, challengeGroup]: [string, any]) => (
                  <div key={challengeKey} style={{ background:C.white, borderRadius:18, border:`2px solid ${C.blueMid}`, overflow:"hidden", marginBottom:16 }}>
                    <div style={{ background:`linear-gradient(135deg,${catColor},${catColor}CC)`, padding:"14px 20px" }}>
                      <div style={{ fontWeight:900, fontSize:15, color:"#fff" }}>{challengeGroup.emoji} {challengeGroup.name}</div>
                    </div>
                    <div style={{ padding:"8px 0" }}>
                      {challengeGroup.entries.map((entry:any) => {
                        const entryHref = profileHref(entry.username, entry.userId);
                        return (
                        <div key={`${challengeKey}-${entry.rank}`} style={{ display:"flex", alignItems:"center", gap:14, padding:"14px 20px", borderBottom:`1px solid ${C.blueLight}`, cursor:"pointer" }}
                          onClick={() => entryHref && router.push(entryHref)}
                          onMouseEnter={() => entryHref && router.prefetch(entryHref)}
                          onPointerEnter={() => entryHref && router.prefetch(entryHref)}>
                          <div style={{ width:32, height:32, borderRadius:"50%", background:entry.rank<=3?`linear-gradient(135deg,${["#F5A623","#9E9E9E","#CD7F32"][entry.rank-1]},${["#FFD700","#BDBDBD","#E8A87C"][entry.rank-1]})`:"#1A2A1A", display:"flex", alignItems:"center", justifyContent:"center", fontWeight:900, fontSize:13, color:entry.rank<=3?"#fff":C.sub, flexShrink:0 }}>
                            {entry.rank <= 3 ? ["🥇","🥈","🥉"][entry.rank-1] : `#${entry.rank}`}
                          </div>
                          <div style={{ width:44, height:44, borderRadius:"50%", background:`linear-gradient(135deg,${catColor},${catColor}AA)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:13, fontWeight:900, color:"#fff", flexShrink:0, overflow:"hidden" }}>
                            {(entry as any).avatarUrl ? <img src={(entry as any).avatarUrl} loading="lazy" decoding="async" style={{width:"100%",height:"100%",objectFit:"cover"}} alt=""/> : entry.avatar}
                          </div>
                          <div style={{ flex:1 }}>
                            <div style={{ fontWeight:800, fontSize:14, color:C.text }}>{entry.name}</div>
                            <div style={{ fontSize:11, color:C.sub, marginTop:2 }}>{entry.score}</div>
                          </div>
                          <div style={{ textAlign:"right" }}>
                            <div style={{ fontWeight:900, fontSize:14, color:catColor }}>{entry.value}</div>
                            <div style={{ fontSize:10, color:C.sub, marginTop:1 }}>{entry.metric}</div>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* ── CHALLENGES ── */}
          {false && tab==="challenges" && (
            <div>
              {/* Active / Completed sub-tabs + action buttons */}
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14,gap:10}}>
                <div style={{display:"flex",background:"#161D19",borderRadius:12,padding:4,flex:1}}>
                  {([
                    {key:"active",    label:"⚡ Active"},
                    {key:"completed", label:"🏅 Completed"},
                  ] as const).map(t=>(
                    <button key={t.key} onClick={()=>setChallengeViewTab(t.key)} style={{
                      flex:1,padding:"8px 6px",borderRadius:9,border:"none",cursor:"pointer",
                      fontWeight:700,fontSize:13,transition:"all 0.15s",
                      background:challengeViewTab===t.key?`linear-gradient(135deg,${catColor},${catColor}CC)`:"transparent",
                      color:challengeViewTab===t.key?"#fff":"#6B7280",
                    }}>{t.label}</button>
                  ))}
                </div>
                {/* Challenges are open to ALL group members (not just admins).
                    Owners get goals + wars + challenges; members get challenges. */}
                {group._dbId && isMemberDB && challengeViewTab==="active" && (
                  <button onClick={()=>setShowChallengeModal(true)} style={{
                    padding:"8px 14px",borderRadius:12,border:"none",flexShrink:0,
                    background:"#161D19",border:"1px solid #1B231E",
                    color:"#9CA3AF",fontWeight:700,fontSize:13,cursor:"pointer",
                  }}>+ Challenge</button>
                )}
              </div>

              {challengeViewTab === "completed" ? (
                /* ── COMPLETED TAB ── */
                <div>
                  {/* Completed member challenges */}
                  {(()=>{
                    const now=new Date();
                    const completed=displayChallenges.filter((ch:any)=>ch.is_active===false||(ch.deadline&&new Date(ch.deadline)<=now));
                    if(completed.length===0) return (
                      <div style={{textAlign:"center",padding:"40px 20px",color:"#6B7280"}}>
                        <div style={{fontSize:40,marginBottom:12}}>🏅</div>
                        <div style={{fontWeight:700,fontSize:15,color:"#F0F0F0",marginBottom:8}}>No completed challenges yet</div>
                        <div style={{fontSize:13}}>Finished challenges will show up here.</div>
                      </div>
                    );
                    if(completed.length===0) return null;
                    const topPs = (ch:any) => Array.isArray(ch.challenge_participants)
                      ? [...ch.challenge_participants].sort((a:any,b:any)=>(b.score||0)-(a.score||0)).slice(0,3)
                      : [];
                    return (
                      <div>
                        <div style={{fontWeight:800,fontSize:14,color:"#9CA3AF",marginBottom:12}}>🏅 Past Member Challenges</div>
                        {completed.map((ch:any)=>(
                          <div key={ch.id} style={{background:"linear-gradient(135deg,#FFFBEE,#FEF3C7)",borderRadius:18,
                            border:"2px solid #F5A623",marginBottom:16,overflow:"hidden"}}>
                            <div style={{background:"linear-gradient(135deg,#F5A623,#FFD700)",padding:"16px 20px",
                              borderBottom:"1px solid #F5A623",display:"flex",alignItems:"center",gap:12}}>
                              <div style={{width:52,height:52,borderRadius:14,
                                background:"linear-gradient(135deg,#F5A623,#FFD700)",
                                display:"flex",alignItems:"center",justifyContent:"center",fontSize:24,flexShrink:0}}>
                                {ch.emoji||"🏆"}
                              </div>
                              <div style={{flex:1}}>
                                <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}>
                                  <span style={{fontWeight:900,fontSize:16,color:"#92400E"}}>{ch.name}</span>
                                  <span style={{background:"#F5A623",color:"#fff",fontSize:10,fontWeight:800,padding:"2px 8px",borderRadius:99}}>✓ Ended</span>
                                </div>
                                <div style={{fontSize:12,color:"#92400E"}}>
                                  👥 {ch.participant_count||ch.participants||0} participated
                                  {ch.deadline&&<span> · Ended {new Date(ch.deadline).toLocaleDateString('en-US',{month:"short",day:"numeric",year:"numeric"})}</span>}
                                </div>
                                {ch.metric_label&&<div style={{fontSize:11,color:"#B45309",fontWeight:700,marginTop:2}}>📊 {ch.metric_label}</div>}
                              </div>
                            </div>
                            <div style={{padding:"14px 20px"}}>
                              <p style={{fontSize:13,color:"#92400E",lineHeight:1.6,marginBottom:14}}>{ch.description||ch.desc}</p>
                              {topPs(ch).length>0&&(
                                <div>
                                  <div style={{fontSize:11,fontWeight:800,color:"#92400E",textTransform:"uppercase" as const,letterSpacing:0.8,marginBottom:8}}>🏅 Top Finishers</div>
                                  {topPs(ch).map((p:any,idx:number)=>(
                                    <div key={p.user_id||idx} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                                      <span style={{fontSize:14}}>{["🥇","🥈","🥉"][idx]||"🎖️"}</span>
                                      <div style={{width:28,height:28,borderRadius:"50%",background:"linear-gradient(135deg,#F5A623,#FFD700)",
                                        display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,fontWeight:900,color:"#fff",overflow:"hidden",flexShrink:0}}>
                                        {p.users?.avatar_url?<img src={p.users.avatar_url} loading="lazy" decoding="async" alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:(p.users?.full_name||p.users?.username||"?")[0]}
                                      </div>
                                      <span style={{fontSize:13,fontWeight:700,color:"#92400E",flex:1}}>{p.users?.full_name||p.users?.username||"Member"}</span>
                                      <span style={{fontSize:12,fontWeight:800,color:"#F5A623"}}>{p.score} {ch.metric_unit||"pts"}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {isOwnerOrMod && (
                                <button onClick={()=>deleteMemberChallenge(ch.id)}
                                  style={{marginTop:8,padding:"8px 0",width:"100%",borderRadius:10,
                                    border:"1px solid rgba(239,68,68,0.3)",background:"rgba(239,68,68,0.08)",
                                    color:"#EF4444",fontWeight:700,fontSize:12,cursor:"pointer"}}>
                                  🗑 Delete Challenge
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              ) : (
                /* ── ACTIVE TAB ── */
                <div>
                  {/* ── MEMBER CHALLENGES (opt-in) ── */}
              <div style={{fontWeight:800,fontSize:14,color:"#F0F0F0",marginBottom:12,display:"flex",alignItems:"center",gap:8}}>
                ⚡ Member Challenges
                <span style={{fontSize:11,color:"#6B7280",fontWeight:400}}>· optional, members choose to join</span>
              </div>
              {(() => {
                const now = new Date();
                const activeChallenges = displayChallenges.filter((ch: any) =>
                  ch.is_active !== false && (!ch.deadline || new Date(ch.deadline) > now)
                );
                const completedChallenges = displayChallenges.filter((ch: any) =>
                  ch.is_active === false || (ch.deadline && new Date(ch.deadline) <= now)
                );

                const renderChallengeCard = (ch: any, isCompleted = false) => {
                  const isJoined = joinedChallenges[ch.id] || joinedChallengeIdsDB.includes(ch.id);
                  const diff = ch.difficulty;
                  const deadline = ch.deadline ? new Date(ch.deadline).toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' }) : null;
                  const topParticipants = Array.isArray(ch.challenge_participants)
                    ? [...ch.challenge_participants].sort((a: any, b: any) => (b.score||0) - (a.score||0)).slice(0, 3)
                    : [];

                  return (
                    <div key={ch.id} style={{ background:isCompleted?"linear-gradient(135deg,#FFFBEE,#FEF3C7)":C.white, borderRadius:18, border:`2px solid ${isCompleted?"#F5A623":C.blueMid}`, marginBottom:16, overflow:"hidden" }}>
                      <div style={{ background:isCompleted?`linear-gradient(135deg,#F5A623,#FFD700)`:`linear-gradient(135deg,${catColor}22,${catColor}11)`, padding:"16px 20px", borderBottom:`1px solid ${isCompleted?"#F5A623":C.blueMid}` }}>
                        <div style={{ display:"flex", alignItems:"center", gap:12 }}>
                          <div style={{ width:52, height:52, borderRadius:14, background:isCompleted?`linear-gradient(135deg,#F5A623,#FFD700)`:`linear-gradient(135deg,${catColor},${catColor}CC)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:24, flexShrink:0 }}>
                            {ch.emoji || '🏆'}
                          </div>
                          <div style={{ flex:1 }}>
                            <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4 }}>
                              <span style={{ fontWeight:900, fontSize:16, color:isCompleted?"#92400E":C.text }}>{ch.name}</span>
                              {diff && <span style={{ background:(DIFFICULTY_COLORS[diff]||catColor)+"22", color:DIFFICULTY_COLORS[diff]||catColor, fontSize:10, fontWeight:800, padding:"2px 8px", borderRadius:99, border:`1px solid ${(DIFFICULTY_COLORS[diff]||catColor)}44` }}>{diff}</span>}
                              {isCompleted && <span style={{ background:"#F5A623", color:"#fff", fontSize:10, fontWeight:800, padding:"2px 8px", borderRadius:99 }}>✓ Ended</span>}
                            </div>
                            <div style={{ fontSize:12, color:isCompleted?"#92400E":C.sub }}>
                              👥 {ch.participant_count || ch.participants || 0} participating
                              {deadline && <span> · 📅 {isCompleted?"Ended":"Ends"} {deadline}</span>}
                            </div>
                            {ch.metric_label && <div style={{ fontSize:11, color:isCompleted?"#B45309":catColor, fontWeight:700, marginTop:2 }}>📊 Tracking: {ch.metric_label}{ch.metric_unit ? ` (${ch.metric_unit})` : ''}</div>}
                          </div>
                        </div>
                      </div>
                      <div style={{ padding:"14px 20px" }}>
                        <p style={{ fontSize:13, color:C.sub, lineHeight:1.6, marginBottom:14 }}>{ch.description || ch.desc}</p>
                        {/* Hall of Fame for completed */}
                        {isCompleted && topParticipants.length > 0 && (
                          <div style={{ marginBottom:14 }}>
                            <div style={{ fontSize:11, fontWeight:800, color:"#92400E", textTransform:"uppercase", letterSpacing:0.8, marginBottom:8 }}>🏅 Top Finishers</div>
                            {topParticipants.map((p: any, idx: number) => (
                              <div key={p.user_id || idx} style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6 }}>
                                <span style={{ fontSize:14 }}>{["🥇","🥈","🥉"][idx]||"🎖️"}</span>
                                <div style={{ width:28, height:28, borderRadius:"50%", background:`linear-gradient(135deg,#F5A623,#FFD700)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:10, fontWeight:900, color:"#fff", overflow:"hidden", flexShrink:0 }}>
                                  {p.users?.avatar_url ? <img src={p.users.avatar_url} loading="lazy" decoding="async" alt="" style={{ width:"100%", height:"100%", objectFit:"cover" }} /> : (p.users?.full_name||p.users?.username||'?')[0]}
                                </div>
                                <span style={{ fontSize:13, fontWeight:700, color:C.text, flex:1 }}>{p.users?.full_name || p.users?.username || 'Member'}</span>
                                <span style={{ fontSize:12, fontWeight:800, color:"#F5A623" }}>{p.score} {ch.metric_unit||'pts'}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {!isCompleted && (
                          <div style={{ display:"flex", gap:8 }}>
                            <button onClick={() => handleJoinChallenge(ch)}
                              style={{ flex:1, padding:"10px", borderRadius:12, border:"none", background:isJoined?"#F0FDF4":`linear-gradient(135deg,${catColor},${catColor}CC)`, color:isJoined?catColor:"#fff", fontWeight:800, fontSize:14, cursor:"pointer" }}>
                              {isJoined ? `✓ Joined — ${ch.emoji || '🏆'} Challenge Accepted!` : "Accept Challenge"}
                            </button>
                            {isJoined && (
                              <button onClick={() => setLogProgressChallenge(ch)}
                                style={{ padding:"10px 16px", borderRadius:12, border:`2px solid ${catColor}`, background:"transparent", color:catColor, fontWeight:800, fontSize:13, cursor:"pointer" }}>
                                Log Progress
                              </button>
                            )}
                            {isOwnerOrMod && (
                              <button onClick={() => deleteMemberChallenge(ch.id)}
                                style={{ padding:"10px 14px", borderRadius:12, border:"1px solid rgba(239,68,68,0.3)",
                                  background:"rgba(239,68,68,0.1)", color:"#EF4444",
                                  fontWeight:700, fontSize:13, cursor:"pointer" }}>
                                🗑
                              </button>
                            )}
                          </div>
                        )}
                        {!isCompleted && isJoined && challengeScores[ch.id] !== undefined && (
                          <div style={{ marginTop:8, fontSize:12, color:C.sub }}>
                            Your score: <strong style={{ color:catColor }}>{challengeScores[ch.id]}</strong> {ch.metric_unit || ''}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                };

                return (
                  <>
                    {activeChallenges.length === 0 && completedChallenges.length === 0 && (
                      <div style={{ textAlign:"center", padding:"24px", background:C.white, borderRadius:18, border:`2px dashed ${C.blueMid}` }}>
                        <div style={{ fontSize:24, marginBottom:6 }}>⚡</div>
                        <div style={{ fontWeight:700, fontSize:13, color:"#4A9D6E", marginBottom:3 }}>No challenges yet</div>
                        <div style={{ fontSize:12, color:C.sub }}>Create the first challenge for this group!</div>
                      </div>
                    )}
                    {activeChallenges.length > 0 && (
                      <div>
                        <div style={{ fontWeight:800, fontSize:14, color:C.text, marginBottom:12, display:"flex", alignItems:"center", gap:8 }}>
                          ⚡ Active <span style={{ background:`${catColor}22`, color:catColor, fontSize:11, padding:"2px 8px", borderRadius:99 }}>{activeChallenges.length}</span>
                        </div>
                        {activeChallenges.map((ch: any) => renderChallengeCard(ch, false))}
                      </div>
                    )}
                  </>
                );
              })()}
                </div>
              )}
            </div>
          )}

          {/* ── MOBILE: Events tab ── */}
          {tab === "events" && (
            <div className="groups-mobile-tab-content">
              <div style={{ marginBottom:12, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                <div>
                  <div style={{ fontWeight:900, fontSize:15, color:C.text, marginBottom:4 }}>🗓️ Upcoming Events</div>
                  <div style={{ fontSize:12, color:C.sub }}>{displayEvents.length} scheduled</div>
                </div>
                {group._dbId && (isOwnerDB || isMemberDB) && (
                  <Link href={`/events/new?group_id=${group._dbId}`} style={{ padding:"7px 14px", borderRadius:10, border:"none", background:`linear-gradient(135deg,${catColor},${catColor}CC)`, color:"#fff", fontWeight:700, fontSize:12, cursor:"pointer", textDecoration:"none", display:"inline-block" }}>+ Event</Link>
                )}
              </div>

              {/* Approval queue — owner only. Members see only approved events. */}
              {isOwnerDB && pendingEvents.length > 0 && (
                <div style={{ background: "rgba(245,166,35,0.08)", border: "1.5px solid rgba(245,166,35,0.3)", borderRadius: 14, padding: 14, marginBottom: 16 }}>
                  <div style={{ fontWeight: 800, fontSize: 13, color: "#F5A623", marginBottom: 10, display: "flex", alignItems: "center", gap: 6 }}>
                    📋 Pending Approval
                    <span style={{ background: "#F5A623", color: "#000", fontSize: 11, fontWeight: 900, padding: "2px 8px", borderRadius: 99 }}>{pendingEvents.length}</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {pendingEvents.map((e: any) => {
                      const userObj = (e as any).users;
                      const creatorName = userObj?.full_name || userObj?.username || "Member";
                      return (
                        <div key={e.id} style={{ background: C.white, border: `1.5px solid ${C.blueMid}`, borderRadius: 12, padding: 12 }}>
                          <div style={{ fontWeight: 800, fontSize: 14, color: C.text, marginBottom: 4 }}>{e.title}</div>
                          <div style={{ fontSize: 11, color: C.sub, marginBottom: 8 }}>
                            Submitted by <strong>{creatorName}</strong>
                            {e.event_date && !e.date_tbd && ` · ${new Date(e.event_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`}
                            {e.location_name && ` · ${e.location_name}`}
                          </div>
                          {e.description && (
                            <div style={{ fontSize: 12, color: C.sub, marginBottom: 10, lineHeight: 1.5 }}>{e.description.slice(0, 180)}{e.description.length > 180 ? "..." : ""}</div>
                          )}
                          <div style={{ display: "flex", gap: 8 }}>
                            <button onClick={() => approvePendingEvent(e.id)} style={{ flex: 1, padding: "8px 12px", borderRadius: 10, border: "none", background: "linear-gradient(135deg, #1F5F3F, #4A9D6E)", color: "#fff", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>✓ Approve</button>
                            <button onClick={() => rejectPendingEvent(e.id)} style={{ flex: 1, padding: "8px 12px", borderRadius: 10, border: "1.5px solid #1B231E", background: "transparent", color: "#EF4444", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>✗ Reject</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {displayEvents.map((event:any) => (
                <EventCard key={event.id} event={event} catColor={catColor}
                  commentInputs={commentInputs} setCommentInputs={setCommentInputs}
                  eventComments={eventComments} addEventComment={addEventComment}
                  onRSVP={handleRSVP} rsvped={rsvpedEvents.has(event.id)} />
              ))}
            </div>
          )}

          {tab === "war" && (() => {
            const dbId = group._dbId;
            const METRICS: Record<string,{label:string;icon:string;unit:string}> = {
              miles_run:{label:"Miles Run",icon:"🏃",unit:"mi"},
              miles_walked:{label:"Miles Walked",icon:"🚶",unit:"mi"},
              miles_cycled:{label:"Miles Cycled",icon:"🚴",unit:"mi"},
              total_workouts:{label:"Total Workouts",icon:"💪",unit:""},
              weight_lifted:{label:"Weight Lifted",icon:"🏋️",unit:"lbs"},
              weight_lost:{label:"Weight Lost",icon:"⚖️",unit:"lbs"},
            };
            const LIFT_TYPES = [{key:"bench_press",label:"Bench Press"},{key:"squat",label:"Squat"},{key:"deadlift",label:"Deadlift"},{key:"dumbbell_curl",label:"Dumbbell Curl"}];
            const warLive = (c: any) => !c.end_date || new Date(c.end_date).getTime() > Date.now();
            const active = warChallenges.filter(c => c.status === "active" && warLive(c));
            const open   = warChallenges.filter(c => c.status === "open" && warLive(c));
            const done   = warChallenges.filter(c => ["completed","cancelled"].includes(c.status));

            return (
              <div>
                {/* Header */}
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
                  <div style={{fontSize:13,color:"#9CA3AF",fontWeight:600}}>Your group vs other groups</div>
                  {isOwnerOrMod && (
                    <button onClick={()=>setShowCreateWar(true)} style={{
                      padding:"8px 14px",borderRadius:12,border:"none",
                      background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
                      color:"#fff",fontWeight:700,fontSize:13,cursor:"pointer",
                    }}>+ Create War</button>
                  )}
                </div>

                {/* Sub-tabs: Our Wars vs Find Opponents */}
                <div style={{display:"flex",gap:6,marginBottom:16,background:"#161D19",borderRadius:12,padding:4}}>
                  {([
                    {key:"ours",label:`⚔️ Our Wars (${active.length + open.length})`},
                    {key:"discover",label:`🔍 Find Opponents (${openBoardChallenges.length})`},
                  ] as const).map(t=>(
                    <button key={t.key} onClick={()=>setOpenBoardTab(t.key)} style={{
                      flex:1,padding:"8px 6px",borderRadius:9,border:"none",cursor:"pointer",
                      fontWeight:700,fontSize:12,transition:"all 0.15s",
                      background:openBoardTab===t.key?"linear-gradient(135deg,#1F5F3F,#4A9D6E)":"transparent",
                      color:openBoardTab===t.key?"#fff":"#6B7280",
                    }}>{t.label}</button>
                  ))}
                </div>

                {/* Success banner */}
                {warPosted && (
                  <div style={{
                    background:"rgba(124,58,237,0.12)",border:"1px solid #4A9D6E",
                    borderRadius:12,padding:"12px 16px",marginBottom:16,
                    display:"flex",alignItems:"center",gap:10,
                  }}>
                    <span style={{fontSize:20}}>🔍</span>
                    <div>
                      <div style={{fontWeight:700,fontSize:14,color:"#4A9D6E"}}>War posted! Searching for an opponent...</div>
                      <div style={{fontSize:12,color:"#6B7280",marginTop:2}}>Your challenge is now visible under "Find Opponents" for other groups to accept.</div>
                    </div>
                  </div>
                )}

                {warLoading ? (
                  <div style={{textAlign:"center",padding:40,color:"#6B7280"}}>Loading wars...</div>
                ) : openBoardTab === "discover" ? (
                  /* ── DISCOVER: Open challenges from other groups ── */
                  <div>
                    {openBoardChallenges.length === 0 ? (
                      <div style={{textAlign:"center",padding:"40px 20px",color:"#6B7280"}}>
                        <div style={{fontSize:40,marginBottom:12}}>🏳️</div>
                        <div style={{fontWeight:700,fontSize:16,color:"#F0F0F0",marginBottom:8}}>No open challenges</div>
                        <div style={{fontSize:13}}>No other groups are looking for opponents right now. Check back later!</div>
                      </div>
                    ) : openBoardChallenges.map(chal => {
                      const meta = METRICS[chal.metric] || METRICS.miles_run;
                      const LIFT_LABELS: Record<string,string> = {bench_press:"Bench Press",squat:"Squat",deadlift:"Deadlift",dumbbell_curl:"Dumbbell Curl"};
                      return (
                        <div key={chal.id} style={{background:"#111118",borderRadius:16,
                          border:"1px solid #1B231E",marginBottom:12,overflow:"hidden"}}>
                          {/* Header */}
                          <div style={{padding:"14px 16px 10px"}}>
                            {/* Challenger group */}
                            <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
                              <div style={{width:36,height:36,borderRadius:10,background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
                                display:"flex",alignItems:"center",justifyContent:"center",fontSize:18,flexShrink:0}}>
                                {chal.creator_group?.emoji||"💪"}
                              </div>
                              <div>
                                <div style={{fontSize:11,color:"#6B7280",fontWeight:600}}>CHALLENGE FROM</div>
                                <div style={{fontWeight:800,fontSize:14,color:"#F0F0F0"}}>{chal.creator_group?.name||"Unknown Group"}</div>
                              </div>
                            </div>

                            {/* Title + description */}
                            <div style={{fontWeight:900,fontSize:17,color:"#F0F0F0",marginBottom:4}}>{chal.title}</div>
                            {chal.description && (
                              <div style={{fontSize:13,color:"#9CA3AF",marginBottom:10,lineHeight:1.5,
                                fontStyle:"italic",padding:"8px 10px",background:"rgba(255,255,255,0.03)",
                                borderRadius:8,borderLeft:"2px solid #1F5F3F"}}>
                                "{chal.description}"
                              </div>
                            )}

                            {/* Stat pills */}
                            <div style={{display:"flex",gap:6,flexWrap:"wrap" as const,marginBottom:8}}>
                              <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                background:"rgba(6,182,212,0.12)",color:"#06B6D4"}}>
                                {meta.icon} {meta.label}{chal.lift_type?` · ${LIFT_LABELS[chal.lift_type]||""}` :""}
                              </span>
                              <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                background:"rgba(124,58,237,0.12)",color:"#4A9D6E"}}>
                                ⚔️ {chal.member_count}v{chal.member_count}
                              </span>
                              <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                background:"rgba(245,166,35,0.12)",color:"#F5A623"}}>
                                ⏱ {chal.duration_days} days
                              </span>
                              {chal.goal>0 && (
                                <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                  background:"rgba(124,58,237,0.12)",color:"#4A9D6E"}}>
                                  🎯 Goal: {chal.goal}{meta.unit}
                                </span>
                              )}
                            </div>
                            {chal.stakes && (
                              <div style={{fontSize:11,color:"#F5A623",background:"rgba(245,166,35,0.08)",
                                borderRadius:8,padding:"6px 10px"}}>
                                🏅 Stakes: {chal.stakes}
                              </div>
                            )}
                          </div>

                          {/* Accept footer */}
                          <div style={{padding:"10px 16px",borderTop:"1px solid #1E1E2E"}}>
                            {isOwnerOrMod ? (
                              <button onClick={()=>acceptWarChallenge(chal)} style={{
                                width:"100%",padding:"11px 0",borderRadius:10,border:"none",
                                background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
                                color:"#fff",fontWeight:800,fontSize:14,cursor:"pointer",
                              }}>⚔️ Accept This Challenge</button>
                            ) : (
                              <div style={{fontSize:12,color:"#6B7280",textAlign:"center" as const,padding:"4px 0"}}>
                                Only group admins can accept challenges
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div>
                    {warHistoryTab === "active" ? (<>
                    {/* Active challenges */}
                    {active.map(chal => {
                      const meta = METRICS[chal.metric] || METRICS.miles_run;
                      const isCreator = chal.creator_group_id === dbId;
                      const myScore = isCreator ? chal.creator_score : chal.opponent_score;
                      const theirScore = isCreator ? chal.opponent_score : chal.creator_score;
                      const myGroupName = isCreator ? chal.creator_group?.name : chal.opponent_group?.name;
                      const theirGroupName = isCreator ? chal.opponent_group?.name : chal.creator_group?.name;
                      const myMembers = (chal.group_challenge_members||[]).filter((m:any)=>m.group_id===dbId);
                      const top5 = [...myMembers].sort((a:any,b:any)=>(b.contribution||b.weight_entry||0)-(a.contribution||a.weight_entry||0)).slice(0,5);
                      const media = chal.group_challenge_media || [];
                      const isExpanded = expandedChallenge === chal.id;
                      const daysLeft = chal.end_date ? Math.max(0,Math.ceil((new Date(chal.end_date).getTime()-Date.now())/86400000)) : null;
                      const total = (myScore||0)+(theirScore||0)||1;
                      const myPct = Math.round(((myScore||0)/total)*100);

                      return (
                        <div key={chal.id} style={{marginBottom:14,borderRadius:18,overflow:"hidden",
                          border:"2px solid #1F5F3F",background:"#0D0820"}}>
                          {/* Challenge header */}
                          <button onClick={()=>setExpandedChallenge(isExpanded?null:chal.id)}
                            style={{width:"100%",background:"linear-gradient(135deg,#1B231E,#1A0F30)",
                              padding:"14px 16px",border:"none",cursor:"pointer",textAlign:"left"}}>
                            {/* Group-vs-group banner — emojis bracket the
                                title so it reads "🟣 Group A vs Group B 🔵"
                                at a glance. Used to be just the war title
                                with a small metric line; now you can see
                                who you're up against without expanding. */}
                            <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8,fontSize:11,color:"#9CA3AF",fontWeight:700}}>
                              <span style={{fontSize:14}}>{(isCreator?chal.creator_group:chal.opponent_group)?.emoji||"💪"}</span>
                              <span style={{color:"#4A9D6E",fontWeight:800}}>{myGroupName||"Us"}</span>
                              <span style={{color:"#6B7280"}}>vs</span>
                              <span style={{color:"#06B6D4",fontWeight:800}}>{theirGroupName||"Them"}</span>
                              <span style={{fontSize:14}}>{(isCreator?chal.opponent_group:chal.creator_group)?.emoji||"💪"}</span>
                            </div>

                            <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
                              <div style={{flex:1,minWidth:0}}>
                                <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4,flexWrap:"wrap" as const}}>
                                  <span style={{fontSize:18}}>{meta.icon}</span>
                                  <span style={{fontWeight:900,fontSize:15,color:"#F0F0F0"}}>{chal.title}</span>
                                  <span style={{fontSize:10,fontWeight:700,padding:"2px 8px",borderRadius:99,
                                    background:"rgba(124,58,237,0.15)",color:"#4A9D6E"}}>LIVE</span>
                                </div>
                                {/* Detail line — metric + lift type + days
                                    left + (when set) goal target + member
                                    count. Pipes are unicode bullets so they
                                    wrap cleanly on narrow screens. */}
                                <div style={{fontSize:11,color:"#6B7280",lineHeight:1.5}}>
                                  {meta.label}
                                  {chal.lift_type?` · ${LIFT_TYPES.find(l=>l.key===chal.lift_type)?.label}`:""}
                                  {chal.goal>0?` · 🎯 ${chal.goal}${meta.unit}`:""}
                                  {daysLeft!==null?` · ⏱ ${daysLeft}d left`:""}
                                  {(() => {
                                    const total = (chal.group_challenge_members||[]).length;
                                    return total > 0 ? ` · ${total} player${total===1?"":"s"}` : "";
                                  })()}
                                </div>
                                {/* Stakes preview — only render when set so
                                    cards without stakes stay compact. */}
                                {chal.stakes && (
                                  <div style={{marginTop:6,fontSize:11,color:"#F5A623",fontStyle:"italic"}}>
                                    🏅 {chal.stakes}
                                  </div>
                                )}
                              </div>
                              <svg viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2.5"
                                style={{width:16,height:16,flexShrink:0,transform:isExpanded?"rotate(180deg)":"none",transition:"transform 0.2s",marginTop:4}}>
                                <path d="M6 9l6 6 6-6"/>
                              </svg>
                            </div>

                            {/* Score bar */}
                            <div style={{marginTop:12}}>
                              <div style={{display:"flex",justifyContent:"space-between",marginBottom:5,fontSize:12,fontWeight:700}}>
                                <span style={{color:"#4A9D6E"}}>{myGroupName||"Us"} — {myScore||0}{meta.unit}</span>
                                <span style={{color:"#06B6D4"}}>{theirGroupName||"Them"} — {theirScore||0}{meta.unit}</span>
                              </div>
                              <div style={{height:10,borderRadius:99,background:"#1E1E2E",overflow:"hidden",display:"flex"}}>
                                <div style={{width:`${myPct}%`,background:"#1F5F3F",borderRadius:"99px 0 0 99px",transition:"width 0.5s"}}/>
                                <div style={{flex:1,background:"#06B6D4",borderRadius:"0 99px 99px 0"}}/>
                              </div>
                              <div style={{display:"flex",justifyContent:"space-between",marginTop:3,fontSize:10,color:"#6B7280"}}>
                                <span>{myPct}%</span>
                                {(() => {
                                  // Show leader chip in the middle when one
                                  // side is meaningfully ahead. Hidden at 0-0
                                  // (start of war) and on ties.
                                  const diff = (myScore||0) - (theirScore||0);
                                  if (myScore === 0 && theirScore === 0) return null;
                                  if (diff === 0) return <span style={{color:"#9CA3AF",fontWeight:700}}>tied</span>;
                                  return (
                                    <span style={{color:diff>0?"#4A9D6E":"#06B6D4",fontWeight:800}}>
                                      {diff>0?myGroupName||"Us":theirGroupName||"Them"} +{Math.abs(diff)}{meta.unit}
                                    </span>
                                  );
                                })()}
                                <span>{100-myPct}%</span>
                              </div>
                            </div>
                          </button>

                          {/* Expanded scoreboard */}
                          {isExpanded && (()=>{
                            const allMembers = chal.group_challenge_members || [];
                            const myTeam = allMembers.filter((m:any)=>m.group_id===dbId)
                              .sort((a:any,b:any)=>(b.contribution||0)-(a.contribution||0));
                            const theirTeam = allMembers.filter((m:any)=>m.group_id!==dbId)
                              .sort((a:any,b:any)=>(b.contribution||0)-(a.contribution||0));
                            const maxVal = Math.max(...allMembers.map((m:any)=>m.contribution||0), 1);
                            const isMember = myTeam.some((m:any)=>m.user_id===currentUser?.id);

                            const MemberRow = ({m, rank, color}: {m:any, rank:number, color:string}) => {
                              const u = m.users;
                              const val = m.contribution || 0;
                              const pct = Math.round((val/maxVal)*100);
                              const medals = ["🥇","🥈","🥉"];
                              return (
                                <div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 0",
                                  borderBottom:"1px solid rgba(255,255,255,0.04)"}}>
                                  <span style={{width:20,fontSize:13,textAlign:"center" as const,flexShrink:0}}>
                                    {rank<=3 ? medals[rank-1] : <span style={{fontSize:11,color:"#6B7280"}}>#{rank}</span>}
                                  </span>
                                  <UserAvatar user={u} size={32} color={color} />
                                  <div style={{flex:1,minWidth:0}}>
                                    <div style={{fontSize:12,fontWeight:700,color:"#F0F0F0",
                                      overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                                      {u?.full_name||u?.username||"Member"}
                                      {m.user_id===currentUser?.id && <span style={{fontSize:10,color:color,marginLeft:4}}>YOU</span>}
                                    </div>
                                    <div style={{height:3,background:"rgba(255,255,255,0.06)",borderRadius:99,marginTop:3,overflow:"hidden"}}>
                                      <div style={{width:`${pct}%`,height:"100%",background:color,borderRadius:99,
                                        transition:"width 0.6s"}}/>
                                    </div>
                                  </div>
                                  <span style={{fontSize:12,fontWeight:800,color:rank===1?color:"#9CA3AF",flexShrink:0}}>
                                    {val}{meta.unit}
                                  </span>
                                </div>
                              );
                            };

                            return (
                              <div style={{borderTop:"1px solid #1B231E"}}>
                                {/* War stats strip — prominent at-a-glance
                                    info inside the expanded card. Was just
                                    a scoreboard + photos before; users had
                                    to do mental math to figure out how the
                                    war was actually going. Each tile shows
                                    one piece of useful context: where we
                                    are in the timeline, total work done,
                                    and lead size. Tiles auto-hide their
                                    rows when no useful value exists. */}
                                {(() => {
                                  const startDate = chal.created_at ? new Date(chal.created_at) : null;
                                  const daysRunning = startDate ? Math.max(0, Math.floor((Date.now() - startDate.getTime()) / 86400000)) : null;
                                  const totalCombined = (myScore || 0) + (theirScore || 0);
                                  // Find the single highest contributor across both teams.
                                  const topMember = [...allMembers].sort((a:any,b:any) => (b.contribution||0) - (a.contribution||0))[0];
                                  const topUser = topMember?.users;
                                  const topVal = topMember?.contribution || 0;
                                  const topGroupColor = topMember?.group_id === dbId ? "#1F5F3F" : "#06B6D4";
                                  const goalRemaining = chal.goal > 0 ? Math.max(0, chal.goal - totalCombined) : null;

                                  return (
                                    <div style={{
                                      display: "grid",
                                      gridTemplateColumns: "repeat(4, 1fr)",
                                      gap: 1,
                                      background: "#1B231E",
                                      padding: 1,
                                    }}>
                                      {/* Started X days ago */}
                                      <div style={{background:"#0D0820",padding:"10px 6px",textAlign:"center" as const}}>
                                        <div style={{fontSize:16,marginBottom:2}}>📅</div>
                                        <div style={{fontWeight:900,fontSize:15,color:"#F0F0F0",lineHeight:1}}>
                                          {daysRunning !== null ? `${daysRunning}d` : "—"}
                                        </div>
                                        <div style={{fontSize:9,fontWeight:700,color:"#6B7280",textTransform:"uppercase" as const,letterSpacing:0.5,marginTop:4}}>
                                          Running
                                        </div>
                                      </div>
                                      {/* Days left */}
                                      <div style={{background:"#0D0820",padding:"10px 6px",textAlign:"center" as const}}>
                                        <div style={{fontSize:16,marginBottom:2}}>⏱</div>
                                        <div style={{fontWeight:900,fontSize:15,color:daysLeft !== null && daysLeft <= 1 ? "#F5A623" : "#F0F0F0",lineHeight:1}}>
                                          {daysLeft !== null ? `${daysLeft}d` : "—"}
                                        </div>
                                        <div style={{fontSize:9,fontWeight:700,color:"#6B7280",textTransform:"uppercase" as const,letterSpacing:0.5,marginTop:4}}>
                                          Left
                                        </div>
                                      </div>
                                      {/* Combined total */}
                                      <div style={{background:"#0D0820",padding:"10px 6px",textAlign:"center" as const}}>
                                        <div style={{fontSize:16,marginBottom:2}}>{meta.icon}</div>
                                        <div style={{fontWeight:900,fontSize:15,color:"#F0F0F0",lineHeight:1}}>
                                          {totalCombined}<span style={{fontSize:10,fontWeight:700,color:"#9CA3AF",marginLeft:1}}>{meta.unit}</span>
                                        </div>
                                        <div style={{fontSize:9,fontWeight:700,color:"#6B7280",textTransform:"uppercase" as const,letterSpacing:0.5,marginTop:4}}>
                                          {goalRemaining !== null ? `${goalRemaining}${meta.unit} to goal` : "Total"}
                                        </div>
                                      </div>
                                      {/* Top contributor */}
                                      <div style={{background:"#0D0820",padding:"10px 6px",textAlign:"center" as const}}>
                                        <div style={{fontSize:16,marginBottom:2}}>🔥</div>
                                        <div style={{fontWeight:900,fontSize:13,color:topGroupColor,lineHeight:1.1,
                                          overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                                          {topUser ? (topUser.full_name?.split(" ")[0] || topUser.username || "—") : "—"}
                                        </div>
                                        <div style={{fontSize:9,fontWeight:700,color:"#6B7280",textTransform:"uppercase" as const,letterSpacing:0.5,marginTop:4}}>
                                          {topVal > 0 ? `Leads · ${topVal}${meta.unit}` : "Top"}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })()}

                                {/* Two-column scoreboard */}
                                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:0}}>
                                  {/* My team */}
                                  <div style={{padding:"14px 12px",borderRight:"1px solid #1B231E"}}>
                                    <div style={{fontSize:10,fontWeight:800,color:"#4A9D6E",
                                      textTransform:"uppercase" as const,letterSpacing:1,marginBottom:8}}>
                                      🟣 {myGroupName||"Your Group"}
                                    </div>
                                    {myTeam.length===0
                                      ? <div style={{fontSize:11,color:"#6B7280",padding:"8px 0"}}>No members yet</div>
                                      : myTeam.map((m:any,i:number)=>(
                                          <MemberRow key={m.user_id} m={m} rank={i+1} color="#1F5F3F"/>
                                        ))}
                                  </div>
                                  {/* Their team */}
                                  <div style={{padding:"14px 12px"}}>
                                    <div style={{fontSize:10,fontWeight:800,color:"#06B6D4",
                                      textTransform:"uppercase" as const,letterSpacing:1,marginBottom:8}}>
                                      🔵 {theirGroupName||"Opponents"}
                                    </div>
                                    {theirTeam.length===0
                                      ? <div style={{fontSize:11,color:"#6B7280",padding:"8px 0"}}>No members yet</div>
                                      : theirTeam.map((m:any,i:number)=>(
                                          <MemberRow key={m.user_id} m={m} rank={i+1} color="#06B6D4"/>
                                        ))}
                                  </div>
                                </div>

                                {/* Details row */}
                                {(chal.description||chal.stakes) && (
                                  <div style={{padding:"10px 14px",borderTop:"1px solid #1B231E",
                                    display:"flex",flexDirection:"column" as const,gap:6}}>
                                    {chal.description && (
                                      <div style={{fontSize:12,color:"#9CA3AF",fontStyle:"italic"}}>
                                        "{chal.description}"
                                      </div>
                                    )}
                                    {chal.stakes && (
                                      <div style={{fontSize:12,color:"#F5A623"}}>
                                        🏅 Stakes: {chal.stakes}
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Photo wall + upload */}
                                <div style={{padding:"10px 14px",borderTop:"1px solid #1B231E"}}>
                                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                                    <div style={{fontSize:10,fontWeight:700,color:"#6B7280",
                                      textTransform:"uppercase" as const,letterSpacing:1}}>
                                      📸 War Photos ({media.length})
                                    </div>
                                    {isMember && (
                                      <label style={{fontSize:11,fontWeight:700,color:"#4A9D6E",cursor:"pointer",
                                        padding:"4px 10px",borderRadius:8,background:"rgba(124,58,237,0.15)",
                                        border:"1px solid rgba(124,58,237,0.3)"}}>
                                        {uploadingMedia?"Uploading...":"+ Photo"}
                                        <input type="file" accept="image/*" style={{display:"none"}}
                                          disabled={uploadingMedia}
                                          onChange={e=>{const f=e.target.files?.[0];if(f)uploadWarMedia(chal.id,f);}}/>
                                      </label>
                                    )}
                                  </div>
                                  {media.length===0 ? (
                                    <div style={{textAlign:"center" as const,padding:"16px",background:"#111118",
                                      borderRadius:10,border:"1px dashed #1B231E",color:"#6B7280",fontSize:12}}>
                                      No photos yet — post your progress!
                                    </div>
                                  ) : (
                                    <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:6}}>
                                      {media.map((m:any)=>(
                                        <div key={m.id} style={{position:"relative",aspectRatio:"1",borderRadius:10,overflow:"hidden"}}>
                                          <img src={ImagePresets.feed(m.media_url)} loading="lazy" decoding="async" alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      );
                    })}

                    {/* Open challenges looking for opponents */}
                    {open.length>0 && (
                      <div style={{marginBottom:14}}>
                        <div style={{fontSize:11,fontWeight:700,color:"#6B7280",textTransform:"uppercase",
                          letterSpacing:1,marginBottom:10}}>📋 Looking for Opponent</div>
                        {open.map(chal=>{
                          const meta=METRICS[chal.metric]||METRICS.miles_run;
                          const isCreator=chal.creator_group_id===dbId;
                          const LIFT_LABELS: Record<string,string> = {bench_press:"Bench Press",squat:"Squat",deadlift:"Deadlift",dumbbell_curl:"Dumbbell Curl"};
                          return (
                            <div key={chal.id} style={{background:"#111118",borderRadius:16,
                              border:`1px solid ${isCreator?"#1F5F3F":"#1B231E"}`,marginBottom:10,overflow:"hidden"}}>
                              {/* Card header */}
                              <div style={{background:isCreator?"rgba(124,58,237,0.1)":"transparent",padding:"14px 16px 10px"}}>
                                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:8}}>
                                  <div style={{flex:1,minWidth:0}}>
                                    <div style={{fontWeight:900,fontSize:16,color:"#F0F0F0",marginBottom:2}}>{chal.title}</div>
                                    {chal.description && (
                                      <div style={{fontSize:12,color:"#9CA3AF",marginBottom:8,lineHeight:1.5,fontStyle:"italic"}}>"{chal.description}"</div>
                                    )}
                                  </div>
                                  {isCreator && (
                                    <span style={{fontSize:10,fontWeight:700,padding:"3px 8px",borderRadius:99,
                                      background:"rgba(124,58,237,0.2)",color:"#4A9D6E",flexShrink:0,marginLeft:8}}>YOUR WAR</span>
                                  )}
                                </div>
                                {/* Stat pills */}
                                <div style={{display:"flex",gap:6,flexWrap:"wrap" as const,marginBottom:8}}>
                                  <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                    background:"rgba(6,182,212,0.12)",color:"#06B6D4",display:"flex",alignItems:"center",gap:4}}>
                                    {meta.icon} {meta.label}{chal.lift_type?` · ${LIFT_LABELS[chal.lift_type]||""}` :""}
                                  </span>
                                  <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                    background:"rgba(124,58,237,0.12)",color:"#4A9D6E"}}>
                                    ⚔️ {chal.member_count}v{chal.member_count}
                                  </span>
                                  <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                    background:"rgba(245,166,35,0.12)",color:"#F5A623"}}>
                                    ⏱ {chal.duration_days} day{chal.duration_days!==1?"s":""}
                                  </span>
                                  {chal.goal>0 && (
                                    <span style={{fontSize:11,fontWeight:700,padding:"3px 10px",borderRadius:99,
                                      background:"rgba(124,58,237,0.12)",color:"#4A9D6E"}}>
                                      🎯 Goal: {chal.goal}{meta.unit}
                                    </span>
                                  )}
                                </div>
                                {chal.stakes && (
                                  <div style={{fontSize:11,color:"#F5A623",background:"rgba(245,166,35,0.08)",
                                    borderRadius:8,padding:"6px 10px",marginBottom:4}}>
                                    🏅 Stakes: {chal.stakes}
                                  </div>
                                )}
                              </div>
                              {/* Footer */}
                              <div style={{padding:"10px 16px",borderTop:"1px solid #1E1E2E",
                                display:"flex",justifyContent:"space-between",alignItems:"center",gap:10}}>
                                {isCreator ? (
                                  <>
                                    <div style={{display:"flex",alignItems:"center",gap:8,flex:1}}>
                                      <div style={{width:8,height:8,borderRadius:"50%",background:"#F5A623",
                                        animation:"pulse 1.5s ease-in-out infinite"}}/>
                                      <span style={{fontSize:12,color:"#F5A623",fontWeight:600}}>Waiting for an opponent...</span>
                                    </div>
                                    <button onClick={()=>deleteGroupGoal(chal.id)}
                                      style={{padding:"6px 12px",borderRadius:9,border:"1px solid rgba(239,68,68,0.3)",
                                        background:"rgba(239,68,68,0.1)",color:"#EF4444",
                                        fontWeight:700,fontSize:12,cursor:"pointer",flexShrink:0}}>
                                      🗑 Delete
                                    </button>
                                  </>
                                ) : (
                                  <span style={{fontSize:12,color:"#6B7280"}}>Posted by another group</span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    </>) : (
                    /* Past tab — completed/cancelled wars only */
                    <>

                    {/* Completed wars */}
                    {done.length>0 ? (
                      <div>
                        <div style={{fontSize:11,fontWeight:700,color:"#6B7280",textTransform:"uppercase",
                          letterSpacing:1,marginBottom:10}}>🏁 Past Wars</div>
                        {done.map(chal=>{
                          const meta=METRICS[chal.metric]||METRICS.miles_run;
                          const weWon=chal.winner_group_id===dbId;
                          return (
                            <div key={chal.id} style={{background:"#111118",borderRadius:14,
                              padding:"12px 16px",border:`1px solid ${weWon?"#F5A623":"#1B231E"}`,
                              marginBottom:8,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                              <div>
                                <div style={{fontWeight:800,fontSize:13,color:"#F0F0F0"}}>{chal.title}</div>
                                <div style={{fontSize:11,color:"#6B7280",marginTop:2}}>{meta.label}</div>
                              </div>
                              <div style={{fontSize:20}}>{weWon?"🏆":chal.winner_group_id?"🥈":"🤝"}</div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div style={{textAlign:"center",padding:"40px 20px",color:"#6B7280"}}>
                        <div style={{fontSize:40,marginBottom:12}}>🏁</div>
                        <div style={{fontWeight:700,fontSize:16,color:"#F0F0F0",marginBottom:8}}>No past wars</div>
                        <div style={{fontSize:13}}>Completed wars will appear here.</div>
                      </div>
                    )}
                    </>
                    )}

                    {warHistoryTab === "active" && active.length + open.length===0 && !warLoading && (
                      <div style={{textAlign:"center",padding:"40px 20px",color:"#6B7280"}}>
                        <div style={{fontSize:40,marginBottom:12}}>⚔️</div>
                        <div style={{fontWeight:700,fontSize:16,color:"#F0F0F0",marginBottom:8}}>No wars yet</div>
                        {isOwnerOrMod
                          ? <div style={{fontSize:13}}>Create a challenge or check "Find Opponents" to accept one.</div>
                          : <div style={{fontSize:13}}>Only group admins can create challenges.</div>}
                      </div>
                    )}
                  </div>
                )}

                {/* Create War Modal */}
                {showCreateWar && (
                  <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.85)",zIndex:200,
                    display:"flex",alignItems:"flex-end",justifyContent:"center"}}
                    onClick={e=>{if(e.target===e.currentTarget)setShowCreateWar(false);}}>
                    <div style={{background:"#111118",borderRadius:"24px 24px 0 0",width:"100%",
                      maxWidth:560,maxHeight:"90vh",overflowY:"auto",padding:"24px 20px 48px"}}>
                      <div style={{fontWeight:900,fontSize:22,color:"#F0F0F0",marginBottom:4}}>⚔️ Create War</div>
                      <div style={{fontSize:12,color:"#6B7280",marginBottom:20}}>The more detail you add, the more seriously opponents will take your challenge.</div>

                      {/* Title */}
                      <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:5,textTransform:"uppercase",letterSpacing:0.8}}>War Title *</label>
                      <input value={warForm.title} onChange={e=>setWarForm(f=>({...f,title:e.target.value}))}
                        placeholder="e.g. Spring Running Domination" style={{width:"100%",background:"#0A0A0F",
                          border:"1px solid #1B231E",borderRadius:10,padding:"10px 12px",fontSize:14,
                          color:"#F0F0F0",outline:"none",boxSizing:"border-box" as const,marginBottom:12}}/>

                      {/* Description */}
                      <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:5,textTransform:"uppercase",letterSpacing:0.8}}>Description / Trash Talk</label>
                      <textarea value={warForm.description} onChange={e=>setWarForm(f=>({...f,description:e.target.value}))}
                        placeholder="Tell the opponent what this war is about. What are you proving? Who's going to lose?" 
                        rows={3}
                        style={{width:"100%",background:"#0A0A0F",border:"1px solid #1B231E",borderRadius:10,
                          padding:"10px 12px",fontSize:13,color:"#F0F0F0",outline:"none",
                          boxSizing:"border-box" as const,marginBottom:12,resize:"none" as const,fontFamily:"inherit"}}/>

                      {/* Challenge Type */}
                      <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:8,textTransform:"uppercase",letterSpacing:0.8}}>What Are You Competing For? *</label>
                      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8,marginBottom:12}}>
                        {Object.entries(METRICS).map(([key,m])=>(
                          <button key={key} onClick={()=>setWarForm(f=>({...f,metric:key,goal:0}))} style={{
                            padding:"10px 6px",borderRadius:10,border:`1.5px solid ${warForm.metric===key?"#1F5F3F":"#1B231E"}`,
                            background:warForm.metric===key?"rgba(124,58,237,0.2)":"transparent",
                            color:warForm.metric===key?"#fff":"#6B7280",cursor:"pointer",fontSize:11,fontWeight:700,
                            transition:"all 0.15s",
                          }}><div style={{fontSize:20,marginBottom:3}}>{m.icon}</div>{m.label}</button>
                        ))}
                      </div>

                      {/* Lift Type */}
                      {warForm.metric==="weight_lifted" && (
                        <>
                          <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:8,textTransform:"uppercase",letterSpacing:0.8}}>Lift *</label>
                          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:12}}>
                            {LIFT_TYPES.map(l=>(
                              <button key={l.key} onClick={()=>setWarForm(f=>({...f,lift_type:l.key}))} style={{
                                padding:"10px",borderRadius:10,border:`1.5px solid ${warForm.lift_type===l.key?"#F5A623":"#1B231E"}`,
                                background:warForm.lift_type===l.key?"rgba(245,166,35,0.12)":"transparent",
                                color:warForm.lift_type===l.key?"#F5A623":"#6B7280",cursor:"pointer",fontSize:13,fontWeight:700,
                              }}>{l.label}</button>
                            ))}
                          </div>
                        </>
                      )}

                      {/* Goal target */}
                      {warForm.metric && (()=>{
                        const m = METRICS[warForm.metric];
                        const placeholder = warForm.metric==="total_workouts"?"e.g. 20 workouts"
                          : warForm.metric.includes("weight")?"e.g. 500 lbs"
                          : "e.g. 50 miles";
                        return (
                          <div style={{marginBottom:12}}>
                            <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:5,textTransform:"uppercase",letterSpacing:0.8}}>
                              Team Goal Target {m.unit ? `(${m.unit})` : ""} <span style={{color:"#3D3D3D",fontWeight:400}}>(optional)</span>
                            </label>
                            <input type="number" min="0"
                              value={warForm.goal||""} onChange={e=>setWarForm(f=>({...f,goal:parseFloat(e.target.value)||0}))}
                              placeholder={placeholder}
                              style={{width:"100%",background:"#0A0A0F",border:"1px solid #1B231E",borderRadius:10,
                                padding:"10px 12px",fontSize:14,color:"#F0F0F0",outline:"none",
                                boxSizing:"border-box" as const}}/>
                            <div style={{fontSize:11,color:"#6B7280",marginTop:4}}>
                              Set a total team target — e.g. "first team to {placeholder.split(" ").slice(2).join(" ")} wins"
                            </div>
                          </div>
                        );
                      })()}

                      {/* Stakes */}
                      <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:5,textTransform:"uppercase",letterSpacing:0.8}}>
                        Stakes <span style={{color:"#3D3D3D",fontWeight:400}}>(optional)</span>
                      </label>
                      <input value={warForm.stakes} onChange={e=>setWarForm(f=>({...f,stakes:e.target.value}))}
                        placeholder="e.g. Loser posts a congratulations to winner's page"
                        style={{width:"100%",background:"#0A0A0F",border:"1px solid #1B231E",borderRadius:10,
                          padding:"10px 12px",fontSize:13,color:"#F0F0F0",outline:"none",
                          boxSizing:"border-box" as const,marginBottom:12}}/>

                      {/* Duration */}
                      <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:8,textTransform:"uppercase",letterSpacing:0.8}}>Duration *</label>
                      <div style={{display:"flex",gap:8,marginBottom:14,flexWrap:"wrap" as const}}>
                        {[3,7,14,30].map(d=>(
                          <button key={d} onClick={()=>setWarForm(f=>({...f,duration_days:d}))} style={{
                            padding:"8px 16px",borderRadius:20,border:`1px solid ${warForm.duration_days===d?"#1F5F3F":"#1B231E"}`,
                            background:warForm.duration_days===d?"#1B231E":"transparent",
                            color:warForm.duration_days===d?"#fff":"#6B7280",cursor:"pointer",fontSize:13,fontWeight:700,
                          }}>{d} days</button>
                        ))}
                      </div>

                      {/* Team size */}
                      <label style={{fontSize:11,fontWeight:700,color:"#6B7280",display:"block",marginBottom:8,textTransform:"uppercase",letterSpacing:0.8}}>
                        Select Your Team ({warSelectedMembers.length} selected)
                      </label>
                      <div style={{display:"flex",flexDirection:"column" as const,gap:6,marginBottom:20,maxHeight:200,overflowY:"auto"}}>
                        {displayMembers.map((m:any)=>{
                          const sel=warSelectedMembers.includes(m.userId);
                          const name=m.name||"Member";
                          const uid=m.userId;
                          if (!uid) return null;
                          return (
                            <button key={uid} onClick={()=>setWarSelectedMembers(s=>sel?s.filter(id=>id!==uid):[...s,uid])}
                              style={{display:"flex",alignItems:"center",gap:10,padding:"9px 12px",
                                borderRadius:10,border:`1px solid ${sel?"#1F5F3F":"#1B231E"}`,
                                background:sel?"#1B231E":"transparent",cursor:"pointer",textAlign:"left" as const}}>
                              <div style={{width:36,height:36,borderRadius:"50%",background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
                                display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:900,color:"#fff",
                                flexShrink:0,overflow:"hidden",border:`2px solid ${sel?"#1F5F3F":"transparent"}`}}>
                                {m.avatarUrl
                                  ? <img src={m.avatarUrl} loading="lazy" decoding="async" style={{width:"100%",height:"100%",objectFit:"cover"}} alt={name}/>
                                  : name[0]?.toUpperCase()}
                              </div>
                              <div style={{flex:1,minWidth:0}}>
                                <div style={{fontSize:13,fontWeight:700,color:"#F0F0F0"}}>{name}</div>
                                {m.username && <div style={{fontSize:11,color:"#6B7280"}}>@{m.username} · {m.role}</div>}
                              </div>
                              {sel && <div style={{color:"#4A9D6E",fontWeight:800}}>✓</div>}
                            </button>
                          );
                        })}
                      </div>

                      <button onClick={createWarChallenge} disabled={warSaving} style={{
                        width:"100%",padding:"13px 0",borderRadius:14,border:"none",
                        background:"linear-gradient(135deg,#1F5F3F,#4A9D6E)",
                        color:"#fff",fontWeight:800,fontSize:15,cursor:"pointer",
                      }}>{warSaving?"Creating...":"⚔️ Post Challenge"}</button>
                      <button onClick={()=>setShowCreateWar(false)} style={{
                        width:"100%",marginTop:10,padding:"11px 0",borderRadius:14,
                        border:"1px solid #1B231E",background:"transparent",
                        color:"#6B7280",fontWeight:700,fontSize:14,cursor:"pointer",
                      }}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
          </>)}
        </div>

        {/* ══ RIGHT: Sidebar — Desktop only ══ */}
        <div className="groups-desktop-sidebar groups-sidebar" style={{ width:300, flexShrink:0 }}>
          {!locked && (<>

          {/* Events sidebar */}
          <div style={{ marginBottom:20 }}>
            <div style={{ marginBottom:12, paddingBottom:10, borderBottom:`1px solid ${C.darkBorder}`, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
              <div>
                <div style={{ fontWeight:900, fontSize:15, color:"#E2E8F0" }}>🗓️ Upcoming Events</div>
                <div style={{ fontSize:11, color:C.darkSub, marginTop:2 }}>{displayEvents.length} scheduled</div>
              </div>
              {group._dbId && (isOwnerDB || isMemberDB) && (
                <Link href={`/events/new?group_id=${group._dbId}`} style={{ padding:"5px 12px", borderRadius:8, border:"none", background:`linear-gradient(135deg,${catColor},${catColor}CC)`, color:"#fff", fontWeight:700, fontSize:11, cursor:"pointer", textDecoration:"none", display:"inline-block" }}>+ Event</Link>
              )}
            </div>

            {/* Approval queue — owner only on desktop sidebar */}
            {isOwnerDB && pendingEvents.length > 0 && (
              <div style={{ background: "rgba(245,166,35,0.08)", border: "1.5px solid rgba(245,166,35,0.3)", borderRadius: 12, padding: 10, marginBottom: 12 }}>
                <div style={{ fontWeight: 800, fontSize: 11, color: "#F5A623", marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>
                  📋 Pending
                  <span style={{ background: "#F5A623", color: "#000", fontSize: 10, fontWeight: 900, padding: "1px 7px", borderRadius: 99 }}>{pendingEvents.length}</span>
                </div>
                <div style={{ display: "flex", flexDirection: "column" as const, gap: 8 }}>
                  {pendingEvents.map((e: any) => {
                    const userObj = (e as any).users;
                    const creatorName = userObj?.full_name || userObj?.username || "Member";
                    return (
                      <div key={e.id} style={{ background: "#161D19", border: `1px solid ${C.darkBorder}`, borderRadius: 10, padding: 9 }}>
                        <div style={{ fontWeight: 700, fontSize: 12, color: "#E2E8F0", marginBottom: 2 }}>{e.title}</div>
                        <div style={{ fontSize: 10, color: C.darkSub, marginBottom: 7 }}>by {creatorName}</div>
                        <div style={{ display: "flex", gap: 5 }}>
                          <button onClick={() => approvePendingEvent(e.id)} style={{ flex: 1, padding: "5px 8px", borderRadius: 8, border: "none", background: "linear-gradient(135deg, #1F5F3F, #4A9D6E)", color: "#fff", fontWeight: 700, fontSize: 11, cursor: "pointer" }}>✓ Approve</button>
                          <button onClick={() => rejectPendingEvent(e.id)} style={{ flex: 1, padding: "5px 8px", borderRadius: 8, border: "1px solid #1B231E", background: "transparent", color: "#EF4444", fontWeight: 700, fontSize: 11, cursor: "pointer" }}>✗</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {displayEvents.length === 0 && <div style={{ fontSize:12, color:C.darkSub, textAlign:"center", padding:"12px 0" }}>No events yet</div>}
            {displayEvents.map((event:any) => (
              <EventCard key={event.id} event={event} catColor={catColor}
                commentInputs={commentInputs} setCommentInputs={setCommentInputs}
                eventComments={eventComments} addEventComment={addEventComment}
                onRSVP={handleRSVP} rsvped={rsvpedEvents.has(event.id)} />
            ))}
          </div>

          {/* Members sidebar */}
          <div>
            <div style={{ marginBottom:12, paddingBottom:10, borderBottom:`1px solid ${C.darkBorder}` }}>
              <button onClick={() => setShowMembers(true)} style={{ display:"flex", alignItems:"center", justifyContent:"space-between", width:"100%", background:"none", border:"none", padding:0, cursor:"pointer", textAlign:"left" }}>
                <span style={{ fontWeight:900, fontSize:15, color:"#E2E8F0" }}>👥 All Members</span>
                <span style={{ fontSize:12, color:catColor, fontWeight:800 }}>Search / see all ›</span>
              </button>
              <div style={{ fontSize:11, color:C.darkSub, marginTop:2 }}>{displayMembers.length} total{isOwnerOrMod ? " · tap ⋯ to manage" : ""}</div>
            </div>
            {displayMembers.slice(0, 5).map((m:any, i:number) => {
              const canManageThis = isOwnerOrMod && !m.isYou && m.roleRaw !== 'owner';
              const menuOpen = memberActionsFor === m.userId;
              return (
                <div key={i} style={{ background:C.darkCard, borderRadius:14, border:`1px solid ${C.darkBorder}`, marginBottom:9, padding:"12px 14px", display:"flex", alignItems:"center", gap:11, position:"relative", transition:"border-color 0.15s" }}
                  onMouseEnter={e => (e.currentTarget as HTMLDivElement).style.borderColor = catColor}
                  onMouseLeave={e => (e.currentTarget as HTMLDivElement).style.borderColor = C.darkBorder}
                >
                  <div onClick={() => { const h = profileHref(m.username, m.userId); if (h) router.push(h); }}
                    onMouseEnter={() => m.username && router.prefetch(`/profile/${m.username}`)}
                    onPointerEnter={() => m.username && router.prefetch(`/profile/${m.username}`)}
                    style={{ display:"flex", alignItems:"center", gap:11, flex:1, minWidth:0, cursor:"pointer" }}>
                    <div style={{ width:12, fontSize:10, fontWeight:900, color:C.darkSub, flexShrink:0, textAlign:"center" }}>#{m.rank}</div>
                    <div style={{ width:40, height:40, borderRadius:"50%", background:`linear-gradient(135deg,${catColor},${catColor}AA)`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, fontWeight:900, color:"#fff", flexShrink:0, overflow:"hidden" }}>
                      {m.avatarUrl ? <img src={m.avatarUrl} loading="lazy" decoding="async" alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/> : m.avatar}
                    </div>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ fontWeight:800, fontSize:13, color:"#E2E8F0", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{m.name}</div>
                      <div style={{ fontSize:10, color:m.role==="Organizer"||m.role==="Moderator"?catColor:C.darkSub, marginTop:1, fontWeight:m.role==="Organizer"||m.role==="Moderator"?700:400 }}>{m.role}</div>
                    </div>
                    {m.points > 0 && <div style={{ fontSize:11, fontWeight:800, color:catColor, flexShrink:0 }}>{m.points?.toLocaleString()} pts</div>}
                  </div>
                  {canManageThis && (
                    <button
                      onClick={(e) => { e.stopPropagation(); setMemberActionsFor(menuOpen ? null : m.userId); }}
                      aria-label="Member actions"
                      style={{ width:28, height:28, borderRadius:6, border:`1px solid ${C.darkBorder}`, background:"transparent", color:"#E2E8F0", fontWeight:900, fontSize:14, cursor:"pointer", flexShrink:0, lineHeight:1 }}
                    >⋯</button>
                  )}
                  {menuOpen && (
                    <>
                      <div onClick={() => setMemberActionsFor(null)} style={{ position:"fixed", inset:0, zIndex:40 }}/>
                      <div style={{ position:"absolute", right:8, top:50, zIndex:41, background:"#161D19", border:`1px solid #232C27`, borderRadius:12, padding:6, minWidth:200, boxShadow:"0 10px 30px rgba(0,0,0,0.6)" }}>
                        {m.roleRaw === 'member' && (
                          <button disabled={memberActionBusy} onClick={(e) => { e.stopPropagation(); setMemberRole(m.userId, 'moderator'); }}
                            style={{ display:"block", width:"100%", padding:"9px 12px", background:"transparent", border:"none", borderRadius:8, color:"#E2E8F0", fontSize:13, fontWeight:600, textAlign:"left", cursor: memberActionBusy ? "wait" : "pointer" }}>
                            ⬆️ Promote to moderator
                          </button>
                        )}
                        {m.roleRaw === 'moderator' && (
                          <button disabled={memberActionBusy} onClick={(e) => { e.stopPropagation(); setMemberRole(m.userId, 'member'); }}
                            style={{ display:"block", width:"100%", padding:"9px 12px", background:"transparent", border:"none", borderRadius:8, color:"#E2E8F0", fontSize:13, fontWeight:600, textAlign:"left", cursor: memberActionBusy ? "wait" : "pointer" }}>
                            ⬇️ Demote to member
                          </button>
                        )}
                        <button disabled={memberActionBusy} onClick={(e) => { e.stopPropagation(); kickMember(m.userId, m.name); }}
                          style={{ display:"block", width:"100%", padding:"9px 12px", background:"transparent", border:"none", borderRadius:8, color:"#FCA5A5", fontSize:13, fontWeight:600, textAlign:"left", cursor: memberActionBusy ? "wait" : "pointer" }}>
                          🚫 Remove from group
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {displayMembers.length > 5 && (
            <button onClick={() => setShowMembers(true)} style={{ width:"100%", padding:"10px 0", borderRadius:12, border:`1px solid ${C.darkBorder}`, background:"transparent", color:"#E2E8F0", fontWeight:800, fontSize:13, cursor:"pointer" }}>
              See all {displayMembers.length} members
            </button>
          )}

          {/* Group Badges — under All Members in the right sidebar. Compact,
              shows a few then expands. Loads its own totals; contributor
              lists load lazily on tap. */}
          {dbGroup?.id && (
            <div style={{ marginTop: 16 }}>
              <GroupBadges
                groupId={dbGroup.id}
                isOwner={isOwnerDB}
                hiddenBadges={Array.isArray(dbGroup.hidden_group_badges) ? dbGroup.hidden_group_badges : []}
                onHiddenChange={(next) => setDbGroup((g: any) => g ? { ...g, hidden_group_badges: next } : g)}
              />
            </div>
          )}
          </>)}
        </div>
      </div>
    </div>
  );
}
