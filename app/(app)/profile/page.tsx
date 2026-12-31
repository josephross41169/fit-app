"use client";
import { ProfileSongCard, AddSongButton, SongPickerSheet } from "@/components/ProfileSong";
import { PlaylistEmbed } from "@/components/WorkoutPlaylist";
import { asProfileSong, type ProfileSong as ProfileSongT } from "@/lib/music";
import { tidyNum } from "@/lib/fmtNum";
import { categoryForExercise } from "@/lib/workoutStats";
import ShareCardSheet from "@/components/ShareCardSheet";
import ShareMonthSheet from "@/components/ShareMonthSheet";
import { fmtTimedSec } from "@/lib/timedFormat";
import { useState, useEffect, useRef, useCallback, lazy, Suspense } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { uploadPhoto } from "@/lib/uploadPhoto";
import { compressImage } from "@/lib/compressImage";
import { BADGES, isManualBadge, findManualBadgeFamily, getTierForCount, countEarlyNight } from "@/lib/badges";
import { BadgeTile } from "@/components/BadgeTile";
import { BadgeShowcase, BadgeDetailSheet, TrophyBadge } from "@/components/BadgeShowcase";
import FlipBadge from "@/components/FlipBadge";
import { shareBadge } from "@/components/FeedEvents";
import FollowButton from "@/components/FollowButton";
import ProfileModerationMenu from "@/components/ProfileModerationMenu";
import { artForActivity } from "@/lib/badgeArt";
import { wellnessLabel, autoWellnessStyle, isAppleHealth, APPLE_HEALTH_LABEL } from "@/lib/wellnessLabels";
import { SleepDaySection } from "@/components/Sleep";
import type { SleepNight } from "@/lib/sleep";
import { prettyWorkoutType, workoutSource } from "@/lib/workoutSource";
import { HighlightsStrip, isVideoUrl } from "@/components/GroupHighlights";
import HighlightAlbums from "@/components/HighlightAlbums";
import TemplateGallery from "@/components/TemplateGallery";
import { groupBadgesIntoFamilies, BADGE_FAMILIES, TIER_STYLES, type DisplayBadge, type EarnedBadge, type BadgeCounters } from "@/lib/badgeFamilies";
import { getAllUserRivalryBadges, type RivalryBadgeWithContext } from "@/lib/rivalries";
import WeightTracker from "@/components/WeightTracker";
// Lazy-load WorkoutProgressGraphs — it's a chart-heavy component that lives
// below the fold. Defers loading until the user actually scrolls to it.
const WorkoutProgressGraphs = lazy(() => import("@/components/WorkoutProgressGraphs"));
import { TierFrame, TierBadgeChip, TierTitle } from "@/components/TierFrame";
import { CreateGoalModal } from "@/components/GoalsTab";
import SoloChallenges from "@/components/SoloChallenges";
import GetStartedChecklist from "@/components/GetStartedChecklist";
import FirstWeekGuide from "@/components/FirstWeekGuide";
import { syncGroupChallengeProgressFor, syncMemberChallengeProgressFor } from "@/lib/groupGoalSync";
import { computeTier, getTierInfo } from "@/lib/tiers";
import { ImagePresets } from "@/lib/imageUrls";
import { shareWithToast, appUrl } from "@/lib/share";
import type { Tier, Level, CounterData, LevelProgressInfo } from "@/lib/tiers";
import { getLevelProgress, LEVEL_CHALLENGES, XP_FOR_NEXT, LEVEL_COLORS, XP_CATEGORIES } from "@/lib/tiers";
import { tryLevelUp } from "@/lib/xp";
import { isBusinessAccount } from "@/lib/businessTypes";
import BusinessProfileView from "@/components/BusinessProfileView";
import TaggedPostsModal from "@/components/TaggedPostsModal";
import StreakSection from "@/components/StreakSection";
import MicrosSection from "@/components/MicrosSection";
import CoachNotes from "@/components/CoachNotes";
import { TileProvider, InTile, TileGrid, JustifiedThumbs, type TileId } from "@/components/ProfileTiles";
import { monthActivitySummary, fmtMinutes } from "@/lib/workoutStats";
import HighlightBoxEditor from "@/components/HighlightBoxEditor";
import GoalHistory from "@/components/GoalHistory";
import { BadgeIcon } from "@/components/BadgeIcon";

const C = {
  purple:"#1F5F3F", purpleLight:"#1B231E", purpleMid:"#2A3A2A",
  gold:"#F5A623", goldLight:"#2A2010",
  text:"#F0F0F0", sub:"#9CA3AF", white:"#161D19", bg:"#0E1311",
};
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
// Format a workout duration for display. Stored durations may be decimal
// minutes now (17.3667 → "17:22"); whole minutes stay "45 min". Strings that
// are already formatted ("45 min" / "17:22") pass through unchanged.
function fmtDur(val: any): string {
  if (val == null || val === '') return '';
  if (typeof val === 'string') {
    if (val.includes(':') || /[a-z]/i.test(val)) return val;
  }
  const num = typeof val === 'number' ? val : parseFloat(String(val));
  if (isNaN(num) || num <= 0) return '';
  const min = Math.floor(num);
  const sec = Math.round((num - min) * 60);
  if (sec === 60) return `${min + 1} min`;
  if (sec === 0) return `${min} min`;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

const DAYS = [
  { id:"3.24", label:"Tuesday", emoji:"💪",
    workout:{ type:"Arms Day", duration:"58 min", calories:420,
      exercises:[
        {name:"Barbell Curl",sets:4,reps:10,weight:"65 lbs"},
        {name:"Hammer Curl",sets:3,reps:12,weight:"30 lbs"},
        {name:"Skull Crushers",sets:4,reps:10,weight:"75 lbs"},
        {name:"Tricep Pushdown",sets:3,reps:15,weight:"50 lbs"},
        {name:"Overhead Extension",sets:3,reps:12,weight:"45 lbs"},
      ]},
    nutrition:{ calories:2150, protein:178, carbs:210, fat:62, sugar:28,
      meals:[
        {key:"Breakfast",emoji:"🍳",name:"Eggs & Oats",cal:520},
        {key:"Lunch",emoji:"🍗",name:"Chicken & Rice Bowl",cal:780},
        {key:"Dinner",emoji:"🥩",name:"Steak & Veggies",cal:850},
      ]}},
  { id:"3.23", label:"Monday", emoji:"🏋️",
    workout:{ type:"Chest Day", duration:"65 min", calories:490,
      exercises:[
        {name:"Bench Press",sets:5,reps:8,weight:"185 lbs"},
        {name:"Incline DB Press",sets:4,reps:10,weight:"70 lbs"},
        {name:"Cable Flyes",sets:3,reps:15,weight:"35 lbs"},
        {name:"Push-Ups",sets:3,reps:20,weight:"BW"},
        {name:"Dips",sets:3,reps:12,weight:"BW"},
      ]},
    nutrition:{ calories:2380, protein:195, carbs:245, fat:58, sugar:32,
      meals:[
        {key:"Breakfast",emoji:"🥣",name:"Protein Oats",cal:580},
        {key:"Lunch",emoji:"🌯",name:"Turkey Wrap",cal:720},
        {key:"Dinner",emoji:"🍝",name:"Pasta & Chicken",cal:1080},
      ]}},
  { id:"3.22", label:"Sunday", emoji:"🌅", workout:null,
    nutrition:{ calories:1850, protein:142, carbs:198, fat:55, sugar:42,
      meals:[
        {key:"Breakfast",emoji:"🥞",name:"Pancakes & Berries",cal:620},
        {key:"Lunch",emoji:"🥙",name:"Grilled Chicken Wrap",cal:680},
        {key:"Dinner",emoji:"🍜",name:"Salmon & Quinoa",cal:550},
      ]}},
];

// ── Badge definitions ─────────────────────────────────────────────────────────
// BADGES imported from @/lib/badges

// ── Rivalry badge catalog (keep in sync with rivals/page.tsx) ─────────────────
const RIVALRY_BADGE_DISPLAY: Record<string, { emoji: string; label: string }> = {
  first_blood:  { emoji: "⚔️", label: "First Blood"  },
  early_bird:   { emoji: "🌅", label: "Early Bird"   },
  dominant:     { emoji: "😤", label: "Dominant"     },
  comeback:     { emoji: "🔄", label: "Comeback"     },
  untouchable:  { emoji: "💀", label: "Untouchable"  },
};
function rivalryBadgeEmoji(key: string) { return RIVALRY_BADGE_DISPLAY[key]?.emoji ?? "🏅"; }
function rivalryBadgeLabel(key: string) { return RIVALRY_BADGE_DISPLAY[key]?.label ?? key; }


// ── Lightbox ──────────────────────────────────────────────────────────────────
function AllPhotosModal({ photos, onClose, onSelectPhoto }: { photos: string[]; onClose: () => void; onSelectPhoto: (src: string) => void; }) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 9997, background: 'rgba(0,0,0,0.92)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {photos.length === 0 ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#0E1311', border: '1px solid #1B231E', borderRadius: 24, width: '100%', maxWidth: 360, padding: '20px 24px 32px', boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <div style={{ fontWeight: 900, fontSize: 18, color: '#F0F0F0' }}>All Photos</div>
              <button onClick={onClose} style={{ width: 36, height: 36, borderRadius: '50%', border: 'none', background: '#1B231E', color: '#fff', fontSize: 20, cursor: 'pointer', lineHeight: 1, flexShrink: 0 }}>×</button>
            </div>
            <div style={{ textAlign: 'center', padding: '28px 0 8px', color: '#9CA3AF' }}>
              <div style={{ fontSize: 40, marginBottom: 12 }}>{'\u{1F4F7}'}</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#F0F0F0', marginBottom: 6 }}>No feed photos yet</div>
              <div style={{ fontSize: 13, lineHeight: 1.5, maxWidth: 240, margin: '0 auto' }}>Photos from your posts will collect here — share a workout or meal to start your gallery.</div>
            </div>
          </div>
        </div>
      ) : (
      <>
      <div onClick={(e) => e.stopPropagation()} style={{ background: '#0E1311', borderBottom: '1px solid #1B231E', padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, position: 'sticky', top: 0 }}>
        <div style={{ fontWeight: 900, fontSize: 18, color: '#F0F0F0' }}>
          All Photos <span style={{ color: '#9CA3AF', fontSize: 13, fontWeight: 600, marginLeft: 6 }}>({photos.length})</span>
        </div>
        <button onClick={onClose} style={{ width: 36, height: 36, borderRadius: '50%', border: 'none', background: 'rgba(255,255,255,0.10)', color: '#fff', fontSize: 20, cursor: 'pointer', lineHeight: 1 }}>×</button>
      </div>
      <div onClick={(e) => e.stopPropagation()} style={{ flex: 1, overflowY: 'auto', padding: '16px clamp(12px, 4vw, 32px) 32px', maxWidth: 1200, width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
          <div style={{ display: 'grid', gap: 6, gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
            {photos.map((src, idx) => (
              <button key={idx} onClick={() => onSelectPhoto(src)} style={{ padding: 0, border: 'none', borderRadius: 4, overflow: 'hidden', cursor: 'pointer', background: '#161D19', aspectRatio: '4 / 5', display: 'block' }}>
                <img src={ImagePresets.thumb(src)} loading='lazy' style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} alt='' />
              </button>
            ))}
          </div>
      </div>
      </>
      )}
    </div>
  );
}

function Lightbox({ src, photos, onClose, onChange, canDelete, onDelete }: { src: string; photos?: string[]; onClose: () => void; onChange?: (newSrc: string) => void; canDelete?: boolean; onDelete?: (src: string) => void; }) {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (!photos || !onChange) return;
      const idx = photos.indexOf(src);
      if (idx === -1) return;
      if (e.key === 'ArrowLeft' && idx > 0) onChange(photos[idx - 1]);
      if (e.key === 'ArrowRight' && idx < photos.length - 1) onChange(photos[idx + 1]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, photos, onChange, onClose]);
  const idx = photos ? photos.indexOf(src) : -1;
  const hasPrev = photos && idx > 0;
  const hasNext = photos && idx >= 0 && idx < photos.length - 1;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 99999, background: 'rgba(0,0,0,0.92)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <button onClick={onClose} style={{ position: 'absolute', top: 16, right: 20, width: 44, height: 44, borderRadius: '50%', background: 'rgba(255,255,255,0.12)', border: 'none', color: '#fff', fontSize: 24, cursor: 'pointer', lineHeight: 1, zIndex: 2 }}>x</button>
      {canDelete && onDelete && (
        <button onClick={(e) => { e.stopPropagation(); onDelete(src); }} title="Delete post" style={{ position: 'absolute', top: 16, left: 20, height: 44, padding: '0 18px', borderRadius: 99, background: 'rgba(239,68,68,0.92)', border: 'none', color: '#fff', fontSize: 14, fontWeight: 800, cursor: 'pointer', zIndex: 2, display: 'flex', alignItems: 'center', gap: 8 }}>🗑️ Delete</button>
      )}
      {hasPrev && (
        <button onClick={(e) => { e.stopPropagation(); onChange?.(photos![idx - 1]); }} style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', width: 48, height: 48, borderRadius: '50%', background: 'rgba(255,255,255,0.12)', border: 'none', color: '#fff', fontSize: 22, cursor: 'pointer', lineHeight: 1, zIndex: 2 }}>{'<'}</button>
      )}
      {hasNext && (
        <button onClick={(e) => { e.stopPropagation(); onChange?.(photos![idx + 1]); }} style={{ position: 'absolute', right: 16, top: '50%', transform: 'translateY(-50%)', width: 48, height: 48, borderRadius: '50%', background: 'rgba(255,255,255,0.12)', border: 'none', color: '#fff', fontSize: 22, cursor: 'pointer', lineHeight: 1, zIndex: 2 }}>{'>'}</button>
      )}
      <img src={ImagePresets.full(src)} loading="eager" decoding="async" onClick={(e) => e.stopPropagation()} onError={(e) => {
        // The stored photo URL can 404 (file deleted from storage but the URL
        // still saved on the record). Instead of a blank dark screen, swap in
        // a small "unavailable" notice so the user understands what happened.
        const im = e.target as HTMLImageElement;
        im.style.display = 'none';
        const note = im.nextElementSibling as HTMLElement | null;
        if (note && note.dataset.fallback === '1') note.style.display = 'flex';
      }} style={{ width: 'auto', height: 'auto', maxWidth: '90vw', maxHeight: '85vh', borderRadius: 16, objectFit: 'contain' }} alt='' />
      <div data-fallback="1" style={{ display: 'none', flexDirection: 'column', alignItems: 'center', gap: 10, color: '#fff', textAlign: 'center', padding: 24 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ fontSize: 40 }}>🖼️</div>
        <div style={{ fontSize: 16, fontWeight: 700 }}>Photo unavailable</div>
        <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', maxWidth: 280 }}>This image is no longer stored. It may have been removed.</div>
      </div>
      {photos && idx !== -1 && photos.length > 1 && (
        <div style={{ position: 'absolute', bottom: 20, left: '50%', transform: 'translateX(-50%)', color: '#fff', fontSize: 13, fontWeight: 700, background: 'rgba(0,0,0,0.5)', padding: '6px 14px', borderRadius: 99 }}>{idx + 1} / {photos.length}</div>
      )}
    </div>
  );
}

type Exercise   = {name:string;sets:number;reps:number;weight:string;weights?:string[];repsArr?:string[];notes?:string};
type CardioEntry = {type:string;duration:string;distance:string;run_type?:string;note?:string};

// Maps a run subtype (stored on the cardio entry as `run_type` by the post
// page) to a display label. Non-running cardio has no run_type and falls
// through to its plain type label. Legacy running entries with no run_type
// still read as plain "running".
const RUN_TYPE_LABELS: Record<string,string> = {
  outdoor:  "outdoor run",
  treadmill:"treadmill run",
  trail:    "trail run",
  hiit:     "HIIT",
};
// Returns the label to group/display a cardio entry under. For running
// entries with a known run_type we use the subtype label (so the summary
// reads "2.45 mi trail run"); everything else uses the lowercased type.
function cardioLabel(c: {type?:string; run_type?:string}): string {
  const type = (c.type || 'Cardio');
  if (type.toLowerCase() === 'running' && c.run_type && RUN_TYPE_LABELS[c.run_type]) {
    return RUN_TYPE_LABELS[c.run_type];
  }
  return type.toLowerCase();
}
type Meal        = {key:string;emoji:string;name:string;cal:number};
// ── Wellness display: per-activity emoji + accent color ──────────────────
// Maps wellness_type strings (Title Case) to a visual treatment for the
// profile activity log cards. Lookup is case-insensitive — falls back to
// the leaf emoji + neutral purple when an activity isn't in the table.
// Adding a new activity later? Just add a row here.
type WellnessStyle = { emoji: string; accent: string };
const WELLNESS_STYLES: Record<string, WellnessStyle> = {
  // Cold therapy — icy blues
  "cold plunge":          { emoji: "❄️", accent: "#38BDF8" },
  "ice bath":             { emoji: "❄️", accent: "#38BDF8" },
  "cryotherapy":          { emoji: "🥶", accent: "#22D3EE" },
  // Heat therapy — warm reds/oranges
  "sauna":                { emoji: "🔥", accent: "#F97316" },
  "infrared sauna":       { emoji: "🌅", accent: "#FB923C" },
  "steam room":           { emoji: "♨️", accent: "#FBBF24" },
  "red light therapy":    { emoji: "🔴", accent: "#EF4444" },
  // Mind / breath — purples & soft tones
  "meditation":           { emoji: "🧘", accent: "#4A9D6E" },
  "breathwork":           { emoji: "💨", accent: "#818CF8" },
  "yoga nidra":           { emoji: "🌙", accent: "#4A9D6E" },
  "journaling":           { emoji: "📓", accent: "#A7DCC4" },
  "therapy":              { emoji: "💬", accent: "#4A9D6E" },
  "sound bath":           { emoji: "🎵", accent: "#9BD9BC" },
  // Body / mobility — earthy greens
  "stretching":           { emoji: "🤸", accent: "#34D399" },
  "foam rolling":         { emoji: "🌀", accent: "#10B981" },
  "mobility work":        { emoji: "🦵", accent: "#34D399" },
  "massage":              { emoji: "💆", accent: "#6EE7B7" },
  "chiropractic":         { emoji: "🦴", accent: "#A7F3D0" },
  "acupuncture":          { emoji: "📍", accent: "#34D399" },
  "cupping":              { emoji: "🟣", accent: "#4A9D6E" },
  // Outdoor / light
  "sunlight exposure":    { emoji: "☀️", accent: "#FBBF24" },
  "grounding":            { emoji: "🌱", accent: "#84CC16" },
  "nature walk":           { emoji: "🌲", accent: "#34D399" },
  // Recovery / oxygen
  "hyperbaric oxygen":    { emoji: "💎", accent: "#06B6D4" },
  "compression therapy":  { emoji: "🦿", accent: "#0EA5E9" },
  "float tank":           { emoji: "🌊", accent: "#0EA5E9" },
  // Sleep & fasting
  "sleep":                { emoji: "😴", accent: "#6366F1" },
  "fasting":              { emoji: "⏳", accent: "#4A9D6E" },
};
function getWellnessStyle(activity: string): WellnessStyle {
  return WELLNESS_STYLES[activity.toLowerCase().trim()] || autoWellnessStyle(activity) || { emoji: "🌿", accent: "#4A9D6E" };
}

// Format an ISO datetime as a friendly local time, e.g. "8:42 AM".
// Falls back to empty string when the input is unparseable.
function formatTimeOfDay(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch { return ""; }
}

type WellnessEntry = {
  emoji: string;
  activity: string;
  notes: string;
  duration?: number | null;     // minutes (from wellness_duration_min)
  loggedAt?: string | null;     // ISO string (from logged_at) for time-of-day display
  source?: string | null;       // 'healthkit' when Apple Health imported it
  externalId?: string | null;
};
type Workout    = {type:string;duration:string;calories:number;exercises:Exercise[];cardio:CardioEntry[];notes?:string};
type Nutrition  = {calories:number;protein:number;carbs:number;fat:number;sugar:number;meals:Meal[];notes?:string};
type Wellness   = {entries:WellnessEntry[]};

const iStyle = {background:"#0E1311",border:`1.5px solid #2A3A2A`,borderRadius:10,padding:"7px 10px",fontSize:13,color:"#F0F0F0",outline:"none",width:"100%",boxSizing:"border-box" as const};
const emptyCardio:CardioEntry  = {type:"",duration:"",distance:""};
const emptyWellness:WellnessEntry = {emoji:"🧘",activity:"",notes:""};

// ── Month Card (collapsible) ───────────────────────────────────────────────────
const MONTHS_FULL_MC = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const MONTHS_SHORT_MC = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

function MonthCard({ mDays, makeCard }: { mDays: any[]; makeCard: (d:any)=>React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const now = new Date();
  // Fall back to "now" (not 0 / the 1969 epoch) if a day is missing its date.
  const dt = new Date((mDays[0] as any)?._date || Date.now());
  const isCurrentYear = dt.getFullYear() === now.getFullYear();
  const label = isCurrentYear
    ? MONTHS_FULL_MC[dt.getMonth()]
    : `${MONTHS_FULL_MC[dt.getMonth()]} ${dt.getFullYear()}`;
  const totalWorkouts = mDays.filter((d:any) => d.workout).length;
  const totalNutrition = mDays.filter((d:any) => d.nutrition).length;
  const totalWellness  = mDays.filter((d:any) => d.wellness).length;
  const firstDay = mDays[mDays.length - 1];
  const lastDay  = mDays[0];
  const dateRange = `${MONTHS_SHORT_MC[new Date((firstDay as any)?._date||Date.now()).getMonth()]} ${new Date((firstDay as any)?._date||Date.now()).getDate()} – ${MONTHS_SHORT_MC[new Date((lastDay as any)?._date||Date.now()).getMonth()]} ${new Date((lastDay as any)?._date||Date.now()).getDate()}`;

  return (
    <div style={{ marginBottom: 10 }}>
      <button onClick={() => setOpen(o => !o)} style={{
        width: "100%",
        background: open ? "#1B231E" : "#161D19",
        border: `2px solid ${open ? "#1F5F3F" : "#2A3A2A"}`,
        borderRadius: open ? "16px 16px 0 0" : 16,
        padding: "14px 18px", cursor: "pointer", textAlign: "left",
        transition: "all 0.2s",
      }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div>
            <div style={{ fontWeight:900, fontSize:17, color:"#F0F0F0" }}>{label}</div>
            <div style={{ fontSize:12, color:"#6B7280", marginTop:3 }}>
              {dateRange} · {mDays.length} day{mDays.length!==1?"s":""} logged
            </div>
            <div style={{ display:"flex", gap:12, marginTop:6, flexWrap:"wrap" }}>
              {totalWorkouts>0 && <span style={{fontSize:11,color:"#9CA3AF"}}>💪 {totalWorkouts} workout{totalWorkouts!==1?"s":""}</span>}
              {totalNutrition>0 && <span style={{fontSize:11,color:"#9CA3AF"}}>🥗 {totalNutrition} nutrition</span>}
              {totalWellness>0  && <span style={{fontSize:11,color:"#9CA3AF"}}>🌿 {totalWellness} wellness</span>}
            </div>
          </div>
          <div style={{
            width:32, height:32, borderRadius:"50%",
            background: open ? "#1F5F3F" : "#1B231E",
            display:"flex", alignItems:"center", justifyContent:"center",
            flexShrink:0, marginLeft:12,
            transform: open ? "rotate(180deg)" : "rotate(0deg)",
            transition: "transform 0.25s",
          }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" style={{width:14,height:14}}>
              <path d="M6 9l6 6 6-6"/>
            </svg>
          </div>
        </div>
      </button>
      {open && (
        <div style={{
          border: "2px solid #1F5F3F", borderTop:"none",
          borderRadius:"0 0 16px 16px",
          padding:"8px 10px 10px",
          background:"#0E1311",
        }}>
          {(()=>{
            // Group days by week (Sun–Sat)
            const byWeek: Record<string, any[]> = {};
            mDays.forEach(d => {
              const dt = new Date((d as any)._date || 0);
              const weekStart = new Date(dt);
              weekStart.setDate(dt.getDate() - dt.getDay());
              const wk = weekStart.toISOString().slice(0,10);
              if (!byWeek[wk]) byWeek[wk] = [];
              byWeek[wk].push(d);
            });
            return Object.entries(byWeek)
              .sort((a,b) => b[0].localeCompare(a[0]))
              .map(([wk, wDays]) => {
                const wStart = new Date(wk);
                const wEnd = new Date(wk); wEnd.setDate(wEnd.getDate() + 6);
                const fmt = (d: Date) => `${MONTHS_SHORT_MC[d.getMonth()]} ${d.getDate()}`;
                return (
                  <div key={wk}>
                    <div style={{
                      fontSize:10, fontWeight:700, color:"#6B7280",
                      textTransform:"uppercase", letterSpacing:1,
                      padding:"10px 4px 5px",
                    }}>
                      Week of {fmt(wStart)} – {fmt(wEnd)}
                    </div>
                    {wDays.map(makeCard)}
                  </div>
                );
              });
          })()}
        </div>
      )}
    </div>
  );
}

// ── Day Card ──────────────────────────────────────────────────────────────────
type DayCardProps = { day: typeof DAYS[0]; workoutLogId?: string | null; nutritionLogIds?: string[]; wellnessLogIds?: string[]; onDelete?: ()=>void; onLogSaved?: ()=>void; earnedBadges?: string[]; userLevel?: number; editable?: boolean; owner?: { name: string; username?: string; avatarUrl?: string | null }; sleep?: SleepNight | null; onBadgeClick?: (badgeId: string) => void };
function DayCard({day, workoutLogId, nutritionLogIds, wellnessLogIds, onDelete, onLogSaved, earnedBadges = [], userLevel = 1, editable = true, owner, sleep, onBadgeClick}:DayCardProps) {
  // "Share your day" screen (components/ShareCardSheet.tsx).
  const [shareOpen, setShareOpen] = useState(false);
  const { user } = useAuth();
  const [open,setOpen]       = useState(false);
  const [confirmDel,setConfirmDel] = useState(false);
  const [menuOpen,setMenuOpen] = useState(false);
  const [nut,setNut]         = useState(false);
  const [woOpen,setWoOpen]   = useState(false);
  const [rowOpen,setRowOpen] = useState<Record<string,boolean>>({});
  const [wellOpen,setWellOpen] = useState(false);
  const [editWo,setEditWo]   = useState(false);
  const [editNut,setEditNut] = useState(false);
  const [editWell,setEditWell] = useState(false);
  const [photos,setPhotos]   = useState<string[]>([]);
  const [lb,setLb]           = useState<string|null>(null);
  // "View photo" renders the clean Livelee stats card (the shareable graphic the
  // user screenshots) by fetching /api/share-card and showing the PNG in the
  // lightbox. cardLoading drives the spinner while it generates.
  const [cardLoading,setCardLoading] = useState(false);
  const [workout,setWorkout]     = useState<Workout|null>(day.workout ? {...day.workout as Workout, cardio:(day.workout as any).cardio || []} : null);
  const [nutrition,setNutrition] = useState<Nutrition|null>(day.nutrition as Nutrition|null);
  const [wellness,setWellness]   = useState<Wellness|null>((day as any).wellness as Wellness | null ?? null);
  // edit buffers
  const [woBuf,setWoBuf]   = useState<Workout>(() => workout ? {...workout, cardio: (workout as any).cardio || [], exercises: workout.exercises || []} : {type:"",duration:"",calories:0,exercises:[],cardio:[]});
  const [nutBuf,setNutBuf] = useState<Nutrition>(nutrition ?? {calories:0,protein:0,carbs:0,fat:0,sugar:0,meals:[]});
  const [wellBuf,setWellBuf] = useState<Wellness>({entries:[]});
  const [showAllBadges, setShowAllBadges] = useState(false);
  const parts = day.id.split("/");
  const m = parseInt(parts[0]) || 1;
  const d = parseInt(parts[1]) || 1;

  // Load existing photo from DB on mount
  const dayPhotoKey = [(day as any).photo_url, ...((day as any).photoUrls || []), ...((day as any).nutrition?.photoUrls || [])].filter(Boolean).join('|');
  useEffect(() => {
    const allPhotos: string[] = [];
    if ((day as any).photo_url) allPhotos.push((day as any).photo_url);
    ((day as any).photoUrls || []).forEach((url: string) => {
      if (url && !allPhotos.includes(url)) allPhotos.push(url);
    });
    // Also load all nutrition photos
    const nutPhotos: string[] = ((day as any).nutrition?.photoUrls || []).filter(Boolean);
    nutPhotos.forEach((url: string) => {
      if (!allPhotos.includes(url)) allPhotos.push(url);
    });
    if (allPhotos.length === 0) return;

    // Show what we have immediately, then prune any URLs that 404 (files that
    // were deleted from storage but whose URL is still saved on the record).
    // Without this, "View photo" could open a dead photo_url and show a blank
    // screen. We keep a URL on any network error (offline, CORS) to avoid
    // hiding a photo that's actually fine.
    setPhotos(allPhotos);
    let cancelled = false;
    (async () => {
      const checks = await Promise.all(allPhotos.map(async (url) => {
        try {
          const r = await fetch(url, { method: 'HEAD' });
          return r.status === 404 ? null : url; // drop only confirmed-missing
        } catch {
          return url; // network/CORS error → keep it, don't falsely hide
        }
      }));
      const alive = checks.filter((u): u is string => !!u);
      if (!cancelled && alive.length !== allPhotos.length) setPhotos(alive);
    })();
    return () => { cancelled = true; };
  // Re-run when the day's photos change (e.g. the list refreshes after a new log).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayPhotoKey]);

  function onFiles(e:React.ChangeEvent<HTMLInputElement>) {
    Array.from(e.target.files??[]).forEach(f=>{
      const r=new FileReader();
      r.onload=async ev=>{
        const dataUrl = ev.target!.result as string;
        setPhotos(p=>[...p, dataUrl]); // show preview immediately
        // Upload to Supabase via server API
        const { uploadPhoto: up } = await import('@/lib/uploadPhoto');
        const { compressImage: ci } = await import('@/lib/compressImage');
        const logId = workoutLogId || (nutritionLogIds?.[0]);
        const bucket = 'activity';
        const path = `${logId || Date.now()}/photo-${Date.now()}.jpg`;
        const compressed = await ci(dataUrl);
        const publicUrl = await up(compressed, bucket, path);
        if (publicUrl) {
          setPhotos(p => p.map(u => u === dataUrl ? publicUrl : u));
          // Save URL back to the activity log
          if (logId) {
            await supabase.from('activity_logs').update({ photo_url: publicUrl }).eq('id', logId);
          }
        }
      };
      r.readAsDataURL(f);
    }); e.target.value="";
  }

  // Helper: pick the right `logged_at` timestamp for a save. When the
  // day card is for TODAY's calendar date (in the user's local timezone),
  // we use the current moment so logs land AFTER any rivalries or wars
  // that started earlier today. For past days, we use that day's date
  // so backfilled entries still fall in the right calendar bucket.
  //
  // Without this, `new Date(day._date).toISOString()` for today returns
  // midnight UTC of today (00:00:00). A rivalry started at 2pm filters
  // `WHERE logged_at >= started_at` and excludes 00:00 — even though
  // the user logged the workout AFTER creating the rivalry. The 4-week
  // stats panel doesn't filter by rivalry start, so users see the run
  // there but get 0 on their rivalry score.
  function computeLoggedAt(dayDate: any): string {
    if (!dayDate) return new Date().toISOString();
    const target = new Date(dayDate);
    const now = new Date();
    const isToday =
      target.getFullYear() === now.getFullYear() &&
      target.getMonth() === now.getMonth() &&
      target.getDate() === now.getDate();
    return isToday ? now.toISOString() : target.toISOString();
  }

  // Helper: after any activity log is inserted/updated, fire all the
  // background trackers (PR detection, goal progress, group goals, member
  // challenges, buddy matches). Each is best-effort — errors are swallowed
  // so the user always sees their save succeed even if a tracker fails.
  //
  // After every tracker resolves we call onLogSaved() so the parent
  // ProfilePage can refresh its goal panel from the now-updated DB.
  // Without this, server-side `update_goals_from_log` would correctly
  // tick up the stored goal but the on-screen profile would still show
  // the cached pre-edit value until the user navigated away and back.
  // (Reported symptom: "I edited my workout, added a run, my running
  // goal didn't move.")
  async function fireTrackers(logId: string, kind: 'workout' | 'nutrition' | 'wellness') {
    if (!user || !logId) return;
    try {
      const triggers: Array<Promise<any>> = [
        // Personal goals: applies to all kinds (nutrition_avg goals fire on
        // nutrition logs, workout_count fires on workout logs, etc.)
        fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'update_goals_from_log', payload: { userId: user.id, logId } }),
        }).catch(() => {}),
        // Group goals: also applies to all kinds. nutrition_logs / wellness_*
        // metrics fire on those log types.
        syncGroupChallengeProgressFor(user.id).catch(() => {}),
        // Member challenges (auto-tracked ones with metric_key set): same.
        syncMemberChallengeProgressFor(user.id).catch(() => {}),
      ];
      if (kind === 'workout') {
        // PRs — workout-only
        triggers.push(fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'detect_prs_from_log', payload: { userId: user.id, logId } }),
        }).catch(() => {}));
        // Wars / buddy matches — workout-only, recomputes from history server-side
        triggers.push(fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'buddy_update_from_log', payload: { userId: user.id, logId } }),
        }).catch(() => {}));
        // Rivalry badges — workout-only. Server detects whether this log
        // earns first_blood (first log of the rivalry by either side) or
        // dominant (ahead by 3+ past midweek) and inserts the badge row.
        // Idempotent on retry. There WAS no badge unlock pipeline before
        // this — rivalry_badges was a read-only table that never got
        // written to from anywhere in the codebase, which is why no one
        // was ever earning the First Blood badge despite logging.
        triggers.push(fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'unlock_rivalry_badges', payload: { userId: user.id, logId } }),
        }).catch(() => {}));
      }
      await Promise.all(triggers);
      // Notify parent — triggers a goals refetch on ProfilePage so the UI
      // shows the new `current` values right away. Best-effort: swallow if
      // the parent didn't pass a callback.
      try { onLogSaved?.(); } catch { /* noop */ }
    } catch { /* best-effort */ }
  }

  async function saveWorkout() {
    setWorkout({...woBuf});
    setEditWo(false);
    // Normalize exercises: ensure both per-set weights and per-set reps
    // are stored. The legacy `reps` field is kept set to the first value
    // for backward compat with PR detection / badge engines.
    const normalizedExercises = (woBuf.exercises || []).map((ex: any) => {
      const setCount = parseInt(String(ex.sets)) || 1;
      const weights = ex.weights && ex.weights.length > 0
        ? ex.weights
        : Array(setCount).fill(ex.weight || '');
      const repsArr = ex.repsArr && ex.repsArr.length > 0
        ? ex.repsArr
        : Array(setCount).fill(String(ex.reps || ''));
      return {
        name: ex.name,
        sets: ex.sets,
        reps: parseInt(repsArr[0]) || ex.reps,
        weight: weights[0] || ex.weight || '',
        weights,
        repsArr,
      };
    });
    const cardioData = (woBuf.cardio || []).length > 0
      ? woBuf.cardio.map((c: any) => {
          // Group goal sync (lib/groupGoalSync.ts) reads `c.miles` as a
          // numeric value, but the editor stores distance as a string in
          // `c.distance`. We mirror it as a parsed number into `miles` to
          // match what /post page writes — without this, group goals like
          // "Run 151 mi this month" never see profile-edited cardio.
          const distNum = parseFloat(String(c.distance || '')) || 0;
          const out: any = { ...c };
          if (distNum > 0) out.miles = distNum;
          return out;
        })
      : null;

    // ── Derive workout_category from the data the user entered ──────────────
    // workout_category is the standardized classifier that drives goals,
    // badges, stats, and rivalries. The /post page sets it explicitly via
    // a category picker; this profile editor doesn't have that picker, so
    // we infer it from the cardio type or fall back to "lifting" if any
    // exercises are logged.
    //
    // Without this, goals like "run 15 miles this month" never update from
    // a profile-edited workout — the goal asks "is workout_category =
    // 'running'?" and gets undefined → 0 contribution → goal stays at 0/15.
    const cardioCatMap: Record<string, string> = {
      run: 'running', running: 'running', jog: 'running', jogging: 'running',
      walk: 'walking', walking: 'walking', hike: 'walking', hiking: 'walking',
      bike: 'biking', biking: 'biking', cycle: 'biking', cycling: 'biking', ride: 'biking',
      swim: 'swimming', swimming: 'swimming',
      row: 'rowing', rowing: 'rowing', erg: 'rowing',
    };
    const inferCategory = (): string | null => {
      const firstCardio = (woBuf.cardio || [])[0];
      const cType = (firstCardio?.type || '').toLowerCase().trim();
      if (cType) {
        // Try direct map first, then substring match for "Trail Running" etc.
        if (cardioCatMap[cType]) return cardioCatMap[cType];
        for (const k of Object.keys(cardioCatMap)) {
          if (cType.includes(k)) return cardioCatMap[k];
        }
        return 'other'; // cardio of unknown type — better than null
      }
      if (normalizedExercises.length > 0) return 'lifting';
      return null;
    };
    const inferredCategory = inferCategory();

    let savedLogId: string | null = workoutLogId || null;
    if (workoutLogId) {
      // Update existing log — save ALL fields including cardio + category.
      // Only overwrite workout_category when we have a meaningful inference;
      // otherwise leave whatever was there (e.g. set originally by /post).
      const updatePayload: any = {
        workout_type: woBuf.type || null,
        workout_duration_min: woBuf.duration ? parseInt(String(woBuf.duration)) : null,
        workout_calories: woBuf.calories || null,
        exercises: normalizedExercises.length > 0 ? normalizedExercises : null,
        cardio: cardioData,
      };
      if (inferredCategory) updatePayload.workout_category = inferredCategory;
      await supabase.from('activity_logs').update(updatePayload).eq('id', workoutLogId);
    } else if (user) {
      // No existing log for this day — insert a new one so it persists after refresh
      const { data: insertedRow } = await supabase.from('activity_logs').insert({
        user_id: user.id,
        log_type: 'workout',
        is_public: true,
        // When the day card is for TODAY, use NOW as the timestamp.
        // Previously this was always midnight UTC of the day, which
        // meant a workout logged at, say, 3pm got logged_at = 00:00.
        // Rivalries / wars that started earlier the same day filter
        // `logged_at >= started_at`, and 00:00 < 14:00 silently
        // excluded the workout. Symptom: stats panels showed the run
        // (they don't filter by start time) but the rivalry score
        // stayed 0. For PAST days we still use midnight — backfilling
        // a workout for last Tuesday shouldn't claim it happened just
        // now.
        logged_at: computeLoggedAt(day._date),
        workout_type: woBuf.type || null,
        workout_category: inferredCategory,
        workout_duration_min: woBuf.duration ? parseInt(String(woBuf.duration)) : null,
        workout_calories: woBuf.calories || null,
        exercises: normalizedExercises.length > 0 ? normalizedExercises : null,
        cardio: cardioData,
      }).select('id').single().catch(() => ({ data: null }));
      if (insertedRow && (insertedRow as any).id) {
        savedLogId = (insertedRow as any).id;
      }
    }
    if (savedLogId) fireTrackers(savedLogId, 'workout');
  }

  async function saveNutrition() {
    setNutrition({...nutBuf});
    setEditNut(false);
    let savedLogId: string | null = nutritionLogIds && nutritionLogIds.length > 0 ? nutritionLogIds[0] : null;
    if (nutritionLogIds && nutritionLogIds.length > 0) {
      // Update existing log — save ALL macro fields
      await supabase.from('activity_logs').update({
        calories_total: nutBuf.calories || null,
        protein_g: nutBuf.protein || null,
        carbs_g: nutBuf.carbs || null,
        fat_g: nutBuf.fat || null,
        // Persist meals as food_items so they survive refresh
        food_items: nutBuf.meals && nutBuf.meals.length > 0
          ? nutBuf.meals.map((m: any) => ({ name: m.key || m.name || 'Meal', calories: m.cal || 0 }))
          : null,
      }).eq('id', nutritionLogIds[0]);
    } else if (user) {
      // No existing log — insert so it persists
      const { data: insertedRow } = await supabase.from('activity_logs').insert({
        user_id: user.id,
        log_type: 'nutrition',
        is_public: true,
        logged_at: computeLoggedAt(day._date),
        calories_total: nutBuf.calories || null,
        protein_g: nutBuf.protein || null,
        carbs_g: nutBuf.carbs || null,
        fat_g: nutBuf.fat || null,
      }).select('id').single().catch(() => ({ data: null }));
      if (insertedRow && (insertedRow as any).id) savedLogId = (insertedRow as any).id;
    }
    if (savedLogId) fireTrackers(savedLogId, 'nutrition');
  }

  async function saveWellness() {
    const newWellness = wellBuf.entries.length ? {...wellBuf} : null;
    setWellness(newWellness);
    setEditWell(false);
    if (!user) return;

    // Delete-and-replace strategy: we delete every existing wellness log
    // for this day card, then insert one row per current wellBuf entry.
    // This is the only sane way to handle add/remove/reorder of multiple
    // wellness entries on a card — partial updates would have to diff
    // against the original loaded state and that gets complicated fast.
    //
    // We preserve the original logged_at on each new row when possible by
    // reading it off the wellBuf entry (added in fetchProfile mapping).
    // Falls back to day._date midnight for entries with no timestamp,
    // which is what the old INSERT branch did.
    try {
      const existingIds = wellnessLogIds || [];
      if (existingIds.length > 0) {
        await supabase.from('activity_logs').delete().in('id', existingIds);
      }

      if (wellBuf.entries.length === 0) return; // user cleared all entries

      const fallbackIso = computeLoggedAt(day._date);
      const rows = wellBuf.entries.map((e: any) => ({
        user_id: user.id,
        log_type: 'wellness',
        is_public: true,
        // Preserve original logged_at so the time pill on each card stays
        // accurate. New rows the user just added won't have a loggedAt and
        // fall back to day._date.
        logged_at: e.loggedAt || fallbackIso,
        wellness_type: e.activity || null,
        wellness_emoji: e.emoji || null,
        wellness_duration_min: typeof e.duration === 'number' ? e.duration : null,
        notes: e.notes || null,
        photo_url: e.photo_url || null,
        // Keep Apple Health rows tagged so they stay labeled and the next
        // sync replaces them instead of duplicating.
        ...(e.source === 'healthkit' && e.externalId ? { external_source: 'healthkit', external_id: e.externalId } : {}),
      }));
      await supabase.from('activity_logs').insert(rows);
    } catch (err) {
      console.warn('[saveWellness] failed:', err);
    }
  }

  // ── Apply tier-specific cosmetic effects to the card ────────────────────
  // Each level layers visual treatment via CSS classes. Higher levels stack.
  // L2 Bronze   → bronze gradient bg + bronze border
  // L3 Silver   → silver gradient bg + silver border (avatar gets the ring)
  // L4 Gold     → gold gradient bg + gold border + gold shimmer name
  // L5 Emerald  → emerald gradient bg + pulsing emerald border
  // L6 Diamond  → diamond cyan/dark-teal bg + cyan shimmer sweep
  // All gradients keep a dark base (#0E1118 / #0F172A range) with metal-tinted
  // overlays so white text stays readable. We don't use light metallic
  // backgrounds because they wash out copy.
  const lvl = userLevel;
  const tierCardClass =
    lvl >= 6 ? "diamond-shimmer-card tier-diamond-card" :
    lvl >= 5 ? "tier-emerald-card" :
    lvl >= 4 ? "tier-gold-card"    :
    lvl >= 3 ? "tier-silver-card"  :
    lvl >= 2 ? "tier-bronze-card"  : "";

  // Level-specific card BACKGROUND + BORDER, applied as inline style.
  // Each gradient is dark-base → metal-tinted-mid → dark-base, giving the
  // card a subtle metal sheen across its body without sacrificing contrast.
  const tierCardStyle: React.CSSProperties =
    lvl >= 6 ? { background: "linear-gradient(135deg, #0F172A 0%, #164E63 35%, #1E3A5F 50%, #164E63 65%, #0F172A 100%)", border: "1.5px solid #67E8F9", boxShadow: "0 0 16px rgba(34,211,238,0.35), 0 4px 18px rgba(0,0,0,0.4), inset 0 1px 0 rgba(186,230,253,0.2)" } :
    lvl >= 5 ? { background: "linear-gradient(135deg, #0A1F18 0%, #0F3D2E 40%, #134E3A 50%, #0F3D2E 60%, #0A1F18 100%)", border: "1.5px solid #10B981" } :
    lvl >= 4 ? { background: "linear-gradient(135deg, #1F1A0A 0%, #3D2F00 40%, #4A3A00 50%, #3D2F00 60%, #1F1A0A 100%)", border: "1.5px solid #FFD700", boxShadow: "0 0 16px rgba(255,215,0,0.30), 0 4px 18px rgba(0,0,0,0.4), inset 0 1px 0 rgba(252,211,77,0.2)" } :
    lvl >= 3 ? { background: "linear-gradient(135deg, #14161C 0%, #2A2D38 40%, #383B47 50%, #2A2D38 60%, #14161C 100%)", border: "1.5px solid #C0C0C0", boxShadow: "0 0 14px rgba(220,220,235,0.25), 0 4px 18px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.15)" } :
    lvl >= 2 ? { background: "linear-gradient(135deg, #1A0E05 0%, #3A2410 40%, #4A2D14 50%, #3A2410 60%, #1A0E05 100%)", border: "1.5px solid #CD7F32", boxShadow: "0 0 14px rgba(205,127,50,0.30), 0 4px 18px rgba(0,0,0,0.4), inset 0 1px 0 rgba(232,168,124,0.2)" } :
    /* L1: default light card */
    { background: C.white, border: `2px solid ${C.purpleMid}`, boxShadow: "0 4px 18px rgba(46,125,84,0.10)" };

  // Header background — when card body is dark-themed (L2+), the open header
  // needs a slightly brighter shade to differentiate it from the collapsed
  // body color. White card (L1) keeps the original light/dark toggle.
  const headerOpenBg   = lvl >= 2 ? "rgba(255,255,255,0.06)" : "#1B231E";
  const headerClosedBg = lvl >= 2 ? "transparent"            : C.white;

  // ── Inner activity-card colors, derived from the user's tier ────────────
  // The workout / nutrition / wellness cards sit INSIDE the tier-colored
  // profile card, so they should echo the same metal tone instead of the
  // old hardcoded purple (now green). collapsed = header bar, body = expanded area,
  // border = card edge, chip* = the "Edit" pill.
  // Option A (FIT-85): flat cards for every level. The level's metal colour
  // survives only as the card's border (tierEdge) so level rewards still show.
  const tierEdge =
    lvl >= 6 ? "#2C6B7A" : lvl >= 5 ? "#1F6B4E" : lvl >= 4 ? "#6B5A1E" :
    lvl >= 3 ? "#4A4E5A" : lvl >= 2 ? "#6B4524" : "#243329";
  const tierInner = { collapsed:"#18211C", body:"#18211C", border:"#243329", chip:"rgba(46,125,84,0.12)", chipBorder:"rgba(46,125,84,0.35)", chipText:"#7FBF98", iconBg:"rgba(46,125,84,0.16)", iconBorder:"rgba(46,125,84,0.35)", chevBg:"#1B231E", chevBorder:"#243329" };

  // Lifting title from the muscles trained, e.g. "Chest", "Biceps & Triceps".
  const muscleTitle = (exs: any[], fallback?: string) => {
    const tally: Record<string, number> = {};
    (exs || []).forEach((ex: any) => {
      const cat = ex?.isCircuit ? "Core" : categoryForExercise(String(ex?.name || ""));
      if (cat) tally[cat] = (tally[cat] || 0) + (Number(ex?.sets) || 1);
    });
    const top = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
    if (top.length === 0) return fallback && fallback.trim() ? fallback : "Workout";
    return top.length === 1 ? top[0] : `${top.slice(0, -1).join(", ")} & ${top[top.length - 1]}`;
  };
  const woFull = workout;
  const woFor = (mode: "lift" | "cardio") => woFull
    ? (mode === "lift" ? { ...woFull, cardio: [] } as Workout : { ...woFull, exercises: [] } as Workout)
    : null;
  const woModes: ("lift" | "cardio")[] = (() => {
    if (!woFull) return [];
    const m: ("lift" | "cardio")[] = [];
    if (((woFull as any).cardio || []).length) m.push("cardio");
    if ((woFull.exercises || []).length) m.push("lift");
    return m.length ? m : ["lift"];
  })();
  const lineIcon = (kind: string, color: string, size = 18) => {
    const paths: Record<string, string> = {
      run: "M13 4a2 2 0 1 0 0 .01M4 17l4-1 2-3M9 21l2-5-3-3 4-4 3 3h3M11 9l-3 1-2 3",
      lift: "M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12",
      leaf: "M5 19c8 0 14-6 14-14-8 0-14 6-14 14zM5 19l7-7",
      food: "M7 3v8M4 3v5a3 3 0 0 0 6 0V3M7 11v10M17 3c-2 2-3 4-3 7h3v11",
      rest: "M4 12h4l-4 6h4M12 6h5l-5 7h5",
    };
    return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={paths[kind] || paths.lift}/></svg>;
  };
  const ACT = {
    cardio: { c: "#8FC9FF", bg: "rgba(143,201,255,0.12)", icon: "run" },
    lift:   { c: "#FFB870", bg: "rgba(255,184,112,0.12)", icon: "lift" },
    well:   { c: "#7FBF98", bg: "rgba(127,191,152,0.12)", icon: "leaf" },
    food:   { c: "#F5C26B", bg: "rgba(245,194,107,0.12)", icon: "food" },
    rest:   { c: "#9DB0A6", bg: "rgba(157,176,166,0.12)", icon: "rest" },
  } as const;

  // Pulled out of JSX so both the (hidden) share button and the ⋯ menu
  // can reference the same payload without duplicating this large object.
  const shareData = {
    dateLabel: day.label,
    monthShort: MONTHS[m-1],
    dayNum: d,
    workout: workout ? {
      type: workout.type,
      duration: workout.duration,
      calories: workout.calories,
      exercises: (workout.exercises || []).map(e => ({
        name: e.name,
        sets: e.sets,
        reps: e.reps,
        weight: e.weight || '',
      })),
      cardio: ((workout as any).cardio || []).map((c: any) => ({
        type: c.type || 'Cardio',
        duration: c.duration || undefined,
        distance: c.distance || undefined,
        // Swim-pool + calorie fields — must be carried or the swim row shows blank.
        meters: c.meters ?? undefined,
        miles: c.miles ?? undefined,
        laps: c.laps ?? undefined,
        run_type: c.run_type ?? undefined,
        note: c.note ?? undefined,
        est_calories: c.est_calories ?? undefined,
      })),
    } : null,
    nutrition: nutrition ? {
      calories: nutrition.calories,
      protein: nutrition.protein,
      carbs: nutrition.carbs,
      fat: nutrition.fat,
      meals: (nutrition.meals || []).map(meal => ({
        key: meal.key,
        name: meal.name,
        cal: meal.cal,
        emoji: meal.emoji,
      })),
      photoUrls: photos,
    } : null,
    wellness: wellness ? {
      entries: (wellness.entries || []).map(e => ({
        activity: e.activity,
        emoji: e.emoji,
        notes: e.notes,
        duration: (e as any).duration,
      })),
    } : null,
  };

  // Generate the clean Livelee stats card and open it in the lightbox so the
  // user can screenshot it for other social apps. This is what the "View photo"
  // button now does — the card (with branding + food pics) is the shareable
  // graphic, not the raw uploaded photo.
  async function viewCard() {
    setMenuOpen(false);
    if (cardLoading) return;
    setCardLoading(true);
    try {
      const res = await fetch("/api/share-card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(shareData),
      });
      if (!res.ok) throw new Error(`share-card ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setLb(url);
    } catch (err) {
      console.error("[view-card] failed", err);
      alert("Couldn't generate the card. Please try again.");
    } finally {
      setCardLoading(false);
    }
  }

  return (<>
    {lb && <Lightbox src={lb} onClose={()=>{ if (lb.startsWith("blob:")) URL.revokeObjectURL(lb); setLb(null); }}/>}
    {shareOpen && <ShareCardSheet day={day} owner={owner || { name: "Livelee athlete" }} earnedBadgeIds={earnedBadges} onClose={()=>setShareOpen(false)} />}
    <div style={{background:"#141B17", border:`1px solid ${tierEdge}`, borderRadius:18, marginBottom:12, overflow:"hidden"}}>

      {/* HEADER */}
      <button onClick={()=>setOpen(o=>!o)} style={{width:"100%",display:"flex",flexDirection:"column",alignItems:"stretch",gap:12,padding:"12px 8px 12px 14px",cursor:"pointer",background:"transparent",border:"none",textAlign:"left"}}>
        {/* Single compact row: date badge + summary text + controls (chevron + ⋯ menu) */}
        <div style={{display:"flex",alignItems:"center",gap:14,width:"100%"}}>
        <div style={{width:44,flexShrink:0,display:"flex",flexDirection:"column",alignItems:"center",lineHeight:1}}>
          <span style={{color:C.text,fontWeight:900,fontSize:24}}>{d}</span>
          <span style={{color:"#9DB0A6",fontSize:11,fontWeight:700,textTransform:"uppercase",marginTop:3}}>{MONTHS[m-1]}</span>
        </div>
        <div style={{width:1,alignSelf:"stretch",background:"#243329",flexShrink:0}}/>
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontWeight:800,fontSize:16,color:C.text}}>{day.label}</div>
          {(() => {
            // Summary pills: show at most three — Lifting, Cardio, Wellness —
            // each only when that day actually has it. This keeps the collapsed
            // card short; full details live in the expanded view. (Previously we
            // rendered a chip per cardio entry + duration + calories + kcal +
            // protein + each supplement, which made cards very tall and noisy.)
            const pill = (key: keyof typeof ACT, _emoji: string, label: string) => (
              <span key={key} style={{display:"inline-flex",alignItems:"center",gap:5,fontSize:12,fontWeight:700,color:ACT[key].c,background:ACT[key].bg,borderRadius:99,padding:"4px 10px",whiteSpace:"nowrap"}}>
                {lineIcon(ACT[key].icon, ACT[key].c, 13)}{label}
              </span>
            );
            const pills: React.ReactNode[] = [];
            const hasLift = !!workout && (workout.exercises || []).length > 0;
            const hasCardio = !!workout && (((workout as any).cardio || []) as any[]).length > 0;
            const hasWellness = !!wellness && ((wellness as any).entries || []).length > 0;

            if (hasLift) pills.push(pill("lift","💪","Lifting"));
            if (hasCardio) pills.push(pill("cardio","🏃","Cardio"));
            if (hasWellness) pills.push(pill("well","🌿","Wellness"));
            // If the day has none of the three, show a quiet Rest day pill so the
            // card isn't blank.
            if (pills.length === 0) pills.push(pill("rest","😴","Rest day"));

            return <div style={{display:"flex",flexWrap:"wrap",gap:6,marginTop:6}}>{pills}</div>;
          })()}
        </div>
        {/* Controls: chevron (expand) + ⋯ menu — kept inline so the card stays short */}
        <div style={{display:"flex",alignItems:"center",gap:8,flexShrink:0}}>
          <div style={{width:36,height:36,flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center",transform:open?"rotate(180deg)":"rotate(0deg)",transition:"transform 0.25s"}}>
            <svg viewBox="0 0 24 24" fill="none" stroke="#9DB0A6" strokeWidth="2.5" style={{width:18,height:18}}><path d="M6 9l6 6 6-6"/></svg>
          </div>
          {/* ⋯ menu always available (Share works for any day; Delete only if onDelete given) */}
          <div style={{position:"relative",flexShrink:0}} onClick={e=>e.stopPropagation()}>
              <button onClick={()=>{setMenuOpen(o=>!o);setConfirmDel(false);}} aria-label="More actions" style={{width:36,height:36,borderRadius:10,background:menuOpen?"#1B231E":"transparent",border:"none",color:"#9DB0A6",fontSize:18,fontWeight:900,lineHeight:1,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",padding:0}}>⋯</button>
              {menuOpen && (<>
                {/* tap-away backdrop */}
                <div onClick={()=>{setMenuOpen(false);setConfirmDel(false);}} style={{position:"fixed",inset:0,zIndex:40}}/>
                <div style={{position:"absolute",top:38,right:0,zIndex:41,minWidth:184,background:"#111811",border:`1px solid ${C.purpleMid}`,borderRadius:14,boxShadow:"0 10px 30px rgba(0,0,0,0.5)",overflow:"hidden",padding:4,display:"flex",flexDirection:"column",gap:2}}>
                  <button onClick={()=>{ setMenuOpen(false); setShareOpen(true); }} style={{display:"flex",alignItems:"center",gap:10,width:"100%",padding:"10px 12px",borderRadius:10,border:"none",background:"transparent",color:C.text,fontSize:14,fontWeight:600,cursor:"pointer",textAlign:"left"}}>
                    <span style={{fontSize:16}}>📤</span> Share your day
                  </button>
                  {onDelete && (!confirmDel
                    ? <button onClick={()=>setConfirmDel(true)} style={{display:"flex",alignItems:"center",gap:10,width:"100%",padding:"10px 12px",borderRadius:10,border:"none",background:"transparent",color:"#F87171",fontSize:14,fontWeight:600,cursor:"pointer",textAlign:"left"}}>
                        <span style={{fontSize:16}}>🗑️</span> Delete
                      </button>
                    : <div style={{display:"flex",gap:8,alignItems:"center",padding:"8px 12px"}}>
                        <button onClick={()=>{onDelete();setMenuOpen(false);}} style={{flex:1,padding:"7px 10px",borderRadius:9,border:"none",background:"#EF4444",color:"#fff",fontWeight:800,fontSize:13,cursor:"pointer"}}>Delete</button>
                        <button onClick={()=>setConfirmDel(false)} style={{flex:1,padding:"7px 10px",borderRadius:9,border:`1px solid ${C.purpleMid}`,background:"#0E1311",color:C.sub,fontWeight:800,fontSize:13,cursor:"pointer"}}>Cancel</button>
                      </div>
                  )}
                </div>
              </>)}
            </div>
        </div>
        </div>
      </button>

      {/* BODY */}
      {open && <div style={{padding:"12px 12px 14px",borderTop:"1px solid #243329",background:"transparent"}}>

        {/* Photos — display only. Photos are added from the Post page, so the
            "Add Photos" button + dropzone are removed here. Section hidden when
            there are no photos. */}
        {photos.length > 0 && (
        <div style={{marginBottom:24}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
            <span style={{fontSize:12,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:1}}>Photos</span>
          </div>
          <div style={{display:"flex",flexWrap:"wrap",gap:10}}>
            {photos.map((src,i)=>(
              <div key={i} style={{position:"relative",borderRadius:16,overflow:"hidden",border:`2px solid ${C.purpleMid}`}}>
                <img onClick={()=>setLb(src)} src={ImagePresets.thumb(src)} loading="lazy" decoding="async" style={{width:108,height:108,objectFit:"cover",display:"block",cursor:"pointer"}} alt="" onError={e=>{const el=e.target as HTMLImageElement; if(!el.dataset.fallback && !src.startsWith('data:')){el.dataset.fallback='1'; el.src=src;} else {el.parentElement!.style.display='none';}}}/>
                {editable && <button onClick={()=>setPhotos(p=>p.filter((_,j)=>j!==i))} style={{position:"absolute",top:4,right:4,width:22,height:22,borderRadius:"50%",background:"rgba(0,0,0,0.65)",border:"none",color:"#fff",fontSize:13,lineHeight:"22px",textAlign:"center",cursor:"pointer",padding:0}}>×</button>}
              </div>
            ))}
          </div>
        </div>
        )}

        {/* ── WORKOUT ── */}
        {editWo ? (
          <div style={{borderRadius:18,border:`2px solid ${C.purple}`,marginBottom:20,overflow:"hidden"}}>
            <div style={{background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,padding:"14px 20px",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <span style={{fontWeight:900,fontSize:16,color:"#fff"}}>✏️ Edit Workout</span>
            </div>
            <div style={{background:"#111811",padding:16,display:"flex",flexDirection:"column",gap:10}}>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10}}>
                <div><label style={{fontSize:11,fontWeight:700,color:C.sub,display:"block",marginBottom:4}}>WORKOUT TYPE</label><input style={iStyle} value={woBuf.type} onChange={e=>setWoBuf(w=>({...w,type:e.target.value}))}/></div>
                <div><label style={{fontSize:11,fontWeight:700,color:C.sub,display:"block",marginBottom:4}}>DURATION</label><input style={iStyle} value={woBuf.duration} onChange={e=>setWoBuf(w=>({...w,duration:e.target.value}))}/></div>
                <div><label style={{fontSize:11,fontWeight:700,color:C.sub,display:"block",marginBottom:4}}>CALORIES BURNED</label><input style={iStyle} type="number" value={woBuf.calories} onChange={e=>setWoBuf(w=>({...w,calories:+e.target.value}))}/></div>
              </div>
              <div style={{borderTop:`1px solid ${C.purpleMid}`,paddingTop:12,marginTop:4}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                  <span style={{fontSize:12,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:1}}>Exercises</span>
                  <button onClick={()=>setWoBuf(w=>({...w,exercises:[...w.exercises,{name:"",sets:3,reps:10,weight:""}]}))} style={{fontSize:12,fontWeight:700,padding:"5px 12px",borderRadius:20,background:"#0E1311",color:"#4A9D6E",border:"1.5px solid #1F5F3F",cursor:"pointer"}}>+ Add Exercise</button>
                </div>
                {woBuf.exercises.map((ex,i)=>{
                  const numSets = ex.sets || 1;
                  const weights: string[] = ex.weights && ex.weights.length === numSets
                    ? ex.weights
                    : Array.from({length: numSets}, (_,k) => (ex.weights?.[k] ?? ex.weight ?? ''));
                  // Same fan-out logic for per-set reps. Legacy logs only have
                  // a single `reps` number — we replicate it across all sets
                  // so existing data still displays. New edits will save the
                  // per-set values back as repsArr.
                  const repsArr: string[] = ex.repsArr && ex.repsArr.length === numSets
                    ? ex.repsArr
                    : Array.from({length: numSets}, (_,k) => (ex.repsArr?.[k] ?? String(ex.reps || '')));
                  return (
                  <div key={i} style={{background:"#0E1311",borderRadius:14,padding:12,marginBottom:10,border:`1px solid ${C.purpleMid}`}}>
                    {/* Name + remove */}
                    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:8}}>
                      <input style={{...iStyle,flex:1}} placeholder="Exercise name" value={ex.name} onChange={e=>setWoBuf(w=>({...w,exercises:w.exercises.map((x,j)=>j===i?{...x,name:e.target.value}:x)}))}/>
                      <button onClick={()=>setWoBuf(w=>({...w,exercises:w.exercises.filter((_,j)=>j!==i)}))} style={{width:32,height:32,borderRadius:"50%",border:"none",background:"#FFE8E8",color:"#FF4444",fontSize:16,cursor:"pointer",flexShrink:0}}>×</button>
                    </div>
                    {/* Sets count — single field; reps and weight live per-set below. */}
                    <div style={{marginBottom:8}}>
                      <label style={{fontSize:10,fontWeight:800,color:C.sub,display:"block",marginBottom:3,textTransform:"uppercase",letterSpacing:0.8}}>Sets</label>
                      <input style={iStyle} type="number" value={ex.sets} onChange={e=>{
                        const n = Math.max(1, +e.target.value);
                        setWoBuf(w=>({...w,exercises:w.exercises.map((x,j)=>{
                          if(j!==i) return x;
                          // Resize both per-set arrays to the new count, seeding
                          // empty slots with the last filled value (or fall back
                          // to the legacy single-value field).
                          const ws = x.weights || Array(x.sets).fill(x.weight||'');
                          const rs = x.repsArr || Array(x.sets).fill(String(x.reps||''));
                          const lastW = [...ws].reverse().find(v=>v!=='')||x.weight||'';
                          const lastR = [...rs].reverse().find(v=>v!=='')||String(x.reps||'');
                          const newWs = Array.from({length:n},(_,k)=>ws[k]??lastW);
                          const newRs = Array.from({length:n},(_,k)=>rs[k]??lastR);
                          return {...x,sets:n,weights:newWs,repsArr:newRs};
                        })}));
                      }}/>
                    </div>
                    {/* Per-set rows: reps × weight, with quick-add weight buttons. */}
                    <label style={{fontSize:10,fontWeight:800,color:C.sub,display:"block",marginBottom:6,textTransform:"uppercase",letterSpacing:0.8}}>Reps × Weight (per set)</label>
                    <div style={{display:"flex",flexDirection:"column",gap:5}}>
                      {weights.map((_,s)=>(
                        <div key={s} style={{display:"flex",alignItems:"center",gap:5}}>
                          <span style={{fontSize:11,color:C.sub,fontWeight:700,width:24,flexShrink:0}}>S{s+1}</span>
                          <input
                            style={{...iStyle,width:52,padding:"6px 6px",fontSize:13,textAlign:"center" as const,flexShrink:0}}
                            type="text" inputMode="numeric" placeholder="reps"
                            value={repsArr[s]}
                            onChange={e=>setWoBuf(w=>({...w,exercises:w.exercises.map((x,j)=>{
                              if(j!==i) return x;
                              const rs=[...(x.repsArr||Array(numSets).fill(String(x.reps||'')))];
                              rs[s]=e.target.value;
                              // Mirror set-1 reps back into the legacy `reps`
                              // field so PR detection / older code paths still
                              // see a meaningful value when reading this log.
                              const newReps = parseInt(rs[0]) || x.reps;
                              return {...x,repsArr:rs,reps:newReps};
                            })}))}
                          />
                          <span style={{fontSize:12,color:C.sub,fontWeight:700,flexShrink:0}}>×</span>
                          <input
                            style={{...iStyle,flex:1,padding:"6px 8px",fontSize:13}}
                            type="text" inputMode="decimal" placeholder="lbs"
                            value={weights[s]}
                            onChange={e=>setWoBuf(w=>({...w,exercises:w.exercises.map((x,j)=>{
                              if(j!==i) return x;
                              const ws=[...(x.weights||Array(numSets).fill(''))];
                              ws[s]=e.target.value;
                              return {...x,weights:ws,weight:ws[0]};
                            })}))}
                          />
                          {[2.5,5,10].map(d=>(
                            <button key={d} onClick={()=>{
                              setWoBuf(w=>({...w,exercises:w.exercises.map((x,j)=>{
                                if(j!==i) return x;
                                const ws=[...(x.weights||Array(numSets).fill(''))];
                                const cur=ws[s];
                                const prev=s>0?ws[s-1]:'0';
                                const base=parseFloat(cur!==''?cur:prev)||0;
                                ws[s]=String(Math.max(0,base+d));
                                return {...x,weights:ws,weight:ws[0]};
                              })})
                              );
                            }}
                              style={{fontSize:10,fontWeight:800,padding:"4px 6px",borderRadius:7,border:`1.5px solid ${C.purpleMid}`,background:"#1B231E",color:"#4A9D6E",cursor:"pointer",flexShrink:0}}>
                              +{d}
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                  );
                })}
              </div>
              {/* Cardio section inside workout editor */}
              <div style={{borderTop:`1px solid ${C.purpleMid}`,paddingTop:12,marginTop:4}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                  <span style={{fontSize:12,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:1}}>🏃 Cardio</span>
                  <button onClick={()=>setWoBuf(w=>({...w,cardio:[...w.cardio,{...emptyCardio}]}))} style={{fontSize:12,fontWeight:700,padding:"5px 12px",borderRadius:20,background:"#0E1311",color:"#4A9D6E",border:"1.5px solid #1F5F3F",cursor:"pointer"}}>+ Add Cardio</button>
                </div>
                {(woBuf.cardio || []).map((c,i)=>(
                  <div key={i} style={{display:"grid",gridTemplateColumns:"1fr 90px 90px 36px",gap:8,marginBottom:8,alignItems:"center"}}>
                    <input style={iStyle} placeholder="Type (e.g. Running, Cycling)" value={c.type} onChange={e=>setWoBuf(w=>({...w,cardio:w.cardio.map((x,j)=>j===i?{...x,type:e.target.value}:x)}))}/>
                    <input style={iStyle} placeholder="Duration" value={c.duration} onChange={e=>setWoBuf(w=>({...w,cardio:w.cardio.map((x,j)=>j===i?{...x,duration:e.target.value}:x)}))}/>
                    <input style={iStyle} placeholder="Distance" value={c.distance} onChange={e=>setWoBuf(w=>({...w,cardio:w.cardio.map((x,j)=>j===i?{...x,distance:e.target.value}:x)}))}/>
                    <button onClick={()=>setWoBuf(w=>({...w,cardio:w.cardio.filter((_,j)=>j!==i)}))} style={{width:34,height:34,borderRadius:"50%",border:"none",background:"#FFE8E8",color:"#FF4444",fontSize:18,cursor:"pointer",flexShrink:0}}>×</button>
                  </div>
                ))}
                {(woBuf.cardio || []).length===0 && <div style={{fontSize:12,color:C.sub,textAlign:"center",padding:"8px 0"}}>No cardio logged — click + Add Cardio above</div>}
              </div>
              <div style={{display:"flex",gap:10,marginTop:4}}>
                <button onClick={()=>setEditWo(false)} style={{flex:1,padding:"11px 0",borderRadius:12,border:`2px solid ${C.purpleMid}`,background:"#0E1311",color:C.sub,fontWeight:700,cursor:"pointer"}}>Cancel</button>
                <button onClick={saveWorkout} style={{flex:1,padding:"11px 0",borderRadius:12,border:"none",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:C.white,fontWeight:900,cursor:"pointer"}}>Save Workout</button>
              </div>
            </div>
          </div>
        ) : workout ? (<>{woModes.map((mode) => {
          const workout = woFor(mode)!;
          const woOpen = !!rowOpen[mode];
          const setWoOpen = (f: (o: boolean) => boolean) => setRowOpen(r => ({ ...r, [mode]: f(!!r[mode]) }));
          const look = ACT[mode];
          const cardioList = ((workout as any).cardio || []) as any[];
          const exList = workout.exercises || [];
          const title = mode === "lift"
            ? muscleTitle(exList, workout.type)
            : (() => {
                const parts: string[] = [];
                const byType: Record<string,{dist:number;dur:number}> = {};
                cardioList.forEach((c:any)=>{ const t = cardioLabel(c); if(!byType[t]) byType[t]={dist:0,dur:0}; byType[t].dist += parseFloat(String(c.distance ?? c.miles))||0; byType[t].dur += parseFloat(String(c.duration))||0; });
                Object.entries(byType).forEach(([label,{dist,dur}])=>{ parts.push(dist>0 ? `${tidyNum(dist)} mi ${label}` : dur>0 ? `${tidyNum(dur)} min ${label}` : label); });
                return parts.join(" & ") || "Cardio";
              })();
          const meta: string[] = [];
          if (mode === "lift") {
            const sets = exList.reduce((n:number, ex:any) => n + (Number(ex.sets) || 0), 0);
            if (exList.length) meta.push(`${exList.length} exercise${exList.length!==1?"s":""}`);
            if (sets) meta.push(`${sets} sets`);
            if (woModes.length === 1 && workout.duration && workout.duration !== "—") meta.push(tidyNum(workout.duration));
          } else {
            const mins = cardioList.reduce((n:number,c:any)=> n + (parseFloat(String(c.duration))||0), 0);
            const miles = cardioList.reduce((n:number,c:any)=> n + (parseFloat(String(c.distance ?? c.miles))||0), 0);
            if (mins) meta.push(`${tidyNum(mins)} min`);
            if (mins && miles) { const pace = mins / miles; meta.push(`${Math.floor(pace)}:${String(Math.round((pace % 1) * 60)).padStart(2,"0")} /mi`); }
            if (cardioList.length > 1) meta.push(`${cardioList.length} sessions`);
          }
          if (woModes.length === 1 && workout.calories > 0) meta.push(`${workout.calories} cal`);
          return (
          <div key={mode} style={{borderRadius:14,overflow:"hidden",border:"1px solid #243329",marginBottom:10,background:"#18211C"}}>
            <button onClick={()=>setWoOpen(o=>!o)} aria-expanded={woOpen} style={{width:"100%",background:"transparent",padding:"10px 8px 10px 12px",display:"flex",alignItems:"center",gap:12,border:"none",borderBottom:woOpen?"1px solid #243329":"none",cursor:"pointer",textAlign:"left"}}>
              <div style={{width:40,height:40,borderRadius:12,background:look.bg,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>{lineIcon(look.icon, look.c, 20)}</div>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontWeight:800,fontSize:15,color:C.text,overflowWrap:"anywhere"}}>{title}</div>
                {meta.length > 0 && <div style={{fontSize:12,color:"#9DB0A6",marginTop:2}}>{meta.join(" · ")}</div>}
                {(workout as any).source && <div style={{fontSize:11,fontWeight:700,color:"#F472B6",marginTop:2}}>❤️ from {(workout as any).source}</div>}
              </div>
              {editable && <span role="button" aria-label="Edit" onClick={e=>{e.stopPropagation();setWoBuf({...(woFull as Workout),cardio:(woFull as any).cardio||[]});setEditWo(true);}} style={{width:36,height:36,borderRadius:10,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,cursor:"pointer"}}>
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#9DB0A6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>
              </span>}
              <div style={{width:28,height:36,display:"flex",alignItems:"center",justifyContent:"center",transform:woOpen?"rotate(180deg)":"rotate(0deg)",transition:"transform 0.25s",flexShrink:0}}>
                <svg viewBox="0 0 24 24" fill="none" stroke="#9DB0A6" strokeWidth="2.5" style={{width:15,height:15}}><path d="M6 9l6 6 6-6"/></svg>
              </div>
            </button>
            {woOpen && <div style={{background:"transparent",padding:"12px"}}>
              {workout.notes && workout.notes.trim().length > 0 && (
                <div style={{background:"#111811",border:"1px solid #2A3A2A",borderRadius:10,padding:"10px 12px",marginBottom:12}}>
                  <div style={{fontSize:10,fontWeight:800,color:"#9CA3AF",textTransform:"uppercase",letterSpacing:0.6,marginBottom:3}}>📝 Notes</div>
                  <div style={{fontSize:13,color:C.text,lineHeight:1.45,whiteSpace:"pre-wrap"}}>{workout.notes}</div>
                </div>
              )}
              {(() => {
                // When the bucketing layer attached _workoutParts (>= 2 entries),
                // render a labeled section per workout instead of one combined
                // exercise + cardio table. This keeps the totals header but
                // makes each individual workout visible/distinguishable.
                const parts: any[] = (((day as any)._workoutParts || []) as any[])
                  .map((p: any) => mode === "lift" ? { ...p, cardio: [] } : { ...p, exercises: [] })
                  .filter((p: any) => (p.exercises || []).length || (p.cardio || []).length);
                const hasMultiple = parts.length >= 2;

                // Helper that renders a single workout's exercise + cardio
                // tables. Used for both "single combined" and "section per
                // workout" modes.
                const renderWorkoutBody = (w: any, key: string) => {
                  const exList = w.exercises || [];
                  const carList = w.cardio || [];
                  const totalSets = exList.reduce((s: number, ex: any) => s + (ex.sets || 0), 0);
                  const totalVol = exList.reduce((s: number, ex: any) => {
                    const wt = parseFloat(String(ex.weight)) || 0;
                    return s + (wt * (ex.sets || 0) * (ex.reps || 0));
                  }, 0);
                  return (
                    <div key={key}>
                      {exList.length > 0 && (
                        <div style={{background:"#0E1311",border:`1px solid ${C.purpleMid}`,borderRadius:14,padding:"12px 14px"}}>
                        <div style={{fontSize:11,fontWeight:800,color:C.sub,textTransform:"uppercase",letterSpacing:0.8,paddingBottom:8,marginBottom:4,borderBottom:`1.5px solid ${C.purpleMid}`}}>Exercises</div>
                        {exList.map((ex: any, i: number) => {
                          // Ab/finisher circuit: render as a single labeled block
                          // (name · X min, plus any listed moves) instead of the
                          // sets/reps/weight grid which would be blank for it.
                          if (ex.isCircuit) {
                            const mins = ex.circuitMinutes ? `${ex.circuitMinutes} min` : null;
                            const moves: string[] = Array.isArray(ex.circuitMoves) ? ex.circuitMoves.filter((m: any) => String(m).trim()) : [];
                            return (
                              <div key={i} style={{padding:"10px 10px",borderRadius:10,background:i%2===0?`${C.purpleMid}55`:"transparent"}}>
                                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10}}>
                                  <span style={{fontSize:13,fontWeight:700,color:C.text,overflowWrap:"anywhere",wordBreak:"break-word",lineHeight:1.3}}>🔥 {ex.name || 'Ab circuit'}</span>
                                  {mins && <span style={{fontSize:12,fontWeight:800,color:C.gold,flexShrink:0}}>{mins}</span>}
                                </div>
                                {moves.length > 0 && (
                                  <div style={{marginTop:6,display:"flex",flexWrap:"wrap",gap:6}}>
                                    {moves.map((m, mi) => (
                                      <span key={mi} style={{fontSize:11,color:C.sub,background:"#15111E",border:"1px solid #2E2440",borderRadius:99,padding:"3px 9px"}}>{m}</span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          }
                          const wsArr: string[] = ex.weights && Array.isArray(ex.weights) ? ex.weights : [];
                          const weightDisplay = ex.bodyweight
                            ? 'Bodyweight'
                            : (wsArr.length > 1
                              ? wsArr.join(' / ')
                              : (wsArr[0] || ex.weight || '—'));
                          // How many sets this row has — prefer the weight column's
                          // count so reps and weight line up; fall back to `sets`.
                          const setCount = wsArr.length > 1 ? wsArr.length : (ex.sets || 1);
                          // Use saved per-set reps when we actually have more than one;
                          // otherwise repeat the single value so OLDER logs (which only
                          // stored one rep count) still show one number per set instead
                          // of a lone figure next to a multi-set weight.
                          const savedReps: string[] = Array.isArray(ex.repsArr)
                            ? ex.repsArr.filter((r: any) => r !== '' && r != null)
                            : [];
                          const rArr: string[] = savedReps.length > 1
                            ? ex.repsArr
                            : Array(Math.max(1, setCount)).fill(String(ex.reps ?? ''));
                          const shownReps = ex.timed ? rArr.map((r: any) => fmtTimedSec(r)) : rArr;
                          const repsDisplay = shownReps.length > 1
                            ? shownReps.join(' / ')
                            : (shownReps[0] || String(ex.reps ?? '') || '—');
                          // Name gets its own full-width line (wraps between words,
                          // never mid-word); sets/reps/weight sit underneath with
                          // small labels, so long names stay readable on phones.
                          const statLbl = {fontSize:9,fontWeight:800,color:C.sub,textTransform:"uppercase" as const,letterSpacing:0.8,marginBottom:2};
                          return (
                            <div key={i}>
                              <div style={{padding:"10px 10px",borderRadius:10,background:i%2===0?`${C.purpleMid}55`:"transparent"}}>
                                <div style={{fontSize:14,fontWeight:700,color:C.text,overflowWrap:"break-word",lineHeight:1.3,marginBottom:6}}>{ex.name}</div>
                                <div style={{display:"grid",gridTemplateColumns:"44px minmax(0,1fr) minmax(0,1.2fr)",gap:10,alignItems:"start"}}>
                                  <div><div style={statLbl}>Sets</div><div style={{fontSize:14,fontWeight:900,color:"#4A9D6E"}}>{ex.sets}</div></div>
                                  <div><div style={statLbl}>{ex.timed ? 'Time' : 'Reps'}</div><div style={{fontSize:12,fontWeight:800,color:"#4A9D6E",overflowWrap:"break-word"}}>{repsDisplay}</div></div>
                                  <div style={{textAlign:"right"}}><div style={statLbl}>Weight</div><div style={{fontSize:12,fontWeight:800,color:C.gold,overflowWrap:"break-word"}}>{weightDisplay}</div></div>
                                </div>
                              </div>
                              {ex.notes && String(ex.notes).trim().length > 0 && (
                                <div style={{fontSize:12,color:C.sub,padding:"2px 8px 8px",lineHeight:1.4,whiteSpace:"pre-wrap"}}>📝 {ex.notes}</div>
                              )}
                            </div>
                          );
                        })}
                        {totalVol > 0 && (
                          <div style={{display:"flex",gap:16,padding:"10px 8px 4px",borderTop:`1px solid ${C.purpleMid}`,marginTop:4,flexWrap:"wrap"}}>
                            <span style={{fontSize:12,color:C.sub}}><strong style={{color:C.text,fontWeight:800}}>{totalSets}</strong> total sets</span>
                            <span style={{fontSize:12,color:C.sub}}><strong style={{color:C.gold,fontWeight:800}}>📊 {totalVol>=1000?`${(totalVol/1000).toFixed(1)}k`:totalVol.toFixed(0)} lbs</strong> total volume</span>
                          </div>
                        )}
                        </div>
                      )}
                      {carList.length > 0 && (
                        <div style={{marginTop: exList.length > 0 ? 12 : 0, paddingTop: exList.length > 0 ? 12 : 0, borderTop: exList.length > 0 ? `1px solid ${C.purpleMid}` : "none"}}>
                          <div style={{fontSize:11,fontWeight:800,color:C.sub,textTransform:"uppercase",letterSpacing:0.8,marginBottom:10}}>🏃 Cardio</div>
                          <div style={{display:"flex",flexDirection:"column",gap:10}}>
                            {carList.map((c: any, i: number)=>{
                              const typeLabel = (String(c.type||'').toLowerCase()==='running' && c.run_type && RUN_TYPE_LABELS[c.run_type])
                                ? RUN_TYPE_LABELS[c.run_type].replace(/\b\w/g, ch=>ch.toUpperCase())
                                : c.type;
                              const dur = fmtDur(c.duration);
                              // Show BOTH meters and miles so the two chips are always
                              // distinct numbers. Swims store an exact meters value; land
                              // cardio (running/cycling/walking) only stores miles, so we
                              // derive meters from miles (1 mi = 1609.344 m). This replaces
                              // the old "Distance" chip that duplicated the Miles value
                              // (e.g. "DISTANCE 3.58 / MILES 3.58").
                              const metersVal = c.meters != null
                                ? Number(c.meters)
                                : (c.miles != null ? Number(c.miles) * 1609.344 : null);
                              const distDisplay = metersVal != null
                                ? `${(Math.round(metersVal * 10) / 10).toLocaleString()} m`
                                : null;
                              return (
                                <div key={i} style={{background:"#0E1311",borderRadius:12,border:`1px solid ${C.purpleMid}`,padding:"12px 14px"}}>
                                  {/* Header row: type + emoji */}
                                  <div style={{fontSize:14,fontWeight:800,color:C.text,marginBottom:(dur||distDisplay||c.note||c.est_calories!=null)?10:0,textTransform:"capitalize"}}>{typeLabel}</div>
                                  {/* Stat chips */}
                                  {(dur || distDisplay || c.miles!=null || c.laps!=null || c.est_calories!=null) && (
                                    <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
                                      {dur && (
                                        <div style={{background:`${C.purpleMid}55`,borderRadius:8,padding:"6px 10px",minWidth:0}}>
                                          <div style={{fontSize:9,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:0.6,marginBottom:2}}>Duration</div>
                                          <div style={{fontSize:14,fontWeight:800,color:"#4A9D6E"}}>{dur}</div>
                                        </div>
                                      )}
                                      {distDisplay && (
                                        <div style={{background:`${C.purpleMid}55`,borderRadius:8,padding:"6px 10px",minWidth:0}}>
                                          <div style={{fontSize:9,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:0.6,marginBottom:2}}>Meters</div>
                                          <div style={{fontSize:14,fontWeight:800,color:C.gold}}>{distDisplay}</div>
                                        </div>
                                      )}
                                      {c.miles != null && (
                                        <div style={{background:`${C.purpleMid}55`,borderRadius:8,padding:"6px 10px",minWidth:0}}>
                                          <div style={{fontSize:9,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:0.6,marginBottom:2}}>Miles</div>
                                          <div style={{fontSize:14,fontWeight:800,color:C.gold}}>{Number(c.miles).toLocaleString()}</div>
                                        </div>
                                      )}
                                      {c.laps != null && (
                                        <div style={{background:`${C.purpleMid}55`,borderRadius:8,padding:"6px 10px",minWidth:0}}>
                                          <div style={{fontSize:9,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:0.6,marginBottom:2}}>Laps</div>
                                          <div style={{fontSize:14,fontWeight:800,color:"#93C5FD"}}>{c.laps}</div>
                                        </div>
                                      )}
                                      {c.est_calories != null && (
                                        <div style={{background:"rgba(251,146,60,0.12)",borderRadius:8,padding:"6px 10px",minWidth:0}}>
                                          <div style={{fontSize:9,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:0.6,marginBottom:2}}>Calories</div>
                                          <div style={{fontSize:14,fontWeight:800,color:"#FB923C"}}>🔥 {Number(c.est_calories).toLocaleString()}</div>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                  {/* Note */}
                                  {c.note && String(c.note).trim().length > 0 && (
                                    <div style={{fontSize:12,color:C.sub,marginTop:10,paddingTop:10,borderTop:`1px solid ${C.purpleMid}`,lineHeight:1.5,whiteSpace:"pre-wrap"}}>📝 {c.note}</div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                      {exList.length === 0 && carList.length === 0 && (
                        <div style={{textAlign:"center",padding:"12px 0",color:C.sub,fontSize:13}}>No exercises logged</div>
                      )}
                    </div>
                  );
                };

                if (hasMultiple) {
                  return parts.map((p: any, idx: number) => {
                    // Format the workout time as "7:14 AM" using the user's locale.
                    let timeStr = '';
                    try {
                      timeStr = new Date(p.time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
                    } catch { timeStr = ''; }
                    return (
                      <div key={p.id} style={{ marginBottom: idx < parts.length - 1 ? 16 : 0, paddingBottom: idx < parts.length - 1 ? 16 : 0, borderBottom: idx < parts.length - 1 ? `2px dashed ${C.purpleMid}` : 'none' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 10, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 11, fontWeight: 900, color: '#fff', background: `linear-gradient(135deg, ${C.purple}, #4A9D6E)`, padding: '4px 10px', borderRadius: 999, letterSpacing: 0.5 }}>WORKOUT {idx + 1}</span>
                            <span style={{ fontSize: 14, fontWeight: 800, color: C.text }}>{p.type}</span>
                          </div>
                          <div style={{ display: 'flex', gap: 10, fontSize: 12, color: C.sub, flexWrap: 'wrap' }}>
                            {timeStr && <span>🕐 {timeStr}</span>}
                            {p.duration && p.duration !== '—' && <span>⏱ {tidyNum(p.duration)}</span>}
                            {p.calories > 0 && <span>🔥 {p.calories} cal</span>}
                          </div>
                        </div>
                        {renderWorkoutBody(p, p.id)}
                      </div>
                    );
                  });
                }

                // Single workout (or legacy) — render the merged shape directly.
                return renderWorkoutBody(workout, 'single');
              })()}
            </div>}
          </div>
          );
        })}
        {/* Workout playlist(s) the user attached (FIT-89) */}
        {(((day as any).playlistUrls || []) as string[]).map((u) => (
          <div key={u} style={{marginBottom:10}}><PlaylistEmbed url={u} compact /></div>
        ))}</>) : (
          <div style={{borderRadius:18,padding:24,textAlign:"center",background:"#111811",border:"2px solid #2A3A2A",marginBottom:20}}>
            <div style={{fontSize:34,marginBottom:8}}>😴</div>
            <div style={{fontSize:15,fontWeight:600,color:C.sub,marginBottom:12}}>No workout logged</div>
            {editable && <button onClick={()=>{setWoBuf({type:"",duration:"",calories:0,exercises:[]});setEditWo(true);}} style={{padding:"10px 24px",borderRadius:14,border:"none",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:C.white,fontWeight:700,cursor:"pointer"}}>+ Log Workout</button>}
          </div>
        )}

        {/* ── NUTRITION ── */}
        {editNut ? (
          <div style={{borderRadius:18,border:`2px solid ${C.purple}`,overflow:"hidden"}}>
            <div style={{background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,padding:"14px 20px"}}>
              <span style={{fontWeight:900,fontSize:16,color:"#fff"}}>✏️ Edit Nutrition</span>
            </div>
            <div style={{background:"#111811",padding:16,display:"flex",flexDirection:"column",gap:10}}>
              <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:8}}>
                {[{l:"Calories",k:"calories"},{l:"Protein (g)",k:"protein"},{l:"Carbs (g)",k:"carbs"},{l:"Fat (g)",k:"fat"},{l:"Sugar (g)",k:"sugar"}].map(f=>(
                  <div key={f.k}>
                    <label style={{fontSize:11,fontWeight:700,color:C.sub,display:"block",marginBottom:4}}>{f.l}</label>
                    <input style={iStyle} type="number" value={(nutBuf as any)[f.k]} onChange={e=>setNutBuf(n=>({...n,[f.k]:+e.target.value}))}/>
                  </div>
                ))}
              </div>

              <div style={{borderTop:`1px solid ${C.purpleMid}`,paddingTop:12}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                  <span style={{fontSize:12,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:1}}>Meals</span>
                  <button onClick={()=>setNutBuf(n=>({...n,meals:[...n.meals,{key:"Snack",emoji:"🍎",name:"",cal:0}]}))} style={{fontSize:12,fontWeight:700,padding:"5px 12px",borderRadius:20,background:"#0E1311",color:"#4A9D6E",border:"1.5px solid #1F5F3F",cursor:"pointer"}}>+ Add Meal</button>
                </div>
                {nutBuf.meals.map((meal,i)=>(
                  <div key={i} style={{display:"grid",gridTemplateColumns:"50px 90px 1fr 80px 36px",gap:8,marginBottom:8,alignItems:"center"}}>
                    <input style={iStyle} placeholder="😊" value={meal.emoji} onChange={e=>setNutBuf(n=>({...n,meals:n.meals.map((x,j)=>j===i?{...x,emoji:e.target.value}:x)}))}/>
                    <input style={iStyle} placeholder="Meal type" value={meal.key} onChange={e=>setNutBuf(n=>({...n,meals:n.meals.map((x,j)=>j===i?{...x,key:e.target.value}:x)}))}/>
                    <input style={iStyle} placeholder="What did you eat?" value={meal.name} onChange={e=>setNutBuf(n=>({...n,meals:n.meals.map((x,j)=>j===i?{...x,name:e.target.value}:x)}))}/>
                    <input style={iStyle} type="number" placeholder="kcal" value={meal.cal} onChange={e=>setNutBuf(n=>({...n,meals:n.meals.map((x,j)=>j===i?{...x,cal:+e.target.value}:x)}))}/>
                    <button onClick={()=>setNutBuf(n=>({...n,meals:n.meals.filter((_,j)=>j!==i)}))} style={{width:34,height:34,borderRadius:"50%",border:"none",background:"#FFE8E8",color:"#FF4444",fontSize:18,cursor:"pointer"}}>×</button>
                  </div>
                ))}
              </div>
              <div style={{display:"flex",gap:10,marginTop:4}}>
                <button onClick={()=>setEditNut(false)} style={{flex:1,padding:"11px 0",borderRadius:12,border:`2px solid ${C.purpleMid}`,background:"#0E1311",color:C.sub,fontWeight:700,cursor:"pointer"}}>Cancel</button>
                <button onClick={saveNutrition} style={{flex:1,padding:"11px 0",borderRadius:12,border:"none",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:C.white,fontWeight:900,cursor:"pointer"}}>Save Nutrition</button>
              </div>
            </div>
          </div>
        ) : nutrition ? (
          <div style={{borderRadius:16,overflow:"hidden",border:`1px solid ${tierInner.border}`,background:tierInner.body}}>
            <button onClick={()=>setNut(n=>!n)} style={{width:"100%",background:tierInner.collapsed,padding:"13px 16px",display:"flex",flexDirection:"column",alignItems:"stretch",gap:7,border:"none",borderBottom:nut?`1px solid ${tierInner.border}`:"none",cursor:"pointer",textAlign:"left"}}>
              <div style={{display:"flex",alignItems:"center",gap:12,width:"100%"}}>
                <img src="/badges/nutrition.webp" alt="" style={{width:38,height:38,objectFit:"contain",flexShrink:0}} />
                <div style={{flex:1,minWidth:0,fontWeight:800,fontSize:16,color:C.text}}>Nutrition</div>
              </div>
              <div style={{display:"flex",alignItems:"center",gap:10,width:"100%"}}>
                <div style={{flex:1,minWidth:0,fontSize:13,color:C.sub}}>{nutrition.calories} kcal  ·  {nutrition.protein}g protein  ·  {nutrition.sugar}g sugar</div>
                {editable && <span onClick={e=>{e.stopPropagation();setNutBuf({...nutrition});setEditNut(true);}} style={{flexShrink:0,fontSize:12,fontWeight:700,padding:"4px 12px",borderRadius:20,background:"rgba(74,222,128,0.12)",color:"#4ADE80",border:"1px solid rgba(74,222,128,0.32)",cursor:"pointer"}}>✏️ Edit</span>}
                <div style={{width:26,height:26,borderRadius:"50%",background:tierInner.chevBg,border:`1px solid ${tierInner.chevBorder}`,display:"flex",alignItems:"center",justifyContent:"center",transform:nut?"rotate(180deg)":"rotate(0deg)",transition:"transform 0.25s",flexShrink:0}}>
                  <svg viewBox="0 0 24 24" fill="none" stroke={C.sub} strokeWidth="2.5" style={{width:13,height:13}}><path d="M6 9l6 6 6-6"/></svg>
                </div>
              </div>
            </button>
            <div style={{background:tierInner.body,padding:16}}>
              {nutrition.notes && nutrition.notes.trim().length > 0 && (
                <div style={{background:"#0E1311",border:"1px solid #2A3A2A",borderRadius:10,padding:"10px 12px",marginBottom:16}}>
                  <div style={{fontSize:10,fontWeight:800,color:"#9CA3AF",textTransform:"uppercase",letterSpacing:0.6,marginBottom:3}}>📝 Notes</div>
                  <div style={{fontSize:13,color:C.text,lineHeight:1.45,whiteSpace:"pre-wrap"}}>{nutrition.notes}</div>
                </div>
              )}
              {/* Macro progress vs goals (if goals set) */}
              {(()=>{
                let goals: any = null;
                try { goals = (user as any)?.profile?.nutrition_goals || null; } catch {}
                if (!goals) return null;
                const rows = [
                  {label:"Calories",val:nutrition.calories,goal:goals.calories||0,unit:"kcal",color:C.gold},
                  {label:"Protein",val:nutrition.protein,goal:goals.protein||0,unit:"g",color:"#3B82F6"},
                  {label:"Carbs",val:nutrition.carbs,goal:goals.carbs||0,unit:"g",color:"#4A9D6E"},
                  {label:"Fat",val:nutrition.fat,goal:goals.fat||0,unit:"g",color:"#9BD9BC"},
                ];
                return (
                  <div style={{marginBottom:16,display:"flex",flexDirection:"column",gap:8}}>
                    <div style={{fontSize:11,fontWeight:800,color:C.sub,textTransform:"uppercase",letterSpacing:1,marginBottom:2}}>📊 vs Daily Goal</div>
                    {rows.filter(r=>r.goal>0).map(r=>{
                      const pct = Math.min((r.val/r.goal)*100,100);
                      const over = r.val > r.goal;
                      const barColor = over ? "#EF4444" : pct >= 90 ? "#1F5F3F" : r.color;
                      return (
                        <div key={r.label}>
                          <div style={{display:"flex",justifyContent:"space-between",fontSize:11,fontWeight:700,color:C.sub,marginBottom:3}}>
                            <span>{r.label}</span>
                            <span style={{color:over?"#EF4444":C.text}}>{r.val}{r.unit} / {r.goal}{r.unit} {over?"🔴 over":"✅"}</span>
                          </div>
                          <div style={{height:6,borderRadius:3,background:"#1B231E",overflow:"hidden"}}>
                            <div style={{height:"100%",borderRadius:3,background:barColor,width:`${pct}%`,transition:"width 0.4s"}}/>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
              <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:nut?20:0}}>
                {[{label:"Calories",val:nutrition.calories,unit:"kcal",color:C.gold,max:3000},{label:"Protein",val:nutrition.protein,unit:"g",color:"#3B82F6",max:250},{label:"Carbs",val:nutrition.carbs,unit:"g",color:"#4A9D6E",max:300},{label:"Fat",val:nutrition.fat,unit:"g",color:"#4ADE80",max:100}].map(mc=>(
                  <div key={mc.label} style={{background:"#0E1311",borderRadius:14,padding:"12px 6px",textAlign:"center",border:"1.5px solid #2A3A2A"}}>
                    <div style={{fontSize:20,fontWeight:900,color:mc.color}}>{mc.val}</div>
                    <div style={{fontSize:11,color:C.sub}}>{mc.unit}</div>
                    <div style={{height:5,borderRadius:3,background:"#1B231E",margin:"6px 0 4px",overflow:"hidden"}}>
                      <div style={{height:"100%",borderRadius:3,background:mc.color,width:`${Math.min((mc.val/mc.max)*100,100)}%`}}/>
                    </div>
                    <div style={{fontSize:11,fontWeight:700,color:C.sub}}>{mc.label}</div>
                  </div>
                ))}
              </div>
              {nut && <div style={{display:"flex",flexDirection:"column",gap:10}}>
                {/* Nutrition photos — supports JSON per-meal photos or legacy array */}
                {(()=>{
                  const photoUrls: string[] = (nutrition as any).photoUrls || [];
                  // Try to parse any URL that looks like JSON (per-meal photos)
                  const parsedMealPhotos: Record<string,string> = {};
                  const plainPhotos: string[] = [];
                  photoUrls.forEach((url: string) => {
                    if (url && url.trim().startsWith('{')) {
                      try { Object.assign(parsedMealPhotos, JSON.parse(url)); } catch {}
                    } else if (url) {
                      plainPhotos.push(url);
                    }
                  });
                  const MEAL_LABELS: Record<string,string> = {
                    Breakfast:'🌅 Breakfast', Lunch:'☀️ Lunch', Dinner:'🌙 Dinner', Snack:'🍎 Snack',
                    'Pre-workout':'⚡ Pre-WO', 'Post-workout':'💪 Post-WO',
                  };
                  const hasMealPhotos = Object.keys(parsedMealPhotos).length > 0;
                  const hasPlainPhotos = plainPhotos.length > 0;
                  if (!hasMealPhotos && !hasPlainPhotos) return null;
                  return (
                    <div style={{marginBottom:8}}>
                      {hasMealPhotos && (
                        <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:4}}>
                          {Object.entries(parsedMealPhotos).map(([meal, src])=>(
                            <div key={meal} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:4}}>
                              <button onClick={()=>setLb(src)} style={{padding:0,border:`2px solid ${C.purpleMid}`,borderRadius:12,overflow:"hidden",cursor:"pointer",background:"none"}}>
                                <img src={ImagePresets.thumb(src)} loading="lazy" decoding="async" style={{width:90,height:90,objectFit:"cover",display:"block"}} alt={meal}/>
                              </button>
                              <span style={{fontSize:10,fontWeight:700,color:C.sub}}>{MEAL_LABELS[meal]||meal}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {hasPlainPhotos && (
                        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                          {plainPhotos.map((src, i)=>(
                            <button key={i} onClick={()=>setLb(src)} style={{padding:0,border:`2px solid ${C.purpleMid}`,borderRadius:12,overflow:"hidden",cursor:"pointer",background:"none"}}>
                              <img src={ImagePresets.thumb(src)} loading="lazy" decoding="async" style={{width:90,height:90,objectFit:"cover",display:"block"}} alt="Meal photo"/>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
                {nutrition.meals.map(meal=>(
                  <div key={meal.key} style={{background:"#0E1311",borderRadius:14,padding:"14px 16px",display:"flex",alignItems:"center",gap:14,border:"1.5px solid #2A3A2A"}}>
                    <div style={{width:46,height:46,borderRadius:13,background:"#1B231E",display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,flexShrink:0}}>{meal.emoji}</div>
                    <div style={{flex:1}}>
                      <div style={{display:"flex",justifyContent:"space-between"}}>
                        <span style={{fontWeight:800,fontSize:15,color:C.text}}>{meal.key}</span>
                        <span style={{fontWeight:900,fontSize:15,color:C.gold}}>{meal.cal} kcal</span>
                      </div>
                      <div style={{fontSize:13,color:C.sub,marginTop:2}}>{meal.name}</div>
                    </div>
                  </div>
                ))}
              </div>}
            </div>
          </div>
        ) : (
          // Nutrition is logged only from the Post page — no empty-state prompt
          // or "+ Log Nutrition" button here. When there's nothing logged, the
          // section simply doesn't render.
          null
        )}

        {/* ── WELLNESS ── */}
        {editWell ? (
          <div style={{borderRadius:18,border:`2px solid ${C.purple}`,overflow:"hidden",marginTop:16}}>
            <div style={{background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,padding:"14px 20px"}}>
              <span style={{fontWeight:900,fontSize:16,color:"#fff"}}>✏️ Edit Wellness</span>
            </div>
            <div style={{background:"#111811",padding:16,display:"flex",flexDirection:"column",gap:10}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
                <span style={{fontSize:12,fontWeight:700,color:C.sub,textTransform:"uppercase",letterSpacing:1}}>Activities</span>
                <button onClick={()=>setWellBuf(w=>({entries:[...w.entries,{...emptyWellness}]}))} style={{fontSize:12,fontWeight:700,padding:"5px 12px",borderRadius:20,background:"#0E1311",color:"#4A9D6E",border:"1.5px solid #1F5F3F",cursor:"pointer"}}>+ Add Activity</button>
              </div>
              {wellBuf.entries.map((e,i)=>(
                <div key={i} style={{display:"grid",gridTemplateColumns:"40px 1fr 80px 32px",gap:8,alignItems:"center"}}>
                  <input style={iStyle} placeholder="🧘" value={e.emoji} onChange={ev=>setWellBuf(w=>({entries:w.entries.map((x,j)=>j===i?{...x,emoji:ev.target.value}:x)}))}/>
                  <input style={iStyle} placeholder="Activity (e.g. Cold Plunge)" value={e.activity} onChange={ev=>setWellBuf(w=>({entries:w.entries.map((x,j)=>j===i?{...x,activity:ev.target.value}:x)}))}/>
                  <input style={iStyle} placeholder="Notes (optional)" value={e.notes} onChange={ev=>setWellBuf(w=>({entries:w.entries.map((x,j)=>j===i?{...x,notes:ev.target.value}:x)}))}/>
                  <button onClick={()=>setWellBuf(w=>({entries:w.entries.filter((_,j)=>j!==i)}))} style={{width:34,height:34,borderRadius:"50%",border:"none",background:"#FFE8E8",color:"#FF4444",fontSize:18,cursor:"pointer"}}>×</button>
                </div>
              ))}
              {wellBuf.entries.length===0 && <div style={{fontSize:12,color:C.sub,textAlign:"center",padding:"8px 0"}}>Add wellness activities like meditation, cold plunge, sauna, stretching...</div>}
              <div style={{display:"flex",gap:10,marginTop:4}}>
                <button onClick={()=>setEditWell(false)} style={{flex:1,padding:"11px 0",borderRadius:12,border:`2px solid ${C.purpleMid}`,background:"#0E1311",color:C.sub,fontWeight:700,cursor:"pointer"}}>Cancel</button>
                <button onClick={saveWellness} style={{flex:1,padding:"11px 0",borderRadius:12,border:"none",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:C.white,fontWeight:900,cursor:"pointer"}}>Save</button>
              </div>
            </div>
          </div>
        ) : wellness ? (
          <div style={{borderRadius:14,overflow:"hidden",border:"1px solid #243329",marginBottom:10,background:"#18211C"}}>
            <button onClick={()=>setWellOpen(o=>!o)} aria-expanded={wellOpen} style={{width:"100%",background:"transparent",padding:"10px 8px 10px 12px",display:"flex",alignItems:"center",gap:12,border:"none",borderBottom:wellOpen?"1px solid #243329":"none",cursor:"pointer",textAlign:"left"}}>
              <div style={{width:40,height:40,borderRadius:12,background:ACT.well.bg,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>{lineIcon("leaf", ACT.well.c, 20)}</div>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontWeight:800,fontSize:15,color:C.text}}>Wellness</div>
                <div style={{fontSize:12,color:"#9DB0A6",marginTop:2}}>{wellness.entries.map(e=>wellnessLabel(e.activity)).join(" · ")}</div>
                {wellness.entries.length>0 && wellness.entries.every(e=>isAppleHealth(e)) && <div style={{marginTop:2,fontSize:11,fontWeight:700,color:"#F472B6"}}>❤️ {APPLE_HEALTH_LABEL}</div>}
              </div>
              {editable && <span role="button" aria-label="Edit" onClick={e=>{e.stopPropagation();setWellBuf({...wellness});setEditWell(true);}} style={{width:36,height:36,borderRadius:10,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,cursor:"pointer"}}>
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#9DB0A6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>
              </span>}
              <div style={{width:28,height:36,display:"flex",alignItems:"center",justifyContent:"center",transform:wellOpen?"rotate(180deg)":"rotate(0deg)",transition:"transform 0.25s",flexShrink:0}}>
                <svg viewBox="0 0 24 24" fill="none" stroke="#9DB0A6" strokeWidth="2.5" style={{width:15,height:15}}><path d="M6 9l6 6 6-6"/></svg>
              </div>
            </button>
            {wellOpen && <div style={{background:"transparent",padding:12,display:"flex",flexDirection:"column",gap:8}}>
              {wellness.entries.map((e,i)=>{
                // Per-activity styling — pulls emoji + accent color from
                // WELLNESS_STYLES lookup. Falls back gracefully if the activity
                // isn't in the table (returns generic leaf + soft purple).
                const style = getWellnessStyle(e.activity);
                const fromHealth = isAppleHealth(e);
                // Apple Health daily totals carry a placeholder time — hide it.
                const time = fromHealth ? "" : formatTimeOfDay((e as any).loggedAt);
                const dur = (e as any).duration as number | null | undefined;
                return (
                  <div key={i} style={{
                    background:"#0E1311",borderRadius:14,padding:"12px 16px",
                    display:"flex",alignItems:"center",gap:14,
                    // Activity-color left border = subtle visual signature per type
                    borderLeft:`4px solid ${style.accent}`,
                    border:`1.5px solid #2A3A2A`,borderLeftWidth:4,borderLeftColor:style.accent,
                  }}>
                    {(() => {
                      // The matching badge (sauna, cold plunge, yoga…) stands
                      // in for the emoji; unmatched activities keep the emoji.
                      const art = artForActivity(e.activity);
                      return art ? (
                        <img src={art} alt="" style={{width:44,height:44,objectFit:"contain",flexShrink:0}} onError={ev=>{(ev.target as HTMLImageElement).style.visibility="hidden";}} />
                      ) : (
                        <div style={{
                          width:44,height:44,borderRadius:13,
                          background:`${style.accent}33`,
                          display:"flex",alignItems:"center",justifyContent:"center",
                          fontSize:22,flexShrink:0,
                        }}>{style.emoji}</div>
                      );
                    })()}
                    <div style={{flex:1,minWidth:0}}>
                      {/* Top row: activity name + duration + time pills.
                          Pills use the activity's accent color so each card
                          has a coordinated palette. */}
                      <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                        <span style={{fontWeight:800,fontSize:15,color:C.text}}>{wellnessLabel(e.activity)}</span>
                        {dur != null && dur > 0 && (
                          <span style={{
                            fontSize:11,fontWeight:800,padding:"3px 9px",borderRadius:999,
                            background:`${style.accent}22`,color:"#4A9D6E",
                            letterSpacing:0.3,
                          }}>{dur} min</span>
                        )}
                        {time && (
                          <span style={{
                            fontSize:11,fontWeight:600,color:C.sub,
                          }}>{time}</span>
                        )}
                        {fromHealth && (
                          <span style={{
                            fontSize:11,fontWeight:700,padding:"3px 9px",borderRadius:999,
                            background:"#F472B622",color:"#F472B6",
                          }}>❤️ {APPLE_HEALTH_LABEL}</span>
                        )}
                      </div>
                      {e.notes && <div style={{fontSize:13,color:C.sub,marginTop:4,lineHeight:1.4}}>{e.notes}</div>}
                      {(e as any).photo_url && (
                        <button onClick={()=>setLb((e as any).photo_url)} style={{ padding:0, border:`2px solid #2A3A2A`, borderRadius:10, overflow:"hidden", cursor:"pointer", background:"none", flexShrink:0, marginTop:8 }}>
                          <img src={ImagePresets.thumb((e as any).photo_url)} loading="lazy" decoding="async" style={{ width:60, height:60, objectFit:"cover", display:"block" }} alt=""/>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>}
          </div>
        ) : (
          // Wellness is logged only from the Post page — no empty-state prompt
          // or "+ Log Wellness" button here.
          null
        )}
        {/* ── SLEEP (from a connected watch) — its own section under Wellness ── */}
        {sleep && <SleepDaySection night={sleep} userId={sleep.user_id} />}
        {/* ── BADGES ── */}
        {earnedBadges.length > 0 && (
          <div style={{ marginTop:16, paddingTop:14, borderTop:`1px solid ${C.purpleMid}` }}>
            <div style={{ fontSize:11, fontWeight:800, color:C.sub, textTransform:"uppercase", letterSpacing:1, marginBottom:10 }}>🏆 Badges Earned{earnedBadges.length === 1 ? "" : ` · ${earnedBadges.length}`}</div>
            <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
              {(showAllBadges ? earnedBadges : earnedBadges.slice(0, 3)).map(badgeId => {
                const badge = BADGES.find(b => b.id === badgeId);
                if (!badge) return null;
                return (
                  <button key={badgeId} type="button" onClick={() => onBadgeClick?.(badgeId)} title={badge.desc} style={{ display:"flex", alignItems:"center", gap:6, background:"rgba(245,166,35,0.12)", border:"1.5px solid rgba(245,166,35,0.35)", borderRadius:99, padding:"5px 12px", cursor: onBadgeClick ? "pointer" : "default", fontFamily:"inherit" }}>
                    <BadgeIcon id={badge.id} emoji={badge.emoji} size={14} />
                    <span style={{ fontSize:12, fontWeight:700, color:"#F5A623" }}>{badge.label}</span>
                    {onBadgeClick && <span style={{ fontSize:11, color:"rgba(245,166,35,0.7)" }}>›</span>}
                  </button>
                );
              })}
              {earnedBadges.length > 3 && (
                <button onClick={() => setShowAllBadges(s => !s)} style={{ display:"flex", alignItems:"center", background:"rgba(245,166,35,0.08)", border:"1.5px dashed rgba(245,166,35,0.3)", borderRadius:99, padding:"5px 12px", cursor:"pointer", fontFamily:"inherit" }}>
                  <span style={{ fontSize:12, fontWeight:700, color:"#F5A623" }}>{showAllBadges ? "Show less" : `+${earnedBadges.length - 3} more`}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>}
    </div>
  </>);
}

// ── Editable sidebar section ──────────────────────────────────────────────────
function EditableList({title,items,onSave,renderItem,emptyItem,canEdit=true}:{
  title:string;
  items:any[];
  onSave:(i:any[])=>void;
  renderItem:(item:any,i:number,setItems:React.Dispatch<React.SetStateAction<any[]>>)=>React.ReactNode;
  emptyItem:any;
  canEdit?:boolean;
}) {
  const [editing,setEditing] = useState(false);
  const [list,setList]       = useState(items);
  // Visitors shouldn't see an empty section (or an Edit button) on someone
  // else's profile.
  if (!canEdit && items.length === 0) return null;
  if (editing) return (
    <div style={{background:C.white,borderRadius:22,padding:24,border:`2px solid ${C.purple}`,marginBottom:20}}>
      <div style={{fontWeight:900,fontSize:17,color:C.text,marginBottom:16}}>{title}</div>
      <div style={{display:"flex",flexDirection:"column",gap:10,marginBottom:12}}>
        {list.map((item,i)=>renderItem(item,i,setList))}
      </div>
      <button onClick={()=>setList(l=>[...l,{...emptyItem}])} style={{width:"100%",padding:"9px 0",borderRadius:12,border:`2px dashed ${C.purpleMid}`,background:"#1B231E",color:"#4A9D6E",fontWeight:700,fontSize:13,cursor:"pointer",marginBottom:12}}>+ Add</button>
      <div style={{display:"flex",gap:10}}>
        <button onClick={()=>setEditing(false)} style={{flex:1,padding:"11px 0",borderRadius:12,border:`2px solid ${C.purpleMid}`,background:"#0E1311",color:C.sub,fontWeight:700,cursor:"pointer"}}>Cancel</button>
        <button onClick={()=>{onSave(list);setEditing(false);}} style={{flex:1,padding:"11px 0",borderRadius:12,border:"none",background:`linear-gradient(135deg,${C.purple},#4ADE80)`,color:C.white,fontWeight:900,cursor:"pointer"}}>Save</button>
      </div>
    </div>
  );
  return (
    <div style={{background:"#111811",borderRadius:22,padding:24,border:`1.5px solid #2A3A2A`,marginBottom:20}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
        <div style={{fontWeight:900,fontSize:17,color:C.text}}>{title}</div>
        {canEdit && <button onClick={()=>setEditing(true)} style={{fontSize:12,fontWeight:700,padding:"5px 14px",borderRadius:20,background:"#1A2A1A",color:"#4A9D6E",border:`1px solid #2A3A2A`,cursor:"pointer"}}>✏️ Edit</button>}
      </div>
      {items.map((item,i)=>(
        <div key={i} style={{background:i%2===0?"#1A2A1A":"#141F14",borderRadius:14,padding:"13px 15px",marginBottom:10,display:"flex",alignItems:"center",gap:12,border:"1px solid #2A3A2A"}}>
          {item.emoji && <span style={{fontSize:24,flexShrink:0}}>{item.emoji}</span>}
          <span style={{fontSize:14,fontWeight:700,color:C.text}}>{item.name || item.label || Object.values(item).filter((_,idx)=>idx>0).join(' ')}</span>
        </div>
      ))}
      {items.length === 0 && (
        <div style={{fontSize:13,color:C.sub,textAlign:"center",padding:"14px 0",lineHeight:1.5}}>Nothing here yet — tap ✏️ Edit to add yours.</div>
      )}
    </div>
  );
}

// ── Crop Modal ────────────────────────────────────────────────────────────────
// (crop modal removed — photos use adjust-to-fit / object-fit:cover)

// ── Main page ─────────────────────────────────────────────────────────────────
// ─── Loading skeleton ───────────────────────────────────────────────────────
// Renders a structural placeholder while the real profile page is loading
// its data. Mimics the page's layout (avatar block, level XP, activity
// cards, badges panel) using shimmer animations so the user perceives
// the page as loaded instantly. Total LOC small enough to inline rather
// than splitting into its own file.
function ProfileSkeleton() {
  // Single shimmer style reused everywhere. Pulled out so we only inject
  // the keyframes once.
  const shimmer: React.CSSProperties = {
    background: "linear-gradient(90deg, #111811 0%, #1B231E 50%, #111811 100%)",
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
      {/* Banner placeholder */}
      <div style={{ ...shimmer, height: 180, width: "100%" }} />
      <div style={{ maxWidth: 1280, margin: "0 auto", padding: "20px 16px" }}>
        {/* Avatar + name row */}
        <div style={{ display: "flex", alignItems: "center", gap: 20, marginTop: -60 }}>
          <div style={{ ...shimmer, width: 120, height: 120, borderRadius: "50%", border: "4px solid #0E1311" }} />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ ...shimmer, height: 24, width: "40%", borderRadius: 8 }} />
            <div style={{ ...shimmer, height: 16, width: "25%", borderRadius: 8 }} />
          </div>
        </div>
        {/* Stats strip */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginTop: 24 }}>
          {[0, 1, 2, 3].map(i => (
            <div key={i} style={{ ...shimmer, height: 64, borderRadius: 14 }} />
          ))}
        </div>
        {/* 3-column main area */}
        <div style={{ display: "grid", gridTemplateColumns: "320px 1fr 320px", gap: 16, marginTop: 24 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ ...shimmer, height: 280, borderRadius: 18 }} />
            <div style={{ ...shimmer, height: 200, borderRadius: 18 }} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ ...shimmer, height: 90, borderRadius: 18 }} />
            <div style={{ ...shimmer, height: 240, borderRadius: 18 }} />
            {[0, 1, 2, 3].map(i => (
              <div key={i} style={{ ...shimmer, height: 80, borderRadius: 14 }} />
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ ...shimmer, height: 320, borderRadius: 18 }} />
            <div style={{ ...shimmer, height: 240, borderRadius: 18 }} />
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ProfilePage({ overrideUserId, overrideProfile }: { overrideUserId?: string | null; overrideProfile?: any } = {}) {
  const { user, refreshProfile } = useAuth();
  const router = useRouter();

  // ── Whose profile is shown vs. who is logged in ──────────────────────────
  // When `overrideUserId` is passed (public /profile/[username] route), this
  // page renders THAT user's profile read-only. With no override it renders
  // the logged-in user's own profile exactly as before, so the owner view is
  // byte-for-byte unchanged.
  //   • viewUserId  — whose data we FETCH + display
  //   • viewProfile — that user's profile row (for name/avatar/bio/counts/etc.)
  //   • isOwn       — gates every owner-only control + mutation
  const isOwn = !overrideUserId || overrideUserId === user?.id;
  const viewUserId: string = (overrideUserId ?? user?.id) || "";
  const viewProfile: any = overrideProfile ?? user?.profile ?? null;

  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false);
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Mobile "boxes" layout: which tile's full-screen sheet is open.
  const [openTile, setOpenTile] = useState<TileId | null>(null);
  // Photos the owner hand-picked for the Highlights box (users.highlight_box).
  // null = automatic (favorites first, then newest post photos).
  const [boxPhotos, setBoxPhotos] = useState<string[] | null>(null);
  // Mobile: the photo fills most of the screen width (up to 300px) so it
  // doesn't float in a big empty band under the banner.
  const [vw, setVw] = useState(() => typeof window !== "undefined" ? window.innerWidth : 390);
  useEffect(() => {
    const onResize = () => setVw(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const avatarSize = isMobile ? Math.round(Math.min(300, Math.max(240, vw * 0.74))) : 340;

  const [profile,setProfile] = useState({
    name: "",
    username: "",
    bio: "",
    city: "",
  });

  // Sync profile state from the viewed user's data
  useEffect(() => {
    if (viewProfile) {
      setProfile({
        name: viewProfile.full_name || "",
        username: viewProfile.username || "",
        bio: viewProfile.bio || "",
        city: (viewProfile as any).city || "",
      });
    }
  }, [viewProfile]);
  const [bannerImg,setBanner] = useState<string|null>(null);
  const [profileImg,setAvatar]= useState<string|null>(null);
  // Video avatar URL — when set, the profile page renders a muted/looping
  // <video> over the poster image. Stored in users.avatar_video_url
  // (NEW COLUMN — see migration below). The still poster image lives in
  // avatar_url as before, so every place else in the app (feed, comments,
  // group lists, etc.) keeps rendering the static photo without changes.
  // Only the profile page knows about the video. Joey's ask: "have the
  // option to upload a live photo or a 5 second video for their profile
  // picture."
  //
  // MIGRATION REQUIRED (run in Supabase SQL editor):
  //   ALTER TABLE public.users ADD COLUMN IF NOT EXISTS avatar_video_url text;
  const [avatarVideoUrl, setAvatarVideoUrl] = useState<string | null>(null);
  // Ref to the video element so we can drive the custom replay cycle.
  // Joey's spec: "loop every 10 seconds." So instead of the HTML `loop`
  // attribute (which replays the instant the video ends), we play once,
  // wait until 10s has elapsed from play-start, then replay. For a
  // 5-second video that's a ~5-second pause between cycles.
  const avatarVideoRef = useRef<HTMLVideoElement | null>(null);
  const [editProfile,setEditProfile] = useState(false);
  const [showLevelModal,setShowLevelModal] = useState(false);
  // Profile share button state. Shows "✓ Copied" for 2.5s after copy.
  const [profileShareCopied, setProfileShareCopied] = useState(false);

  /** Share or copy a link to the current user's profile. Native share
   *  sheet on mobile, clipboard fallback on desktop. The URL uses the
   *  username path which is the public-facing profile route. Delegates
   *  to the universal share helper. */
  async function shareProfile() {
    const username = profile?.username || (user as any)?.profile?.username;
    if (!username) {
      alert("Set a username first to share your profile.");
      return;
    }
    await shareWithToast(
      {
        url: appUrl(`/profile/${username}`),
        // The own-profile state uses `name` (not full_name) — old code
        // used profile?.full_name which always fell through to @username.
        title: `${profile?.name || "@" + username} on Livelee`,
        text: `Check out my Livelee profile`,
      },
      setProfileShareCopied
    );
  }

  const [showCustomizations, setShowCustomizations] = useState(false);
  const [customizationDetail, setCustomizationDetail] = useState<number | null>(null);
  const [repositionMode, setRepositionMode] = useState(false);
  const [bannerPosition, setBannerPosition] = useState(50); // 0-100, default center
  // Banner zoom — 100 = fit to frame, 200 = 2x zoomed in. Lets the user
  // scale their banner up to focus on a detail. Clamped 100-300.
  const [bannerScale, setBannerScale] = useState(100);
  const [bannerHovered, setBannerHovered] = useState(false);
  const [dragState, setDragState] = useState<{ startY: number; startPos: number } | null>(null);
  const [avatarRepositionMode, setAvatarRepositionMode] = useState(false);
  const [avatarPosition, setAvatarPosition] = useState(50);
  // Avatar zoom — same scheme as banner. 100 = fit, 200 = 2x.
  const [avatarScale, setAvatarScale] = useState(100);
  const [avatarDragState, setAvatarDragState] = useState<{startY:number;startPos:number}|null>(null);
  // Favorite brands — starts EMPTY (the old hardcoded New Balance/Gym Shark/
  // AirPods defaults showed fake data on every fresh account). Persisted per
  // user in localStorage so edits survive reloads on this device; a users-table
  // column is the proper cross-device fix (see code-review notes).
  const [brands,setBrands] = useState<{emoji:string;name:string}[]>([]);
  useEffect(() => {
    if (!isOwn || !viewUserId) return;
    try {
      const raw = localStorage.getItem(`favorite_brands_${viewUserId}`);
      if (raw) setBrands(JSON.parse(raw));
    } catch { /* corrupted entry — start fresh */ }
  }, [isOwn, viewUserId]);
  const saveBrands = (items: {emoji:string;name:string}[]) => {
    setBrands(items);
    try { localStorage.setItem(`favorite_brands_${viewUserId}`, JSON.stringify(items)); } catch { /* storage full/blocked */ }
  };

  // ── Crop state ──
  const [cropSrc,setCropSrc] = useState<string|null>(null);
  const [cropAspect,setCropAspect] = useState(1);
  const [cropCallback,setCropCallback] = useState<((url:string)=>void)|null>(null);

  // ── Feed photos (for All Photos modal + Highlight picker) ──
  const [feedPhotos,setFeedPhotos] = useState<string[]>([]);
  // url → post id pairs for the owner-only delete in the All Photos lightbox.
  const [photoPosts,setPhotoPosts] = useState<{ id: string; url: string }[]>([]);
  const [showHighlightPicker,setShowHighlightPicker] = useState(false);
  useEffect(()=>{
    if(!user) return;
    // Pool of media available for highlights — both photos AND videos.
    // Videos previously got filtered out so the highlights row was photo-only.
    // Now that the strip supports autoplay video tiles, we accept both.
    supabase.from('posts')
      .select('id, media_url, media_type, media_types')
      .eq('user_id', viewUserId)
      .eq('is_public', true)
      .not('media_url','is',null)
      .order('created_at', { ascending: false })
      .then(({ data }) => {
        if (!data) return;
        // Keep id alongside each url so the gallery lightbox can delete the
        // underlying post (owner only). feedPhotos stays a plain url[] for the
        // highlight picker + grid which don't need ids.
        const pairs = data
          .map((p: any) => ({ id: p.id as string, url: p.media_url as string }))
          .filter((x: any): x is { id: string; url: string } => Boolean(x.url));
        setPhotoPosts(pairs);
        setFeedPhotos(pairs.map((x: { id: string; url: string }) => x.url));
      });
  },[viewUserId]);

  // ── Highlights state ──
  const [highlights,setHighlights] = useState<string[]>([]);
  const [highlightLb,setHighlightLb] = useState<string|null>(null);

  // Delete the post behind a gallery photo (All Photos lightbox). Owner only —
  // the button is gated by canDelete={isOwn} and the query is scoped to the
  // owner's id. After deleting we drop the photo from local state and advance
  // the lightbox to a neighbor (or close it if that was the last photo).
  async function deletePhotoPost(src: string) {
    if (!isOwn || !user) return;
    const pp = photoPosts.find((x) => x.url === src);
    if (!pp) { alert("Couldn't find that post to delete."); return; }
    if (!confirm("Delete this post permanently? This cannot be undone.")) return;
    try {
      const { error } = await supabase.from("posts").delete().eq("id", pp.id).eq("user_id", user.id);
      if (error) throw error;
      const oldIdx = feedPhotos.indexOf(src);
      const remaining = photoPosts.filter((x) => x.url !== src);
      setPhotoPosts(remaining);
      setFeedPhotos(remaining.map((x) => x.url));
      if (remaining.length === 0) {
        setHighlightLb(null);
      } else {
        const nextIdx = Math.min(oldIdx, remaining.length - 1);
        setHighlightLb(remaining[nextIdx]?.url ?? null);
      }
    } catch (e: any) {
      alert(`Could not delete post: ${e?.message || "unknown error"}`);
    }
  }
  const [editingHighlights,setEditingHighlights] = useState(false);

  // Load persisted highlights — Supabase is source of truth.
  // localStorage is just a fallback for users who haven't saved to DB yet.
  useEffect(() => {
    if (!user) return;
    async function loadHighlights() {
      // Hand-picked box photos (separate query so a problem here can never
      // break the main highlights load).
      supabase.from('users').select('highlight_box').eq('id', viewUserId).single()
        .then(({ data }: any) => {
          const b = data?.highlight_box;
          setBoxPhotos(Array.isArray(b) ? b.filter((u: any) => typeof u === 'string') : null);
        }, () => {});
      try {
        // Supabase is the source of truth. If the row exists, use whatever
        // it says — including empty array. Previously this fell through to
        // localStorage when DB had an empty array, which caused deleted
        // highlights to come back from stale localStorage cache.
        const { data, error } = await supabase.from('users').select('highlights').eq('id', viewUserId).single();
        if (!error && data) {
          const dbHighlights = Array.isArray(data.highlights) ? data.highlights : [];
          // Filter to only valid URLs (not base64 blobs which may be truncated)
          const validUrls = dbHighlights.filter((u: string) => u && (u.startsWith('http') || u.startsWith('/')));
          setHighlights(validUrls);
          // Sync localStorage to match DB so future loads are consistent
          if (isOwn) { try { localStorage.setItem(`fit_highlights_${user!.id}`, JSON.stringify(validUrls)); } catch {} }
          return;
        }
      } catch {}
      // Only reach here if DB query failed entirely — fall back to localStorage
      try {
        const saved = localStorage.getItem(`fit_highlights_${user!.id}`);
        if (saved) {
          const parsed = JSON.parse(saved);
          const validUrls = parsed.filter((u: string) => u && (u.startsWith('http') || u.startsWith('/')));
          setHighlights(validUrls);
          // Migrate valid URLs to Supabase
          if (validUrls.length > 0) {
            supabase.from('users').update({ highlights: validUrls } as any).eq('id', user!.id).catch(() => {});
          }
        }
      } catch {}
    }
    loadHighlights();
  }, [viewUserId]);

  // Track whether we've already initialized avatar/banner from auth.profile.
  // After upload we update the DB directly; the auth.profile value lags behind
  // (it's cached in the auth context), so without this guard a stale re-render
  // would overwrite the freshly uploaded URL with the old one.
  const initedAvatarRef = useRef(false);
  const initedBannerRef = useRef(false);
  const latestUploadedAvatarUrlRef = useRef<string | null>(null);
  const latestUploadedBannerUrlRef = useRef<string | null>(null);

  // Load avatar/banner from profile
  useEffect(() => {
    if (latestUploadedAvatarUrlRef.current) {
      setAvatar(latestUploadedAvatarUrlRef.current);
      initedAvatarRef.current = true;
    }
    if (latestUploadedBannerUrlRef.current) {
      setBanner(latestUploadedBannerUrlRef.current);
      initedBannerRef.current = true;
    }
    if (viewProfile?.avatar_url && !initedAvatarRef.current) {
      setAvatar(viewProfile.avatar_url);
      // Hydrate video URL if the user has one stored. Cast through any
      // because the column was added in a recent migration; the typed
      // profile shape doesn't include it yet.
      const vid = (viewProfile as any)?.avatar_video_url;
      if (vid) setAvatarVideoUrl(vid);
      initedAvatarRef.current = true;
    }
    if (viewProfile?.banner_url && !initedBannerRef.current) {
      setBanner(viewProfile.banner_url);
      initedBannerRef.current = true;
    }
    if (viewUserId) {
      // Load saved banner position (own device only; viewed users miss → DB)
      try {
        const savedPos = localStorage.getItem(`banner_position_${viewUserId}`);
        if (savedPos !== null) setBannerPosition(parseFloat(savedPos));
      } catch {}
      // Also check the viewed profile for saved banner_position
      if ((viewProfile as any)?.banner_position !== undefined && (viewProfile as any)?.banner_position !== null) {
        setBannerPosition((viewProfile as any).banner_position);
      }
      // Banner zoom — local first, then Supabase
      try {
        const savedScale = localStorage.getItem(`banner_scale_${viewUserId}`);
        if (savedScale !== null) setBannerScale(Math.max(100, Math.min(300, parseFloat(savedScale))));
      } catch {}
      if ((viewProfile as any)?.banner_scale !== undefined && (viewProfile as any)?.banner_scale !== null) {
        setBannerScale((viewProfile as any).banner_scale);
      }
      // Load saved avatar position
      try {
        const savedAvatarPos = localStorage.getItem(`avatar_position_${viewUserId}`);
        if (savedAvatarPos !== null) setAvatarPosition(parseFloat(savedAvatarPos));
      } catch {}
      if ((viewProfile as any)?.avatar_position !== undefined && (viewProfile as any)?.avatar_position !== null) {
        setAvatarPosition((viewProfile as any).avatar_position);
      }
      // Avatar zoom
      try {
        const savedAvatarScale = localStorage.getItem(`avatar_scale_${viewUserId}`);
        if (savedAvatarScale !== null) setAvatarScale(Math.max(100, Math.min(300, parseFloat(savedAvatarScale))));
      } catch {}
      if ((viewProfile as any)?.avatar_scale !== undefined && (viewProfile as any)?.avatar_scale !== null) {
        setAvatarScale((viewProfile as any).avatar_scale);
      }
    }
  }, [viewProfile?.avatar_url, viewProfile?.banner_url, viewUserId]);
  const [showAllPhotos,setShowAllPhotos] = useState(false);
  // Tagged-in modal state — opens when user taps the 🏷️ Tagged In button.
  // Modal lazily fetches its own data from /api/db get_tagged_posts so the
  // profile page render isn't blocked by an extra query.
  const [showTaggedPosts, setShowTaggedPosts] = useState(false);
  const [photoFilter,setPhotoFilter] = useState<"all"|"workout"|"nutrition"|"wellness">("all");

  // Helper: derive photo type based on index (mock data assignment)
  function getPhotoType(idx:number):"workout"|"nutrition"|"wellness" {
    if(idx<3) return "workout";
    if(idx<6) return "nutrition";
    return "wellness";
  }

  // ── Real activity log state ──
  const [realDays, setRealDays] = useState<typeof DAYS>([]);
  // Sleep nights (sleep_logs) keyed by wake-up date — own profile only.
  const [sleepByNight, setSleepByNight] = useState<Record<string, SleepNight>>({});
  // Raw individual workout logs — one entry per actual logged workout
  // (not aggregated by day). Used by WorkoutProgressGraphs so multi-workout
  // days count correctly. Each entry is the full activity_logs row.
  const [rawWorkoutLogs, setRawWorkoutLogs] = useState<any[]>([]);
  // This month's workout + wellness logs for the Activity box (own query so a
  // busy month of meal logs can't push workouts out of the 50-row page).
  const [monthLogs, setMonthLogs] = useState<any[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(true);
  // Lazy-load state. The page initially fetches a small slice (≈7 most
  // recent days, capped at 50 rows) so it paints fast. When the user
  // taps "Load older entries" we re-fetch with the full window. The
  // expanded query takes longer but it's gated behind explicit user
  // intent, so the cold-load no longer waits on it. Joey's note:
  // "Just make it so it only loads the most recent 7 activity logs to
  // speed things up. Then if they want to look at older ones it will
  // load when they choose to tap on it."
  const [activityLogsExpanded, setActivityLogsExpanded] = useState(false);
  const [loadingMoreLogs, setLoadingMoreLogs] = useState(false);

  // Pure helper — converts a flat list of activity_logs rows into the
  // day-card shape rendered by the UI. Pulled out of the loader so we
  // can reuse it for both the initial load and the lazy "load more"
  // expansion without duplicating the merge/aggregate logic.
  const buildDaysFromLogs = useCallback((rows: any[]): typeof DAYS => {
    const byDate = new Map<string, any[]>();
    rows.forEach((log: any) => {
      const d = new Date(log.logged_at);
      const key = d.toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key)!.push(log);
    });

    const DAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    const days: typeof DAYS = Array.from(byDate.entries()).map(([dateKey, logs]) => {
      // dateKey is normally MM/DD/YYYY, but some logs can carry an ISO-style
      // YYYY-MM-DD key. Parsing the wrong format yields NaN → new Date(NaN) →
      // the Unix epoch, which showed up as a "December 1969" header in the
      // activity log. Detect the format and fall back to today's date if the
      // key still can't be parsed, so a bad key never renders as 1969.
      let date: Date;
      if (dateKey.includes('-')) {
        const [y, m, d] = dateKey.split('-').map(Number);
        date = new Date(y, (m || 1) - 1, d || 1);
      } else {
        const [month, day, year] = dateKey.split('/').map(Number);
        date = new Date(year, (month || 1) - 1, day || 1);
      }
      if (isNaN(date.getTime())) date = new Date();
      const dayName = DAY_NAMES[date.getDay()];
      const today = new Date();
      const todayStr = today.toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
      const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
      const yesterdayStr = yesterday.toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
      const friendlyLabel = dateKey === todayStr ? 'Today' : dateKey === yesterdayStr ? 'Yesterday' : `${dayName} ${date.getMonth() + 1}/${date.getDate()}`;

      const workoutLogs   = logs.filter((l: any) => l.log_type === 'workout');
      const nutritionLogs = logs.filter((l: any) => l.log_type === 'nutrition');
      const wellnessLogs  = logs.filter((l: any) => l.log_type === 'wellness');

      const sortedWorkouts = [...workoutLogs].sort((a, b) =>
        new Date(a.logged_at).getTime() - new Date(b.logged_at).getTime()
      );

      const parts = sortedWorkouts.map((w: any) => ({
        id: w.id,
        muscle_groups: Array.isArray(w.muscle_groups) ? w.muscle_groups : [],
        type: prettyWorkoutType(w.workout_type),
        source: workoutSource(w),
        time: w.logged_at,
        notes: w.notes || '',
        duration: w.workout_duration_min ? fmtDur(w.workout_duration_min) : '—',
        calories: w.workout_calories || 0,
        exercises: Array.isArray(w.exercises)
          ? w.exercises.map((e: any) => ({
              name: e.name || '',
              sets: parseInt(e.sets) || 0,
              reps: parseInt(e.reps) || 0,
              weight: e.weight || '—',
              weights: Array.isArray(e.weights) ? e.weights : [],
              repsArr: Array.isArray(e.repsArr) ? e.repsArr : [],
              notes: e.notes || '',
              timed: !!e.timed,
              bodyweight: !!e.bodyweight,
            }))
          : [],
        cardio: Array.isArray(w.cardio)
          ? w.cardio.map((c: any) => ({
              type: c.type || 'Cardio',
              duration: c.duration || '—',
              distance: c.distance || '',
              run_type: c.run_type || undefined,
              note: c.note || '',
              // Swim-pool + calorie fields so the swim row isn't blank.
              meters: c.meters ?? undefined,
              miles: c.miles ?? undefined,
              laps: c.laps ?? undefined,
              est_calories: c.est_calories ?? undefined,
            }))
          : [],
      }));

      let totalDurationMin = 0;
      let totalCalories = 0;
      const allExercises: any[] = [];
      const allCardio: any[] = [];
      for (const p of parts) {
        totalDurationMin += parseInt(String(p.duration)) || 0;
        totalCalories    += parseInt(String(p.calories)) || 0;
        for (const e of p.exercises) allExercises.push(e);
        for (const c of p.cardio) allCardio.push(c);
      }

      let workout: any = null;
      if (parts.length > 0) {
        const extraCount = parts.length - 1;
        const headline = extraCount > 0 ? `${parts[0].type} (+${extraCount} more)` : parts[0].type;
        workout = {
          type: headline,
          duration: totalDurationMin > 0 ? `${totalDurationMin} min` : '—',
          calories: totalCalories,
          notes: parts.map((p: any) => p.notes).filter(Boolean).join(' · '),
          // Only label the card when every part came from the same app.
          source: parts.every((p: any) => p.source && p.source === parts[0].source) ? parts[0].source : null,
          exercises: allExercises,
          cardio: allCardio,
          // For the share card: muscle groups picked on the Post page and total minutes.
          muscleGroups: Array.from(new Set(parts.flatMap((p: any) => p.muscle_groups || []))),
          durationMin: totalDurationMin,
        };
      }

      const totalNutCal   = nutritionLogs.reduce((s: number, l: any) => s + (l.calories_total || 0), 0);
      const totalProtein  = nutritionLogs.reduce((s: number, l: any) => s + (l.protein_g || 0), 0);
      const totalCarbs    = nutritionLogs.reduce((s: number, l: any) => s + (l.carbs_g || 0), 0);
      const totalFat      = nutritionLogs.reduce((s: number, l: any) => s + (l.fat_g || 0), 0);

      const nutrition = nutritionLogs.length > 0 ? {
        calories: Math.round(totalNutCal),
        protein:  Math.round(totalProtein),
        carbs:    Math.round(totalCarbs),
        fat:      Math.round(totalFat),
        sugar:    0,
        notes: nutritionLogs.map((l: any) => l.notes).filter(Boolean).join(' · '),
        photoUrls: nutritionLogs.map((l: any) => l.photo_url).filter(Boolean),
        // Flatten supplements from all of the day's nutrition logs into one
        // list ({name, photo_url}) for the activity card.
        supplements: nutritionLogs.flatMap((l: any) => Array.isArray(l.supplements) ? l.supplements : []),
        meals: nutritionLogs.map((l: any) => ({
          key:   l.meal_type || 'Meal',
          emoji: '🍽️',
          name:  Array.isArray(l.food_items) && l.food_items.length > 0
                   ? l.food_items.map((f: any) => (parseInt(f.qty || '1') || 1) > 1 ? `${f.name} ×${parseInt(f.qty)}` : f.name).join(', ')
                   : (l.notes || 'Logged meal'),
          cal:   l.calories_total || 0,
        })),
      } : null;

      const wellness = wellnessLogs.length > 0 ? {
        entries: wellnessLogs.map((l: any) => ({
          emoji: l.wellness_emoji || getWellnessStyle(l.wellness_type || '').emoji,
          activity: l.wellness_type || l.notes || 'Wellness',
          notes: l.notes || '',
          photo_url: l.photo_url || null,
          duration: l.wellness_duration_min ?? null,
          loggedAt: l.logged_at || l.created_at || null,
          source: l.external_source || null,
          externalId: l.external_id || null,
        })),
      } : null;

      const workoutLogIds = parts.map((p: any) => p.id);

      return {
        id: dateKey,
        label: friendlyLabel,
        emoji: workout ? '💪' : (nutrition ? '🥗' : (wellness ? '🌿' : '🌅')),
        workout,
        _workoutParts: parts,
        nutrition,
        wellness,
        _workoutLogId: workoutLogIds[0] || null,
        _workoutLogIds: workoutLogIds,
        _nutritionLogIds: nutritionLogs.map((l: any) => l.id),
        _wellnessLogIds: wellnessLogs.map((l: any) => l.id),
        photo_url: sortedWorkouts[0]?.photo_url || nutritionLogs[0]?.photo_url || wellnessLogs[0]?.photo_url || null,
        // Every photo attached to any of the day's logs. A day can have several
        // workouts (e.g. a synced walk + a class logged later); only reading the
        // first one's photo hid photos added to the others.
        photoUrls: Array.from(new Set([...sortedWorkouts, ...wellnessLogs].map((l: any) => l.photo_url).filter(Boolean))),
        workoutPhotoUrls: Array.from(new Set(sortedWorkouts.map((l: any) => l.photo_url).filter(Boolean))),
        playlistUrls: Array.from(new Set(sortedWorkouts.map((l: any) => l.playlist_url).filter(Boolean))),
        _date: date.getTime(),
      };
    });

    days.sort((a: any, b: any) => b._date - a._date);
    return days;
  }, []);

  // Loader. limit param controls how much we pull — 50 rows for the
  // initial paint (covers ~7 most recent days even with multi-log days),
  // 500 when the user taps "Load older entries". Setting realDays
  // replaces — we don't try to merge new pages with existing because
  // the 500-row pull is cheap enough to just overwrite once.
  const loadActivityLogs = useCallback(async (limit: number) => {
    if (!viewUserId) return;
    try {
      const { data } = await supabase
        .from('activity_logs')
        .select('*')
        .eq('user_id', viewUserId)
        .order('logged_at', { ascending: false })
        .limit(limit);

      if (!data || data.length === 0) {
        setRealDays([]);
        setRawWorkoutLogs([]);
        return;
      }
      setRawWorkoutLogs(data.filter((l: any) => l.log_type === 'workout'));
      // Tracked sleep has its own Sleep section — keep synced sleep out of Wellness.
      setRealDays(buildDaysFromLogs(data.filter((l: any) => !(l.log_type === 'wellness' && /^sleep$/i.test(l.wellness_type || '') && l.external_source))));
    } catch (e) {
      console.error('Failed to load activity logs:', e);
      setRealDays([]);
    }
  }, [viewUserId, buildDaysFromLogs]);

  useEffect(() => {
    if (!user) return;
    setLoadingLogs(true);
    loadActivityLogs(50).finally(() => setLoadingLogs(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, loadActivityLogs]);

  // Sleep from a connected watch (Garmin / WHOOP / Apple Watch). Shown only
  // on your own Activity Log, and only when a device has sent sleep.
  useEffect(() => {
    if (!user || !isOwn || !viewUserId) { setSleepByNight({}); return; }
    (supabase as any).from('sleep_logs').select('*').eq('user_id', viewUserId)
      .order('night', { ascending: false }).limit(120)
      .then(({ data, error }: any) => {
        if (error || !data) return;
        import('@/lib/sleep').then(m => setSleepByNight(m.bestPerNight(data)));
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, viewUserId, isOwn]);

  const loadMonthLogs = useCallback(async () => {
    if (!viewUserId) return;
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    try {
      const cols = 'id, log_type, logged_at, created_at, exercises, cardio, workout_category, workout_duration_min, wellness_type, wellness_duration_min';
      const run = (select: string) => supabase
        .from('activity_logs')
        .select(select)
        .eq('user_id', viewUserId)
        .in('log_type', ['workout', 'wellness'])
        .gte('logged_at', start.toISOString())
        .order('logged_at', { ascending: false })
        .limit(1000);
      // muscle_groups = groups picked on "What are you training today?".
      // Fall back to the old columns if that column hasn't been added yet.
      let { data, error } = await run(cols + ', muscle_groups');
      if (error) ({ data } = await run(cols));
      setMonthLogs((data as any[]) || []);
    } catch (e) {
      console.warn('Failed to load month logs:', e);
    }
  }, [viewUserId]);
  useEffect(() => { if (user) loadMonthLogs(); }, [user, loadMonthLogs, realDays]);

  // Handler for the "Load older entries" button at the bottom of the
  // activity log. Re-fetches with the full window and flips the
  // expanded flag so the button hides afterwards.
  const handleExpandActivityLogs = useCallback(async () => {
    setLoadingMoreLogs(true);
    try {
      await loadActivityLogs(500);
      setActivityLogsExpanded(true);
    } finally {
      setLoadingMoreLogs(false);
    }
  }, [loadActivityLogs]);


  // ── Followers / Following modal ──
  const [socialModal,setSocialModal] = useState<"followers"|"following"|null>(null);
  const [socialList,setSocialList]   = useState<{id:string;username:string;full_name:string;avatar_url:string|null}[]>([]);
  const [socialLoading,setSocialLoading] = useState(false);

  async function openSocialModal(type:"followers"|"following") {
    if (!user) return;
    setSocialModal(type);
    setSocialLoading(true);
    setSocialList([]);
    try {
      if (type === "followers") {
        const { data } = await supabase
          .from('follows')
          .select('follower_id, users!follows_follower_id_fkey(id,username,full_name,avatar_url)')
          .eq('following_id', viewUserId)
          .limit(100);
        setSocialList((data || []).map((r:any) => r.users).filter(Boolean));
      } else {
        const { data } = await supabase
          .from('follows')
          .select('following_id, users!follows_following_id_fkey(id,username,full_name,avatar_url)')
          .eq('follower_id', viewUserId)
          .limit(100);
        setSocialList((data || []).map((r:any) => r.users).filter(Boolean));
      }
    } catch {}
    setSocialLoading(false);
  }

  // ── Completed challenges (auto-badges) ──
  const [completedChallenges, setCompletedChallenges] = useState<any[]>([]);

  useEffect(() => {
    if (!viewUserId) return;
    supabase
      .from('challenge_participants')
      .select('*, challenges(name, emoji, group_id, deadline, is_active, groups(name))')
      .eq('user_id', viewUserId)
      .gt('score', 0)
      .then(({ data }) => {
        if (data) {
          const now = new Date();
          const completed = data.filter((cp: any) => {
            const ch = cp.challenges;
            if (!ch) return false;
            // Only show if deadline has passed OR is_active is false
            if (ch.deadline && new Date(ch.deadline) <= now) return true;
            if (ch.is_active === false) return true;
            return false;
          });
          setCompletedChallenges(completed);
        }
      });
  }, [viewUserId]);

  // ── Badge state ──
  // Badges are fetched with the year column so yearly badges (like
  // "2026 Birthday Workout") can display the correct year.
  const [earnedBadges,setEarnedBadges] = useState<EarnedBadge[]>([]);
  const [shareMonthOpen,setShareMonthOpen] = useState(false);
  // badge_id → "YYYY-MM-DD" of the day it was earned (local). Lets each day's
  // activity card show only that day's badges instead of the whole collection.
  const [badgeEarnedDay,setBadgeEarnedDay] = useState<Record<string,string>>({});
  // Active goals shown on profile under highlights. Public goals only.
  const [profileGoals, setProfileGoals] = useState<any[]>([]);
  // Past (completed or expired) goals — same source, different filter.
  // Loaded on demand when the user flips to the Past sub-tab so we don't
  // pay the query for everyone.
  const [profilePastGoals, setProfilePastGoals] = useState<any[]>([]);
  const [profileGoalsHistoryTab, setProfileGoalsHistoryTab] = useState<"active"|"past">("active");
  // FIT-61: tapping a goal opens a detail panel showing full progress and how
  // much time is left until its deadline (window_end).
  const [goalDetail, setGoalDetail] = useState<any | null>(null);
  // Profile song (FIT-89). Stored in users.profile_song (jsonb).
  const [profileSong, setProfileSong] = useState<ProfileSongT | null>(null);
  const [songPickerOpen, setSongPickerOpen] = useState(false);
  useEffect(() => {
    if (!viewUserId) return;
    setProfileSong(null);
    (supabase as any).from('users').select('profile_song').eq('id', viewUserId).single()
      .then(({ data }: any) => setProfileSong(asProfileSong(data?.profile_song)), () => {});
  }, [viewUserId]);
  const saveProfileSong = async (song: ProfileSongT | null) => {
    if (!user) return;
    const prev = profileSong;
    setProfileSong(song);
    const { error } = await (supabase as any).from('users').update({ profile_song: song }).eq('id', user.id);
    if (error) { setProfileSong(prev); alert("Couldn't save your song. Try again."); return; }
    setSongPickerOpen(false);
  };

  // Inline bio editing (owner only): click the bio to edit it in place.
  const [bioEditing, setBioEditing] = useState(false);
  const [bioDraft, setBioDraft] = useState("");
  const [bioSaving, setBioSaving] = useState(false);
  // Controls the create-goal modal mounted at the bottom of this page.
  // Lives on profile so the +New button doesn't have to navigate to /post
  // (which no longer has a goal tab anyway).
  const [showGoalCreate, setShowGoalCreate] = useState(false);

  // Reusable loader so we can refetch after creating a new goal.
  // 10-second replay cycle for video avatars. Per Joey: "I want it to
  // loop every 20 seconds." We deliberately don't use the HTML `loop`
  // attribute (which restarts the instant the video ends) — that's too
  // busy for a profile picture. Instead the video plays once via
  // autoPlay, and this effect schedules a manual replay every 20s.
  // Cleared on URL change or unmount so navigating away doesn't leave
  // background timers running. iOS autoplay quirk: muted is required
  // (we set muted on the element) and the user must have interacted
  // with the page at least once before sound-policy lets play() succeed,
  // but autoPlay covers the first play without explicit interaction.
  useEffect(() => {
    if (!avatarVideoUrl) return;
    const vid = avatarVideoRef.current;
    if (!vid) return;
    // Kick a manual cycle every 20s. The video plays for its natural
    // duration (≤5s, hard-capped at upload) then sits paused on its
    // last frame until the next cycle fires currentTime=0+play.
    const interval = setInterval(() => {
      try {
        vid.currentTime = 0;
        const p = vid.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* ignore */ }
    }, 10_000);
    return () => clearInterval(interval);
  }, [avatarVideoUrl]);

  const reloadProfileGoals = useCallback(() => {
    if (!user) return;
    supabase.from('goals').select('*').eq('user_id', viewUserId)
      .order('created_at', { ascending: false }).limit(30)
      .then(({ data }) => {
        if (data) {
          const now = Date.now();
          const ended = (g: any) => g.window_end && new Date(g.window_end).getTime() <= now;
          setProfileGoals(data.filter((g: any) => !g.is_completed && !ended(g)).slice(0, 8));
          setProfilePastGoals(data.filter((g: any) => g.is_completed === true || ended(g)).slice(0, 20));
        }
      });
  }, [user]);

  // Recompute trackers AFTER an activity_log delete. Mirrors the save-side
  // fireTrackers in DayCard but without the log-specific bits (PR
  // detection, rivalry badges) — earned PRs and badges aren't retroactively
  // un-awarded just because the underlying log got deleted.
  //
  // Why: previously deleting a workout from the profile page just dropped
  // the activity_logs row but never re-ran the trackers that cache derived
  // state. Result: a deleted run still counted toward the running goal,
  // group goals, war/buddy progress, and member challenges. Joey reported
  // this on FIT-50: "I deleted a run yesterday from the workout on the
  // profile page and it didnt take away progress from the goals tracker."
  const fireTrackersAfterDelete = useCallback(async (kind: 'workout' | 'nutrition' | 'wellness') => {
    if (!user) return;
    try {
      const triggers: Array<Promise<any>> = [
        // logId omitted — server now treats that as "recompute every
        // active goal from current activity_logs." Self-correcting.
        fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'update_goals_from_log', payload: { userId: user.id } }),
        }).catch(() => {}),
        syncGroupChallengeProgressFor(user.id).catch(() => {}),
        syncMemberChallengeProgressFor(user.id).catch(() => {}),
      ];
      if (kind === 'workout') {
        // Buddy + war recompute. Already keyed by userId only, recomputes
        // every active match from the user's current logs.
        triggers.push(fetch('/api/db', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'buddy_update_from_log', payload: { userId: user.id } }),
        }).catch(() => {}));
      }
      await Promise.allSettled(triggers);
    } catch { /* best-effort */ }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    supabase.from('badges').select('badge_id, year, id, pin_slot, earned_at').eq('user_id', viewUserId)
      .then(({ data }) => {
        if (data) {
          setEarnedBadges(data.map((b: any) => ({ badge_id: b.badge_id, year: b.year ?? null, id: b.id, pin_slot: b.pin_slot ?? null, earned_at: b.earned_at ?? null })));
          // Map badge_id → the day it was earned (YYYY-MM-DD, local) so each
          // day's activity card can show ONLY the badges earned that day,
          // instead of the user's whole lifetime collection.
          const dayMap: Record<string, string> = {};
          for (const b of data) {
            if (b.earned_at) {
              const d = new Date(b.earned_at);
              const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
              dayMap[b.badge_id] = key;
            }
          }
          setBadgeEarnedDay(dayMap);
        }
      });
    reloadProfileGoals();
  }, [user, reloadProfileGoals]);

  // Lazy-load past goals when the user opens the Past tab. Pulls
  // completed=true OR window_end already passed.
  useEffect(() => {
    if (!user || profileGoalsHistoryTab !== "past") return;
    if (profilePastGoals.length > 0) return;
    supabase.from('goals').select('*').eq('user_id', viewUserId)
      .order('created_at', { ascending: false }).limit(20)
      .then(({ data }) => {
        if (!data) return;
        const now = Date.now();
        setProfilePastGoals(data.filter((g: any) =>
          g.is_completed === true ||
          (g.window_end && new Date(g.window_end).getTime() <= now)
        ));
      });
  }, [user, profileGoalsHistoryTab, profilePastGoals.length]);
  const [showBadgeModal,setShowBadgeModal] = useState(false);
  const [selectedBadge,setSelectedBadge] = useState<string>("");
  const [badgeNote,setBadgeNote] = useState("");
  const [badgeToast,setBadgeToast] = useState<string|null>(null);
  // Filter the long manual badge list — without these the modal renders ~150
  // badges in one scroll and users can't find what they want.
  const [badgeCategoryFilter,setBadgeCategoryFilter] = useState<string>("all");
  const [badgeSearch,setBadgeSearch] = useState("");
  const [showAllBadgesModal,setShowAllBadgesModal] = useState(false);
  // Pin-badge menu state. When non-null, the badge action sheet is open
  // for the given badge family. The badge can be pinned to a slot 1-5,
  // unpinned, or pin closed without action. Cap of 5 pinned enforced
  // here: if user tries to pin a 6th, show alert.
  const [pinMenuFor, setPinMenuFor] = useState<{ badgeRowId: string; currentSlot: number | null; label: string } | null>(null);
  // Badge detail sheet — stores the family key so the sheet re-derives from
  // live state (pins, counters) instead of a stale snapshot.
  const [badgeDetailKey, setBadgeDetailKey] = useState<string | null>(null);

  // How many badges are already pinned. Used to enforce 5-pin cap.
  function countPinned(): number {
    return earnedBadges.filter(b => b.pin_slot != null).length;
  }

  /** Persist a pin/unpin via API. Optimistically update local state too
   *  so the UI updates instantly without waiting for round-trip. */
  async function setPin(badgeRowId: string, pinSlot: number | null) {
    if (!user) return;
    // Local optimistic update — also handles slot-swap. If we're pinning
    // a badge to a slot already in use, the API will unpin the old one.
    setEarnedBadges(prev => prev.map(b => {
      if (b.id === badgeRowId) return { ...b, pin_slot: pinSlot };
      // If we're stealing the slot, clear it on the badge that had it
      if (pinSlot != null && b.pin_slot === pinSlot) return { ...b, pin_slot: null };
      return b;
    }));
    try {
      await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pin_badge', payload: { userId: user.id, badgeRowId, pinSlot } }),
      });
    } catch (e) { console.error('pin failed', e); }
    setPinMenuFor(null);
  }
  const [badgesTab,setBadgesTab] = useState<"fitness"|"rivals">("fitness");
  const [rivalryBadges,setRivalryBadges] = useState<RivalryBadgeWithContext[]>([]);
  const [badgeCounters,setBadgeCounters] = useState<BadgeCounters>({});

  useEffect(() => {
    if (!user || !showAllBadgesModal) return;
    getAllUserRivalryBadges(viewUserId).then(setRivalryBadges).catch(() => setRivalryBadges([]));
  }, [user, showAllBadgesModal]);

  // Fetch current counts for each badge family so we can show progress like
  // "14 / 20 runs" on badges. One parallel batch when the modal opens.
  //
  // NOTE: wellness_type values use Title Case ("Cold Plunge", "Sauna") matching
  // what the logging UI actually writes. workout_type is currently free-text
  // (e.g. "Chest", "Deadlift day") so running/lifting counts return 0 until we
  // add proper category dropdowns to the workout logger (Fix 2).
  // Counters load once per viewed profile, when any badge view needs them
  // (all-badges modal, the Badges box opened, or a badge detail sheet).
  const wantBadgeCounters = showAllBadgesModal || openTile === "badges" || !!badgeDetailKey;
  const badgeCountersFor = useRef<string | null>(null);
  useEffect(() => {
    if (!user || !wantBadgeCounters || !viewUserId || badgeCountersFor.current === viewUserId) return;
    badgeCountersFor.current = viewUserId;
    (async () => {
      const uid = viewUserId;
      try {
        const [
          // Existing
          runs, liftSessions, totalWorkouts, yoga, meditation, coldPlunges,
          sauna, breathwork, walks, stretching, totalWellness, nutritionLogs,
          postCount, followerCount,
          // Newly added — workout category counters
          biking, swimming, rowing, hiit, boxing, sports, pilates,
          // Newly added — wellness modality counters
          infraredSauna, redLight, massage, floatTank, mobility, journaling, sunlight,
          // Newly added — social counters
          likesReceived, commentsMade,
          // Newly added — strength PR counters (read all logs and pick max client-side)
          strengthLogs,
          // Newly added — 5K detection from running cardio entries
          fiveKLogs,
          // Workout Partner — counts workout rows where tagged_user_ids has at
          // least one entry. We use NOT IS NULL plus a Postgres array length
          // check expressed as filter (`tagged_user_ids.cs.{}` doesn't work for
          // "non-empty" — we use a server-side filter instead.)
          partnerWorkoutsResult,
          workoutTimesResult,
        ] = await Promise.all([
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'running'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'lifting'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'yoga'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'meditation'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').or('wellness_type.ilike.cold plunge,wellness_type.ilike.ice bath'),
          // Sauna — must NOT match Infrared Sauna. We do exact match instead of ilike '%sauna%'.
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'sauna'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'breathwork'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'walking'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'stretching'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'nutrition'),
          supabase.from('posts').select('id', { count: 'exact', head: true }).eq('user_id', uid),
          supabase.from('follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', uid),
          // Workout categories that were missing
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'biking'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'swimming'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'rowing'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'hiit'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'boxing'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'sports'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'pilates'),
          // Wellness modalities — wellness_type matches the strings the post UI writes
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'infrared sauna'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'red light therapy'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'massage'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'float tank'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').or('wellness_type.ilike.mobility%,wellness_type.ilike.foam rolling'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').ilike('wellness_type', 'journaling'),
          supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('log_type', 'wellness').or('wellness_type.ilike.sunlight%,wellness_type.ilike.grounding,wellness_type.ilike.nature walk'),
          // Likes received — sum likes_count across all the user's posts.
          // We can't COUNT from `likes` because there's no post_user_id column;
          // would require a join Supabase REST won't permit through RLS. The
          // posts.likes_count denormalized counter is updated by a trigger.
          supabase.from('posts').select('likes_count').eq('user_id', uid),
          supabase.from('comments').select('id', { count: 'exact', head: true }).eq('user_id', uid),
          // Strength — fetch lifting logs with exercises array; compute max bench/squat/deadlift client-side
          supabase.from('activity_logs').select('exercises').eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'lifting'),
          // 5K — fetch running cardio entries; count rows where distance ≥ 3.1mi.
          // Easier than parsing JSON in Postgres. Distance lives inside the
          // cardio jsonb array as `[{ type, duration, distance }]`.
          supabase.from('activity_logs').select('cardio').eq('user_id', uid).eq('log_type', 'workout').eq('workout_category', 'running'),
          // Partner Workouts — count workout rows where tagged_user_ids is not
          // null and has at least one element. The PostgREST filter `not.is.null`
          // alone doesn't reject empty arrays, so we fetch the column and count
          // client-side. Cheap because tagged_user_ids is small.
          supabase.from('activity_logs').select('tagged_user_ids').eq('user_id', uid).eq('log_type', 'workout').not('tagged_user_ids', 'is', null),
          // Workout times — for Early Bird / Night Owl progress.
          supabase.from('activity_logs').select('logged_at').eq('user_id', uid).eq('log_type', 'workout').limit(1000),
        ]);

        // Compute strength PRs from exercises array. Each `weights` array entry
        // is parsed as a number; the max across all sessions becomes the PR.
        // Total = best bench + best squat + best deadlift across all logs.
        let benchMax = 0, squatMax = 0, deadliftMax = 0;
        const liftRows = (strengthLogs as any).data || [];
        for (const row of liftRows) {
          const exs = Array.isArray(row.exercises) ? row.exercises : [];
          for (const e of exs) {
            const name = (e.name || '').toLowerCase();
            const weightsArr: any[] = Array.isArray(e.weights) ? e.weights : [e.weight];
            for (const w of weightsArr) {
              const num = parseFloat(String(w)) || 0;
              if (num <= 0) continue;
              if (name.includes('bench')) benchMax = Math.max(benchMax, num);
              else if (name.includes('squat')) squatMax = Math.max(squatMax, num);
              else if (name.includes('deadlift')) deadliftMax = Math.max(deadliftMax, num);
            }
          }
        }
        const totalLiftMax = benchMax + squatMax + deadliftMax;

        // 5K count — number of running workouts with at least one cardio entry
        // ≥ 3.1 miles. Distance is stored as a string inside cardio jsonb;
        // parseFloat strips any unit suffix like "5.2 mi".
        let fiveKCount = 0;
        const runningRows = ((fiveKLogs as any).data || []) as any[];
        for (const row of runningRows) {
          const cardioEntries = Array.isArray(row.cardio) ? row.cardio : [];
          const has5K = cardioEntries.some((c: any) => {
            const dist = parseFloat(String(c.distance ?? '')) || 0;
            return dist >= 3.1;
          });
          if (has5K) fiveKCount++;
        }

        // Sum likes_count across the user's posts (since `likesReceived` is
        // a sum of counts, not a row count).
        const likesReceivedTotal = ((likesReceived as any).data || []).reduce(
          (s: number, p: any) => s + (p.likes_count || 0), 0
        );

        // Partner workouts — count rows where tagged_user_ids is a non-empty
        // array. PostgREST returns the column raw; we filter empty arrays
        // here so old rows without tags don't accidentally count.
        const partnerRows = ((partnerWorkoutsResult as any).data || []) as any[];
        const partnerWorkouts = partnerRows.filter(
          (r: any) => Array.isArray(r.tagged_user_ids) && r.tagged_user_ids.length > 0
        ).length;

        const earlyNight = countEarlyNight((((workoutTimesResult as any).data || []) as any[]).map((r: any) => r.logged_at));

        setBadgeCounters({
          runs: runs.count ?? 0,
          liftSessions: liftSessions.count ?? 0,
          totalWorkouts: totalWorkouts.count ?? 0,
          yogaSessions: yoga.count ?? 0,
          meditationSessions: meditation.count ?? 0,
          coldPlunges: coldPlunges.count ?? 0,
          saunaSessions: sauna.count ?? 0,
          breathworkSessions: breathwork.count ?? 0,
          walks: walks.count ?? 0,
          stretchingSessions: stretching.count ?? 0,
          totalWellness: totalWellness.count ?? 0,
          nutritionLogs: nutritionLogs.count ?? 0,
          postCount: postCount.count ?? 0,
          followerCount: followerCount.count ?? 0,
          // Newly wired
          bikingSessions: biking.count ?? 0,
          swimmingSessions: swimming.count ?? 0,
          rowingSessions: rowing.count ?? 0,
          hiitSessions: hiit.count ?? 0,
          boxingSessions: boxing.count ?? 0,
          sportsSessions: sports.count ?? 0,
          pilatesSessions: pilates.count ?? 0,
          infraredSaunaSessions: infraredSauna.count ?? 0,
          redLightSessions: redLight.count ?? 0,
          massageSessions: massage.count ?? 0,
          floatTankSessions: floatTank.count ?? 0,
          mobilitySessions: mobility.count ?? 0,
          journalingSessions: journaling.count ?? 0,
          sunlightSessions: sunlight.count ?? 0,
          likesReceived: likesReceivedTotal,
          commentsMade: commentsMade.count ?? 0,
          benchMax,
          squatMax,
          deadliftMax,
          totalLiftMax,
          fiveKCount,
          partnerWorkouts,
          earlyBirdCount: earlyNight.early,
          nightOwlCount: earlyNight.night,
        });
      } catch (e) {
        console.error('Failed to fetch badge counters:', e);
        setBadgeCounters({});
        badgeCountersFor.current = null;
      }
    })();
  }, [user, wantBadgeCounters, viewUserId]);

  // 🏆 Tier state — computed from activity logs
  const [userTier, setUserTier] = useState<Tier>("default");
  const [tierInfo, setTierInfo] = useState(getTierInfo(0, 0));

  // ── NEW Level System v2 ────────────────────────────────────────────────────
  // Source of truth: users.current_level + users.xp_in_level + counter columns
  // populated by the level-system-v2 migration. Loads in one query.
  const [counterData, setCounterData] = useState<CounterData | null>(null);
  // Set of XP categories the user has already earned XP for today (resets daily).
  // Used to highlight already-completed categories purple in the level modal.
  const [todayXpCategories, setTodayXpCategories] = useState<Set<string>>(new Set());
  const [progressInfo, setProgressInfo] = useState<LevelProgressInfo | null>(null);
  // Modal-local state — which level is currently expanded in the breakdown
  const [modalSelectedLevel, setModalSelectedLevel] = useState<Level | null>(null);

  useEffect(() => {
    if (!user) return;
    async function loadCounters() {
      // Pull all the counter columns + xp/level + following count
      const { data: u } = await supabase
        .from('users')
        .select('*')
        .eq('id', viewUserId)
        .single();

      // Compute streaks client-side from realDays — DB doesn't track these
      // (Date-gap math; longest consecutive day workout / nutrition logs)
      const computeStreak = (filterFn: (d: any) => boolean): number => {
        const dates = [...new Set(
          realDays.filter(filterFn).map((d: any) => {
            const dt = new Date(d._date || 0);
            return `${dt.getFullYear()}-${dt.getMonth()}-${dt.getDate()}`;
          })
        )].sort();
        if (dates.length === 0) return 0;
        // longest run of consecutive days
        let longest = 1, current = 1;
        for (let i = 1; i < dates.length; i++) {
          const [y1, m1, d1] = dates[i - 1].split('-').map(Number);
          const [y2, m2, d2] = dates[i].split('-').map(Number);
          const a = new Date(y1, m1, d1).getTime();
          const b = new Date(y2, m2, d2).getTime();
          if ((b - a) === 86400000) { current++; longest = Math.max(longest, current); }
          else current = 1;
        }
        return longest;
      };

      const workoutStreak = computeStreak((d: any) => !!d.workout);
      const nutritionStreak = computeStreak((d: any) => !!d.nutrition);

      const cd: CounterData = {
        xpInLevel:        (u as any)?.xp_in_level ?? 0,
        currentLevel:     ((u as any)?.current_level ?? 1) as Level,
        workoutsCount:    (u as any)?.workouts_count ?? 0,
        wellnessCount:    (u as any)?.wellness_count ?? 0,
        nutritionCount:   (u as any)?.nutrition_count ?? 0,
        yogaCount:        (u as any)?.yoga_count ?? 0,
        swimCount:        (u as any)?.swim_count ?? 0,
        sportsCount:      (u as any)?.sports_count ?? 0,
        feedPostsCount:   (u as any)?.feed_posts_count ?? 0,
        rivalWinsCount:   (u as any)?.rival_wins_count ?? 0,
        groupsJoinedCount:(u as any)?.groups_joined_count ?? 0,
        eventsRsvpCount:  (u as any)?.events_rsvp_count ?? 0,
        badgesEarnedCount:(u as any)?.badges_earned_count ?? 0,
        groupWarsParticipated:        (u as any)?.group_wars_participated ?? 0,
        groupChallengesParticipated:  (u as any)?.group_challenges_participated ?? 0,
        followingCount:   (u as any)?.following_count ?? 0,
        workoutStreak, nutritionStreak,
      };
      setCounterData(cd);
      const info = getLevelProgress(cd);
      setProgressInfo(info);
      setModalSelectedLevel(((cd.currentLevel + 1) <= 6 ? cd.currentLevel + 1 : 6) as Level);

      // Compute which XP categories the user already earned today, by querying
      // activity_logs for the LOCAL calendar day window. Used to highlight
      // already-done categories purple in the level modal.
      // Bug fix: previously used setUTCHours(0,0,0,0) which is 4-5pm Pacific.
      // That meant logs from yesterday afternoon Pacific stayed highlighted
      // into the next morning. Now uses local midnight so the bars reset on
      // calendar day rollover in the user's timezone.
      try {
        const localMidnight = new Date();
        localMidnight.setHours(0, 0, 0, 0);
        const { data: todayLogs } = await supabase
          .from('activity_logs')
          .select('log_type, workout_category')
          .eq('user_id', viewUserId)
          .gte('logged_at', localMidnight.toISOString());
        const cats = new Set<string>();
        const cardioSet = new Set(['running', 'walking', 'biking', 'swimming', 'rowing']);
        for (const log of (todayLogs || []) as any[]) {
          if (log.log_type === 'workout') {
            // Cardio types map to "cardio" XP, everything else to "workout"
            if (log.workout_category && cardioSet.has(log.workout_category)) cats.add('cardio');
            else cats.add('workout');
          } else if (log.log_type === 'nutrition') cats.add('nutrition');
          else if (log.log_type === 'wellness') cats.add('wellness');
        }
        // Also check if user posted to feed today (separate table)
        const { count: feedCount } = await supabase
          .from('posts')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', viewUserId)
          .gte('created_at', localMidnight.toISOString());
        if ((feedCount ?? 0) > 0) cats.add('feed_post');
        setTodayXpCategories(cats);
      } catch { /* non-fatal — leaves the set empty */ }

      // If user is ready to level up (XP + challenges all met), trigger server-side level_up
      if (isOwn && info.readyToLevelUp) {
        const result = await tryLevelUp(user!.id);
        if (result && result.level !== cd.currentLevel) {
          // Reload counters with new level
          setTimeout(() => loadCounters(), 200);
        }
      }
    }
    loadCounters();
  }, [viewUserId, realDays.length]);

  useEffect(() => {
    if (!user) return;
    async function loadTier() {
      // Count logs in last 28 days
      const since = new Date(Date.now() - 28 * 24 * 60 * 60 * 1000).toISOString();
      const { count } = await supabase
        .from('activity_logs')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', viewUserId)
        .gte('logged_at', since);
      const logsCount = count || 0;
      const info = getTierInfo(logsCount, 0);
      setTierInfo(info);
      setUserTier(info.tier);
      // Persist tier back to DB for feed to pick up — only for your own profile.
      // Only write when it actually changed (this used to write on every visit).
      const prof = (user as any)?.profile || {};
      if (isOwn && user && (prof.tier !== info.tier || prof.logs_last_28_days !== logsCount)) {
        supabase.from('users').update({ tier: info.tier, logs_last_28_days: logsCount } as any).eq('id', user.id).then(() => {}, () => {});
      }
    }
    loadTier();
  }, [viewUserId, realDays.length]);

  // uploadPhoto imported from @/lib/uploadPhoto — server-side, bypasses RLS

  // Adjust to fit — uploads directly, photo is displayed with object-fit:cover
  function loadImg(e:React.ChangeEvent<HTMLInputElement>, set:(s:string)=>void, supabasePath?: { bucket: string; path: string; dbField: string }) {
    const f=e.target.files?.[0]; if(!f) return;
    // Route videos to the avatar-video pipeline. Only the avatar field
    // accepts video — banner stays image-only. Live Photos exported as
    // .mov also land here.
    if (f.type.startsWith('video/') && supabasePath?.dbField === 'avatar_url') {
      loadAvatarVideo(f, supabasePath);
      e.target.value = '';
      return;
    }
    // HEIC detection — iOS Live Photos picked through Safari's file
    // picker come through as image/heic or image/heif (just the still
    // frame, with the motion data stripped). If the user intended their
    // Live Photo to animate, they need to export it as a video first
    // in Photos. We tell them once and still upload the still so they
    // get something visible immediately. Detection is best-effort: not
    // every iOS file gets the heic mime type, some come through as
    // jpeg with a .heic extension; checking both.
    const isHeic = /^image\/hei[cf]$/i.test(f.type)
      || /\.hei[cf]$/i.test(f.name);
    if (isHeic && supabasePath?.dbField === 'avatar_url') {
      alert(
        "Uploading a Live Photo as a still.\n\n" +
        "Live Photos can't bring their motion through a browser upload — only the still frame is sent. " +
        "To use the moving version as your profile picture:\n\n" +
        "1. Open the Live Photo in iOS Photos\n" +
        "2. Tap Share → Save as Video\n" +
        "3. Upload that video here.\n\n" +
        "Going to use this as a still photo for now."
      );
    }
    const r=new FileReader();
    r.onload=async ev=>{
      const dataUrl = ev.target!.result as string;
      set(dataUrl); // show immediately
      if (supabasePath && user) {
        const compressed = await compressImage(dataUrl);
        const publicUrl = await uploadPhoto(compressed, supabasePath.bucket, supabasePath.path);
        if (publicUrl) {
          if (supabasePath.dbField === "avatar_url") {
            latestUploadedAvatarUrlRef.current = publicUrl;
            initedAvatarRef.current = true;
            // Uploading a new still avatar clears any video — switching
            // back to a static photo should drop the video overlay.
            setAvatarVideoUrl(null);
            await supabase.from('users').update({
              avatar_url: publicUrl,
              avatar_video_url: null,
            } as any).eq('id', user.id);
            set(publicUrl);
            return;
          }
          if (supabasePath.dbField === "banner_url") {
            latestUploadedBannerUrlRef.current = publicUrl;
            initedBannerRef.current = true;
          }
          set(publicUrl);
          const { error } = await supabase.from('users').update({ [supabasePath.dbField]: publicUrl }).eq('id', user.id);
          if (error) console.error(`[profile] failed to save ${supabasePath.dbField}:`, error.message);
        }
      }
    };
    r.readAsDataURL(f); e.target.value="";
  }

  // Upload a video as the avatar. Validates duration ≤ 5 seconds (the
  // promised cap), extracts the first frame as a still poster image
  // (uploaded to avatar_url so feed/comments/groups keep rendering a
  // photo without changes), then uploads the video itself to
  // avatar_video_url. The profile page renders an autoplay/muted/loop
  // <video> over the poster — everywhere else just sees the poster.
  //
  // Why client-side first-frame extraction: keeps the change to one
  // ALTER TABLE migration. Server doesn't need to know about videos —
  // it just stores the URLs. The browser handles all the encoding.
  async function loadAvatarVideo(file: File, supabasePath: { bucket: string; path: string; dbField: string }) {
    if (!user) return;
    const blobUrl = URL.createObjectURL(file);
    // Probe duration + first frame via a hidden video element.
    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.muted = true;
    probe.playsInline = true;
    probe.src = blobUrl;
    try {
      await new Promise<void>((resolve, reject) => {
        probe.onloadedmetadata = () => resolve();
        probe.onerror = () => reject(new Error('Could not read video'));
        // 10s fallback in case the loadedmetadata event never fires
        setTimeout(() => reject(new Error('Timed out reading video')), 10_000);
      });
    } catch (err) {
      console.error('[profile] video probe failed:', err);
      alert("Could not read that video. Try a different file (mp4 or mov works best).");
      URL.revokeObjectURL(blobUrl);
      return;
    }
    if (probe.duration > 5.5) {
      // Hard cap so the avatar doesn't dominate the page or eat bandwidth.
      const got = Math.round(probe.duration * 10) / 10;
      alert(`Avatar videos must be 5 seconds or less. Yours is ${got}s — trim it in your phone's Photos app and try again.`);
      URL.revokeObjectURL(blobUrl);
      return;
    }
    // Show the video preview immediately so the user sees a response.
    setAvatar(blobUrl);
    setAvatarVideoUrl(blobUrl);

    // Capture first frame for the poster image.
    let posterUrl: string | null = null;
    try {
      probe.currentTime = 0;
      await new Promise<void>((resolve) => {
        probe.onseeked = () => resolve();
        setTimeout(() => resolve(), 2_000);
      });
      const canvas = document.createElement('canvas');
      canvas.width = probe.videoWidth || 600;
      canvas.height = probe.videoHeight || 600;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
        const posterData = canvas.toDataURL('image/jpeg', 0.85);
        const compressed = await compressImage(posterData);
        posterUrl = await uploadPhoto(compressed, supabasePath.bucket, supabasePath.path);
      }
    } catch (err) {
      console.warn('[profile] poster extraction failed, will use video without poster:', err);
    }

    // Upload the video itself. Path mirrors the poster path but with .mp4.
    const videoPath = supabasePath.path.replace(/\.[a-zA-Z0-9]+$/, '.mp4');
    const videoUrl = await uploadPhoto(file, supabasePath.bucket, videoPath);

    if (videoUrl) {
      if (posterUrl) {
        // Both succeeded. Save both URLs.
        latestUploadedAvatarUrlRef.current = posterUrl;
        initedAvatarRef.current = true;
        setAvatar(posterUrl);
        setAvatarVideoUrl(videoUrl);
        await supabase.from('users').update({
          avatar_url: posterUrl,
          avatar_video_url: videoUrl,
        } as any).eq('id', user.id);
      } else {
        // No poster — fall back to video URL in both slots so something
        // shows. Browsers display a black square for <img src=mp4> but
        // the profile page renders <video> when avatarVideoUrl is set,
        // so the user's profile still works; only other pages will fail.
        latestUploadedAvatarUrlRef.current = videoUrl;
        initedAvatarRef.current = true;
        setAvatarVideoUrl(videoUrl);
        await supabase.from('users').update({
          avatar_video_url: videoUrl,
        } as any).eq('id', user.id);
      }
    } else {
      alert('Video upload failed. Try again or use an image instead.');
      setAvatar(null);
      setAvatarVideoUrl(null);
    }
    URL.revokeObjectURL(blobUrl);
  }

  async function saveBannerPosition() {
    if (!user) return;
    try { localStorage.setItem(`banner_position_${user.id}`, String(bannerPosition)); } catch {}
    try { localStorage.setItem(`banner_scale_${user.id}`, String(bannerScale)); } catch {}
    // Try to save to Supabase (banner_position / banner_scale columns may
    // or may not exist on older deployments — failures here are silent).
    supabase.from('users').update({ banner_position: bannerPosition, banner_scale: bannerScale } as any).eq('id', user.id).then(() => {});
    setRepositionMode(false);
  }

  function handleBannerMouseDown(e: React.MouseEvent) {
    if (!repositionMode) return;
    e.preventDefault();
    setDragState({ startY: e.clientY, startPos: bannerPosition });
  }

  function handleBannerMouseMove(e: React.MouseEvent) {
    if (!dragState || !repositionMode) return;
    const dy = e.clientY - dragState.startY;
    // Moving up (negative dy) should move position up (smaller percentage)
    const newPos = Math.max(0, Math.min(100, dragState.startPos - dy / 3));
    setBannerPosition(newPos);
  }

  function handleBannerMouseUp() {
    setDragState(null);
  }

  function handleBannerTouchMove(e: React.TouchEvent) {
    if (!dragState || !repositionMode) return;
    const dy = e.touches[0].clientY - dragState.startY;
    const newPos = Math.max(0, Math.min(100, dragState.startPos - dy / 3));
    setBannerPosition(newPos);
  }

  function handleAvatarMouseDown(e: React.MouseEvent) {
    if (!avatarRepositionMode) return;
    e.preventDefault();
    setAvatarDragState({ startY: e.clientY, startPos: avatarPosition });
  }
  function handleAvatarMouseMove(e: React.MouseEvent) {
    if (!avatarDragState || !avatarRepositionMode) return;
    const dy = e.clientY - avatarDragState.startY;
    const newPos = Math.max(0, Math.min(100, avatarDragState.startPos - dy / 2));
    setAvatarPosition(newPos);
  }
  function handleAvatarMouseUp() { setAvatarDragState(null); }
  async function saveAvatarPosition() {
    if (!user) return;
    try { localStorage.setItem(`avatar_position_${user.id}`, String(avatarPosition)); } catch {}
    try { localStorage.setItem(`avatar_scale_${user.id}`, String(avatarScale)); } catch {}
    supabase.from('users').update({ avatar_position: avatarPosition, avatar_scale: avatarScale } as any).eq('id', user!.id).then(() => {});
    setAvatarRepositionMode(false);
  }

  // Centralized helper: persist a new highlights array to DB + localStorage.
  // Returns true on success, false on failure. ALL highlight mutations should
  // go through this — previously each callsite did its own save (or didn't),
  // which is why some highlights weren't persisting and refreshes lost them.
  async function persistHighlights(next: string[]): Promise<boolean> {
    if (!user) return false;
    // Strip any non-http URLs (base64 data: URLs aren't real persisted images)
    const httpOnly = next.filter(u => typeof u === 'string' && u.startsWith('http'));
    // The database is sometimes slow/overloaded, which made a save error out so
    // the change rolled back and the highlight reappeared on reload. Retry
    // transient failures a few times, and verify (.select) that a row actually
    // changed before reporting success — so we never falsely think it saved.
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data, error } = await supabase
        .from('users')
        .update({ highlights: httpOnly } as any)
        .eq('id', user.id)
        .select('id');
      if (!error && data && data.length > 0) {
        try { localStorage.setItem(`fit_highlights_${user.id}`, JSON.stringify(httpOnly)); } catch {}
        return true;
      }
      if (error) console.error(`persistHighlights attempt ${attempt + 1} failed:`, error);
      if (attempt < 2) await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    }
    return false;
  }

  function addHighlight(e:React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; if(!f) return;
    const r = new FileReader();
    r.onload = async ev => {
      const dataUrl = ev.target!.result as string;
      // Show base64 preview immediately so user sees the photo land in the slot
      setHighlights(h => [...h, dataUrl]);
      if (!user) return;
      // Upload to storage to get a real URL
      const compressed = await compressImage(dataUrl);
      const publicUrl = await uploadPhoto(compressed, 'avatars', `${user.id}/highlights/${Date.now()}.jpg`);
      if (!publicUrl || !publicUrl.startsWith('http')) {
        // Upload failed — remove the preview so user knows something went wrong
        setHighlights(h => h.filter(u => u !== dataUrl));
        alert("Couldn't upload that image. Try again.");
        return;
      }
      // Swap base64 preview for the real URL and save to DB
      setHighlights(h => {
        const next = h.map(u => u === dataUrl ? publicUrl : u);
        // Persist outside render cycle so we don't block paint
        persistHighlights(next);
        return next;
      });
    };
    r.readAsDataURL(f);
    e.target.value = "";
  }

  async function removeHighlight(idx:number) {
    // Capture URL up-front and key off URL (not index) so a re-render between
    // click and execution can't make us delete the wrong photo or all photos.
    const urlToRemove = highlights[idx];
    if (!urlToRemove || !user) return;

    const next = highlights.filter(u => u !== urlToRemove);

    // Optimistic UI
    setHighlights(next);
    if (next.length === 0) setEditingHighlights(false);

    // Persist to DB. If save fails, roll back to BEFORE state.
    const ok = await persistHighlights(next);
    if (!ok) {
      setHighlights(prev => {
        // Only roll back if our delete is still the latest change
        if (!prev.includes(urlToRemove)) return [...prev, urlToRemove];
        return prev;
      });
      alert("Couldn't delete that highlight. Try again.");
      return;
    }

    // Best-effort: remove the file from storage. If this fails the highlight
    // is already gone from the user's view (DB updated), so it's fine.
    try {
      const match = urlToRemove.match(/avatars\/(.+?)(\?|$)/);
      if (match) {
        const path = decodeURIComponent(match[1]);
        await supabase.storage.from('avatars').remove([path]);
      }
    } catch(e) { console.error("Storage delete error:", e); }
  }

  async function claimBadge() {
    if (!user || !selectedBadge) return;

    // ── Ladder progression check ────────────────────────────────────────
    // If the selected badge is the entry of a manual ladder (marathon-1,
    // spartan-1, etc.), figure out which tier to actually award based on
    // how many badges in this family the user has already claimed.
    //
    // First time → award tier 1 (marathon-1)
    // 3rd time   → award tier 2 (marathon-3)
    // 5th time   → award tier 3 (marathon-5)
    // ...etc, capping at tier 5 (marathon-20) for 20+ claims.
    let badgeIdToAward = selectedBadge;
    let actualCount = 1;
    const family = findManualBadgeFamily(selectedBadge);
    if (family) {
      // Count how many badges in this family the user already has
      const existingInFamily = earnedBadges.filter(eb => family.tiers.includes(eb.badge_id)).length;
      actualCount = existingInFamily + 1; // +1 for the one we're about to claim
      badgeIdToAward = getTierForCount(family, actualCount);

      // If they're already at the highest tier (marathon-20), don't insert
      // anything — just show them they're maxed.
      if (actualCount > 20) {
        setBadgeToast("You're already at the highest tier for this badge! 👑");
        setTimeout(() => setBadgeToast(null), 3000);
        setShowBadgeModal(false);
        setSelectedBadge("");
        setBadgeNote("");
        setBadgeSearch("");
        setBadgeCategoryFilter("all");
        return;
      }
    }

    // Insert into DB and select the row back so we have the real ID + timestamp
    const { data, error } = await supabase
      .from('badges')
      .insert({
        user_id: user.id,
        badge_id: badgeIdToAward,
        note: badgeNote || null,
      })
      .select()
      .single();

    if (error) {
      console.error("claimBadge failed:", error);
      alert("Couldn't claim that badge. Try again.");
      return;
    }

    // earnedBadges expects objects with shape { badge_id, ... } — pushing
    // just the string broke the .some(eb => eb.badge_id === b.id) check
    // and made claimed badges look unclaimed.
    setEarnedBadges(prev => [...prev, data]);
    setShowBadgeModal(false);
    setSelectedBadge("");
    setBadgeNote("");
    setBadgeSearch("");
    setBadgeCategoryFilter("all");

    // Toast — for ladder badges, name the actual tier they hit
    if (family) {
      const awarded = BADGES.find(b => b.id === badgeIdToAward);
      setBadgeToast(`${awarded?.emoji ?? "🏆"} ${awarded?.label ?? "Badge"} unlocked! (${actualCount} total)`);
    } else {
      setBadgeToast("Badge unlocked! 🎉");
    }
    setTimeout(() => setBadgeToast(null), 3500);
  }

  const inputStyle = {width:"100%",background:"#0E1311",border:"1.5px solid #2A3A2A",borderRadius:14,padding:"11px 15px",fontSize:14,color:C.text,outline:"none",boxSizing:"border-box" as const,marginBottom:10};

  const manualBadges = BADGES.filter(b => isManualBadge(b.id));
  const HIGHLIGHT_SLOTS = 9;

  // ── EARLY: loading skeleton ─────────────────────────────────────────
  // Profile page fires 15+ useEffects on mount. Without this skeleton the
  // user sees a blank dark page for 1-2 seconds while data loads. The
  // skeleton renders structure (header bar, activity card stubs, badges
  // panel) immediately so it FEELS like the page loaded fast even though
  // the actual data is still coming in. Replaced by the real layout as
  // soon as `user` is populated.
  if (!user) {
    return <ProfileSkeleton />;
  }

  // IMPORTANT: hold the skeleton until the profile row (which carries
  // account_type) has loaded. The auth provider sets `user` immediately on
  // tab-return but fetches `profile` a moment later. Without this guard, a
  // business account briefly falls through to the individual layout below
  // (the business branch needs user.profile) and "flashes" the athlete
  // profile before snapping to the business view. Waiting for profile to
  // exist means we branch to the correct layout on the first paint.
  if (!viewProfile) {
    return <ProfileSkeleton />;
  }

  // ── BRANCH: business accounts render a completely different layout ──
  // The entire athlete profile (followers/following, badges, activity log,
  // level progress, rivals, etc.) is inappropriate for a business. Instead
  // we render the dedicated BusinessProfileView with hero + tabs + contact
  // info. This branch applies to the LOGGED-IN user viewing their own
  // profile at /profile — the public profile at /profile/[username] already
  // has its own branch.
  if (viewProfile && isBusinessAccount(viewProfile)) {
    return (
      <BusinessProfileView
        profile={viewProfile}
        currentUser={{ id: user?.id }}
        // No message/block on own profile — they're the owner
      />
    );
  }

  // Load / save the hand-picked Highlights box photos.
  const saveBoxPhotos = async (list: string[] | null) => {
    if (!isOwn || !viewUserId) return false;
    const prev = boxPhotos;
    setBoxPhotos(list);
    const { error } = await supabase.from('users').update({ highlight_box: list } as any).eq('id', viewUserId);
    if (error) { setBoxPhotos(prev); alert("Couldn't save your box photos. Try again."); return false; }
    return true;
  };

  // One earned-badge family tile (credential / yearly / progression look).
  // Shared by the Badges card and the Badges box preview.
  const badgeFamilyTile = (g: DisplayBadge) => (
    <div key={g.key} onClick={() => setBadgeDetailKey(g.key)} style={{ cursor: "pointer", minWidth: 0, display: "grid" }}>{badgeFamilyTileInner(g)}</div>
  );
  const badgeFamilyTileInner = (g: DisplayBadge) => {
                        // ── CREDENTIAL: holographic prestige look (compact) ──
                        if (g.renderType === "credential") {
                          return (
                            <div key={g.key} style={{
                              borderRadius:14,
                              padding:"12px 6px",
                              textAlign:"center",
                              position:"relative",
                              overflow:"hidden",
                              border:"2px solid transparent",
                              // Match BadgeTile compact sizing so all three tile
                              // types line up evenly in the sidebar grid.
                              minHeight:132,
                              display:"flex",
                              flexDirection:"column",
                              alignItems:"center",
                              justifyContent:"center",
                              background: `
                                linear-gradient(#0A0A14, #0A0A14) padding-box,
                                linear-gradient(135deg, #ff6ec4, #7873f5, #4ade80, #facc15, #ff6ec4) border-box
                              `,
                              boxShadow:"0 0 12px rgba(120, 115, 245, 0.3)",
                            }}>
                              <div style={{
                                position:"absolute",inset:0,pointerEvents:"none",
                                background:"linear-gradient(125deg, rgba(255,110,196,0.08), rgba(120,115,245,0.12), rgba(74,222,128,0.08), rgba(250,204,21,0.1))",
                                backgroundSize:"200% 200%",
                                animation:"holoShimmer 5s ease infinite",
                              }} />
                              <div style={{position:"relative"}}>
                                <div style={{fontSize:22,marginBottom:3}}><BadgeIcon image={g.image} emoji={g.emoji} size={22} imgSize={60} /></div>
                                <div style={{fontWeight:800,fontSize:10,color:"#F0F0F0",lineHeight:1.2}}>{g.label}</div>
                              </div>
                            </div>
                          );
                        }

                        // ── YEARLY: year-stamped (compact) ──
                        if (g.renderType === "yearly") {
                          return (
                            <div key={g.key} style={{
                              borderRadius:14,
                              padding:"12px 6px",
                              textAlign:"center",
                              position:"relative",
                              overflow:"hidden",
                              border:"2px solid #F472B6",
                              minHeight:132,
                              display:"flex",
                              flexDirection:"column",
                              alignItems:"center",
                              justifyContent:"center",
                              background:"linear-gradient(135deg, #12291D, #0E1F17, #183B4E)",
                              animation:"birthdayPulse 3s ease-in-out infinite",
                            }}>
                              {g.year && (
                                <div style={{position:"absolute",top:3,right:5,
                                  fontSize:8,fontWeight:900,
                                  color:"#FFD1E6",letterSpacing:0.5,
                                  textShadow:"0 0 6px rgba(244,114,182,0.6)"}}>
                                  {g.year}
                                </div>
                              )}
                              <div style={{fontSize:22,marginBottom:3}}><BadgeIcon image={g.image} emoji={g.emoji} size={22} imgSize={60} /></div>
                              <div style={{fontWeight:900,fontSize:10,color:"#FFE5F1",lineHeight:1.2}}>{g.label}</div>
                            </div>
                          );
                        }

                        // ── PROGRESSION: BadgeTile component (proper sigils, tier rings, shimmer) ──
                        return (
                          <BadgeTile
                            key={g.key}
                            tier={g.tier ?? 1}
                            emoji={g.emoji}
                            image={g.image}
                            label={g.label}
                            desc={g.desc}
                            category={g.category}
                            earnedCount={g.earnedCount}
                            maxTier={g.maxTier}
                            compact
                          />
                        );
  };

  return (
    <div style={{background:C.bg,minHeight:"100vh",paddingBottom:80}}>

      <style jsx global>{`
        .own-bio { transition: box-shadow .15s; }
        .own-bio:hover { box-shadow: 0 0 0 1.5px rgba(46,125,84,0.55); }
        .own-bio:hover::after { content: '✏️ Edit'; position: absolute; top: 8px; right: 10px; font-size: 11px; font-style: normal; color: #4A9D6E; font-weight: 700; }
        /* ─── Cosmetic Level Reward Effects ─────────────────────────────────
           Activated by adding the tier class to elements based on user level.
           Each tier's effects layer on top of the previous (Diamond gets
           everything). Effects are deliberately subtle — they should feel
           prestigious, not gaudy.
        */

        /* L2 BRONZE — warm copper border glow on activity cards.
           Subtle stationary halo, not animated. Lowest-prestige tier. */
        .tier-bronze-card {
          border-color: rgba(205,127,50,0.45) !important;
          box-shadow: 0 0 0 1px rgba(205,127,50,0.20), 0 2px 18px rgba(205,127,50,0.18);
        }

        /* L3 SILVER — rotating silver halo around profile avatar.
           This is the "moving picture" effect. Two concentric conic-gradient
           rings rotate at different speeds for depth. The avatar itself stays
           still — only the ring around it moves. Animation is slow + smooth
           (8s) so it never feels distracting. */
        /* L3 SILVER — silver ring around avatar. Originally rotated, but
           Joey reported: "Lol this is just spinning clockwise. Its giving
           me a headache." Keeping the conic gradient as a static silver
           halo so the tier reward still feels prestigious without the
           motion sickness. */
        .tier-silver-avatar-wrap {
          position: relative;
          padding: 4px;
          border-radius: 50%;
          background: conic-gradient(
            from 0deg,
            #6B7280 0%,
            #E8E8F0 25%,
            #F5F5FA 50%,
            #C0C0C0 75%,
            #6B7280 100%
          );
          box-shadow: 0 0 22px rgba(220,220,235,0.35);
        }
        .tier-silver-avatar-wrap::after {
          /* Static inner highlight. Still gives a slight shimmer feel
             from the gradient but doesn't rotate. */
          content: '';
          position: absolute;
          inset: -3px;
          border-radius: 50%;
          background: conic-gradient(
            from 0deg,
            transparent 0%,
            rgba(255,255,255,0.4) 30%,
            transparent 60%,
            rgba(255,255,255,0.3) 90%,
            transparent 100%
          );
          pointer-events: none;
          z-index: -1;
        }
        /* Spin keyframes left in place but no longer referenced — kept
           in case we want to opt-in to motion later via a setting. */
        @keyframes tierSilverRingSpin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }

        /* L4 GOLD — gold shimmer that sweeps across the profile NAME.
           Gold gradient text + a moving highlight band. */
        .tier-gold-name {
          background: linear-gradient(
            90deg,
            #B8860B 0%,
            #FFD700 25%,
            #FFF8DC 50%,
            #FFD700 75%,
            #B8860B 100%
          );
          background-size: 200% 100%;
          -webkit-background-clip: text;
          background-clip: text;
          -webkit-text-fill-color: transparent;
          animation: tierGoldShimmer 4s ease-in-out infinite;
          filter: drop-shadow(0 0 8px rgba(255,215,0,0.4));
        }
        @keyframes tierGoldShimmer {
          0%,100% { background-position: 0% 50%; }
          50%     { background-position: 100% 50%; }
        }
        /* L4 GOLD — gentle gold glow on activity cards (in addition to bronze) */
        .tier-gold-card {
          border-color: rgba(255,215,0,0.45) !important;
          box-shadow: 0 0 0 1px rgba(255,215,0,0.22), 0 2px 22px rgba(255,215,0,0.22);
        }

        /* L5 EMERALD — pulsing green glow on activity cards.
           Slow breathing pulse — gentle, not flashy. */
        .tier-emerald-card {
          border-color: rgba(16,185,129,0.55) !important;
          animation: tierEmeraldPulse 4.5s ease-in-out infinite;
        }
        @keyframes tierEmeraldPulse {
          0%,100% { box-shadow: 0 0 0 1px rgba(16,185,129,0.30), 0 2px 18px rgba(16,185,129,0.20); }
          50%     { box-shadow: 0 0 0 1px rgba(16,185,129,0.55), 0 2px 32px rgba(16,185,129,0.45); }
        }

        /* L6 DIAMOND — holographic shifting name (like rainbow chrome).
           Reserved for max level — most prestigious effect. */
        .tier-diamond-name {
          background: linear-gradient(
            90deg,
            #67E8F9 0%,
            #E879F9 20%,
            #FCD34D 40%,
            #6EE7B7 60%,
            #4A9D6E 80%,
            #67E8F9 100%
          );
          background-size: 250% 100%;
          -webkit-background-clip: text;
          background-clip: text;
          -webkit-text-fill-color: transparent;
          animation: tierDiamondHolo 6s linear infinite;
          filter: drop-shadow(0 0 10px rgba(103,232,249,0.5));
        }
        @keyframes tierDiamondHolo {
          0%   { background-position: 0% 50%; }
          100% { background-position: 250% 50%; }
        }

        /* Diamond shimmer effect for activity cards. Subtle cyan light streak
           that sweeps across without obscuring text.
           Activated by adding the diamond-shimmer-card class (gated to L6). */
        .diamond-shimmer-card { position: relative; }
        .diamond-shimmer-card::before {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: linear-gradient(115deg, transparent 40%, rgba(103,232,249,0.20) 48%, rgba(186,230,253,0.45) 50%, rgba(103,232,249,0.20) 52%, transparent 60%);
          transform: translateX(-120%);
          animation: diamondShimmerSweep 4s ease-in-out infinite;
          pointer-events: none;
          z-index: 3;
        }
        @keyframes diamondShimmerSweep {
          0% { transform: translateX(-120%); }
          55% { transform: translateX(120%); }
          100% { transform: translateX(120%); }
        }
        @media (max-width: 767px) {
          .profile-layout {
            display: flex !important;
            flex-direction: column !important;
            grid-template-columns: unset !important;
            padding: 0 !important;
            gap: 12px !important;
          }
          .profile-layout > * { width: 100% !important; min-width: unset !important; max-width: 100% !important; }
          .profile-header-wrap { flex-direction: column !important; align-items: center !important; text-align: center !important; gap: 0 !important; }
          /* Avatar sits below the banner block (which ends with the stats and the
             "Edit Profile" button) with a small gap, so it never covers that button. */
          .profile-avatar-col { order: 2 !important; margin-top: 16px !important; margin-bottom: 8px !important; z-index: 5 !important; position: relative !important; padding: 0 !important; width: 100% !important; align-items: center !important; display: flex !important; flex-direction: column !important; }
          .profile-banner-block { order: 1 !important; min-width: unset !important; width: 100% !important; border-radius: 0 !important; }
          /* Shorter banner on mobile — 320px was eating half the viewport */
          .profile-banner-label { border-radius: 0 !important; height: 180px !important; }
          .profile-outer { padding: 0 0 100px !important; max-width: 100% !important; margin: 0 !important; }
          .profile-stats-bio { padding: 16px !important; width: 100% !important; box-sizing: border-box !important; }
          /* Stats row — keep the two big numbers on one horizontal line, tighter */
          .profile-stats-row { gap: 8px !important; margin-top: 12px !important; }
          /* Hide desktop-only hover affordances on touch screens.
             Reposition buttons require hover on desktop; on mobile they just
             sit there cluttering the layout. Users can long-press the image
             later — for now, hide them on the touch-primary breakpoint. */
          .hide-on-mobile { display: none !important; }
        }
        @media (min-width: 768px) and (max-width: 1100px) {
          .profile-layout {
            grid-template-columns: 200px 1fr 200px !important;
            gap: 16px !important;
          }
        }
        .highlight-slot:hover .highlight-remove { opacity: 1 !important; }
      `}</style>

      {/* ── Highlight Picker Modal ── */}
      {showHighlightPicker && (
        <div style={{position:"fixed",inset:0,zIndex:9999,background:"rgba(0,0,0,0.75)",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"20px",overflow:"hidden"}} onClick={()=>setShowHighlightPicker(false)}>
          <div style={{background:C.white,borderRadius:24,width:"100%",maxWidth:560,maxHeight:"85vh",display:"flex",flexDirection:"column",overflow:"hidden",boxShadow:"0 20px 60px rgba(0,0,0,0.5)"}} onClick={e=>e.stopPropagation()}>
          <div style={{padding:"20px 24px 16px",display:"flex",alignItems:"center",justifyContent:"space-between",flexShrink:0,borderBottom:`1px solid ${C.purpleMid}`}}>
            <div>
              <div style={{fontWeight:900,fontSize:18,color:C.text}}>Choose a Highlight</div>
              <div style={{fontSize:12,color:C.sub,marginTop:2}}>Tap any photo to add it to highlights</div>
            </div>
            <button onClick={()=>setShowHighlightPicker(false)} style={{width:36,height:36,borderRadius:"50%",border:"none",background:"#1B231E",color:C.text,fontSize:20,cursor:"pointer",flexShrink:0}}>×</button>
          </div>
          <div style={{flex:1,overflowY:"auto",padding:"16px 20px 24px"}} onClick={e=>e.stopPropagation()}>
            {feedPhotos.length === 0 ? (
              <div style={{textAlign:"center",padding:"40px 0 32px",color:C.sub}}>
                <div style={{fontSize:40,marginBottom:12}}>📭</div>
                <div style={{fontWeight:700,fontSize:15,color:C.text,marginBottom:6}}>No media yet</div>
                <div style={{fontSize:13,maxWidth:280,margin:"0 auto",lineHeight:1.5}}>Post photos or videos to your feed first, then add them as highlights</div>
              </div>
            ) : (
              <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:8}}>
                {feedPhotos.map((src,idx)=>{
                  const alreadyAdded = highlights.includes(src);
                  return (
                    <button key={idx} onClick={async ()=>{
                      if(alreadyAdded) return;
                      // Add directly from feed URL — no re-upload needed.
                      // CRITICAL: we have to save to DB here. Previously this
                      // only updated local state + localStorage, so on refresh
                      // the highlight disappeared.
                      const next = [...highlights, src];
                      setHighlights(next);
                      setShowHighlightPicker(false);
                      const ok = await persistHighlights(next);
                      if (!ok) {
                        // Roll back if save failed
                        setHighlights(prev => prev.filter(u => u !== src));
                        alert("Couldn't add that highlight. Try again.");
                      }
                    }} style={{padding:0,border:`3px solid ${alreadyAdded?C.purple:C.purpleMid}`,borderRadius:14,overflow:"hidden",cursor:alreadyAdded?"default":"pointer",background:"#000",aspectRatio:"1",position:"relative"}}>
                      {/* Render video preview for video URLs (muted, no
                          autoplay) so users can pick clips for highlights.
                          isVideoUrl checks file extension. */}
                      {isVideoUrl(src) ? (
                        <video src={src} muted playsInline preload="metadata" style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}}/>
                      ) : (
                        <img src={ImagePresets.thumb(src)} loading="lazy" decoding="async" style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}} alt=""/>
                      )}
                      {isVideoUrl(src) && (
                        <div style={{position:"absolute",bottom:6,left:6,background:"rgba(0,0,0,0.7)",color:"#fff",fontSize:11,fontWeight:800,padding:"2px 7px",borderRadius:99}}>▶</div>
                      )}
                      {alreadyAdded && (
                        <div style={{position:"absolute",inset:0,background:"rgba(22,163,74,0.4)",display:"flex",alignItems:"center",justifyContent:"center"}}>
                          <span style={{fontSize:28}}>✓</span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {/* Also allow uploading from camera roll */}
            <label style={{display:"flex",alignItems:"center",gap:10,marginTop:20,padding:"14px 16px",borderRadius:16,border:`1.5px dashed ${C.purpleMid}`,background:"#111811",cursor:"pointer",justifyContent:"center"}}>
              <span style={{fontSize:20}}>📷</span>
              <span style={{fontWeight:700,fontSize:14,color:"#4A9D6E"}}>Upload from camera roll</span>
              <input type="file" accept="image/*" style={{display:"none"}} onChange={async e=>{
                const f=e.target.files?.[0]; if(!f) return;
                const r=new FileReader();
                r.onload=async ev=>{
                  const dataUrl=ev.target!.result as string;
                  setShowHighlightPicker(false);
                  if(!user) return;
                  // Show base64 preview while upload happens
                  setHighlights(h => [...h, dataUrl]);
                  const {uploadPhoto:up}=await import('@/lib/uploadPhoto');
                  const {compressImage:ci}=await import('@/lib/compressImage');
                  const compressed = await ci(dataUrl);
                  const publicUrl=await up(compressed,'avatars',`${user.id}/highlights/${Date.now()}.jpg`);
                  if(!publicUrl || !publicUrl.startsWith('http')){
                    setHighlights(h => h.filter(u => u !== dataUrl));
                    alert("Couldn't upload that image. Try again.");
                    return;
                  }
                  // Swap base64 preview for real URL and save to DB
                  setHighlights(h => {
                    const next = h.map(u => u === dataUrl ? publicUrl : u);
                    persistHighlights(next);
                    return next;
                  });
                };
                r.readAsDataURL(f); e.target.value="";
              }}/>
            </label>
          </div>
          </div>
        </div>
      )}

      {/* ── Followers / Following Modal ── */}
      {socialModal && (
        <div style={{position:"fixed",inset:0,zIndex:9999,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",padding:20}} onClick={()=>setSocialModal(null)}>
          <div style={{background:C.white,borderRadius:28,width:"100%",maxWidth:440,maxHeight:"75vh",overflow:"hidden",display:"flex",flexDirection:"column"}} onClick={e=>e.stopPropagation()}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"20px 24px",borderBottom:`2px solid ${C.purpleMid}`}}>
              <div style={{fontWeight:900,fontSize:18,color:C.text}}>{socialModal==="followers"?"👥 Followers":"➡️ Following"}</div>
              <button onClick={()=>setSocialModal(null)} style={{width:34,height:34,borderRadius:"50%",border:"none",background:"#1B231E",color:C.sub,fontSize:20,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>×</button>
            </div>
            <div style={{overflowY:"auto",flex:1,padding:"12px 16px"}}>
              {socialLoading ? (
                <div style={{textAlign:"center",padding:"32px 0",color:C.sub}}>
                  <div style={{width:32,height:32,borderRadius:"50%",border:`4px solid ${C.purpleMid}`,borderTopColor:C.purple,animation:"spin 0.8s linear infinite",margin:"0 auto 10px"}}/>
                  <div style={{fontSize:13}}>Loading...</div>
                </div>
              ) : socialList.length === 0 ? (
                <div style={{textAlign:"center",padding:"40px 0",color:C.sub}}>
                  <div style={{fontSize:40,marginBottom:10}}>👤</div>
                  <div style={{fontWeight:700,fontSize:15,color:C.text,marginBottom:6}}>No one here yet</div>
                  <div style={{fontSize:13}}>{socialModal==="followers"?"No followers yet":"Not following anyone yet"}</div>
                </div>
              ) : (
                socialList.map(u=>(
                  <div key={u.id} style={{display:"flex",alignItems:"center",gap:14,padding:"12px 8px",borderRadius:16,cursor:"pointer",transition:"background 0.15s"}}
                    onMouseEnter={e=>{(e.currentTarget.style.background="#1B231E"); router.prefetch(`/profile/${u.username}`);}}
                    onPointerEnter={() => router.prefetch(`/profile/${u.username}`)}
                    onMouseLeave={e=>(e.currentTarget.style.background="transparent")}
                    onClick={()=>{setSocialModal(null);router.push(`/profile/${u.username}`);}}>
                    <div style={{width:48,height:48,borderRadius:"50%",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,flexShrink:0,overflow:"hidden",display:"flex",alignItems:"center",justifyContent:"center",fontSize:16,fontWeight:900,color:"#fff"}}>
                      {u.avatar_url ? <img src={u.avatar_url} loading="lazy" decoding="async" style={{width:"100%",height:"100%",objectFit:"cover"}} alt=""/> : (u.full_name||u.username||"?")[0].toUpperCase()}
                    </div>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontWeight:800,fontSize:14,color:C.text}}>{u.full_name}</div>
                      <div style={{fontSize:12,color:C.sub}}>@{u.username}</div>
                    </div>
                    {/* Inline follow/unfollow — stop propagation so clicks here
                        don't ALSO navigate to the profile. */}
                    <div onClick={e => e.stopPropagation()}>
                      <FollowButton targetUserId={u.id} size="sm" />
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Toast ── */}
      {badgeToast && (
        <div style={{position:"fixed",bottom:32,left:"50%",transform:"translateX(-50%)",zIndex:99999,background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:"#fff",fontWeight:800,fontSize:15,padding:"14px 28px",borderRadius:24,boxShadow:"0 8px 32px rgba(46,125,84,0.35)",pointerEvents:"none"}}>
          {badgeToast}
        </div>
      )}

      {/* ── Badge Modal ── */}
      {showBadgeModal && (() => {
        // Filter manual badges by category + search query so the user can find
        // theirs in the long list. Search matches label or description.
        const cats = Array.from(new Set(manualBadges.map(b => b.category)));
        const q = badgeSearch.trim().toLowerCase();
        const filtered = manualBadges.filter(b => {
          if (badgeCategoryFilter !== "all" && b.category !== badgeCategoryFilter) return false;
          if (q && !(b.label.toLowerCase().includes(q) || b.desc.toLowerCase().includes(q))) return false;
          return true;
        });

        // Visual style per category — gives each badge group a distinct color
        // so the modal doesn't look like 150 identical purple cards.
        const catStyle: Record<string, { bg: string; border: string; chip: string }> = {
          strength:    { bg: "linear-gradient(135deg,#7C2D12,#9A3412)", border: "#EA580C", chip: "#FED7AA" },
          cardio:      { bg: "linear-gradient(135deg,#831843,#9F1239)", border: "#E11D48", chip: "#FECACA" },
          consistency: { bg: "linear-gradient(135deg,#713F12,#854D0E)", border: "#CA8A04", chip: "#FDE68A" },
          wellness:    { bg: "linear-gradient(135deg,#14532D,#166534)", border: "#16A34A", chip: "#BBF7D0" },
          nutrition:   { bg: "linear-gradient(135deg,#365314,#3F6212)", border: "#65A30D", chip: "#D9F99D" },
          challenges:  { bg: "linear-gradient(135deg,#1E3A8A,#1D4ED8)", border: "#3B82F6", chip: "#BFDBFE" },
          social:      { bg: "linear-gradient(135deg,#581C87,#6B21A8)", border: "#A855F7", chip: "#D4E5DA" },
          special:     { bg: "linear-gradient(135deg,#831843,#86198F)", border: "#D946EF", chip: "#F5D0FE" },
        };
        const fallbackStyle = { bg: "#161D19", border: C.purpleMid, chip: C.purple };

        return (
        <div style={{position:"fixed",inset:0,zIndex:9998,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
          <div style={{background:C.white,borderRadius:28,padding:0,width:"100%",maxWidth:520,boxShadow:"0 20px 60px rgba(0,0,0,0.18)",maxHeight:"90vh",display:"flex",flexDirection:"column"}}>
            <div style={{padding:"28px 28px 16px"}}>
              <div style={{fontWeight:900,fontSize:22,color:C.text,marginBottom:6}}>Report an Achievement</div>
              <div style={{fontSize:13,color:C.sub,marginBottom:16}}>Honor system — we trust you. Earn it for real 💪</div>

              {/* Search */}
              <input value={badgeSearch} onChange={e=>setBadgeSearch(e.target.value)} placeholder="Search achievements..." style={{width:"100%",background:"#0E1311",border:"1.5px solid #2A3A2A",borderRadius:14,padding:"11px 15px",fontSize:14,color:C.text,outline:"none",boxSizing:"border-box",marginBottom:10}}/>

              {/* Category chips */}
              <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                <button onClick={()=>setBadgeCategoryFilter("all")} style={{padding:"5px 12px",borderRadius:99,border:`1.5px solid ${badgeCategoryFilter==="all"?C.purple:C.purpleMid}`,background:badgeCategoryFilter==="all"?"#1B231E":"transparent",color:badgeCategoryFilter==="all"?"#D4E5DA":C.sub,fontSize:11,fontWeight:700,cursor:"pointer",textTransform:"capitalize"}}>All</button>
                {cats.map(cat => (
                  <button key={cat} onClick={()=>setBadgeCategoryFilter(cat)} style={{padding:"5px 12px",borderRadius:99,border:`1.5px solid ${badgeCategoryFilter===cat?C.purple:C.purpleMid}`,background:badgeCategoryFilter===cat?"#1B231E":"transparent",color:badgeCategoryFilter===cat?"#D4E5DA":C.sub,fontSize:11,fontWeight:700,cursor:"pointer",textTransform:"capitalize"}}>{cat}</button>
                ))}
              </div>
            </div>

            {/* Scrollable badge list — separate scroll so cancel/claim stay visible */}
            <div style={{flex:1,overflowY:"auto",padding:"0 28px",display:"flex",flexDirection:"column",gap:10}}>
              {filtered.length === 0 ? (
                <div style={{padding:"32px 0",textAlign:"center",color:C.sub,fontSize:14}}>No badges match.</div>
              ) : filtered.map(b => {
                // For ladder entry badges, count how many in the family the user has —
                // shows progress in the modal so they know what tier they're at.
                const ladderFamily = findManualBadgeFamily(b.id);
                const ladderCount = ladderFamily
                  ? earnedBadges.filter(eb => ladderFamily.tiers.includes(eb.badge_id)).length
                  : 0;
                const ladderMaxed = ladderFamily && ladderCount >= 20;
                // Standalone badges: earned = locked. Ladder badges: never lock unless maxed.
                const earned = ladderFamily
                  ? ladderMaxed
                  : earnedBadges.some(eb => eb.badge_id === b.id);
                const sel = selectedBadge === b.id;
                const cs = catStyle[b.category] || fallbackStyle;
                return (
                  <button key={b.id} onClick={()=>setSelectedBadge(b.id)} disabled={earned}
                    style={{display:"flex",alignItems:"center",gap:14,padding:"14px 16px",borderRadius:16,border:`2px solid ${sel?C.purple:cs.border}`,background:sel?cs.bg:`${cs.bg}99`,cursor:earned?"not-allowed":"pointer",textAlign:"left",opacity:earned?0.45:1,boxShadow:sel?`0 0 0 3px ${C.purple}33`:"none",transition:"all 0.12s"}}>
                    <BadgeIcon id={b.id} emoji={b.emoji} size={30} imgSize={48} />
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontWeight:800,fontSize:14,color:"#fff",display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                        {b.label}
                        {ladderFamily && ladderCount > 0 && (
                          <span style={{fontSize:10,fontWeight:800,background:cs.chip,color:"#000",borderRadius:8,padding:"2px 8px"}}>
                            {ladderMaxed ? "👑 MAXED" : `${ladderCount} done`}
                          </span>
                        )}
                        {!ladderFamily && earned && <span style={{fontSize:10,fontWeight:700,background:"#D1FAE5",color:"#065F46",borderRadius:8,padding:"2px 8px"}}>✓ Earned</span>}
                      </div>
                      <div style={{fontSize:11,color:cs.chip,marginTop:2,fontWeight:600,textTransform:"uppercase",letterSpacing:0.5}}>{b.category}</div>
                      <div style={{fontSize:12,color:"rgba(255,255,255,0.85)",marginTop:3}}>
                        {ladderFamily ? `Tap to report another · earns ${ladderFamily.tiers.length} tiers (1/3/5/10/20)` : b.desc}
                      </div>
                    </div>
                    <div style={{width:20,height:20,borderRadius:"50%",border:`2px solid ${sel?C.purple:"rgba(255,255,255,0.5)"}`,background:sel?C.purple:"transparent",flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center"}}>
                      {sel && <div style={{width:8,height:8,borderRadius:"50%",background:"#fff"}}/>}
                    </div>
                  </button>
                );
              })}
            </div>

            <div style={{padding:"16px 28px 28px",borderTop:`1px solid ${C.purpleMid}`}}>
              <div style={{marginBottom:14}}>
                <label style={{fontSize:12,fontWeight:700,color:C.sub,display:"block",marginBottom:6}}>Tell us about it (optional)</label>
                <textarea value={badgeNote} onChange={e=>setBadgeNote(e.target.value)} rows={2} placeholder="Share your story..." style={{width:"100%",background:"#0E1311",border:"1.5px solid #2A3A2A",borderRadius:14,padding:"11px 15px",fontSize:14,color:C.text,outline:"none",resize:"none",boxSizing:"border-box"}}/>
              </div>
              <div style={{display:"flex",gap:12}}>
                <button onClick={()=>{setShowBadgeModal(false);setSelectedBadge("");setBadgeNote("");setBadgeSearch("");setBadgeCategoryFilter("all");}} style={{flex:1,padding:"13px 0",borderRadius:14,border:`2px solid ${C.purpleMid}`,background:"#0E1311",color:C.sub,fontWeight:700,cursor:"pointer"}}>Cancel</button>
                <button onClick={claimBadge} disabled={!selectedBadge} style={{flex:1,padding:"13px 0",borderRadius:14,border:"none",background:selectedBadge?`linear-gradient(135deg,${C.purple},#4A9D6E)`:"#E5E7EB",color:selectedBadge?C.white:"#9CA3AF",fontWeight:900,cursor:selectedBadge?"pointer":"not-allowed"}}>Claim Badge</button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {badgeDetailKey && (() => {
        const fams = groupBadgesIntoFamilies(earnedBadges, badgeCounters);
        const b = fams.find(x => x.key === badgeDetailKey);
        if (!b) return null;
        const pinnedIds: Record<number, string | undefined> = {};
        for (const eb of earnedBadges) if (eb.pin_slot != null && eb.id) pinnedIds[eb.pin_slot] = eb.id;
        return (
          <BadgeDetailSheet badge={b} isOwn={isOwn} ownerName={profile.name || profile.username}
            pinnedIds={pinnedIds}
            onPin={slot => {
              if (!b.badge_row_id) return;
              // Unpinning: clear every row in this family that holds a slot.
              if (slot == null) {
                const rows = earnedBadges.filter(eb => eb.pin_slot != null && eb.id && (b.history?.some(h => h.id === eb.badge_id) || eb.id === b.badge_row_id));
                (rows.length ? rows : [{ id: b.badge_row_id } as any]).forEach(r => setPin(r.id, null));
              } else setPin(b.badge_row_id, slot);
            }}
            onShare={() => shareBadge({ badgeRowId: b.badge_row_id!, title: b.label, emoji: b.emoji, detail: b.desc, image: b.image || null })}
            onClose={() => setBadgeDetailKey(null)} />
        );
      })()}

      {/* ── All Badges Modal ── */}
      {/* Pin badge action sheet — opens when user taps the ⋯ button on
          any badge tile. Lets them pick a slot 1-5 or unpin. The cap of
          5 pinned is enforced here: if all slots are full and the user
          tries to pin a new one, we explain the swap behavior. */}
      {pinMenuFor && (
        <div
          style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onClick={() => setPinMenuFor(null)}
        >
          <div onClick={e => e.stopPropagation()} style={{
            background: "#0E1311", borderRadius: 22, padding: 22, width: "100%", maxWidth: 400,
            border: "1px solid #2A3A2A",
          }}>
            <div style={{ fontWeight: 900, fontSize: 17, color: "#F0F0F0", marginBottom: 4 }}>📌 Pin Badge</div>
            <div style={{ fontSize: 12, color: "#9CA3AF", marginBottom: 18 }}>{pinMenuFor.label}</div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {[1, 2, 3, 4].map(slot => {
                const isCurrent = pinMenuFor.currentSlot === slot;
                // Find what (if anything) is pinned in this slot
                const occupant = earnedBadges.find(b => b.pin_slot === slot && b.id !== pinMenuFor.badgeRowId);
                return (
                  <button
                    key={slot}
                    onClick={() => setPin(pinMenuFor.badgeRowId, slot)}
                    style={{
                      padding: "12px 14px", borderRadius: 12,
                      background: isCurrent ? "#1F5F3F" : "#161D19",
                      border: `1px solid ${isCurrent ? "#1F5F3F" : "#2A3A2A"}`,
                      color: isCurrent ? "#fff" : "#F0F0F0",
                      fontWeight: 700, fontSize: 13, cursor: "pointer", textAlign: "left",
                      display: "flex", justifyContent: "space-between", alignItems: "center",
                    }}
                  >
                    <span>Slot {slot} {isCurrent && "· current"}</span>
                    <span style={{ fontSize: 11, color: isCurrent ? "rgba(255,255,255,0.8)" : "#9CA3AF" }}>
                      {occupant ? "Will swap" : "Available"}
                    </span>
                  </button>
                );
              })}
              {pinMenuFor.currentSlot != null && (
                <button
                  onClick={() => setPin(pinMenuFor.badgeRowId, null)}
                  style={{
                    padding: "12px 14px", borderRadius: 12,
                    background: "transparent", border: "1.5px solid #2A3A2A",
                    color: "#F87171", fontWeight: 700, fontSize: 13, cursor: "pointer",
                    marginTop: 4,
                  }}
                >Unpin</button>
              )}
              <button
                onClick={() => setPinMenuFor(null)}
                style={{
                  padding: "12px 14px", borderRadius: 12,
                  background: "transparent", border: "1.5px solid #2A3A2A",
                  color: "#9CA3AF", fontWeight: 700, fontSize: 13, cursor: "pointer",
                }}
              >Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showAllBadgesModal && (() => {
        // Group fitness badges — three render types: progression, credential, yearly.
        const grouped: DisplayBadge[] = groupBadgesIntoFamilies(earnedBadges, badgeCounters);
        const fitnessCount = grouped.length;
        const rivalryCount = rivalryBadges.length;

        return (
        <div style={{position:"fixed",inset:0,zIndex:9998,background:"rgba(0,0,0,0.65)",display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
          <div style={{background:C.white,borderRadius:28,width:"100%",maxWidth:560,maxHeight:"85vh",overflow:"hidden",display:"flex",flexDirection:"column",boxShadow:"0 20px 60px rgba(0,0,0,0.25)"}}>
            {/* Holographic shimmer + birthday sparkle + metallic shine keyframes */}
            <style>{`
              @keyframes holoShimmer {
                0%   { background-position: 0% 50%; }
                50%  { background-position: 100% 50%; }
                100% { background-position: 0% 50%; }
              }
              @keyframes birthdayPulse {
                0%,100% { box-shadow: 0 0 20px rgba(255,182,193,0.5), 0 0 40px rgba(135,206,235,0.3); }
                50%     { box-shadow: 0 0 30px rgba(255,182,193,0.8), 0 0 60px rgba(135,206,235,0.5); }
              }
              /* badgeShimmer — moves a diagonal white band across the tile. Paired
                 with backgroundSize:"200% 100%" the band slides from left to right
                 and loops. Speed varies per tier in BadgeTile component. */
              @keyframes badgeShimmer {
                0%   { background-position: 200% 0; }
                100% { background-position: -200% 0; }
              }
              /* Spin animations for tier ornament bursts (Diamond+) */
              @keyframes badgeBurstSpin {
                from { transform: rotate(0deg); }
                to   { transform: rotate(360deg); }
              }
              @keyframes badgeBurstSpinReverse {
                from { transform: rotate(0deg); }
                to   { transform: rotate(-360deg); }
              }
              /* Sparkle dot orbit for tier 5+ — circles the badge */
              @keyframes badgeSparkleOrbit {
                0%   { transform: rotate(0deg) translateX(38px) rotate(0deg); }
                100% { transform: rotate(360deg) translateX(38px) rotate(-360deg); }
              }
            `}</style>

            {/* Header */}
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"22px 28px 16px",borderBottom:`2px solid ${C.purpleMid}`}}>
              <div>
                <div style={{fontWeight:900,fontSize:20,color:C.text}}>🏆 Trophy Case</div>
                <div style={{fontSize:12,color:C.sub,marginTop:2}}>
                  {badgesTab === "fitness"
                    ? `${fitnessCount} achievement${fitnessCount === 1 ? "" : "s"} unlocked`
                    : `${rivalryCount} rival badge${rivalryCount === 1 ? "" : "s"} earned`}
                </div>
              </div>
              <button onClick={()=>setShowAllBadgesModal(false)} style={{width:36,height:36,borderRadius:"50%",border:"none",background:"#1B231E",color:C.text,fontSize:20,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>×</button>
            </div>

            {/* Tabs */}
            <div style={{display:"flex",gap:0,padding:"0 28px",borderBottom:`1px solid ${C.purpleMid}`}}>
              {([
                { id: "fitness", label: "💪 Fitness", count: fitnessCount },
                { id: "rivals",  label: "⚔️ Rivals",  count: rivalryCount },
              ] as const).map(tab => {
                const isActive = badgesTab === tab.id;
                return (
                  <button key={tab.id} onClick={()=>setBadgesTab(tab.id)}
                    style={{flex:1,padding:"12px 16px",background:"none",border:"none",
                      borderBottom:`2px solid ${isActive ? C.purple : "transparent"}`,
                      color: isActive ? C.text : C.sub, fontWeight: isActive ? 900 : 700,
                      fontSize: 14, cursor:"pointer",fontFamily:"inherit",
                      display:"flex",alignItems:"center",justifyContent:"center",gap:8}}>
                    {tab.label}
                    <span style={{fontSize:11,padding:"2px 8px",borderRadius:99,
                      background: isActive ? C.purple : "#1B231E",
                      color: isActive ? "#fff" : C.sub, fontWeight: 800}}>
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Content */}
            <div style={{flex:1,overflowY:"auto",padding:"24px 28px"}}>
              {badgesTab === "fitness" && (
                fitnessCount === 0 ? (
                  <div style={{textAlign:"center",padding:"60px 20px",color:C.sub}}>
                    <div style={{fontSize:40,marginBottom:12}}>🏆</div>
                    <div style={{fontWeight:700,fontSize:15,color:C.text,marginBottom:6}}>No badges earned yet</div>
                    <div style={{fontSize:13}}>Complete fitness milestones to earn badges and unlock achievements</div>
                  </div>
                ) : (
                  // Trophy case (FIT-90, option C): rows of badges sitting on
                  // shelves — 4 across on desktop, 3 on phones. Only earned
                  // badges are shown. Tap a badge to flip it for details.
                  <div style={{display:"grid",gridTemplateColumns:`repeat(${isMobile ? 3 : 4},minmax(0,1fr))`,gridAutoRows:"1fr",columnGap:0,rowGap:18}}>
                    {grouped.map(g => <div key={g.key} style={{display:"grid",minWidth:0,padding:isMobile?"0 4px 12px":"0 8px 14px",borderBottom:"6px solid #1E2A23"}}><FlipBadge backOverlay label={g.label} onDetails={() => setBadgeDetailKey(g.key)}
                      front={<TrophyBadge b={g} size={isMobile ? 88 : 104} />}
                      back={(() => {
                      // ── CREDENTIAL: holographic prestige look ──
                      if (g.renderType === "credential") {
                        return (
                          <div key={g.key} style={{
                            borderRadius:16,
                            padding:"16px 10px",
                            textAlign:"center",
                            position:"relative",
                            overflow:"hidden",
                            display:"flex",flexDirection:"column",justifyContent:"center",
                            border:"2px solid transparent",
                            background: `
                              linear-gradient(#0A0A14, #0A0A14) padding-box,
                              linear-gradient(135deg, #ff6ec4, #7873f5, #4ade80, #facc15, #ff6ec4) border-box
                            `,
                            boxShadow:"0 0 24px rgba(120, 115, 245, 0.4)",
                          }}>
                            {/* Holographic overlay */}
                            <div style={{
                              position:"absolute",inset:0,pointerEvents:"none",
                              background:"linear-gradient(125deg, rgba(255,110,196,0.08), rgba(120,115,245,0.12), rgba(74,222,128,0.08), rgba(250,204,21,0.1))",
                              backgroundSize:"200% 200%",
                              animation:"holoShimmer 5s ease infinite",
                            }} />
                            <div style={{position:"relative"}}>
                              <div style={{fontSize:34,marginBottom:6}}><BadgeIcon image={g.image} emoji={g.emoji} size={34} imgSize={100} /></div>
                              <div style={{fontWeight:900,fontSize:13,color:"#F0F0F0",lineHeight:1.3,marginBottom:4}}>{g.label}</div>
                              <div style={{fontSize:10,color:"#4A9D6E",lineHeight:1.3,marginBottom:8}}>{g.desc}</div>
                              <div style={{display:"inline-block",
                                background:"linear-gradient(90deg, #ff6ec4, #7873f5, #4ade80, #facc15)",
                                backgroundSize:"200% 200%",
                                animation:"holoShimmer 5s ease infinite",
                                borderRadius:99,padding:"2px 10px",
                                fontSize:9,fontWeight:900,color:"#0A0A14",letterSpacing:0.8}}>
                                CREDENTIAL
                              </div>
                            </div>
                          </div>
                        );
                      }

                      // ── YEARLY: year-stamped birthday/etc badges ──
                      if (g.renderType === "yearly") {
                        return (
                          <div key={g.key} style={{
                            borderRadius:16,
                            padding:"16px 10px",
                            textAlign:"center",
                            position:"relative",
                            overflow:"hidden",
                            display:"flex",flexDirection:"column",justifyContent:"center",
                            border:"2px solid #F472B6",
                            background:"linear-gradient(135deg, #12291D, #0E1F17, #183B4E)",
                            animation:"birthdayPulse 3s ease-in-out infinite",
                          }}>
                            {/* Big year stamp */}
                            {g.year && (
                              <div style={{position:"absolute",top:6,right:8,
                                fontSize:11,fontWeight:900,
                                color:"#FFD1E6",letterSpacing:1,
                                textShadow:"0 0 8px rgba(244,114,182,0.6)"}}>
                                {g.year}
                              </div>
                            )}
                            <div style={{fontSize:34,marginBottom:6}}><BadgeIcon image={g.image} emoji={g.emoji} size={34} imgSize={100} /></div>
                            <div style={{fontWeight:900,fontSize:12,color:"#FFE5F1",lineHeight:1.3,marginBottom:4}}>{g.label}</div>
                            <div style={{fontSize:10,color:"#F9A8D4",lineHeight:1.3,marginBottom:8}}>{g.desc}</div>
                            <div style={{display:"inline-block",
                              background:"rgba(244,114,182,0.25)",
                              borderRadius:99,padding:"2px 10px",
                              fontSize:9,fontWeight:900,color:"#FFD1E6",letterSpacing:0.8}}>
                              🎂 YEARLY
                            </div>
                          </div>
                        );
                      }

                      // ── PROGRESSION: tiered bronze/silver/gold/platinum/etc ──
                      // Rendered via the BadgeTile component (see components/BadgeTile.tsx)
                      // which adds per-category sigil patterns, tier ornamentation rings,
                      // continuous shimmer, and orbiting sparkles on high tiers.
                      // Wrapped in a button so tapping opens the pin-menu sheet.
                      return (
                        <div key={g.key} style={{ position: "relative", display: "grid" }}>
                          {g.badge_row_id && (
                            <button
                              aria-label="Pin options"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPinMenuFor({
                                  badgeRowId: g.badge_row_id!,
                                  currentSlot: g.pin_slot ?? null,
                                  label: g.label,
                                });
                              }}
                              style={{
                                position: "absolute", top: 6, right: 6, zIndex: 5,
                                width: 26, height: 26, borderRadius: 999,
                                background: g.pin_slot != null ? "#1F5F3F" : "rgba(0,0,0,0.55)",
                                border: "none", color: "#fff",
                                cursor: "pointer", fontSize: 13, lineHeight: 1,
                                display: "flex", alignItems: "center", justifyContent: "center",
                              }}
                            >{g.pin_slot != null ? "📌" : "⋯"}</button>
                          )}
                          <BadgeTile
                            tier={g.tier ?? 1}
                            emoji={g.emoji}
                            image={g.image}
                            label={g.label}
                            desc={g.desc}
                            category={g.category}
                            earnedCount={g.earnedCount}
                            maxTier={g.maxTier}
                            progress={
                              g.currentValue !== undefined && g.progressLabel
                                ? {
                                    current: g.currentValue,
                                    next: g.nextThreshold ?? null,
                                    label: g.progressLabel,
                                    isMaxed: g.isMaxed ?? false,
                                  }
                                : undefined
                            }
                          />
                        </div>
                      );
                    })()} /></div>)}
                    {/* Fill out the last shelf so it runs the full width */}
                    {Array.from({ length: (((isMobile ? 3 : 4) - (grouped.length % (isMobile ? 3 : 4))) % (isMobile ? 3 : 4)) }).map((_, i) =>
                      <div key={`shelf-pad-${i}`} style={{borderBottom:"6px solid #1E2A23"}} />)}
                    {/* Group-challenge completions are intentionally NOT shown
                        here — those belong on the group page, not the personal
                        profile's fitness badges. */}
                  </div>
                )
              )}

              {badgesTab === "rivals" && (
                rivalryCount === 0 ? (
                  <div style={{textAlign:"center",padding:"60px 20px",color:C.sub}}>
                    <div style={{fontSize:40,marginBottom:12}}>⚔️</div>
                    <div style={{fontWeight:700,fontSize:15,color:C.text,marginBottom:6}}>No rival badges yet</div>
                    <div style={{fontSize:13}}>Badges earned in 1v1 rivalries will show here. One person per badge per rivalry.</div>
                  </div>
                ) : (
                  <div style={{display:"flex",flexDirection:"column",gap:10}}>
                    {rivalryBadges.map(rb => {
                      // Rivalry badges use a fixed crimson/purple style (from the rivals page catalog)
                      return (
                        <div key={rb.id} style={{
                          borderRadius:16,
                          padding:"14px 16px",
                          border:"1.5px solid #B91C1C",
                          background:"linear-gradient(135deg,#1A0000,#3B0A0A)",
                          boxShadow:"0 0 16px rgba(239,68,68,0.3)",
                          display:"flex",alignItems:"center",gap:14,
                        }}>
                          <div style={{
                            width:48,height:48,borderRadius:12,flexShrink:0,
                            background:"rgba(239,68,68,0.15)",
                            border:"1px solid rgba(239,68,68,0.4)",
                            display:"flex",alignItems:"center",justifyContent:"center",
                            fontSize:22,
                          }}>
                            {rivalryBadgeEmoji(rb.badge_key)}
                          </div>
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{fontWeight:900,fontSize:13,color:"#FCA5A5",marginBottom:2}}>
                              {rivalryBadgeLabel(rb.badge_key)}
                            </div>
                            <div style={{fontSize:11,color:"#9CA3AF",marginBottom:3,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>
                              vs {rb.opponent_name} · {rb.category}
                            </div>
                            <div style={{fontSize:10,color:"#6B7280"}}>
                              {new Date(rb.earned_at).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* Customizations Modal — shows unlocked rewards across all 6 levels */}
      {showCustomizations && (() => {
        const userLvl = progressInfo?.level ?? 1;
        // ── Cosmetic Level Rewards ──────────────────────────────────────────
        // Themed metal/gem progression — each tier unlocks a visual effect on
        // the profile UI (avatar ring, name treatment, or activity cards).
        // Effects are gated on `userLvl >= reward.level` and applied via
        // conditional CSS classes throughout this component.
        // The level 3 "animated avatar ring" is the closest the app gets to
        // your "Harry Potter moving picture" idea — a slow rotating gradient.
        const REWARDS: Array<{ level: number; title: string; desc: string; emoji: string; preview: string; color: string }> = [
          { level: 2, title: "Bronze Tier",    desc: "Bronze-tinted glow on activity log cards. Your first metal.",                                emoji: "🥉", preview: "bronze",  color: "#CD7F32" },
          { level: 3, title: "Silver Halo",    desc: "Animated silver ring orbits your profile picture — a gentle motion that catches the eye.",  emoji: "🥈", preview: "silver",  color: "#C0C0C0" },
          { level: 4, title: "Golden Glow",    desc: "Warm gold shimmer sweeps across your name and activity cards.",                              emoji: "🥇", preview: "gold",    color: "#FFD700" },
          { level: 5, title: "Emerald Shine",  desc: "Emerald-green light pulses through your activity cards. Rare territory.",                    emoji: "💚", preview: "emerald", color: "#10B981" },
          { level: 6, title: "Diamond Crown",  desc: "MAX. Diamond shimmer on cards + holographic name — the Livelee elite mark.",                emoji: "💎", preview: "diamond", color: "#67E8F9" },
        ];
        return (
          <div onClick={() => { setShowCustomizations(false); setCustomizationDetail(null); }}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.88)", zIndex: 300, display: "flex", alignItems: "flex-end", justifyContent: "center" }}
          >
            <div onClick={(e) => e.stopPropagation()}
              style={{ background: "#0E1311", borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: "20px 20px 32px", width: "100%", maxWidth: 540, maxHeight: "85vh", overflowY: "auto", border: "1px solid #1B231E" }}
            >
              {/* Drag handle */}
              <div style={{ width: 40, height: 4, background: "#1B231E", borderRadius: 99, margin: "0 auto 16px" }} />

              {/* Header */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                <div>
                  <div style={{ fontWeight: 900, fontSize: 22, color: C.text }}>✨ Customizations</div>
                  <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Auto-applied as you level up.</div>
                </div>
                <button onClick={() => setShowCustomizations(false)} style={{ width: 36, height: 36, borderRadius: "50%", background: "rgba(255,255,255,0.10)", border: "none", color: "#fff", fontSize: 20, cursor: "pointer", lineHeight: 1 }}>x</button>
              </div>

              {/* Detail view */}
              {customizationDetail !== null ? (() => {
                const reward = REWARDS.find(r => r.level === customizationDetail);
                if (!reward) return null;
                const unlocked = userLvl >= reward.level;
                return (
                  <div>
                    <button onClick={() => setCustomizationDetail(null)} style={{ background: "none", border: "none", color: "#4A9D6E", fontSize: 13, fontWeight: 700, padding: 0, marginBottom: 16, cursor: "pointer" }}>
                      ← Back to all rewards
                    </button>
                    <div style={{ background: unlocked ? `linear-gradient(135deg, ${reward.color}33, ${reward.color}11)` : "rgba(255,255,255,0.04)", borderRadius: 18, padding: 24, border: `1.5px solid ${unlocked ? reward.color : "#1B231E"}`, marginBottom: 16 }}>
                      <div style={{ fontSize: 48, textAlign: "center", marginBottom: 12 }}>{reward.emoji}</div>
                      <div style={{ fontWeight: 900, fontSize: 20, color: C.text, textAlign: "center", marginBottom: 6 }}>{reward.title}</div>
                      <div style={{ fontSize: 13, color: C.sub, textAlign: "center", marginBottom: 16 }}>Unlocks at Level {reward.level}</div>
                      <div style={{ fontSize: 14, color: C.text, lineHeight: 1.6, textAlign: "center" }}>{reward.desc}</div>
                    </div>
                    {unlocked ? (
                      <div style={{ background: "rgba(16,185,129,0.12)", border: "1.5px solid #10B981", borderRadius: 14, padding: "14px 18px", textAlign: "center" }}>
                        <div style={{ fontSize: 14, fontWeight: 800, color: "#34D399" }}>✓ Unlocked & active</div>
                      </div>
                    ) : (
                      <div style={{ background: "rgba(255,255,255,0.04)", border: "1.5px solid #1B231E", borderRadius: 14, padding: "14px 18px", textAlign: "center" }}>
                        <div style={{ fontSize: 14, fontWeight: 800, color: "#9CA3AF" }}>🔒 Reach Level {reward.level} to unlock</div>
                      </div>
                    )}
                  </div>
                );
              })() : (
                /* List view */
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {REWARDS.map(reward => {
                    const unlocked = userLvl >= reward.level;
                    return (
                      <button key={reward.level} onClick={() => setCustomizationDetail(reward.level)}
                        style={{
                          display: "flex", alignItems: "center", gap: 14, padding: "14px 16px",
                          background: unlocked ? `linear-gradient(135deg, ${reward.color}1F, ${reward.color}0A)` : "rgba(255,255,255,0.03)",
                          border: `1.5px solid ${unlocked ? reward.color : "#1B231E"}`,
                          borderRadius: 14, cursor: "pointer", textAlign: "left" as const,
                          opacity: unlocked ? 1 : 0.65,
                        }}
                      >
                        <div style={{ fontSize: 28, flexShrink: 0, filter: unlocked ? "none" : "grayscale(100%)" }}>{reward.emoji}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 2 }}>
                            <div style={{ fontWeight: 800, fontSize: 14, color: C.text }}>{reward.title}</div>
                            <div style={{ fontSize: 10, fontWeight: 700, color: unlocked ? reward.color : "#6B7280", padding: "2px 7px", borderRadius: 99, background: unlocked ? `${reward.color}22` : "rgba(255,255,255,0.06)" }}>
                              LVL {reward.level}
                            </div>
                          </div>
                          <div style={{ fontSize: 12, color: C.sub, lineHeight: 1.4 }}>{reward.desc}</div>
                        </div>
                        <div style={{ fontSize: 16, color: unlocked ? "#10B981" : "#6B7280", flexShrink: 0 }}>
                          {unlocked ? "✓" : "🔒"}
                        </div>
                      </button>
                    );
                  })}
                  <div style={{ fontSize: 11, color: C.sub, textAlign: "center", marginTop: 8, lineHeight: 1.5 }}>
                    More cosmetic rewards coming soon.<br/>
                    Got an idea? Send feedback from Settings.
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Level Progress Modal — v2 (6-level XP + challenges system) */}
      {showLevelModal && progressInfo && counterData && (
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.85)",zIndex:300,
          display:"flex",alignItems:"flex-end",justifyContent:"center"}}
          onClick={e=>{if(e.target===e.currentTarget)setShowLevelModal(false);}}>
          <div style={{background:"#111118",borderRadius:"24px 24px 0 0",width:"100%",
            maxWidth:560,maxHeight:"85vh",overflowY:"auto",padding:"24px 20px 48px"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
              <div style={{fontWeight:900,fontSize:22,color:"#F0F0F0"}}>⚡ Your Level</div>
              <button onClick={()=>setShowLevelModal(false)} style={{background:"none",border:"none",
                color:"#6B7280",fontSize:26,cursor:"pointer",lineHeight:1}}>×</button>
            </div>

            {/* ── Current level + XP bar ─────────────────────────────────── */}
            {(() => {
              const lvlColors = LEVEL_COLORS[progressInfo.level];
              const xpNeeded = progressInfo.xpNeeded;
              return (
                <div style={{
                  background: `linear-gradient(135deg, ${lvlColors.badge}, #0E1311)`,
                  borderRadius: 16, padding: "20px",
                  border: `1px solid ${lvlColors.border}`,
                  marginBottom: 18, textAlign: "center" as const,
                  boxShadow: `0 0 32px ${lvlColors.glow}`,
                }}>
                  <div style={{fontSize:13,color:"#9CA3AF",fontWeight:700,letterSpacing:"0.08em",textTransform:"uppercase" as const}}>Current Level</div>
                  <div style={{fontSize:54,fontWeight:900,color:"#4A9D6E",lineHeight:1,marginTop:4}}>
                    {progressInfo.level}
                  </div>
                  {progressInfo.isMaxLevel ? (
                    <div style={{marginTop:12,fontSize:14,fontWeight:800,color:lvlColors.badgeText}}>
                      💀 MAX LEVEL — Legendary Status
                    </div>
                  ) : (
                    <>
                      <div style={{margin:"14px 0 6px",height:10,borderRadius:99,background:"rgba(255,255,255,0.08)",overflow:"hidden"}}>
                        <div style={{height:"100%",borderRadius:99,background:lvlColors.accent,
                          width:`${progressInfo.xpPercent}%`,transition:"width 0.5s ease"}}/>
                      </div>
                      <div style={{fontSize:13,color:"#F0F0F0",fontWeight:700}}>
                        {progressInfo.xpInLevel} <span style={{color:"#9CA3AF",fontWeight:600}}>/ {xpNeeded} XP</span>
                      </div>
                      <div style={{fontSize:11,color:"#6B7280",marginTop:2}}>toward Level {progressInfo.level + 1}</div>
                      {progressInfo.readyToLevelUp && (
                        <div style={{marginTop:10,padding:"8px 12px",background:"rgba(16,185,129,0.15)",
                          border:"1px solid #10B981",borderRadius:10,fontSize:12,color:"#10B981",fontWeight:800}}>
                          ✨ Ready to level up!
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            {/* ── How to earn XP ─────────────────────────────────────────── */}
            <div style={{background:"#161D19",borderRadius:14,padding:"14px 16px",
              border:"1px solid #1B231E",marginBottom:18}}>
              <div style={{fontWeight:800,fontSize:13,color:"#F0F0F0",marginBottom:10}}>
                🎯 How to earn XP
              </div>
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6}}>
                {XP_CATEGORIES.map(cat => {
                  const done = todayXpCategories.has(cat.key);
                  return (
                    <div key={cat.key} style={{
                      display:"flex",justifyContent:"space-between",alignItems:"center",
                      padding:"7px 10px",
                      background: done ? "linear-gradient(135deg, rgba(46,125,84,0.45), rgba(74,157,110,0.30))" : "#0E1311",
                      borderRadius:8,
                      border: done ? "1px solid #4A9D6E" : "1px solid #1B231E",
                      boxShadow: done ? "0 0 8px rgba(74,157,110,0.35)" : "none",
                      transition: "all 0.2s",
                    }}>
                      <span style={{fontSize:12,color:"#F0F0F0",fontWeight:done?700:400}}>
                        {cat.icon} {cat.label} {done && <span style={{fontSize:11,marginLeft:4}}>✓</span>}
                      </span>
                      <span style={{fontSize:11,fontWeight:800,color:done?"#FFFFFF":"#4A9D6E"}}>+{cat.xp}</span>
                    </div>
                  );
                })}
              </div>
              <div style={{fontSize:10,color:"#6B7280",marginTop:8,textAlign:"center" as const}}>
                Max 3 XP per category per day · 15 XP/day max · XP resets on level up
              </div>
            </div>

            {/* ── Level navigator (1-6) ──────────────────────────────────── */}
            <div style={{fontWeight:800,fontSize:13,color:"#9CA3AF",marginBottom:8,letterSpacing:"0.06em",textTransform:"uppercase" as const}}>
              Level Breakdown
            </div>
            <div style={{display:"flex",gap:6,marginBottom:14,flexWrap:"wrap" as const}}>
              {([1,2,3,4,5,6] as Level[]).map(lvl => {
                const isCurrent = lvl === progressInfo.level;
                const isComplete = lvl < progressInfo.level;
                const isSelected = lvl === modalSelectedLevel;
                const lvlColors = LEVEL_COLORS[lvl];
                return (
                  <button key={lvl} onClick={()=>setModalSelectedLevel(lvl)} style={{
                    flex:"1 0 auto",minWidth:50,padding:"10px 4px",borderRadius:10,cursor:"pointer",
                    background: isSelected ? lvlColors.badge : "#0E1311",
                    border: `2px solid ${isSelected ? lvlColors.accent : isCurrent ? lvlColors.accent : "#1B231E"}`,
                    color: isSelected ? lvlColors.accent : isCurrent ? lvlColors.accent : "#9CA3AF",
                    fontSize:14, fontWeight:900, position:"relative" as const,
                    transition: "all 0.15s",
                  }}>
                    {lvl}
                    {isComplete && (
                      <div style={{position:"absolute" as const,top:2,right:4,fontSize:9,color:"#10B981"}}>✓</div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* ── Selected level details ─────────────────────────────────── */}
            {modalSelectedLevel && (() => {
              const sel = modalSelectedLevel;
              const isPureXp = sel <= 2;
              const xpForReachingThis = sel === 1 ? 0 : (XP_FOR_NEXT[(sel - 1) as Level] ?? 0);
              const challenges = sel >= 3 && sel <= 6 ? LEVEL_CHALLENGES[sel as 3|4|5|6] : [];
              const showLiveProgress = sel === progressInfo.level + 1; // only "next level" gets live data
              const lvlColors = LEVEL_COLORS[sel];
              const reached = sel <= progressInfo.level;
              return (
                <div style={{background:"#0E1311",borderRadius:14,padding:"16px",
                  border:`1.5px solid ${lvlColors.border}`,marginBottom:8}}>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:10}}>
                    <div style={{fontWeight:900,fontSize:16,color:"#4A9D6E"}}>
                      Level {sel} {sel === 6 && "— MAX"}
                    </div>
                    {reached ? (
                      <div style={{padding:"3px 10px",borderRadius:99,background:"rgba(16,185,129,0.15)",
                        color:"#10B981",fontSize:10,fontWeight:800,letterSpacing:"0.05em"}}>REACHED</div>
                    ) : showLiveProgress ? (
                      <div style={{padding:"3px 10px",borderRadius:99,background:lvlColors.badge,
                        color:"#4A9D6E",fontSize:10,fontWeight:800,letterSpacing:"0.05em"}}>NEXT UP</div>
                    ) : (
                      <div style={{padding:"3px 10px",borderRadius:99,background:"#161D19",
                        color:"#6B7280",fontSize:10,fontWeight:800,letterSpacing:"0.05em"}}>LOCKED</div>
                    )}
                  </div>

                  {sel === 1 && (
                    <div style={{fontSize:12,color:"#9CA3AF",lineHeight:1.5}}>
                      Starting level. Earn 36 XP to reach Level 2.
                    </div>
                  )}
                  {sel === 2 && (
                    <div style={{fontSize:12,color:"#9CA3AF",lineHeight:1.5}}>
                      Need <strong style={{color:"#F0F0F0"}}>60 XP</strong> from Level 2 to advance to Level 3.
                      No challenges yet — pure XP.
                    </div>
                  )}
                  {sel >= 3 && (
                    <>
                      <div style={{fontSize:12,color:"#9CA3AF",marginBottom:12,lineHeight:1.5}}>
                        Need <strong style={{color:"#F0F0F0"}}>{xpForReachingThis} XP</strong> from Level {sel - 1}{" "}
                        AND complete all challenges below:
                      </div>
                      <div style={{display:"flex",flexDirection:"column" as const,gap:6}}>
                        {challenges.map(ch => {
                          // Show live progress only for the level user is currently working toward
                          const live = showLiveProgress && counterData ? ch.progress(counterData) : null;
                          const have = live?.have ?? 0;
                          const need = live?.need ?? 1;
                          const complete = live ? have >= need : false;
                          return (
                            <div key={ch.key} style={{
                              display:"flex",alignItems:"center",gap:10,
                              padding:"9px 12px",
                              background: complete ? "rgba(16,185,129,0.1)" : "#161D19",
                              border: `1px solid ${complete ? "#10B981" : "#1B231E"}`,
                              borderRadius:10,
                            }}>
                              <div style={{
                                width:22,height:22,borderRadius:"50%",flexShrink:0,
                                display:"flex",alignItems:"center",justifyContent:"center",
                                background: complete ? "#10B981" : "#1B231E",
                                color: complete ? "#0E1311" : "#9CA3AF",
                                fontSize:11, fontWeight:900,
                              }}>{complete ? "✓" : ch.icon}</div>
                              <div style={{flex:1,minWidth:0}}>
                                <div style={{fontSize:12,fontWeight:700,color:"#F0F0F0"}}>{ch.label}</div>
                                {live && (
                                  <div style={{marginTop:3,height:4,borderRadius:99,background:"rgba(255,255,255,0.05)",overflow:"hidden"}}>
                                    <div style={{
                                      height:"100%",borderRadius:99,
                                      background: complete ? "#10B981" : lvlColors.accent,
                                      width: `${Math.min(100, Math.round((have/need)*100))}%`,
                                      transition:"width 0.5s ease",
                                    }}/>
                                  </div>
                                )}
                              </div>
                              {live && (
                                <div style={{flexShrink:0,fontSize:11,fontWeight:800,
                                  color: complete ? "#10B981" : "#4A9D6E",fontVariantNumeric:"tabular-nums" as any}}>
                                  {have}/{need}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {editProfile && (
        <div style={{position:"fixed",inset:0,zIndex:9998,background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
          <div style={{background:C.white,borderRadius:28,padding:32,width:"100%",maxWidth:440,boxShadow:"0 20px 60px rgba(0,0,0,0.15)",maxHeight:"90vh",overflowY:"auto"}}>
            <div style={{fontWeight:900,fontSize:22,color:C.text,marginBottom:20}}>Edit Profile</div>
            <input style={inputStyle} value={profile.name} onChange={e=>setProfile(p=>({...p,name:e.target.value}))} placeholder="Full Name"/>
            <input style={inputStyle} value={profile.username} onChange={e=>setProfile(p=>({...p,username:e.target.value}))} placeholder="Username"/>
            <textarea style={{...inputStyle,resize:"none"}} rows={3} value={profile.bio} onChange={e=>setProfile(p=>({...p,bio:e.target.value}))} placeholder="Bio"/>
            <input style={inputStyle} value={profile.city} onChange={e=>setProfile(p=>({...p,city:e.target.value}))} placeholder="City (e.g. Las Vegas, NV)"/>
            {(viewProfile as any)?.account_type === 'business' && (
              <>
                <input style={inputStyle} value={(viewProfile as any)?.business_name || ''} readOnly placeholder="Business Name" />
                <input style={inputStyle} value={(viewProfile as any)?.business_website || ''} readOnly placeholder="Website URL" />
              </>
            )}
            <div style={{display:"flex",gap:12,marginTop:8}}>
              <button onClick={()=>setEditProfile(false)} style={{flex:1,padding:"13px 0",borderRadius:14,border:`2px solid ${C.purpleMid}`,background:"#0E1311",color:C.sub,fontWeight:700,cursor:"pointer"}}>Cancel</button>
              <button onClick={async()=>{
                if(!user)return;
                await supabase.from('users').update({full_name:profile.name,username:profile.username,bio:profile.bio,city:profile.city} as any).eq('id',user.id);
                await refreshProfile();
                setEditProfile(false);
              }} style={{flex:1,padding:"13px 0",borderRadius:14,border:"none",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:C.white,fontWeight:900,cursor:"pointer"}}>Save</button>
            </div>
          </div>
        </div>
      )}

      {highlightLb && (
        <Lightbox
          src={highlightLb}
          photos={feedPhotos}
          onChange={(s) => setHighlightLb(s)}
          onClose={() => setHighlightLb(null)}
          canDelete={isOwn}
          onDelete={deletePhotoPost}
        />
      )}

      {showAllPhotos && (
        <AllPhotosModal
          photos={feedPhotos}
          onClose={() => setShowAllPhotos(false)}
          onSelectPhoto={(p) => setHighlightLb(p)}
        />
      )}

      {showTaggedPosts && user && (
        <TaggedPostsModal
          userId={viewUserId}
          displayName={profile.name || (isOwn ? (user?.email || "You") : (profile.username || "User"))}
          isOwnProfile={isOwn}
          onClose={() => setShowTaggedPosts(false)}
        />
      )}

      <div className="profile-outer" style={{maxWidth:1200,padding:"20px 24px 32px",margin:"0 auto"}}>

        {/* First week: one part of the app per day (only for new accounts) */}
        {isOwn && user && <FirstWeekGuide userId={user.id} createdAt={(user as any).created_at} />}

        {/* Get-started checklist — owner-only, disappears once everything's done */}
        {isOwn && user && (
          <GetStartedChecklist
            userId={user.id}
            onAction={(key) => {
              if (key === "profile") setEditProfile(true);
              else if (key === "goal") setShowGoalCreate(true);
              else if (key === "device") router.push("/settings");
              else if (key === "workout") router.push("/post?openBuilder=1");
              else if (key === "follow") router.push("/discover");
              else if (key === "group") router.push("/connect");
            }}
          />
        )}

        {/* Profile header */}
        <div className="profile-header-wrap" style={{display:"flex",gap:isMobile?16:32,alignItems:isMobile?"flex-start":"center",flexWrap:"wrap",marginBottom:28}}>
          {/* Avatar */}
          {/* Desktop-only nudge: shifted left/down to improve visual balance
              with the banner. Mobile centering is unchanged.
              Children stack with alignItems: "center" so name/handle/city
              text sits centered under the round profile photo. */}
          <div className="profile-avatar-col" style={{display:"flex",flexDirection:"column",alignItems:"center",gap:8,flexShrink:0,width:avatarSize,marginLeft:0,marginTop:0}}>
            {/* Silver halo wrap — slow rotating conic-gradient ring around the
                avatar at Level 3+. Adds the "moving picture" magic without
                requiring video uploads. Wrap is conditional so lower-level
                users see a clean avatar with no extra padding. */}
            <div className={(progressInfo?.level ?? 1) >= 3 ? "tier-silver-avatar-wrap" : ""} style={{
              position:"relative",
              cursor:avatarRepositionMode?"ns-resize":"default",
              userSelect:"none",
            }}
              onMouseDown={handleAvatarMouseDown}
              onMouseMove={handleAvatarMouseMove}
              onMouseUp={handleAvatarMouseUp}
              onMouseLeave={handleAvatarMouseUp}
            >
              <TierFrame tier={userTier} size={avatarSize}>
              {avatarVideoUrl ? (
                // Video avatar — autoPlay/muted/playsInline. No `loop`:
                // the 10-second replay cycle is driven by a setInterval
                // effect above so there's a pause between plays
                // (Joey: "I want it to loop every 20 seconds").
                // Muted is required for iOS autoplay. Poster fallback
                // is the still avatar_url which displays while the
                // video buffers and on connections where video fails.
                <video
                  ref={avatarVideoRef}
                  src={avatarVideoUrl}
                  poster={profileImg || undefined}
                  autoPlay
                  muted
                  playsInline
                  preload="metadata"
                  style={{
                    width: avatarSize, height: avatarSize, borderRadius: "50%",
                    objectFit: "cover",
                    objectPosition: `center ${avatarPosition}%`,
                    transform: `scale(${avatarScale / 100})`,
                    transformOrigin: "center center",
                    display: "block",
                    pointerEvents: "none",
                    transition: avatarDragState ? "none" : "transform 0.1s, object-position 0.1s",
                  }}
                />
              ) : profileImg
                ? <img src={ImagePresets.full(profileImg)} loading="lazy" decoding="async" style={{width:avatarSize,height:avatarSize,borderRadius:"50%",objectFit:"cover",objectPosition:`center ${avatarPosition}%`,transform:`scale(${avatarScale/100})`,transformOrigin:"center center",display:"block",pointerEvents:"none",transition:avatarDragState?"none":"transform 0.1s, object-position 0.1s"}} alt="Profile"/>
                : <div style={{width:avatarSize,height:avatarSize,borderRadius:"50%",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:avatarSize<140?38:58,fontWeight:900,color:"#fff"}}>{profile.name[0]}</div>}
              </TierFrame>
              {/* When no image, make whole circle a label. accept now
                  includes video so users can upload a Live Photo /MOV/
                  short MP4 directly. */}
              {isOwn && !profileImg && !avatarVideoUrl && !avatarRepositionMode && (
                <label style={{position:"absolute",inset:0,borderRadius:"50%",cursor:"pointer",zIndex:5,display:"flex",alignItems:"center",justifyContent:"center"}}>
                  <input type="file" accept="image/*,video/*" style={{display:"none"}} onChange={e=>loadImg(e,setAvatar,user?{bucket:'avatars',path:`${user.id}/avatar.jpg`,dbField:'avatar_url'}:undefined)}/>
                  <span style={{fontSize:13}}>📷</span>
                </label>
              )}
              {/* Camera button always visible at bottom right when not repositioning.
                  isOwn-gated: visitors must never see edit controls on someone
                  else's profile. */}
              {isOwn && !avatarRepositionMode && (
                <label style={{position:"absolute",bottom:8,right:8,width:32,height:32,borderRadius:"50%",background:"#1F5F3F",display:"flex",alignItems:"center",justifyContent:"center",fontSize:14,cursor:"pointer",zIndex:10,boxShadow:"0 2px 8px rgba(0,0,0,0.4)"}}>
                  📷
                  <input type="file" accept="image/*,video/*" style={{display:"none"}} onChange={e=>loadImg(e,setAvatar,user?{bucket:'avatars',path:`${user.id}/avatar.jpg`,dbField:'avatar_url'}:undefined)}/>
                </label>
              )}
              {/* Reposition button — show when image exists and not in reposition mode.
                  Hidden on mobile via .hide-on-mobile — touch UX will handle this differently later. */}
              {profileImg && !avatarRepositionMode && isOwn && (
                <button className="hide-on-mobile" onClick={e=>{e.preventDefault();setAvatarRepositionMode(true);}}
                  style={{position:"absolute",top:4,left:4,background:"rgba(0,0,0,0.55)",borderRadius:20,padding:"4px 10px",cursor:"pointer",border:"none",display:"flex",alignItems:"center",gap:4,zIndex:5}}>
                  <span style={{fontSize:11}}>↕</span>
                  <span style={{color:"#fff",fontSize:10,fontWeight:700}}>Reposition</span>
                </button>
              )}
              {/* Reposition mode controls — bottom of avatar circle. Slider
                  lives BELOW the avatar (in the column wrapper) so it
                  doesn't overlay the image. */}
              {avatarRepositionMode && (
                <div style={{position:"absolute",top:0,left:0,right:0,bottom:0,borderRadius:"50%",background:"rgba(0,0,0,0.15)",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"8px",zIndex:10,pointerEvents:"none"}}>
                  <div style={{background:"rgba(0,0,0,0.7)",borderRadius:20,padding:"4px 12px",color:"#fff",fontSize:10,fontWeight:700}}>↕ Drag to move</div>
                </div>
              )}
            </div>
            {/* Avatar zoom + save controls — outside the circle so the
                slider has room. Only shown in reposition mode. */}
            {avatarRepositionMode && (
              <div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:8,width:"100%",maxWidth:300}}>
                <div style={{background:"rgba(0,0,0,0.85)",borderRadius:20,padding:"6px 12px",display:"flex",alignItems:"center",gap:8,width:"100%"}}>
                  <button onClick={e=>{e.preventDefault();e.stopPropagation();setAvatarScale(s=>Math.max(100,s-10));}} style={{background:"transparent",border:"none",color:"#fff",fontSize:18,fontWeight:700,cursor:"pointer",padding:"0 4px",lineHeight:1}}>−</button>
                  <input type="range" min={100} max={300} step={1} value={avatarScale} onChange={e=>setAvatarScale(parseFloat(e.target.value))} onClick={e=>e.stopPropagation()} style={{flex:1,accentColor:"#1F5F3F"}}/>
                  <button onClick={e=>{e.preventDefault();e.stopPropagation();setAvatarScale(s=>Math.min(300,s+10));}} style={{background:"transparent",border:"none",color:"#fff",fontSize:18,fontWeight:700,cursor:"pointer",padding:"0 4px",lineHeight:1}}>+</button>
                  <span style={{color:"#fff",fontSize:10,fontWeight:700,minWidth:32,textAlign:"right"}}>{Math.round(avatarScale)}%</span>
                </div>
                <div style={{display:"flex",gap:6}}>
                  <button onClick={e=>{e.preventDefault();e.stopPropagation();setAvatarPosition(50);setAvatarScale(100);}} style={{background:"rgba(0,0,0,0.55)",borderRadius:20,padding:"5px 10px",border:"none",color:"#fff",fontWeight:700,fontSize:11,cursor:"pointer"}}>Reset</button>
                  <button onClick={e=>{e.preventDefault();e.stopPropagation();saveAvatarPosition();}} style={{background:"#1F5F3F",borderRadius:20,padding:"5px 12px",border:"none",color:"#fff",fontWeight:700,fontSize:11,cursor:"pointer"}}>✓ Save</button>
                  <button onClick={e=>{e.preventDefault();e.stopPropagation();setAvatarRepositionMode(false);setAvatarDragState(null);}} style={{background:"rgba(0,0,0,0.55)",borderRadius:20,padding:"5px 12px",border:"none",color:"#fff",fontWeight:700,fontSize:11,cursor:"pointer"}}>Cancel</button>
                </div>
              </div>
            )}
            <div style={{textAlign:"center",width:"100%"}}>
              {/* Profile name with tier treatments. L4 Gold gets a shimmering
                  gold gradient. L6 Diamond gets a holographic chrome effect.
                  L1-L3 + L5 use the plain white text. The CSS classes apply
                  background-clip text fill — the actual text content stays
                  the user's name. */}
              {(() => {
                const lvl = progressInfo?.level ?? 1;
                const nameClass =
                  lvl >= 6 ? "tier-diamond-name" :
                  lvl >= 4 ? "tier-gold-name"   : "";
                return (
                  <div className={nameClass} style={{fontWeight:900,fontSize:isMobile?18:28,color:C.text,marginBottom:isMobile?2:4,lineHeight:1.15}}>
                    {profile.name}
                  </div>
                );
              })()}
              {profile.username && (
                <div style={{fontWeight:600,fontSize:isMobile?13:17,color:C.sub,marginBottom:6}}>@{profile.username}</div>
              )}
              {/* LEVEL pill removed — already shown in floating XP badge */}
              {profile.city && (
                <div style={{fontSize:isMobile?12:16,color:C.sub,marginTop:isMobile?6:8}}>📍 {profile.city}</div>
              )}

              {(viewProfile as any)?.account_type === 'business' && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, justifyContent: "center" }}>
                  <span style={{ background: "#1A2A1A", color: "#4A9D6E", fontSize: 11, fontWeight: 800, padding: "3px 10px", borderRadius: 99, border: "1px solid #2A3A2A" }}>
                    🏢 {(viewProfile as any)?.business_type || 'Business'}
                  </span>
                  {(viewProfile as any)?.business_website && (
                    <a href={(viewProfile as any)?.business_website} target="_blank" rel="noopener noreferrer"
                      style={{ background: "#1A2A1A", color: "#4A9D6E", fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 99, border: "1px solid #2A3A2A", textDecoration: "none" }}>
                      🔗 Website
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Banner + stats */}
          <div className="profile-banner-block" style={{flex:1,minWidth:220}}>
            <div
              className="profile-banner-label"
              style={{width:"100%",height:isMobile?320:avatarSize,borderRadius:26,overflow:"hidden",position:"relative",marginBottom:14,background:bannerImg?"transparent":`linear-gradient(135deg,${C.purple},#C9E8D8)`,border:`2px solid ${repositionMode?"#F5A623":C.purpleMid}`,display:"flex",alignItems:"center",justifyContent:"center",cursor:repositionMode?"ns-resize":"default",userSelect:"none"}}
              onMouseEnter={()=>setBannerHovered(true)}
              onMouseLeave={()=>{ setBannerHovered(false); setDragState(null); }}
              onMouseDown={handleBannerMouseDown}
              onMouseMove={handleBannerMouseMove}
              onMouseUp={handleBannerMouseUp}
              onTouchStart={e=>{ if(!repositionMode)return; setDragState({startY:e.touches[0].clientY,startPos:bannerPosition}); }}
              onTouchMove={handleBannerTouchMove}
              onTouchEnd={()=>setDragState(null)}
            >
              {bannerImg
                ? <img src={ImagePresets.full(bannerImg)} loading="lazy" decoding="async" style={{width:"100%",height:"100%",objectFit:"cover",objectPosition:`center ${bannerPosition}%`,transform:`scale(${bannerScale/100})`,transformOrigin:"center center",transition:dragState?"none":"transform 0.1s, object-position 0.1s",pointerEvents:"none"}} alt="Banner"/>
                : <span style={{fontWeight:900,fontSize:17,color:"rgba(255,255,255,0.7)"}}>{isOwn ? "📷 Tap to add Banner" : ""}</span>}
              {/* Reposition button — show on hover or when in reposition mode.
                  Hidden on mobile via .hide-on-mobile (touch UX later). */}
              {bannerImg && !repositionMode && isOwn && (
                <button
                  className="hide-on-mobile"
                  onClick={e=>{e.preventDefault();setRepositionMode(true);}}
                  style={{position:"absolute",top:10,left:10,background:"rgba(0,0,0,0.55)",borderRadius:20,padding:"5px 12px",cursor:"pointer",border:"none",display:"flex",alignItems:"center",gap:6,zIndex:5}}
                >
                  <span style={{fontSize:12}}>↕</span>
                  <span style={{color:"#fff",fontSize:11,fontWeight:700}}>Reposition</span>
                </button>
              )}
              {/* Reposition mode controls */}
              {repositionMode && (
                <div style={{position:"absolute",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.15)",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"space-between",padding:"10px 12px",zIndex:10,pointerEvents:"none"}}>
                  <div style={{background:"rgba(0,0,0,0.65)",borderRadius:20,padding:"4px 14px",color:"#fff",fontSize:11,fontWeight:700}}>↕ Drag to reposition</div>
                  <div style={{display:"flex",flexDirection:"column",gap:8,alignItems:"center",pointerEvents:"all",width:"100%",maxWidth:360}}>
                    {/* Zoom slider — 100% to 300%. Click increments via the
                        − / + buttons for precise control. */}
                    <div style={{background:"rgba(0,0,0,0.65)",borderRadius:20,padding:"6px 12px",display:"flex",alignItems:"center",gap:10,width:"100%"}}>
                      <button onClick={e=>{e.preventDefault();e.stopPropagation();setBannerScale(s=>Math.max(100,s-10));}} style={{background:"transparent",border:"none",color:"#fff",fontSize:18,fontWeight:700,cursor:"pointer",padding:"0 6px",lineHeight:1}}>−</button>
                      <input type="range" min={100} max={300} step={1} value={bannerScale} onChange={e=>setBannerScale(parseFloat(e.target.value))} onClick={e=>e.stopPropagation()} style={{flex:1,accentColor:"#1F5F3F"}}/>
                      <button onClick={e=>{e.preventDefault();e.stopPropagation();setBannerScale(s=>Math.min(300,s+10));}} style={{background:"transparent",border:"none",color:"#fff",fontSize:18,fontWeight:700,cursor:"pointer",padding:"0 6px",lineHeight:1}}>+</button>
                      <span style={{color:"#fff",fontSize:11,fontWeight:700,minWidth:36,textAlign:"right"}}>{Math.round(bannerScale)}%</span>
                    </div>
                    <div style={{display:"flex",gap:8}}>
                      <button onClick={e=>{e.preventDefault();e.stopPropagation();setBannerPosition(50);setBannerScale(100);}} style={{background:"rgba(0,0,0,0.55)",borderRadius:20,padding:"6px 12px",border:"none",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer"}}>Reset</button>
                      <button onClick={e=>{e.preventDefault();e.stopPropagation();saveBannerPosition();}} style={{background:"#1F5F3F",borderRadius:20,padding:"6px 16px",border:"none",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer"}}>✓ Save</button>
                      <button onClick={e=>{e.preventDefault();e.stopPropagation();setRepositionMode(false);setDragState(null);}} style={{background:"rgba(0,0,0,0.55)",borderRadius:20,padding:"6px 16px",border:"none",color:"#fff",fontWeight:700,fontSize:12,cursor:"pointer"}}>Done</button>
                    </div>
                  </div>
                </div>
              )}
              {/* Always-visible camera button overlay for banner (own profile only) */}
              {isOwn && !repositionMode && (
                <label style={{position:"absolute",bottom:10,right:10,background:"rgba(0,0,0,0.55)",borderRadius:20,padding:"6px 14px",cursor:"pointer",display:"flex",alignItems:"center",gap:6,zIndex:5}}>
                  <span style={{fontSize:16}}>📷</span>
                  <span style={{color:"#fff",fontSize:12,fontWeight:700}}>Change</span>
                  <input type="file" accept="image/*" style={{display:"none"}} onChange={e=>loadImg(e,setBanner,user?{bucket:'avatars',path:`${user.id}/banner.jpg`,dbField:'banner_url'}:undefined)}/>
                </label>
              )}
            </div>

            <div className="profile-stats-bio">
            {/* Bio — owners click it to edit in place; visitors just see the text. */}
            {bioEditing && isOwn ? (
              <div style={{ marginBottom:18, padding:"12px 14px", background:"#161D19", borderRadius:14, border:`1.5px solid ${C.purple}` }}>
                <textarea autoFocus value={bioDraft} maxLength={300} rows={3}
                  onChange={e=>setBioDraft(e.target.value)}
                  onKeyDown={e=>{ if (e.key === "Escape") setBioEditing(false); }}
                  placeholder="Say something about yourself…"
                  style={{ width:"100%", boxSizing:"border-box", resize:"vertical", background:"transparent", border:"none", outline:"none", color:C.text, fontSize:16, fontWeight:500, lineHeight:1.55, fontFamily:"inherit" }} />
                <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:6 }}>
                  <span style={{ flex:1, fontSize:11, color:C.sub }}>{bioDraft.length}/300</span>
                  <button onClick={()=>setBioEditing(false)} style={{ padding:"7px 14px", borderRadius:10, border:`1px solid #2A3A2A`, background:"transparent", color:C.sub, fontWeight:700, fontSize:13, cursor:"pointer" }}>Cancel</button>
                  <button disabled={bioSaving} onClick={async()=>{
                    if (!user) return;
                    setBioSaving(true);
                    const bio = bioDraft.trim();
                    const { error } = await (supabase as any).from('users').update({ bio }).eq('id', user.id);
                    setBioSaving(false);
                    if (error) { alert("Couldn't save your bio — please try again."); return; }
                    setProfile(p=>({...p, bio}));
                    setBioEditing(false);
                    refreshProfile?.();
                  }} style={{ padding:"7px 16px", borderRadius:10, border:"none", background:`linear-gradient(135deg,${C.purple},#4A9D6E)`, color:"#fff", fontWeight:800, fontSize:13, cursor:"pointer" }}>{bioSaving ? "Saving…" : "Save"}</button>
                </div>
              </div>
            ) : (profile.bio || isOwn) ? (
              <div
                className={isOwn ? "own-bio" : undefined}
                onClick={isOwn ? ()=>{ setBioDraft(profile.bio || ""); setBioEditing(true); } : undefined}
                title={isOwn ? "Click to edit your bio" : undefined}
                style={{
                  position:"relative",
                  fontSize:16,
                  fontWeight:500,
                  color: profile.bio ? C.text : C.sub,
                  fontStyle: profile.bio ? "normal" : "italic",
                  lineHeight:1.55,
                  marginBottom:18,
                  padding:"14px 16px 14px 20px",
                  background:"#161D19",
                  borderRadius:14,
                  borderLeft:`3px solid ${C.purple}`,
                  cursor: isOwn ? "text" : "default",
                }}>
                {profile.bio || "Add a bio — tap to write something about yourself"}
              </div>
            ) : null}

            {profileSong ? (
              <ProfileSongCard song={profileSong} isOwn={isOwn} autoPlay={!isOwn}
                onChange={() => setSongPickerOpen(true)}
                onRemove={() => { if (confirm("Remove your profile song?")) saveProfileSong(null); }} />
            ) : isOwn ? (
              <AddSongButton onClick={() => setSongPickerOpen(true)} />
            ) : null}
            {isOwn && <SongPickerSheet open={songPickerOpen} onClose={() => setSongPickerOpen(false)} onPick={(s) => saveProfileSong(s)} />}

            <div style={{display:"flex",alignItems:"stretch",gap:0,marginBottom:14,borderRadius:16,overflow:"hidden",border:"1px solid #2A3A2A"}}>
              {[
                {l:"Followers",v:viewProfile?.followers_count??0,onClick:()=>openSocialModal("followers")},
                {l:"Following",v:viewProfile?.following_count??0,onClick:()=>openSocialModal("following")},
              ].map((s,i)=>(
                <div key={s.l} onClick={s.onClick}
                  style={{flex:1,textAlign:"center",cursor:"pointer",padding:"14px 10px",background:"#111811",transition:"background 0.15s",position:"relative",borderLeft:i>0?"1px solid #2A3A2A":"none"}}
                  onMouseEnter={e=>{(e.currentTarget as HTMLDivElement).style.background="#1A2A1A"}}
                  onMouseLeave={e=>{(e.currentTarget as HTMLDivElement).style.background="#111811"}}>
                  <div style={{fontSize:26,fontWeight:900,color:"#4A9D6E",lineHeight:1,letterSpacing:-1}}>{s.v.toLocaleString()}</div>
                  <div style={{fontSize:11,color:C.sub,marginTop:4,fontWeight:600,textTransform:"uppercase",letterSpacing:0.8}}>{s.l}</div>
                </div>
              ))}
            </div>

            <div style={{display:"flex", gap:8, width:"100%"}}>
              {isOwn ? (
                <button onClick={()=>setEditProfile(true)} style={{padding:"11px 22px",borderRadius:14,border:`1.5px solid ${C.purple}`,background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:"#fff",fontWeight:800,fontSize:14,cursor:"pointer",flex:1,transition:"all 0.15s"}}
                  onMouseEnter={e=>{(e.currentTarget as HTMLButtonElement).style.filter="brightness(1.08)"}}
                  onMouseLeave={e=>{(e.currentTarget as HTMLButtonElement).style.filter="none"}}>
                  ✏️ Edit Profile
                </button>
              ) : (
                viewUserId && <FollowButton targetUserId={viewUserId} style={{borderRadius:14,padding:"11px 22px"}} />
              )}
              <button onClick={shareProfile} aria-label="Share profile" style={{
                padding:"11px 14px", borderRadius:14, border:`1.5px solid ${C.purple}`,
                background: "transparent", color: "#4A9D6E",
                fontWeight: 800, fontSize: 14, cursor: "pointer",
                flexShrink: 0, transition: "all 0.15s",
              }}>
                {profileShareCopied ? "✓ Copied" : "🔗 Share"}
              </button>
              {!isOwn && viewUserId && (
                <ProfileModerationMenu userId={viewUserId} name={viewProfile?.full_name || viewProfile?.username || "this person"} />
              )}
            </div>
            </div>{/* end profile-stats-bio */}
          </div>
        </div>

        {/* 3-column (desktop) / boxes (mobile — see components/ProfileTiles) */}
        <TileProvider mobile={true} wide={!isMobile} open={openTile} onClose={() => setOpenTile(null)}>
        {/* Boxes layout on every screen size now: one centered column. */}
        <div className="profile-layout" style={{display:"flex",flexDirection:"column"}}>

          {/* LEFT — Level, Customizations, boxes */}
          <div style={{paddingTop:isMobile?44:0}}>
            {/* Level progress card — v2 (6-level system) */}
            <button onClick={()=>setShowLevelModal(true)} style={{
              width:"100%",marginBottom:12,
              background: progressInfo
                ? `linear-gradient(135deg, ${LEVEL_COLORS[progressInfo.level].badge}, rgba(14,8,32,0.8))`
                : "rgba(46,125,84,0.10)",
              border: progressInfo
                ? `1.5px solid ${LEVEL_COLORS[progressInfo.level].border}`
                : "1.5px solid rgba(46,125,84,0.35)",
              borderRadius:16,padding:"14px 16px",cursor:"pointer",textAlign:"left" as const,
              boxShadow: progressInfo ? `0 0 16px ${LEVEL_COLORS[progressInfo.level].glow}` : "none",
            }}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                <div style={{fontWeight:800,fontSize:13,color:C.text}}>
                  ⚡ Level {progressInfo?.level ?? 1} Progress
                </div>
                <span style={{fontSize:11,fontWeight:700,
                  color: progressInfo ? LEVEL_COLORS[progressInfo.level].accent : "#4A9D6E"}}>
                  {progressInfo?.isMaxLevel ? "MAX" : `${progressInfo?.xpInLevel ?? 0}/${progressInfo?.xpNeeded ?? 36} XP`}
                </span>
              </div>
              <div style={{height:6,borderRadius:99,background:"rgba(255,255,255,0.08)",overflow:"hidden",marginBottom:6}}>
                <div style={{height:"100%",borderRadius:99,
                  background: progressInfo
                    ? `linear-gradient(90deg, ${LEVEL_COLORS[progressInfo.level].accent}, #4A9D6E)`
                    : "linear-gradient(90deg,#1F5F3F,#4A9D6E)",
                  width:`${progressInfo?.xpPercent ?? 0}%`,transition:"width 0.5s ease"}}/>
              </div>
              {progressInfo?.readyToLevelUp ? (
                <div style={{fontSize:10,color:"#10B981",fontWeight:800,textAlign:"center" as const}}>
                  ✨ Ready to level up — tap to confirm
                </div>
              ) : progressInfo?.isMaxLevel ? (
                <div style={{fontSize:10,color:LEVEL_COLORS[6].accent,fontWeight:700,textAlign:"center" as const}}>
                  MAX LEVEL ✦ Tap for details
                </div>
              ) : (
                <div style={{fontSize:10,color:C.sub,textAlign:"center" as const}}>
                  Tap to see what's needed for next level →
                </div>
              )}
            </button>

            {/* Customizations panel — shows what's unlocked at each level (owner only) */}
            {isOwn && (
            <button
              onClick={() => setShowCustomizations(true)}
              style={{
                width: "100%",
                marginBottom: 12,
                background: "linear-gradient(135deg, rgba(46,125,84,0.15), rgba(74,157,110,0.10))",
                border: "1.5px solid rgba(74,157,110,0.45)",
                borderRadius: 16,
                padding: "14px 16px",
                cursor: "pointer",
                textAlign: "left" as const,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
                <div style={{ fontWeight: 800, fontSize: 13, color: C.text }}>
                  ✨ Customizations
                </div>
                <span style={{ fontSize: 11, fontWeight: 700, color: "#4A9D6E" }}>
                  {(() => {
                    const lvl = progressInfo?.level ?? 1;
                    const unlockedCount = [2, 3, 4, 5, 6].filter(l => lvl >= l).length;
                    return `${unlockedCount}/5 unlocked`;
                  })()}
                </span>
              </div>
              <div style={{ fontSize: 11, color: C.sub }}>
                Tap to see your unlocked profile rewards →
              </div>
            </button>
            )}

            {/* Mobile: the 2×2 boxes. Each opens its section full-screen. */}
            {(() => {
              // Highlights: favorites first, topped up from post photos; never cropped.
              const thumbs = boxPhotos ?? Array.from(new Set([...highlights, ...feedPhotos])).slice(0, 16);
              const latest: any = realDays[0];
              const badgeFams = groupBadgesIntoFamilies(earnedBadges, badgeCounters);
              const badgeCount = badgeFams.length + rivalryBadges.length;
              const mStats = monthActivitySummary(monthLogs);
              const big = { fontSize: 40, fontWeight: 900, color: "#4A9D6E", lineHeight: 1, letterSpacing: -1 } as const;
              const sub = { fontSize: 12, color: C.sub, fontWeight: 600, marginTop: 4 } as const;
              return (
                <TileGrid wide={!isMobile} onOpen={setOpenTile} tiles={[
                  {
                    id: "photos", emoji: "📸", title: "Highlights",
                    meta: highlights.length ? `${highlights.length} favorite${highlights.length === 1 ? "" : "s"}` : `${feedPhotos.length} photo${feedPhotos.length === 1 ? "" : "s"}`,
                    preview: thumbs.length ? (
                      <JustifiedThumbs urls={thumbs} rows={2} gap={isMobile ? 4 : 8} isVideo={isVideoUrl} />
                    ) : <div style={sub}>No photos yet</div>,
                  },
                  {
                    id: "activity", emoji: "📋", title: "Activity",
                    meta: latest ? (isMobile ? `${mStats.monthLabel} · Last: ${latest.label}` : `Last: ${latest.label}${latest.workout?.type ? " · " + latest.workout.type : ""}`) : (loadingLogs ? "Loading…" : "Nothing logged yet"),
                    preview: (() => {
                      const statCells = (
                        <div style={{ display: "grid", gridTemplateColumns: `repeat(${isMobile ? 2 : 4}, minmax(0, 1fr))`, gap: 6 }}>
                          {(isMobile ? [
                            { l: "💪 Workouts", v: mStats.workouts || "0", c: "#F5C451" },
                            { l: "📅 Active days", v: mStats.activeDays || "0", c: "#4A9D6E" },
                            { l: "🏃 Cardio", v: mStats.cardioSessions || "0", c: "#5BC8E0" },
                            { l: "🧘 Wellness", v: mStats.wellnessSessions || "0", c: C.purple },
                          ] : [
                            { l: "💪 Workouts", v: mStats.workouts || "0", c: "#F5C451" },
                            { l: "📅 Active days", v: mStats.activeDays || "0", c: "#4A9D6E" },
                            { l: "⏱ Time trained", v: fmtMinutes(mStats.minutes), c: "#5BC8E0" },
                            { l: "Avg / week", v: mStats.avgPerWeek, c: C.purple },
                          ]).map(x => (
                            <div key={x.l} style={{ background: "#0E1311", border: "1px solid #243329", borderRadius: 10, padding: isMobile ? "4px 2px" : "6px 6px", textAlign: "center", minWidth: 0 }}>
                              <div style={{ fontSize: isMobile ? 15 : 19, fontWeight: 900, color: x.c, lineHeight: 1.1 }}>{x.v}</div>
                              <div style={{ fontSize: isMobile ? 8 : 9, color: C.sub, fontWeight: 700, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{x.l}</div>
                            </div>
                          ))}
                        </div>
                      );
                      if (isMobile) return statCells;
                      const panel = { background: "#0E1311", border: "1px solid #243329", borderRadius: 12, padding: "8px 10px", display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0, overflow: "hidden" } as const;
                      const head = { fontSize: 10, color: C.sub, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6, display: "flex", justifyContent: "space-between", gap: 6 } as const;
                      const row = { display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: C.text, fontWeight: 700, minWidth: 0 } as const;
                      const name = { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;
                      const val = { color: C.sub, fontWeight: 700, flexShrink: 0, fontSize: 10 } as const;
                      const empty = (t: string) => <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, color: C.sub, textAlign: "center" }}>{t}</div>;
                      return (
                        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 10 }}>
                          <div style={{ fontSize: 11, color: "#4A9D6E", fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: -4 }}>{mStats.monthLabel}</div>
                          {statCells}
                          <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                            {/* Lifting: sessions + muscle groups trained */}
                            <div style={panel}>
                              <div style={head}><span>💪 Lifting</span><span style={{ color: "#F5C451" }}>{mStats.liftSessions}×</span></div>
                              {mStats.muscleGroups.length ? (
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, alignContent: "flex-start" }}>
                                  {mStats.muscleGroups.slice(0, 6).map(g => (
                                    <span key={g.name} style={{ fontSize: 10, fontWeight: 800, color: C.text, background: "#1A241F", border: "1px solid #2A3A2F", borderRadius: 99, padding: "2px 7px", whiteSpace: "nowrap" }}>
                                      {g.name} <span style={{ color: C.sub }}>{g.count}</span>
                                    </span>
                                  ))}
                                </div>
                              ) : empty("No lifts yet")}
                              {mStats.sets > 0 && <div style={{ marginTop: "auto", paddingTop: 4, fontSize: 10, color: C.sub, fontWeight: 700 }}>{mStats.sets} sets total</div>}
                            </div>
                            {/* Cardio by type */}
                            <div style={panel}>
                              <div style={head}><span>🏃 Cardio</span><span style={{ color: "#5BC8E0" }}>{mStats.cardioSessions}×</span></div>
                              {mStats.cardio.length ? (
                                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                                  {mStats.cardio.slice(0, 4).map(c => (
                                    <div key={c.name} style={row}>
                                      <span style={{ flexShrink: 0 }}>{c.emoji}</span>
                                      <span style={name}>{c.name}</span>
                                      <span style={val}>{c.count}×{c.miles ? ` · ${Math.round(c.miles * 10) / 10} mi` : c.minutes ? ` · ${fmtMinutes(c.minutes)}` : ""}</span>
                                    </div>
                                  ))}
                                </div>
                              ) : empty("No cardio yet")}
                            </div>
                            {/* Wellness at a glance */}
                            <div style={panel}>
                              <div style={head}><span>🧘 Wellness</span><span style={{ color: "#4A9D6E" }}>{mStats.wellnessSessions}×</span></div>
                              {mStats.wellness.length ? (
                                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                                  {mStats.wellness.slice(0, 4).map(w => (
                                    <div key={w.name} style={row}>
                                      <span style={{ flexShrink: 0 }}>{getWellnessStyle(w.name).emoji}</span>
                                      <span style={name}>{wellnessLabel(w.name)}</span>
                                      <span style={val}>{w.count}×</span>
                                    </div>
                                  ))}
                                </div>
                              ) : empty("No wellness yet")}
                            </div>
                          </div>
                        </div>
                      );
                    })(),
                  },
                  {
                    id: "badges", emoji: "🏆", title: "Badges",
                    meta: `${badgeCount} earned`,
                    // Real badge tiles, shrunk with CSS zoom so their proportions stay intact.
                    // The 4 badges the user picked (pinned first, then their best).
                    preview: badgeFams.length ? (
                      <BadgeShowcase badges={badgeFams} compact={isMobile} onSelect={g => setBadgeDetailKey(g.key)} />
                    ) : <div><div style={big}>{badgeCount}</div><div style={sub}>earned</div></div>,
                  },
                  {
                    id: "goals", emoji: "🎯", title: "Goals",
                    meta: `${profileGoals.length} active${profilePastGoals.length ? ` · ${profilePastGoals.length} past` : ""}`,
                    preview: profileGoals.length ? ((() => {
                      const DAY = 86400000;
                      const fmtD = (d: any) => d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—";
                      const num = (v: any) => { const n = Number(v) || 0; return Math.round(n * 10) / 10; };
                      const unitS = (u: string) => (u === "miles" ? "mi" : u || "");
                      const info = (g: any) => {
                        const cur = num(g.current), tgt = num(g.target);
                        const pct = tgt > 0 ? Math.min(100, (cur / tgt) * 100) : 0;
                        const start = new Date(g.window_start || g.created_at).getTime();
                        const end = g.window_end ? new Date(g.window_end).getTime() : null;
                        const now = Date.now();
                        const daysLeft = end ? Math.max(0, Math.ceil((end - now) / DAY)) : null;
                        let pace: { t: string; c: string } | null = null;
                        if (tgt > 0 && cur >= tgt) pace = { t: "🎉 Goal hit!", c: "#4A9D6E" };
                        else if (end && end > start) {
                          const expected = tgt * Math.min(1, Math.max(0, (now - start) / (end - start)));
                          const perDay = daysLeft ? (tgt - cur) / daysLeft : tgt - cur;
                          pace = cur >= expected
                            ? { t: "✅ On pace", c: "#4A9D6E" }
                            : { t: `Need ${num(perDay)} ${unitS(g.unit)}/day`, c: "#F5C451" };
                        }
                        return { cur, tgt, pct, daysLeft, pace };
                      };
                      if (isMobile) return (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {profileGoals.slice(0, 2).map((g: any) => {
                            const x = info(g);
                            return (
                              <div key={g.id}>
                                <div style={{ fontSize: 12, fontWeight: 700, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.emoji || "🎯"} {g.title}</div>
                                <div style={{ height: 6, background: "#243329", borderRadius: 99, overflow: "hidden", marginTop: 4 }}>
                                  <div style={{ height: "100%", width: `${Math.max(x.pct, 2)}%`, background: `linear-gradient(90deg, ${C.purple}, #4A9D6E)`, borderRadius: 99 }} />
                                </div>
                                <div style={{ fontSize: 9.5, color: C.sub, fontWeight: 700, marginTop: 3 }}>{x.cur}/{x.tgt} {unitS(g.unit)}{x.daysLeft != null ? ` · ${x.daysLeft}d left` : ""}</div>
                              </div>
                            );
                          })}
                        </div>
                      );
                      const shown = profileGoals.slice(0, 2);
                      const past = shown.length === 1 ? profilePastGoals.slice(0, 3) : [];
                      return (
                        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 8, overflow: "hidden" }}>
                          {shown.map((g: any) => {
                            const x = info(g);
                            return (
                              <div key={g.id} style={{ background: "#0E1311", border: "1px solid #243329", borderRadius: 12, padding: "10px 12px" }}>
                                <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                                  <span style={{ fontSize: 14, fontWeight: 800, color: C.text, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.emoji || "🎯"} {g.title}</span>
                                  <span style={{ fontSize: 13, fontWeight: 900, color: "#4A9D6E", flexShrink: 0 }}>{x.cur} <span style={{ color: C.sub, fontWeight: 700 }}>/ {x.tgt} {unitS(g.unit)}</span></span>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0 7px" }}>
                                  <div style={{ flex: 1, height: 8, background: "#243329", borderRadius: 99, overflow: "hidden" }}>
                                    <div style={{ height: "100%", width: `${Math.max(x.pct, 1.5)}%`, background: `linear-gradient(90deg, ${C.purple}, #4A9D6E)`, borderRadius: 99 }} />
                                  </div>
                                  <span style={{ fontSize: 11, fontWeight: 800, color: C.text, width: 34, textAlign: "right" }}>{Math.round(x.pct)}%</span>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 10.5, color: C.sub, fontWeight: 700, flexWrap: "wrap" }}>
                                  <span>📅 {fmtD(g.window_start || g.created_at)} → {g.window_end ? fmtD(g.window_end) : "no end date"}</span>
                                  {x.daysLeft != null && <span style={{ color: C.text }}>⏳ {x.daysLeft === 0 ? "Ends today" : `${x.daysLeft} day${x.daysLeft === 1 ? "" : "s"} left`}</span>}
                                  {x.pace && <span style={{ marginLeft: "auto", color: x.pace.c }}>{x.pace.t}</span>}
                                </div>
                              </div>
                            );
                          })}
                          {profileGoals.length > 2 && <div style={{ fontSize: 11, color: "#4A9D6E", fontWeight: 800 }}>+{profileGoals.length - 2} more active goal{profileGoals.length - 2 === 1 ? "" : "s"}</div>}
                          {past.length > 0 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 2 }}>
                              <div style={{ fontSize: 10, color: C.sub, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.6 }}>Past goals</div>
                              {past.map((g: any) => {
                                const x = info(g);
                                const done = g.is_completed || x.pct >= 100;
                                return (
                                  <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, fontWeight: 700, color: C.text }}>
                                    <span style={{ flexShrink: 0 }}>{done ? "🏆" : (g.emoji || "🎯")}</span>
                                    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.title} <span style={{ color: C.sub }}>· {x.cur}/{x.tgt} {unitS(g.unit)}</span></span>
                                    <div style={{ width: 60, height: 5, background: "#243329", borderRadius: 99, overflow: "hidden", flexShrink: 0 }}>
                                      <div style={{ height: "100%", width: `${x.pct}%`, background: done ? "#4A9D6E" : "#4B5E54", borderRadius: 99 }} />
                                    </div>
                                    <span style={{ width: 86, textAlign: "right", color: done ? "#4A9D6E" : C.sub, flexShrink: 0, fontSize: 10, whiteSpace: "nowrap" }}>{done ? "✓ Done" : `${Math.round(x.pct)}% · ${fmtD(g.completed_at || g.window_end)}`}</span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })()                    ) : (
                      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, border: `1.5px dashed ${C.purpleMid}`, borderRadius: 14, background: "rgba(46,125,84,0.05)", textAlign: "center", padding: 10 }}>
                        <div style={{ fontSize: isMobile ? 22 : 30 }}>🎯</div>
                        <div style={{ fontSize: isMobile ? 12 : 14, fontWeight: 800, color: C.text }}>{isOwn ? "Set your first goal" : "No active goals"}</div>
                        {!isMobile && <div style={{ fontSize: 11, color: C.sub }}>{isOwn ? "Track a target and watch the progress bar fill up" : ""}{profilePastGoals.length ? ` · ${profilePastGoals.length} past` : ""}</div>}
                      </div>
                    ),
                  },
                ]} />
              );
            })()}

            {/* ── Highlights sheet: three simple boxes ──
                1. Highlights — what shows in the profile's Highlights box
                2. Albums     — custom albums (create / rename / add / remove)
                3. Monthly    — automatic month albums, this month up front */}
            <InTile slot="photos">
              {isOwn ? (
                <HighlightBoxEditor
                  shown={boxPhotos ?? Array.from(new Set([...highlights, ...feedPhotos])).slice(0, 16)}
                  all={Array.from(new Set([...highlights, ...feedPhotos]))}
                  isCustom={boxPhotos !== null}
                  onSave={saveBoxPhotos}
                  isVideo={isVideoUrl}
                />
              ) : (
                <div style={{background:"#161D19",borderRadius:22,padding:20,border:"2px solid #2A3A2A",marginBottom:16}}>
                  <div style={{fontWeight:900,fontSize:16,color:C.text,marginBottom:12}}>📸 Highlights</div>
                  {(() => {
                    const shown = boxPhotos ?? Array.from(new Set([...highlights, ...feedPhotos])).slice(0, 16);
                    return shown.length ? <HighlightsStrip urls={shown} /> : (
                      <div style={{padding:"18px 14px",borderRadius:14,border:"2px dashed #2A3A2A",color:C.sub,fontWeight:700,fontSize:13,textAlign:"center"}}>No highlights yet</div>
                    );
                  })()}
                </div>
              )}
              <HighlightAlbums viewUserId={viewUserId} isOwn={isOwn} />
              {/* Quick links */}
              <div style={{display:"flex",gap:6,marginBottom:20,flexWrap:"wrap"}}>
                <button onClick={()=>setShowAllPhotos(true)} style={{flex:"1 1 30%",minWidth:90,fontSize:12,fontWeight:700,padding:"9px 8px",borderRadius:14,background:"#1B231E",color:"#4A9D6E",border:"1.5px solid #2A3A2A",cursor:"pointer",textAlign:"center"}}>📷 All photos</button>
                <button onClick={()=>setShowTaggedPosts(true)} style={{flex:"1 1 30%",minWidth:90,fontSize:12,fontWeight:700,padding:"9px 8px",borderRadius:14,background:"#1B231E",color:"#4A9D6E",border:"1.5px solid #2A3A2A",cursor:"pointer",textAlign:"center"}}>🏷️ Tagged in</button>
                {isOwn && (<Link href="/recap" style={{flex:"1 1 30%",minWidth:90,fontSize:12,fontWeight:700,padding:"9px 8px",borderRadius:14,background:"#1B231E",color:"#4A9D6E",border:"1.5px solid #2A3A2A",cursor:"pointer",textDecoration:"none",textAlign:"center",display:"inline-block"}}>📊 Recaps</Link>)}
              </div>
            </InTile>

            {/* Goals card — shows up to 5 active or past goals with progress
                bars. Has Active/Past sub-toggle. +New opens an inline
                creation modal (CreateGoalModal mounted at bottom of page).
                Empty-state nudges the user to set their first goal. */}
            <InTile slot="goals">
            <div style={{background:C.white,borderRadius:22,padding:24,border:`2px solid ${C.purpleMid}`,boxShadow:"0 4px 14px rgba(46,125,84,0.08)",marginBottom:20}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
                <div style={{fontWeight:900,fontSize:17,color:C.text}}>🎯 Goals</div>
                {isOwn && (
                <button
                  onClick={()=>setShowGoalCreate(true)}
                  style={{fontSize:12,fontWeight:700,padding:"5px 12px",borderRadius:20,background:"#1B231E",color:"#4A9D6E",border:"1.5px solid #2A3A2A",cursor:"pointer"}}
                >+ New</button>
                )}
              </div>

              {/* Active/Past toggle */}
              <div style={{display:"flex",gap:4,marginBottom:14,background:"#0E1311",borderRadius:8,padding:3}}>
                {([
                  {key:"active",label:`Active${profileGoals.length?` (${profileGoals.length})`:""}`},
                  {key:"past",  label:`Past${profilePastGoals.length?` (${profilePastGoals.length})`:""}`},
                ] as const).map(t=>(
                  <button key={t.key} onClick={()=>setProfileGoalsHistoryTab(t.key)} style={{
                    flex:1,padding:"6px 4px",borderRadius:6,border:"none",cursor:"pointer",
                    fontWeight:700,fontSize:11,
                    background:profileGoalsHistoryTab===t.key?"linear-gradient(135deg,#1F5F3F,#4A9D6E)":"transparent",
                    color:profileGoalsHistoryTab===t.key?"#fff":"#9CA3AF",
                  }}>{t.label}</button>
                ))}
              </div>

              {(() => {
                const list = profileGoalsHistoryTab === "active" ? profileGoals : profilePastGoals;
                if (list.length === 0) {
                  return (
                    <div style={{textAlign:"center",padding:"16px 8px",color:C.sub,fontSize:12,lineHeight:1.5}}>
                      {profileGoalsHistoryTab === "active"
                        ? <>No active goals.<br/>Tap + New to set one.</>
                        : <>No past goals yet.</>}
                    </div>
                  );
                }
                return (
                  <div style={{display:"flex",flexDirection:"column",gap:10}}>
                    {list.slice(0, 5).map(g => {
                      const pct = g.target > 0 ? Math.min(100, (g.current / g.target) * 100) : 0;
                      const isPast = profileGoalsHistoryTab === "past";
                      const completedSuccessfully = g.is_completed === true;
                      return (
                        <div key={g.id}
                          onClick={() => setGoalDetail(g)}
                          role="button"
                          title="View goal details"
                          style={{
                          background: isPast && completedSuccessfully ? "rgba(74,222,128,0.08)" : "#161D19",
                          borderRadius:14, padding:"10px 12px",
                          border:`1px solid ${isPast && completedSuccessfully ? "#4ADE80" : "#2A3A2A"}`,
                          opacity: isPast && !completedSuccessfully ? 0.7 : 1,
                          cursor:"pointer",
                        }}>
                          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                            <span style={{fontSize:16}}>{g.emoji || "🎯"}</span>
                            <div style={{flex:1,minWidth:0,fontSize:12,fontWeight:700,color:C.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                              {g.title}
                            </div>
                            <div style={{fontSize:10,fontWeight:800,color: completedSuccessfully ? "#4ADE80" : "#4A9D6E",flexShrink:0}}>
                              {completedSuccessfully ? "✓ Done" : `${Math.round(g.current)}/${g.target}`}
                            </div>
                            <span style={{fontSize:14,color:"#4A9D6E",flexShrink:0,marginLeft:2}}>›</span>
                          </div>
                          <div style={{height:5,background:"#0E1311",borderRadius:99,overflow:"hidden"}}>
                            <div style={{
                              height:"100%",
                              width:`${pct}%`,
                              background: completedSuccessfully
                                ? "linear-gradient(90deg, #4ADE80, #22C55E)"
                                : `linear-gradient(90deg, ${C.purple}, #4A9D6E)`,
                              borderRadius:99,
                            }}/>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Solo challenges (75 Hard etc.) — auto-checked from your logs */}
              {isOwn && (
                <div style={{marginTop:18,paddingTop:16,borderTop:"1px solid #2A3A2A"}}>
                  <SoloChallenges />
                </div>
              )}
            </div>
            </InTile>

            {/* Templates card — Halo-3-file-share-style gallery of the
                user's saved workout templates. Same visual rhythm as
                Goals + Highlights. The TemplateGallery component owns
                the card grid + preview modal; this wrapper just adds
                the card chrome. + New routes to the post page where
                the Build Template modal lives. */}
            <InTile slot="activity-bottom">
            <div style={{background:C.white,borderRadius:22,padding:24,border:`2px solid ${C.purpleMid}`,boxShadow:"0 4px 14px rgba(46,125,84,0.08)",marginBottom:20}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
                <div style={{fontWeight:900,fontSize:17,color:C.text}}>💪 Templates</div>
                <button
                  onClick={() => router.push("/post?openBuilder=1")}
                  style={{fontSize:12,fontWeight:700,padding:"5px 12px",borderRadius:20,background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:"#fff",border:"none",cursor:"pointer"}}
                >+ New</button>
              </div>
              {user && (
                <TemplateGallery
                  ownerId={viewUserId}
                  isOwner={isOwn}
                  onCreateNew={() => router.push("/post?openBuilder=1")}
                  onUseDay={(template, dayIndex) => {
                    // Stash the picked day in sessionStorage and bounce
                    // to /post — the post page reads it on mount and
                    // pre-fills the workout form. Easier than
                    // serializing all the exercises into the URL.
                    try {
                      sessionStorage.setItem("__template_pick", JSON.stringify({
                        templateId: template.id,
                        dayIndex,
                      }));
                    } catch {}
                    router.push("/post?useTemplate=1");
                  }}
                />
              )}
            </div>
            </InTile>
          </div>

          {/* CENTER */}
          <div>
            <InTile slot="activity">
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginBottom:16}}>
              <div style={{fontWeight:900,fontSize:isMobile?17:20,color:C.text}}>Activity Log</div>
              {isOwn && user && (
                <button onClick={()=>setShareMonthOpen(true)} style={{fontSize:12,fontWeight:800,padding:"8px 14px",borderRadius:14,background:"#1B231E",color:"#4A9D6E",border:"1.5px solid #2A3A2A",cursor:"pointer"}}>📤 Share month</button>
              )}
            </div>
            {shareMonthOpen && user && (
              <ShareMonthSheet userId={user.id} owner={{ name: viewProfile?.full_name || viewProfile?.username || "", username: viewProfile?.username || undefined, avatarUrl: viewProfile?.avatar_url || null }} onClose={()=>setShareMonthOpen(false)} />
            )}
            {loadingLogs ? (
              <div style={{textAlign:"center",padding:"40px 0",color:C.sub}}>
                <div style={{width:36,height:36,borderRadius:"50%",border:`4px solid ${C.purpleMid}`,borderTopColor:C.purple,animation:"spin 0.8s linear infinite",margin:"0 auto 12px"}}/>
                <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
                <div style={{fontSize:14}}>Loading activity log...</div>
              </div>
            ) : (
              <>
                {/* Workout Progress Graphs — uses rawWorkoutLogs so each
                    individual workout counts (multi-per-day no longer
                    collapses to 1). The component handles month filtering
                    internally. */}
                {rawWorkoutLogs.length > 0 && (
                  <div style={{background:C.white,borderRadius:16,padding:16,border:`1px solid ${C.purpleMid}`,marginBottom:20}}>
                    <Suspense fallback={
                      <div style={{
                        height: 280,
                        background: "linear-gradient(90deg, #111811 0%, #1B231E 50%, #111811 100%)",
                        backgroundSize: "200% 100%",
                        animation: "skeletonShimmer 1.4s ease-in-out infinite",
                        borderRadius: 12,
                      }} />
                    }>
                      <WorkoutProgressGraphs workouts={rawWorkoutLogs} />
                    </Suspense>
                  </div>
                )}
                {(()=>{
                  // No fake placeholder data: an account with no logs gets an
                  // honest empty state instead of the demo DAYS array. Showing
                  // pre-filled fake workouts on a brand-new account reads as a
                  // bug (App Review Guideline 2.1) and confused real users.
                  if (realDays.length === 0) {
                    return (
                      <div style={{background:C.white,border:`1px solid ${C.purpleMid}`,borderRadius:16,padding:"36px 20px",textAlign:"center"}}>
                        <div style={{fontSize:34,marginBottom:10}}>💪</div>
                        <div style={{fontSize:15,fontWeight:800,color:C.text,marginBottom:6}}>No activity yet</div>
                        <div style={{fontSize:13,color:C.sub,lineHeight:1.55,maxWidth:340,margin:"0 auto"}}>
                          {isOwn ? "Log your first workout, meal, or wellness check-in and it will show up here." : "No workouts, meals, or check-ins logged yet."}
                        </div>
                      </div>
                    );
                  }
                  const days = realDays;
                  const isReal = true;
                  const now = new Date();
                  const cutoff7 = new Date(now); cutoff7.setDate(now.getDate() - 7);
                  const recent = days.filter((d:any) => new Date((d as any)._date || 0) >= cutoff7);
                  const older  = days.filter((d:any) => new Date((d as any)._date || 0) < cutoff7);

                  const makeCard = (day: any) => (
                    <DayCard
                      key={day.id}
                      day={day as any}
                      editable={isOwn}
                      onBadgeClick={(badgeId: string) => {
                        const fams = groupBadgesIntoFamilies(earnedBadges, badgeCounters);
                        const fam = BADGE_FAMILIES.find(F => F.members.includes(badgeId));
                        const f = fams.find(x => x.key === badgeId || x.key === `orphan-${badgeId}` || x.key.startsWith(`${badgeId}-`) || x.history?.some(h => h.id === badgeId) || (!!fam && x.key === fam.key));
                        if (f) setBadgeDetailKey(f.key);
                      }}
                      workoutLogId={(day as any)._workoutLogId}
                      nutritionLogIds={(day as any)._nutritionLogIds}
                      // wellnessLogIds was previously missing here, which forced
                      // saveWellness in DayCard to always fall into the INSERT
                      // branch — creating phantom duplicate rows on every edit.
                      // Wiring it through means edits actually update existing
                      // rows.
                      wellnessLogIds={(day as any)._wellnessLogIds}
                      sleep={(() => {
                        const dd = (day as any)._date ? new Date((day as any)._date) : null;
                        if (!dd) return null;
                        return sleepByNight[`${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}-${String(dd.getDate()).padStart(2, "0")}`] || null;
                      })()}
                      earnedBadges={(() => {
                        // Only badges earned on THIS day. Match the day's local
                        // date against the badge_id → earned-day map. Falls back
                        // to none (rather than the whole collection) if a day
                        // has no date — so old behavior of showing everything
                        // can't recur.
                        const dd = (day as any)._date ? new Date((day as any)._date) : null;
                        if (!dd) return [];
                        const key = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}-${String(dd.getDate()).padStart(2, "0")}`;
                        return earnedBadges.map(b => b.badge_id).filter(id => badgeEarnedDay[id] === key);
                      })()}
                      userLevel={progressInfo?.level ?? 1}
                      owner={{ name: viewProfile?.full_name || viewProfile?.username || "", username: viewProfile?.username || undefined, avatarUrl: viewProfile?.avatar_url || null }}
                      // Refresh the profile's goal panel after a save so the
                      // user sees their goals tick up immediately. Without
                      // this the server recomputes correctly but the UI
                      // shows the stale cached values until next page nav.
                      onLogSaved={reloadProfileGoals}
                      onDelete={isReal ? async () => {
                        // Delete every log row tied to this card. With multi-
                        // workout merging, _workoutLogIds may contain >1 entry.
                        const wids: string[] = (day as any)._workoutLogIds || ((day as any)._workoutLogId ? [(day as any)._workoutLogId] : []);
                        const nids: string[] = (day as any)._nutritionLogIds || [];
                        const wellIds: string[] = (day as any)._wellnessLogIds || [];
                        const allIds = [...wids, ...nids, ...wellIds];
                        if (allIds.length > 0) {
                          await supabase.from('activity_logs').delete().in('id', allIds);
                        }
                        setRealDays(prev => prev.filter(d => d.id !== day.id));

                        // Recompute trackers — without this, deleted logs
                        // still showed up on the goals tracker, group
                        // challenges, war/buddy progress (they all cache
                        // derived state). Fire kinds in parallel; if a
                        // day had both a workout AND nutrition both get
                        // recomputed.
                        const kinds: Array<'workout' | 'nutrition' | 'wellness'> = [];
                        if (wids.length > 0) kinds.push('workout');
                        if (nids.length > 0) kinds.push('nutrition');
                        if (wellIds.length > 0) kinds.push('wellness');
                        await Promise.allSettled(kinds.map(k => fireTrackersAfterDelete(k)));
                        // Refresh the on-screen Goals card from DB so the
                        // user sees the corrected progress immediately.
                        reloadProfileGoals();
                      } : undefined}
                    />
                  );

                  // Group older days by year → month
                  const byMonth: Record<string, any[]> = {};
                  older.forEach(d => {
                    const dt = new Date((d as any)._date || 0);
                    const mk = `${dt.getFullYear()}-${String(dt.getMonth()).padStart(2,"0")}`;
                    if (!byMonth[mk]) byMonth[mk] = [];
                    byMonth[mk].push(d);
                  });
                  const byYear: Record<string, string[]> = {};
                  Object.keys(byMonth).forEach(mk => {
                    const yr = mk.split("-")[0];
                    if (!byYear[yr]) byYear[yr] = [];
                    byYear[yr].push(mk);
                  });
                  const currentYear = now.getFullYear().toString();

                  return (
                    <>
                      {recent.map(makeCard)}
                      {older.length > 0 && (
                        <div style={{marginTop:16}}>
                          {Object.entries(byYear).sort((a,b)=>Number(b[0])-Number(a[0])).map(([yr, mks]) => (
                            <div key={yr}>
                              {yr !== currentYear && (
                                <div style={{display:"flex",alignItems:"center",gap:10,margin:"20px 0 12px"}}>
                                  <div style={{flex:1,height:1,background:C.purpleMid}}/>
                                  <span style={{fontSize:12,fontWeight:800,color:C.sub,textTransform:"uppercase",letterSpacing:1.5}}>{yr}</span>
                                  <div style={{flex:1,height:1,background:C.purpleMid}}/>
                                </div>
                              )}
                              {mks.sort((a,b)=>b.localeCompare(a)).map(mk => (
                                <MonthCard key={mk} mDays={byMonth[mk]} makeCard={makeCard}/>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  );
                })()}
                {/* Lazy-load CTA. Hidden after the user clicks (we then
                    have the full window in memory). Initial load is 50
                    rows for fast paint; this re-fetches with the full
                    500-row window when the user wants to scroll deeper. */}
                {!activityLogsExpanded && realDays.length > 0 && (
                  <div style={{display:"flex",justifyContent:"center",marginTop:16}}>
                    <button
                      onClick={handleExpandActivityLogs}
                      disabled={loadingMoreLogs}
                      style={{
                        background: "transparent",
                        border: `1.5px solid ${C.purpleMid}`,
                        color: "#4A9D6E",
                        padding: "10px 22px",
                        borderRadius: 14,
                        fontWeight: 700,
                        fontSize: 13,
                        cursor: loadingMoreLogs ? "default" : "pointer",
                        opacity: loadingMoreLogs ? 0.6 : 1,
                        transition: "opacity 0.15s",
                      }}
                    >
                      {loadingMoreLogs ? "Loading…" : "Load older entries →"}
                    </button>
                  </div>
                )}
              </>
            )}
            </InTile>
          </div>

          {/* RIGHT */}
          <div>
            {/* Streak section — three strict-math streaks. Sits above
                Badges since streaks reflect current behavior and badges
                reflect lifetime achievements; current state should be more
                prominent. */}
            <InTile slot="activity-top">
            {viewUserId && <MicrosSection userId={viewUserId} isOwn={isOwn} />}
            {viewUserId && <StreakSection userId={viewUserId} theme="purple" />}
            </InTile>

            {/* Badges & Awards */}
            <InTile slot="badges">
            <div style={{background:C.white,borderRadius:22,padding:24,border:`2px solid ${C.purpleMid}`,boxShadow:"0 4px 14px rgba(46,125,84,0.08)",marginBottom:20}}>
              <div style={{fontWeight:900,fontSize:17,color:C.text,marginBottom:16}}>🏆 Badges & Awards</div>
              {(() => {
                // Use the same family grouping the modal uses, so the preview
                // grid matches the new badge design (BadgeTile with sigils,
                // tier ornaments, shimmer) instead of the old hand-rolled
                // gold-bordered tiles which referenced renamed badge IDs.
                const previewFamilies: DisplayBadge[] = groupBadgesIntoFamilies(earnedBadges, badgeCounters);
                // Group-challenge completions are excluded from the profile's
                // badge count — they live on the group page now.
                const totalBadges = previewFamilies.length;

                if (totalBadges === 0) {
                  return (
                    <div style={{textAlign:"center",padding:"28px 16px",background:"#111811",borderRadius:16,marginBottom:16}}>
                      <div style={{fontSize:36,marginBottom:8}}>🏆</div>
                      <div style={{fontSize:14,fontWeight:700,color:C.sub,lineHeight:1.5}}>Complete fitness milestones to earn badges</div>
                    </div>
                  );
                }

                // Show first 6 families. Modal shows them all.
                const previewSlice = previewFamilies.slice(0, 6);

                return (
                  <>
                    {/* Trophy-case shelves, matching the All Badges screen */}
                    <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",columnGap:0,rowGap:16,marginBottom:16}}>
                      {previewSlice.map(g => (
                        <div key={g.key} role="button" tabIndex={0} aria-label={g.label}
                          onClick={() => setBadgeDetailKey(g.key)}
                          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setBadgeDetailKey(g.key); } }}
                          style={{cursor:"pointer",minWidth:0,display:"grid",justifyItems:"center",padding:"0 4px 12px",borderBottom:"6px solid #1E2A23"}}>
                          <TrophyBadge b={g} size={isMobile ? 84 : 92} />
                        </div>
                      ))}
                      {Array.from({ length: (3 - (previewSlice.length % 3)) % 3 }).map((_, i) =>
                        <div key={`shelf-pad-${i}`} style={{borderBottom:"6px solid #1E2A23"}} />)}
                    </div>
                    {totalBadges > 6 && (
                      <button onClick={()=>setShowAllBadgesModal(true)} style={{width:"100%",padding:"10px 0",marginBottom:12,borderRadius:14,border:`1.5px dashed ${C.purpleMid}`,background:"#1B231E",color:"#4A9D6E",fontWeight:700,fontSize:13,cursor:"pointer"}}>
                        👀 View all {totalBadges} badges
                      </button>
                    )}
                  </>
                );
              })()}
              {isOwn && (
              <button onClick={()=>setShowBadgeModal(true)} style={{width:"100%",padding:"13px 0",borderRadius:16,border:"none",background:`linear-gradient(135deg,${C.purple},#4A9D6E)`,color:C.white,fontWeight:900,fontSize:14,cursor:"pointer"}}>
                🏆 Report an Achievement
              </button>
              )}
            </div>
            </InTile>

            {/* Body Weight Tracker */}
            <InTile slot="activity-bottom">
            {viewUserId && <WeightTracker userId={viewUserId} />}
            </InTile>

            <CoachNotes isOwn={isOwn} />
          </div>
        </div>
        </TileProvider>
      </div>

      {/* Goal-create modal — opened from the Goals card +New button.
          Lives at this level so the create flow is fully self-contained
          on /profile (no need to navigate away to /post anymore). */}
      {showGoalCreate && user && (
        <CreateGoalModal
          userId={user.id}
          onClose={() => setShowGoalCreate(false)}
          onCreated={() => { setShowGoalCreate(false); reloadProfileGoals(); }}
        />
      )}

      {/* FIT-61: Goal detail panel. Tapping any goal opens this — it answers
          "how much time do I have left?" up top, then full progress + the
          start/deadline dates. Read-only, so it works on anyone's profile. */}
      {goalDetail && (() => {
        const g = goalDetail;
        const target = Number(g.target) || 0;
        const current = Number(g.current) || 0;
        const pct = target > 0 ? Math.min(100, (current / target) * 100) : 0;
        const completed = g.is_completed === true;
        const now = Date.now();
        const endMs = g.window_end ? new Date(g.window_end).getTime() : null;
        const ended = endMs != null && endMs <= now;
        const fmtDate = (d: any) => d ? new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";
        let timeLeft = "No deadline set";
        let timeTone: string = C.sub;
        if (completed) { timeLeft = "Goal completed 🎉"; timeTone = "#4ADE80"; }
        else if (endMs != null) {
          const diff = endMs - now;
          if (diff <= 0) {
            const daysAgo = Math.floor(-diff / 86400000);
            timeLeft = daysAgo <= 0 ? "Deadline passed today" : `Ended ${daysAgo} day${daysAgo === 1 ? "" : "s"} ago`;
            timeTone = "#EF4444";
          } else {
            const days = Math.floor(diff / 86400000);
            const hours = Math.floor((diff % 86400000) / 3600000);
            if (days >= 1) timeLeft = `${days} day${days === 1 ? "" : "s"}${hours ? ` ${hours} hr` : ""} left`;
            else if (hours >= 1) timeLeft = `${hours} hour${hours === 1 ? "" : "s"} left`;
            else timeLeft = `${Math.max(1, Math.floor(diff / 60000))} min left`;
            timeTone = days <= 1 ? "#F59E0B" : C.purple;
          }
        }
        const remaining = Math.max(0, target - current);
        return (
          <div onClick={() => setGoalDetail(null)} style={{ position:"fixed", inset:0, zIndex:9999, background:"rgba(0,0,0,0.78)", display:"flex", alignItems:"center", justifyContent:"center", padding:18 }}>
            <div onClick={e => e.stopPropagation()} style={{ width:"100%", maxWidth:460, maxHeight:"90vh", overflowY:"auto", background:"#15101F", borderRadius:20, border:`1px solid #2A3A2A`, padding:20, boxShadow:"0 20px 60px rgba(0,0,0,0.5)" }}>
              <div style={{ display:"flex", alignItems:"flex-start", gap:12, marginBottom:16 }}>
                <span style={{ fontSize:34, lineHeight:1 }}>{g.emoji || "🎯"}</span>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontWeight:900, fontSize:18, color:C.text, lineHeight:1.2 }}>{g.title}</div>
                  <div style={{ fontSize:12, fontWeight:800, marginTop:4, color: completed ? "#4ADE80" : (ended ? "#EF4444" : "#4A9D6E") }}>
                    {completed ? "✓ Completed" : (ended ? "Ended" : "Active")}
                  </div>
                </div>
                <button onClick={() => setGoalDetail(null)} style={{ width:32, height:32, borderRadius:"50%", border:"none", background:"#1B231E", color:C.text, fontSize:18, cursor:"pointer", flexShrink:0 }}>×</button>
              </div>

              <div style={{ background:"#161D19", borderRadius:14, border:`1px solid #2A3A2A`, padding:"14px 16px", marginBottom:14 }}>
                <div style={{ fontSize:11, color:C.sub, fontWeight:700, marginBottom:4, letterSpacing:0.5 }}>TIME LEFT</div>
                <div style={{ fontSize:20, fontWeight:900, color:timeTone }}>{timeLeft}</div>
              </div>

              <div style={{ marginBottom:14 }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"baseline", marginBottom:6 }}>
                  <span style={{ fontSize:13, fontWeight:800, color:C.text }}>
                    {Math.round(current * 10) / 10} / {target}{g.unit ? ` ${g.unit}` : ""}
                  </span>
                  <span style={{ fontSize:13, fontWeight:900, color: completed ? "#4ADE80" : "#4A9D6E" }}>{Math.round(pct)}%</span>
                </div>
                <div style={{ height:10, background:"#0E1311", borderRadius:99, overflow:"hidden" }}>
                  <div style={{ height:"100%", width:`${pct}%`, background: completed ? "linear-gradient(90deg,#4ADE80,#22C55E)" : `linear-gradient(90deg,${C.purple},#4A9D6E)`, borderRadius:99 }}/>
                </div>
                {!completed && remaining > 0 && (
                  <div style={{ fontSize:12, color:C.sub, marginTop:6 }}>
                    {Math.round(remaining * 10) / 10}{g.unit ? ` ${g.unit}` : ""} to go
                  </div>
                )}
              </div>

              <div style={{ display:"flex", gap:10 }}>
                <div style={{ flex:1, background:"#161D19", borderRadius:12, border:`1px solid #1B231E`, padding:"10px 12px" }}>
                  <div style={{ fontSize:10, color:C.sub, fontWeight:700, marginBottom:3 }}>STARTED</div>
                  <div style={{ fontSize:13, fontWeight:800, color:C.text }}>{fmtDate(g.window_start || g.created_at)}</div>
                </div>
                <div style={{ flex:1, background:"#161D19", borderRadius:12, border:`1px solid #1B231E`, padding:"10px 12px" }}>
                  <div style={{ fontSize:10, color:C.sub, fontWeight:700, marginBottom:3 }}>DEADLINE</div>
                  <div style={{ fontSize:13, fontWeight:800, color:C.text }}>{g.window_end ? fmtDate(g.window_end) : "No deadline"}</div>
                </div>
              </div>

              {/* Everything that counted toward this goal, start → end. */}
              <GoalHistory goal={g} accent={C.purple} />
            </div>
          </div>
        );
      })()}
    </div>
  );
}



