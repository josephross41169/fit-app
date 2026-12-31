"use client";
// ── components/ProfileModerationMenu.tsx ────────────────────────────────────
// The "⋯" button on someone else's profile: report them or block them.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { clearBlockCache } from "@/lib/blocks";
import ReportModal, { ReportTarget } from "@/components/ReportModal";

const item = {
  display: "block", width: "100%", padding: "13px 16px", border: "none", background: "transparent",
  textAlign: "left", fontSize: 14, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
} as const;

export default function ProfileModerationMenu({ userId, name }: { userId: string; name: string }) {
  const { user } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<ReportTarget | null>(null);

  if (!user || user.id === userId) return null;

  async function block() {
    if (!user || busy) return;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "block_user", payload: { blockerId: user.id, blockedId: userId } }),
      });
      if (!res.ok) throw new Error();
      clearBlockCache();
      router.replace("/feed");
    } catch {
      setError("Couldn't block. Try again.");
      setBusy(false);
    }
  }

  return (
    <div style={{ position: "relative", flexShrink: 0 }}>
      <button aria-label="More options" aria-expanded={open} onClick={() => setOpen(o => !o)}
        style={{ height: "100%", padding: "11px 14px", borderRadius: 14, border: "1.5px solid #2A3A2A", background: "transparent", color: "#9CA3AF", fontWeight: 900, fontSize: 14, cursor: "pointer" }}>
        ⋯
      </button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 998 }} />
          <div style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 999, minWidth: 170, background: "#1B231E", border: "1px solid #2A3A2A", borderRadius: 14, overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,0.5)" }}>
            <button style={{ ...item, color: "#E2E8F0" }} onClick={() => { setOpen(false); setReport({ type: "user", id: userId }); }}>Report</button>
            <button style={{ ...item, color: "#FCA5A5" }} onClick={() => { setOpen(false); setError(""); setConfirming(true); }}>Block</button>
          </div>
        </>
      )}
      {confirming && (
        <div onClick={() => !busy && setConfirming(false)} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div role="dialog" aria-modal="true" onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 360, background: "#161D19", border: "1px solid #2A3A2A", borderRadius: 18, padding: 22 }}>
            <div style={{ fontSize: 18, fontWeight: 900, color: "#F0F0F0", marginBottom: 8 }}>Block {name}?</div>
            <div style={{ fontSize: 14, color: "#CBD5E1", lineHeight: 1.5, marginBottom: 18 }}>
              You won&apos;t see each other anywhere on Livelee. They won&apos;t be told. You can undo this in Settings.
            </div>
            {error && <div style={{ fontSize: 13, color: "#FCA5A5", marginBottom: 12 }}>{error}</div>}
            <div style={{ display: "flex", gap: 10 }}>
              <button disabled={busy} onClick={() => setConfirming(false)} style={{ flex: 1, padding: "11px 14px", borderRadius: 12, border: "1px solid #2A3A2A", background: "transparent", color: "#E2E8F0", fontWeight: 700, fontSize: 14, cursor: "pointer" }}>Cancel</button>
              <button disabled={busy} onClick={block} style={{ flex: 1, padding: "11px 14px", borderRadius: 12, border: "none", background: "#DC2626", color: "#fff", fontWeight: 800, fontSize: 14, cursor: "pointer", opacity: busy ? 0.6 : 1 }}>{busy ? "Blocking..." : "Block"}</button>
            </div>
          </div>
        </div>
      )}
      <ReportModal target={report} onClose={() => setReport(null)} />
    </div>
  );
}
