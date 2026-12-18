"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { uploadPhoto } from "@/lib/uploadPhoto";
import { isBusinessAccount } from "@/lib/businessTypes";
import {
  isHealthKitAvailable,
  requestHealthKitPermissions,
  runHealthKitSync,
} from "@/lib/healthkit";
import { isNativeShell } from "@/lib/native";
import { CREW_FOCUS, CREW_CARDIO, type CrewFocus } from "@/lib/crew";

// ─────────────────────────────────────────────────────────────────────────────
// New-user setup (Joey's flow, Dec 2026). Runs after the email is confirmed.
//
//   type    → Business or personal (business → /onboarding/business)
//   profile → photo, banner, name, username, bio, city/state/country
//   crew    → "Open to an accountability group?" yes/no
//             yes → focus (lifting / cardio / competition / general health)
//             cardio → which cardio (so swimmers match swimmers, etc.)
//   sync    → Garmin or Apple Health
//   people  → suggested athletes to follow
//   groups  → suggested groups to join
//   done    → mark onboarded, follow/join, put them in the crew pool
//
// Profile and crew answers save as each step is left, so a Garmin sign-in
// (which leaves the page) never loses progress. The app layout sends new
// accounts here until `onboarded` is true.
// ─────────────────────────────────────────────────────────────────────────────

const C = {
  purple: "#1F5F3F",
  purpleDark: "#3E9E74",
  purpleSoft: "#4A9D6E",
  purpleGhost: "rgba(46,125,84,0.14)",
  gold: "#F5A623",
  green: "#22C55E",
  text: "#F2F2F4",
  sub: "#9CA3AF",
  dim: "#6B7280",
  bg: "#0E1311",
  card: "#141B17",
  card2: "#18211C",
  raised: "#1B231E",
  border: "#243329",
  border2: "#2C3D33",
  red: "#FCA5A5",
};

type SuggestedUser = {
  id: string;
  username: string | null;
  full_name: string | null;
  avatar_url: string | null;
  followers_count: number | null;
};

type Step = "type" | "profile" | "crew" | "sync" | "people" | "groups" | "done";
const ORDER: Step[] = ["type", "profile", "crew", "sync", "people", "groups", "done"];
const PROGRESS: Partial<Record<Step, number>> = { profile: 1, crew: 2, sync: 3, people: 4, groups: 5, done: 5 };
const TOTAL = 5;

const TEMP_USERNAME = /^user_[a-z0-9]{8}$/;
const USERNAME_OK = /^[a-z0-9_.]{3,20}$/;

export default function OnboardingPage() {
  const { user, loading, refreshProfile } = useAuth();
  const router = useRouter();
  const [step, setStep] = useState<Step>("type");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const hydrated = useRef(false);

  // profile
  const [displayName, setDisplayName] = useState("");
  const [handle, setHandle] = useState("");
  const [bio, setBio] = useState("");
  const [city, setCity] = useState("");
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [bannerPreview, setBannerPreview] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);

  // crew
  const [crewOpen, setCrewOpen] = useState<boolean | null>(null);
  const [focus, setFocus] = useState<CrewFocus | null>(null);
  const [cardioType, setCardioType] = useState<string | null>(null);

  // activity sync
  const [healthAvailable, setHealthAvailable] = useState(false);
  const [healthBusy, setHealthBusy] = useState(false);
  const [healthConnected, setHealthConnected] = useState(false);
  const [garminBusy, setGarminBusy] = useState(false);
  const [garminConnected, setGarminConnected] = useState(false);
  const [garminMsg, setGarminMsg] = useState<string | null>(null);

  // social
  const [people, setPeople] = useState<SuggestedUser[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [follows, setFollows] = useState<Set<string>>(new Set());
  const [joins, setJoins] = useState<Set<string>>(new Set());

  // result
  const [crewResult, setCrewResult] = useState<"matched" | "waiting" | null>(null);

  useEffect(() => {
    setHealthAvailable(isHealthKitAvailable());
  }, []);

  // Guard + resume. Business accounts have their own setup; finished
  // accounts go to the feed. Everyone else resumes where they left off.
  useEffect(() => {
    if (loading || !user) return;
    const p: any = user.profile || {};
    if (!hydrated.current) {
      // Checked once on arrival: finishing setup flips `onboarded` while the
      // person is still looking at the "You're in" screen.
      if (p.onboarded === true) { router.replace("/feed"); return; }
      if (isBusinessAccount(p)) { router.replace("/onboarding/business"); return; }
      hydrated.current = true;
      if (p.full_name) setDisplayName(p.full_name);
      if (p.username && !TEMP_USERNAME.test(p.username)) setHandle(p.username);
      if (p.bio) setBio(p.bio);
      if (p.city) setCity(p.city);
      if (p.avatar_url) setAvatarPreview(p.avatar_url);
      if (p.banner_url) setBannerPreview(p.banner_url);
      if (typeof p.crew_opt_in === "boolean") setCrewOpen(p.crew_opt_in);
      if (p.crew_focus) setFocus(p.crew_focus);
      if (p.crew_cardio_type) setCardioType(p.crew_cardio_type);
      // Back from Garmin's sign-in page, or a reload mid-setup.
      const sp = new URLSearchParams(window.location.search);
      const g = sp.get("garmin");
      if (g === "connected") setGarminConnected(true);
      else if (g === "error") setGarminMsg("Couldn't connect Garmin. You can try again or skip.");
      let resume: string | null = null;
      try { resume = sessionStorage.getItem("ob_step"); } catch {}
      if (g) setStep("sync");
      else if (resume && ORDER.includes(resume as Step)) setStep(resume as Step);
    }
    loadSuggestions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loading]);

  useEffect(() => {
    try { sessionStorage.setItem("ob_step", step); } catch {}
    setErr(null);
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  }, [step]);

  async function loadSuggestions() {
    if (!user) return;
    try {
      const [pplRes, grpRes] = await Promise.all([
        supabase
          .from("users")
          .select("id, username, full_name, avatar_url, followers_count")
          .neq("id", user.id)
          .order("followers_count", { ascending: false })
          .limit(8),
        supabase
          .from("groups")
          .select("*")
          .order("members_count", { ascending: false })
          .limit(6),
      ]);
      if (pplRes.data) setPeople(pplRes.data as SuggestedUser[]);
      if (grpRes.data) setGroups(grpRes.data as any[]);
    } catch {
      /* suggestions are optional — the empty states handle a miss */
    }
  }

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>, which: "avatar" | "banner") {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result as string;
      if (which === "avatar") setAvatarPreview(url);
      else setBannerPreview(url);
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  }

  async function connectHealth() {
    if (!user || healthBusy) return;
    setHealthBusy(true);
    try {
      const ok = await requestHealthKitPermissions(user.id);
      if (ok) {
        setHealthConnected(true);
        runHealthKitSync(user.id).catch(() => {});
      }
    } catch {
      /* user can always connect later from Settings */
    }
    setHealthBusy(false);
  }

  async function connectGarmin() {
    if (!user || garminBusy) return;
    setGarminBusy(true);
    setGarminMsg(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const r = await fetch("/api/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
        body: JSON.stringify({ action: "start", provider: "garmin", native: isNativeShell() }),
      });
      const d = await r.json().catch(() => ({}));
      if (d.url) {
        try { sessionStorage.setItem("ob_step", "sync"); } catch {}
        window.location.href = d.url;
        return;
      }
      setGarminMsg(d.error || "Couldn't start the Garmin connection. You can do it later in Settings.");
    } catch {
      setGarminMsg("Couldn't start the Garmin connection. You can do it later in Settings.");
    }
    setGarminBusy(false);
  }

  function toggleFollow(id: string) {
    setFollows((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(id)) nextSet.delete(id);
      else nextSet.add(id);
      return nextSet;
    });
  }

  function toggleJoin(id: string) {
    setJoins((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(id)) nextSet.delete(id);
      else nextSet.add(id);
      return nextSet;
    });
  }

  async function chooseType(t: "personal" | "business") {
    if (!user || saving) return;
    if (t === "personal") { setStep("profile"); return; }
    setSaving(true);
    try {
      await (supabase.from("users") as any).update({ account_type: "business" }).eq("id", user.id);
      await refreshProfile();
    } catch { /* the business page re-checks */ }
    setSaving(false);
    try { sessionStorage.removeItem("ob_step"); } catch {}
    router.replace("/onboarding/business");
  }

  async function saveProfile(): Promise<boolean> {
    if (!user) return false;
    const name = displayName.trim();
    const uname = handle.trim().toLowerCase().replace(/^@/, "");
    if (!name) { setErr("Add your name."); return false; }
    if (!USERNAME_OK.test(uname)) { setErr("Usernames are 3–20 characters: letters, numbers, _ or ."); return false; }
    const { data: taken } = await supabase.from("users").select("id").eq("username", uname).neq("id", user.id).limit(1);
    if (taken && taken.length) { setErr(`@${uname} is taken. Try another.`); return false; }

    let avatarUrl: string | null = null;
    let bannerUrl: string | null = null;
    try {
      if (avatarPreview?.startsWith("data:")) avatarUrl = await uploadPhoto(avatarPreview, "avatars", `${user.id}/avatar.jpg`);
      if (bannerPreview?.startsWith("data:")) bannerUrl = await uploadPhoto(bannerPreview, "avatars", `${user.id}/banner.jpg`);
    } catch { /* photos can be added later */ }

    const update: Record<string, any> = { full_name: name, username: uname, bio: bio.trim() || null, city: city.trim() || null };
    if (avatarUrl) update.avatar_url = avatarUrl;
    if (bannerUrl) update.banner_url = bannerUrl;
    const { error } = await (supabase.from("users") as any).update(update).eq("id", user.id);
    if (error) { setErr(/duplicate|unique/i.test(error.message) ? `@${uname} is taken. Try another.` : "Couldn't save your profile. Try again."); return false; }
    try { await refreshProfile(); } catch {}
    return true;
  }

  async function saveCrew(): Promise<boolean> {
    if (!user) return false;
    if (crewOpen === null) { setErr("Pick yes or no."); return false; }
    if (crewOpen && !focus) { setErr("Pick what you're focusing on."); return false; }
    if (crewOpen && focus === "cardio" && !cardioType) { setErr("Pick your main type of cardio."); return false; }
    const { error } = await (supabase.from("users") as any).update({
      crew_opt_in: crewOpen,
      crew_focus: crewOpen ? focus : null,
      crew_cardio_type: crewOpen && focus === "cardio" ? cardioType : null,
    }).eq("id", user.id);
    if (error) console.warn("[onboarding] crew prefs", error.message);
    return true;
  }

  async function goNext() {
    if (saving) return;
    setErr(null);
    if (step === "profile" || step === "crew") {
      setSaving(true);
      const ok = step === "profile" ? await saveProfile() : await saveCrew();
      setSaving(false);
      if (!ok) return;
    }
    if (step === "done") { handleFinish(); return; }
    const i = ORDER.indexOf(step);
    let next = ORDER[i + 1];
    // Finishing happens when leaving "groups"; the done screen shows the result.
    if (step === "groups") { await handleFinish(false); next = "done"; }
    setStep(next);
  }
  function goBack() {
    const i = ORDER.indexOf(step);
    if (i > 1) setStep(ORDER[i - 1]);
  }
  function skip() {
    // Profile and crew answers are required; everything after can be skipped.
    if (step === "sync") setStep("people");
    else if (step === "people") setStep("groups");
    else if (step === "groups") goNext();
  }

  async function handleFinish(navigate = true) {
    if (!user) return;
    if (navigate) {
      try { sessionStorage.removeItem("ob_step"); } catch {}
      router.push("/feed");
      return;
    }
    setSaving(true);
    try {
      await (supabase.from("users") as any).update({ onboarded: true }).eq("id", user.id);
    } catch { /* never trap the user */ }

    try {
      const followIds = Array.from(follows);
      if (followIds.length) {
        await supabase
          .from("follows")
          .insert(followIds.map((fid) => ({ follower_id: user.id, following_id: fid })) as any);
      }
      for (const gid of Array.from(joins)) {
        try {
          await fetch("/api/db", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "join_group", payload: { userId: user.id, groupId: gid } }),
          });
        } catch { /* one failed join shouldn't block finishing setup */ }
      }
    } catch { /* social is optional */ }

    // Put them in the accountability-group pool; matches 3–5 people with the
    // same focus (and cardio type) and notifies everyone.
    if (crewOpen) {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const r = await fetch("/api/db", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
          body: JSON.stringify({ action: "crew_join_pool", payload: { tz: new Date().getTimezoneOffset() } }),
        });
        const d = await r.json().catch(() => ({}));
        setCrewResult(d.crewId ? "matched" : "waiting");
      } catch { setCrewResult("waiting"); }
    }

    try { await refreshProfile(); } catch {}
    setSaving(false);
  }

  if (loading || !user) {
    return (
      <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ width: 38, height: 38, borderRadius: "50%", border: "4px solid #1E3D34", borderTopColor: C.purple, animation: "ob-spin 0.8s linear infinite" }} />
        <style>{`@keyframes ob-spin { to { transform: rotate(360deg) } }`}</style>
      </div>
    );
  }

  const prog = PROGRESS[step] || 0;
  const progressPct = (prog / TOTAL) * 100;
  const shownHandle = handle.trim().toLowerCase().replace(/^@/, "") || "username";
  const canSkip = step === "sync" || step === "people" || step === "groups";
  const canBack = ORDER.indexOf(step) > 1 && step !== "done";
  const primary =
    step === "groups" ? (saving ? "Setting up…" : "Finish setup") :
    step === "done" ? "Jump into Livelee" :
    saving ? "Saving…" : "Continue";

  const H = (t: string, sub: string, n?: number) => (
    <>
      {n && <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: "1.4px", textTransform: "uppercase", color: C.purpleSoft, marginBottom: 10 }}>Step {n} of {TOTAL}</div>}
      <h1 style={{ fontSize: 29, lineHeight: 1.12, fontWeight: 850, letterSpacing: "-0.5px", color: "#fff", margin: 0 }}>{t}</h1>
      <p style={{ fontSize: 14.5, lineHeight: 1.5, color: C.sub, marginTop: 10 }}>{sub}</p>
    </>
  );
  const chip = (on: boolean, label: string, onClick: () => void, sub?: string) => (
    <button key={label} type="button" onClick={onClick} aria-pressed={on} style={{
      textAlign: "left", border: `1.5px solid ${on ? C.purpleSoft : C.border2}`, borderRadius: 16, background: on ? C.purpleGhost : C.card,
      padding: "14px 16px", cursor: "pointer", color: C.text, display: "flex", alignItems: "center", gap: 12, width: "100%",
    }}>
      <span style={{ width: 22, height: 22, borderRadius: "50%", border: `2px solid ${on ? C.purpleSoft : C.border2}`, background: on ? C.purpleSoft : "transparent", flex: "0 0 auto", display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 12, fontWeight: 900 }}>{on ? "✓" : ""}</span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 15.5, fontWeight: 800 }}>{label}</span>
        {sub && <span style={{ display: "block", fontSize: 12.5, color: C.sub, marginTop: 2 }}>{sub}</span>}
      </span>
    </button>
  );
  const inputStyle: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: C.card2, border: `1px solid ${C.border2}`, borderRadius: 13, padding: "13px 14px", color: C.text, fontSize: 15, fontFamily: "inherit" };
  const labelStyle: React.CSSProperties = { display: "block", fontSize: 12.5, fontWeight: 700, color: C.sub, marginBottom: 7 };

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, display: "flex", flexDirection: "column", maxWidth: 560, margin: "0 auto" }}>
      <input ref={avatarInputRef} type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => onPickFile(e, "avatar")} />
      <input ref={bannerInputRef} type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => onPickFile(e, "banner")} />

      {/* top bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "16px 20px 12px", background: C.bg, position: "sticky", top: "var(--safe-top)", zIndex: 10 }}>
        <button onClick={goBack} aria-label="Back" style={{ width: 34, height: 34, borderRadius: "50%", border: `1px solid ${C.border2}`, background: C.card2, color: C.text, fontSize: 18, cursor: "pointer", visibility: canBack ? "visible" : "hidden", flex: "0 0 auto" }}>‹</button>
        <div style={{ flex: 1, height: 6, borderRadius: 99, background: "#1B231E", overflow: "hidden", visibility: step === "type" ? "hidden" : "visible" }}>
          <div style={{ height: "100%", width: `${progressPct}%`, borderRadius: 99, background: `linear-gradient(90deg, ${C.purple}, ${C.purpleSoft})`, transition: "width 0.4s ease" }} />
        </div>
        <button onClick={skip} style={{ fontSize: 13.5, fontWeight: 600, color: C.sub, background: "none", border: "none", cursor: "pointer", visibility: canSkip ? "visible" : "hidden", flex: "0 0 auto", minHeight: 34 }}>Skip</button>
      </div>

      {/* scroll area */}
      <div style={{ flex: 1, overflowY: "auto", padding: "16px 22px 24px" }}>

        {/* BUSINESS OR PERSONAL */}
        {step === "type" && (
          <div>
            {H("Welcome to Livelee.", "First, who's this account for?")}
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 22 }}>
              {[
                { t: "personal" as const, i: "🏃", title: "Personal", sub: "Track your training, join groups, follow friends" },
                { t: "business" as const, i: "🏢", title: "Business / Brand", sub: "Gym, studio, brand or coach: get a business profile" },
              ].map((o) => (
                <button key={o.t} onClick={() => chooseType(o.t)} disabled={saving} style={{ display: "flex", alignItems: "center", gap: 14, textAlign: "left", padding: 18, borderRadius: 18, border: `1.5px solid ${C.border2}`, background: C.card, color: C.text, cursor: "pointer" }}>
                  <span style={{ width: 52, height: 52, borderRadius: 15, background: C.purpleGhost, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 26, flex: "0 0 auto" }}>{o.i}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: 17, fontWeight: 850 }}>{o.title}</span>
                    <span style={{ display: "block", fontSize: 13, color: C.sub, marginTop: 3 }}>{o.sub}</span>
                  </span>
                  <span style={{ color: C.sub, fontSize: 20 }}>›</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* PROFILE */}
        {step === "profile" && (
          <div>
            {H("Make it yours.", "This is how people see you in the feed, your groups and on leaderboards.", 1)}

            <div style={{ borderRadius: 20, overflow: "hidden", background: C.card, border: `1px solid ${C.border}`, margin: "18px 0 18px" }}>
              <div style={{ height: 96, position: "relative", background: bannerPreview ? `url(${bannerPreview}) center/cover` : "linear-gradient(120deg,#16302A,#1F5F3F 60%,#14201B)" }}>
                {!bannerPreview && <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12.5, color: "rgba(255,255,255,0.55)", fontWeight: 600 }}>🖼️ add a banner</div>}
                <div style={{ width: 72, height: 72, borderRadius: "50%", border: `3px solid ${C.card}`, position: "absolute", left: 18, bottom: -30, background: avatarPreview ? `url(${avatarPreview}) center/cover` : C.raised, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 26, color: C.purpleSoft }}>{!avatarPreview && "🙂"}</div>
              </div>
              <div style={{ padding: "38px 18px 18px" }}>
                <div style={{ fontSize: 18, fontWeight: 800, color: "#fff" }}>{displayName.trim() || "Your name"}</div>
                <div style={{ fontSize: 13, color: C.purpleSoft, marginTop: 1 }}>@{shownHandle}{city.trim() ? <span style={{ color: C.sub }}> · 📍 {city.trim()}</span> : null}</div>
                <div style={{ fontSize: 13.5, color: C.sub, marginTop: 9, lineHeight: 1.45, minHeight: 18 }}>{bio.trim() || "Your bio shows up here."}</div>
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, marginBottom: 16 }}>
              <button onClick={() => avatarInputRef.current?.click()} style={{ flex: 1, border: avatarPreview ? `1px solid ${C.purpleSoft}` : `1px dashed ${C.border2}`, borderRadius: 14, background: avatarPreview ? C.purpleGhost : C.card2, padding: "14px 10px", textAlign: "center", cursor: "pointer", color: C.text }}>
                <div style={{ fontSize: 20 }}>📷</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: avatarPreview ? C.purpleSoft : C.sub, marginTop: 5 }}>{avatarPreview ? "Change photo" : "Profile photo"}</div>
              </button>
              <button onClick={() => bannerInputRef.current?.click()} style={{ flex: 1, border: bannerPreview ? `1px solid ${C.purpleSoft}` : `1px dashed ${C.border2}`, borderRadius: 14, background: bannerPreview ? C.purpleGhost : C.card2, padding: "14px 10px", textAlign: "center", cursor: "pointer", color: C.text }}>
                <div style={{ fontSize: 20 }}>🖼️</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: bannerPreview ? C.purpleSoft : C.sub, marginTop: 5 }}>{bannerPreview ? "Change banner" : "Banner image"}</div>
              </button>
            </div>

            <div style={{ marginBottom: 13 }}>
              <label style={labelStyle} htmlFor="ob-name">Name</label>
              <input id="ob-name" value={displayName} maxLength={30} onChange={(e) => setDisplayName(e.target.value)} placeholder="Jordan Rivera" style={inputStyle} />
            </div>
            <div style={{ marginBottom: 13 }}>
              <label style={labelStyle} htmlFor="ob-user">Username</label>
              <input id="ob-user" value={handle} maxLength={21} autoCapitalize="none" autoCorrect="off" onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/\s/g, ""))} placeholder="jordan_lifts" style={inputStyle} />
            </div>
            <div style={{ marginBottom: 13 }}>
              <label style={labelStyle} htmlFor="ob-bio">Bio</label>
              <textarea id="ob-bio" value={bio} rows={2} maxLength={120} onChange={(e) => setBio(e.target.value)} placeholder="What are you training for?" style={{ ...inputStyle, resize: "none" }} />
            </div>
            <div>
              <label style={labelStyle} htmlFor="ob-city">City, state, country</label>
              <input id="ob-city" value={city} maxLength={80} onChange={(e) => setCity(e.target.value)} placeholder="Las Vegas, NV, USA" style={inputStyle} />
            </div>
          </div>
        )}

        {/* ACCOUNTABILITY GROUP */}
        {step === "crew" && (
          <div>
            {H("Want an accountability group?", "We'll match you with 3–5 people chasing the same thing. Nobody sees that you signed up, and you can leave anytime.", 2)}

            <div role="radiogroup" aria-label="Open to an accountability group" style={{ display: "flex", gap: 10, marginTop: 20 }}>
              {[{ v: true, l: "Yes, I'm in" }, { v: false, l: "Not right now" }].map((o) => {
                const on = crewOpen === o.v;
                return (
                  <button key={String(o.v)} role="radio" aria-checked={on} onClick={() => { setCrewOpen(o.v); if (!o.v) { setFocus(null); setCardioType(null); } }} style={{
                    flex: 1, padding: "15px 10px", borderRadius: 16, fontSize: 15.5, fontWeight: 850, cursor: "pointer",
                    border: `1.5px solid ${on ? C.purpleSoft : C.border2}`, background: on ? C.purple : C.card, color: on ? "#fff" : C.text,
                  }}>{o.l}</button>
                );
              })}
            </div>

            {crewOpen && (
              <div style={{ marginTop: 26 }}>
                <div style={{ fontSize: 16, fontWeight: 850, marginBottom: 12 }}>What are you focusing on?</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {CREW_FOCUS.map((f) => chip(focus === f.id, f.label, () => { setFocus(f.id); if (f.id !== "cardio") setCardioType(null); }, f.sub))}
                </div>
              </div>
            )}

            {crewOpen && focus === "cardio" && (
              <div style={{ marginTop: 26 }}>
                <div style={{ fontSize: 16, fontWeight: 850, marginBottom: 4 }}>What kind of cardio?</div>
                <div style={{ fontSize: 13, color: C.sub, marginBottom: 12 }}>We pair runners with runners, swimmers with swimmers.</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
                  {CREW_CARDIO.map((c) => chip(cardioType === c.id, c.label, () => setCardioType(c.id)))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* SYNC */}
        {step === "sync" && (
          <div>
            {H("Connect your watch.", "Link Garmin or Apple Health and your workouts, steps and sleep come in automatically.", 3)}

            <div style={{ marginTop: 20 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 14, padding: 16, border: `1.5px solid ${garminConnected ? C.green : C.border2}`, borderRadius: 18, background: garminConnected ? "rgba(34,197,94,0.08)" : C.card, marginBottom: 12 }}>
                <div style={{ width: 52, height: 52, borderRadius: 15, flex: "0 0 auto", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 27, background: "#0B5E9C" }}>⌚</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 800, color: C.text }}>Garmin</div>
                  <div style={{ fontSize: 12.5, color: C.sub, marginTop: 3, lineHeight: 1.4 }}>Workouts, steps &amp; sleep from Garmin Connect.</div>
                </div>
                <button onClick={connectGarmin} disabled={garminBusy || garminConnected} style={{ flex: "0 0 auto", border: `1.5px solid ${garminConnected ? C.green : C.purpleSoft}`, background: garminConnected ? C.green : "transparent", color: garminConnected ? "#fff" : C.purpleSoft, fontSize: 13.5, fontWeight: 800, borderRadius: 99, padding: "9px 17px", cursor: garminConnected ? "default" : "pointer", minHeight: 40 }}>{garminConnected ? "Connected ✓" : garminBusy ? "…" : "Connect"}</button>
              </div>
              {garminMsg && <div style={{ fontSize: 12.5, color: C.red, margin: "-4px 4px 12px" }}>{garminMsg}</div>}

              {healthAvailable ? (
                <div style={{ display: "flex", alignItems: "center", gap: 14, padding: 16, border: `1.5px solid ${healthConnected ? C.green : C.border2}`, borderRadius: 18, background: healthConnected ? "rgba(34,197,94,0.08)" : C.card, marginBottom: 12 }}>
                  <div style={{ width: 52, height: 52, borderRadius: 15, flex: "0 0 auto", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 27, background: "#fff" }}>❤️</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 16, fontWeight: 800, color: C.text }}>Apple Health</div>
                    <div style={{ fontSize: 12.5, color: C.sub, marginTop: 3, lineHeight: 1.4 }}>Workouts, steps &amp; heart rate from your iPhone &amp; Apple Watch.</div>
                  </div>
                  <button onClick={connectHealth} disabled={healthBusy || healthConnected} style={{ flex: "0 0 auto", border: `1.5px solid ${healthConnected ? C.green : C.purpleSoft}`, background: healthConnected ? C.green : "transparent", color: healthConnected ? "#fff" : C.purpleSoft, fontSize: 13.5, fontWeight: 800, borderRadius: 99, padding: "9px 17px", cursor: healthConnected ? "default" : "pointer", minHeight: 40 }}>{healthConnected ? "Connected ✓" : healthBusy ? "…" : "Connect"}</button>
                </div>
              ) : (
                <div style={{ padding: 16, border: `1px solid ${C.border}`, borderRadius: 16, background: C.card2, fontSize: 13.5, color: C.sub, lineHeight: 1.5 }}>
                  Apple Health connects from the iPhone app. You can turn it on anytime in Settings.
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: 9, alignItems: "flex-start", marginTop: 16, padding: "13px 14px", borderRadius: 13, background: C.card2, border: `1px solid ${C.border}`, fontSize: 12.5, color: C.sub, lineHeight: 1.45 }}>
              <span>🔒</span>
              <span>You choose exactly what Livelee can read, and you can disconnect anytime in Settings.</span>
            </div>
          </div>
        )}

        {/* PEOPLE */}
        {step === "people" && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: "1.4px", textTransform: "uppercase", color: C.purpleSoft, marginBottom: 10 }}>Step 4 of 5</div>
            <h1 style={{ fontSize: 29, lineHeight: 1.12, fontWeight: 850, letterSpacing: "-0.5px", color: "#fff" }}>Find your people.</h1>
            <p style={{ fontSize: 14.5, lineHeight: 1.5, color: C.sub, marginTop: 10 }}>Follow a few athletes and your feed&apos;s got something in it the moment you walk in.</p>

            <div style={{ marginTop: 18 }}>
              {people.length === 0 && (
                <div style={{ padding: 16, border: `1px solid ${C.border}`, borderRadius: 16, background: C.card2, fontSize: 13.5, color: C.sub, lineHeight: 1.5 }}>
                  No suggestions yet — you can discover and follow athletes anytime from the Discover tab.
                </div>
              )}
              {people.map((p) => {
                const on = follows.has(p.id);
                const name = p.full_name || p.username || "Athlete";
                const av = (name || "A").charAt(0).toUpperCase();
                return (
                  <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 13, padding: 13, border: `1px solid ${C.border}`, borderRadius: 16, background: C.card, marginBottom: 11 }}>
                    <div style={{ width: 48, height: 48, borderRadius: "50%", flex: "0 0 auto", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 19, color: "#fff", fontWeight: 800, background: p.avatar_url ? `url(${p.avatar_url}) center/cover` : C.purple }}>{!p.avatar_url && av}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 15, fontWeight: 750, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</div>
                      <div style={{ fontSize: 12.5, color: C.sub, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>@{p.username || "athlete"}{p.followers_count ? ` · ${p.followers_count} followers` : ""}</div>
                    </div>
                    <button onClick={() => toggleFollow(p.id)} style={{ flex: "0 0 auto", border: `1.5px solid ${C.purple}`, background: on ? C.purple : "transparent", color: on ? "#fff" : C.purpleSoft, fontSize: 13.5, fontWeight: 800, borderRadius: 99, padding: "8px 17px", cursor: "pointer" }}>{on ? "Following" : "Follow"}</button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {/* GROUPS */}
        {step === "groups" && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: "1.4px", textTransform: "uppercase", color: C.purpleSoft, marginBottom: 10 }}>Step 5 of 5</div>
            <h1 style={{ fontSize: 29, lineHeight: 1.12, fontWeight: 850, letterSpacing: "-0.5px", color: "#fff" }}>Join a group.</h1>
            <p style={{ fontSize: 14.5, lineHeight: 1.5, color: C.sub, marginTop: 10 }}>Groups are where the challenges and leaderboards live. Jump into a few that match your vibe.</p>

            <div style={{ marginTop: 18 }}>
              {groups.length === 0 && (
                <div style={{ padding: 16, border: `1px solid ${C.border}`, borderRadius: 16, background: C.card2, fontSize: 13.5, color: C.sub, lineHeight: 1.5 }}>
                  No groups to show yet — you can browse and join groups anytime from the Connect tab.
                </div>
              )}
              {groups.length > 0 && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 11 }}>
                  {groups.map((g) => {
                    const on = joins.has(g.id);
                    const emoji = (g as any).emoji || "🏋️";
                    const members = g.members_count ?? 0;
                    return (
                      <button key={g.id} onClick={() => toggleJoin(g.id)} style={{ textAlign: "left", border: `1.5px solid ${on ? C.purple : C.border2}`, borderRadius: 16, background: C.card, padding: 14, cursor: "pointer", position: "relative", overflow: "hidden", color: C.text }}>
                        <span style={{ position: "absolute", top: 11, right: 11, fontSize: 11, fontWeight: 800, padding: "4px 9px", borderRadius: 99, background: on ? C.purple : C.card2, color: on ? "#fff" : C.sub, border: `1px solid ${on ? C.purple : C.border2}` }}>{on ? "Joined ✓" : "Join"}</span>
                        <div style={{ fontSize: 26 }}>{emoji}</div>
                        <div style={{ fontSize: 14.5, fontWeight: 800, color: C.text, marginTop: 8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", paddingRight: 6 }}>{g.name}</div>
                        <div style={{ fontSize: 11.5, color: C.sub, marginTop: 2 }}>{members} member{members === 1 ? "" : "s"}</div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
        {/* DONE */}
        {step === "done" && (
          <div>
            <div style={{ width: 96, height: 96, borderRadius: "50%", margin: "30px auto 24px", background: `linear-gradient(135deg, ${C.purple}, ${C.purpleSoft})`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 48 }}>🎉</div>
            <h1 style={{ fontSize: 29, lineHeight: 1.12, fontWeight: 850, letterSpacing: "-0.5px", color: "#fff", textAlign: "center", margin: 0 }}>You&apos;re in.</h1>
            <p style={{ fontSize: 14.5, lineHeight: 1.5, color: C.sub, marginTop: 10, textAlign: "center" }}>Your profile&apos;s set and your feed&apos;s ready. Time to put your first session on the board.</p>

            {crewOpen && (
              <div style={{ marginTop: 22, padding: 16, borderRadius: 16, border: `1.5px solid ${C.purpleSoft}`, background: C.purpleGhost }}>
                <div style={{ fontSize: 15.5, fontWeight: 850 }}>{crewResult === "matched" ? "🤝 You've got a crew!" : "🔎 Finding your crew"}</div>
                <div style={{ fontSize: 13, color: C.sub, marginTop: 4, lineHeight: 1.45 }}>
                  {crewResult === "matched"
                    ? "We matched you with people on the same goal. Say hi when you're ready."
                    : "We're finding your group in the background. Keep using Livelee, and we'll send you a notification as soon as we've matched you with 3–5 people chasing the same goal."}
                </div>
                {crewResult === "matched" && (
                  <button onClick={() => { try { sessionStorage.removeItem("ob_step"); } catch {} router.push("/crew"); }} style={{ marginTop: 12, border: "none", borderRadius: 12, padding: "10px 16px", background: C.purple, color: "#fff", fontWeight: 800, cursor: "pointer" }}>Meet your crew ›</button>
                )}
              </div>
            )}

            <div style={{ border: `1px solid ${C.border}`, borderRadius: 16, background: C.card, padding: "6px 16px", marginTop: 18 }}>
              {[
                { ok: true, t: "Profile", sk: `@${shownHandle}` },
                { ok: crewOpen === true, t: "Accountability group", sk: crewOpen ? (CREW_FOCUS.find((f) => f.id === focus)?.label || "Yes") + (cardioType ? ` · ${CREW_CARDIO.find((c) => c.id === cardioType)?.label}` : "") : "Not now" },
                { ok: healthConnected || garminConnected, t: "Watch", sk: garminConnected ? "Garmin" : healthConnected ? "Apple Health" : "Skipped" },
                { ok: follows.size > 0, t: "Following", sk: follows.size > 0 ? `${follows.size} athlete${follows.size === 1 ? "" : "s"}` : "Skipped" },
                { ok: joins.size > 0, t: "Groups", sk: joins.size > 0 ? `Joined ${joins.size}` : "Skipped" },
              ].map((r, idx, arr) => (
                <div key={idx} style={{ display: "flex", alignItems: "center", gap: 11, padding: "13px 0", borderBottom: idx < arr.length - 1 ? `1px solid ${C.border}` : "none", fontSize: 14, color: C.text }}>
                  <div style={{ width: 22, height: 22, borderRadius: "50%", background: r.ok ? "rgba(34,197,94,0.16)" : "#1B231E", color: r.ok ? C.green : C.dim, fontSize: 12, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", flex: "0 0 auto" }}>{r.ok ? "✓" : "–"}</div>
                  {r.t}
                  <span style={{ color: C.dim, marginLeft: "auto", fontSize: 12.5, textAlign: "right" }}>{r.sk}</span>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 12, color: C.dim, marginTop: 14, textAlign: "center", lineHeight: 1.5 }}>You can change any of this anytime from your profile or Settings.</div>
          </div>
        )}
      </div>

      {/* bottom CTA */}
      {step !== "type" && (
        <div style={{ padding: "12px 22px 24px", background: C.bg }}>
          {err && <div role="alert" style={{ fontSize: 13, color: C.red, marginBottom: 10, textAlign: "center" }}>{err}</div>}
          <button onClick={goNext} disabled={saving} style={{ width: "100%", border: "none", borderRadius: 16, padding: 16, fontSize: 16, fontWeight: 800, letterSpacing: "0.2px", color: "#fff", background: `linear-gradient(135deg, ${C.purple}, ${C.purpleDark})`, cursor: saving ? "default" : "pointer", opacity: saving ? 0.75 : 1 }}>{primary}</button>
        </div>
      )}
    </div>
  );
}
