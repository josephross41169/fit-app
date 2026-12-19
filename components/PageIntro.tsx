"use client";
// First-visit intro: the first time a new user (account under 14 days old)
// opens a main page, a small card explains what the page is for. "Got it"
// hides it for good. Opening a page also marks it seen for the first-week
// guide on Home (components/FirstWeekGuide.tsx).

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { accountAgeDays, seenKey } from "@/components/FirstWeekGuide";

type Intro = { id: string; match: RegExp; icon: string; title: string; points: string[] };
const INTROS: Intro[] = [
  { id: "feed", match: /^\/feed\/?$/, icon: "🏠", title: "Social", points: ["Workouts, PRs and posts from people you follow.", "Posts from your groups show up here too.", "Follow people from Discover to fill it up."] },
  { id: "post", match: /^\/post\/?$/, icon: "➕", title: "Log anything", points: ["Workouts, nutrition and recovery all live here.", "Your session time is tracked from your first lift to your last.", "If you have an AI plan, today's workout and meals show at the top."] },
  { id: "stats", match: /^\/stats\/?$/, icon: "📊", title: "Your Stats", points: ["Workout, Nutrition and Body tabs show everything you log.", "Switch between week, month and year at the top.", "Steps and calories come in from Apple Health."] },
  { id: "groups", match: /^\/(groups\/|connect\/?$)/, icon: "👥", title: "Groups", points: ["Post, run polls, ask questions and share recipes.", "A new weekly check-in goes up every Monday.", "Group posts show in your feed too."] },
  { id: "connect", match: /^\/rivals\/?$/, icon: "🤝", title: "Connect", points: ["Accountability group: get matched with a few people and set a weekly goal together.", "Couples: train together and track each other's progress.", "Groups that go quiet for 2 weeks lose inactive members."] },
  { id: "plan", match: /^\/workout-plan\/?$/, icon: "🤖", title: "AI Coach", points: ["Tell it your goals, injuries, equipment and foods you like.", "It builds your workouts and meals with recipes.", "Each week it checks what you logged and fine-tunes the plan."] },
  { id: "challenges", match: /^\/challenges\/?$/, icon: "🏆", title: "Challenges", points: ["Join a challenge solo or with friends.", "Most tasks check themselves off when you log.", "Finish to earn badges."] },
  { id: "recap", match: /^\/recap(\/|$)/, icon: "🗓️", title: "Weekly recap", points: ["Your whole week in one place.", "Share it to your story or with friends."] },
];

export default function PageIntro({ createdAt }: { createdAt?: string | null }) {
  const pathname = usePathname() || "";
  const [intro, setIntro] = useState<Intro | null>(null);

  useEffect(() => {
    setIntro(null);
    const it = INTROS.find((i) => i.match.test(pathname));
    if (!it) return;
    try {
      localStorage.setItem(seenKey(it.id), "1");
      if (accountAgeDays(createdAt) >= 14) return;
      if (localStorage.getItem(`ll_intro_${it.id}`) === "1") return;
    } catch { return; }
    const t = setTimeout(() => setIntro(it), 700);
    return () => clearTimeout(t);
  }, [pathname, createdAt]);

  if (!intro) return null;
  const close = () => { try { localStorage.setItem(`ll_intro_${intro.id}`, "1"); } catch {} setIntro(null); };

  return (
    <div className="ll-intro" role="dialog" aria-label={intro.title}>
      <style>{`
        .ll-intro{position:fixed;z-index:160;right:20px;bottom:24px;width:340px;max-width:calc(100vw - 24px);
          background:#121A16;border:1.5px solid #2E6B4A;border-radius:18px;padding:16px 18px;box-shadow:0 12px 40px rgba(0,0,0,.5);
          animation:llIntroIn .25s ease-out}
        @keyframes llIntroIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
        @media (max-width: 767px){.ll-intro{left:12px;right:12px;width:auto;bottom:calc(84px + env(safe-area-inset-bottom, 0px))}}
      `}</style>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 24 }}>{intro.icon}</span>
        <div style={{ flex: 1, fontWeight: 900, fontSize: 16, color: "#F0F0F0" }}>{intro.title}</div>
        <button type="button" aria-label="Close" onClick={close} style={{ background: "none", border: "none", color: "#6B7280", fontSize: 16, cursor: "pointer" }}>✕</button>
      </div>
      <ul style={{ margin: "10px 0 12px", paddingLeft: 18, color: "#C9D3CD", fontSize: 13.5, lineHeight: 1.55 }}>
        {intro.points.map((p, i) => <li key={i}>{p}</li>)}
      </ul>
      <button type="button" onClick={close} style={{ width: "100%", padding: "10px 0", borderRadius: 12, border: "none", background: "#4A9D6E", color: "#fff", fontWeight: 800, fontSize: 14, cursor: "pointer", fontFamily: "inherit" }}>Got it</button>
    </div>
  );
}
