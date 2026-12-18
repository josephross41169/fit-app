"use client";

import { useRouter } from "next/navigation";
import CrewPanel from "@/components/CrewPanel";

// Your accountability group on its own page (notification links land here).
// The same panel is the first tab of the Connect page (/rivals).
export default function CrewPage() {
  const router = useRouter();
  return (
    <div style={{ minHeight: "100vh", background: "#0E1311", color: "#EEF3F0", maxWidth: 640, margin: "0 auto", padding: "20px 18px 100px" }}>
      <button onClick={() => router.back()} style={{ background: "none", border: "none", color: "#9DB0A6", fontSize: 14, fontWeight: 700, cursor: "pointer", padding: "8px 0", minHeight: 40 }}>‹ Back</button>
      <CrewPanel />
    </div>
  );
}
