"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import LiveleeLogo from "@/components/LiveleeLogo";
import { supabase } from "@/lib/supabase";
import { track } from "@/components/PostHogProvider";

// ─────────────────────────────────────────────────────────────────────────────
// Create account — step one of signup (Joey's flow, Dec 2026):
//   1. Email + password (+ birth date for the 13+ age gate)
//   2. Confirm email (required)
//   3. Everything else — business or personal, profile, crew questions,
//      sync, people, groups — happens in /onboarding after confirming.
//
// Birth date stays here, before any account exists: COPPA and Apple both want
// the age check done before we collect anything from someone under 13.
//
// The profile row is created by a DB trigger from the metadata below, so we
// pass a temporary unique username; the person picks their real one in the
// profile step of onboarding.
// ─────────────────────────────────────────────────────────────────────────────

const G = "#1F5F3F";
const DARK_BG = "#0E1311";
const DARK_CARD = "#161D19";
const DARK_BORDER = "#232C27";
const DARK_INPUT = "#161D19";

/** Where the confirmation link lands: the setup flow on this same site. */
function confirmRedirect() {
  if (typeof window === "undefined") return "https://liveleeapp.com/onboarding";
  const o = window.location.origin;
  // The native app runs from capacitor://localhost — the email link must open the website.
  return /^https?:\/\//.test(o) && !o.includes("localhost") ? `${o}/onboarding` : "https://liveleeapp.com/onboarding";
}

export default function SignupPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent" | string>("idle");

  async function handleSignup(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    // ── Age gate: must be 13+ (COPPA minimum, Apple requires enforcement) ──
    if (!birthDate) { setError("Please enter your birth date."); setLoading(false); return; }
    const birth = new Date(birthDate);
    if (isNaN(birth.getTime())) { setError("Invalid birth date."); setLoading(false); return; }
    const today = new Date();
    let age = today.getFullYear() - birth.getFullYear();
    const m = today.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
    if (age < 13) { setError("You must be at least 13 years old to sign up."); setLoading(false); return; }
    if (age > 120) { setError("Please enter a valid birth date."); setLoading(false); return; }

    try {
      const tempUsername = `user_${Math.random().toString(36).slice(2, 10)}`;
      const { data, error: signUpError } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: confirmRedirect(),
          data: {
            full_name: "",
            username: tempUsername,
            birth_date: birthDate,
            account_type: "personal",
          },
        },
      });

      if (signUpError) {
        setError(signUpError.message);
        setLoading(false);
        return;
      }

      if (data?.user) {
        track("signup", { account_type: "pending" });
        try {
          await supabase.from("users").update({ birth_date: birthDate } as any).eq("id", data.user.id);
        } catch { /* column may not exist yet — fine */ }
      }

      // With "Confirm email" on in Supabase, signUp returns no session and the
      // person must click the link first. If it's still off, go straight on.
      if (data?.session) {
        router.push("/onboarding");
      } else {
        setNeedsEmailVerification(true);
        setLoading(false);
      }
    } catch (err: any) {
      setError(err?.message || "Something went wrong. Please try again.");
      setLoading(false);
    }
  }

  async function resend() {
    setResendState("sending");
    try {
      const { error: err } = await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: confirmRedirect() } });
      setResendState(err ? err.message : "sent");
    } catch (e: any) {
      setResendState(e?.message || "Couldn't resend. Try again in a minute.");
    }
  }

  const inputStyle: React.CSSProperties = {
    width: "100%",
    padding: "13px 16px",
    borderRadius: 14,
    border: `1.5px solid ${DARK_BORDER}`,
    background: DARK_INPUT,
    fontSize: 15,
    color: "#E2E8F0",
    outline: "none",
    boxSizing: "border-box",
  };
  const labelStyle: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: "#6B7280", display: "block", marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.8 };

  if (needsEmailVerification) return (
    <div style={{ minHeight: "100vh", background: DARK_BG, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ width: "100%", maxWidth: 420, textAlign: "center" }}>
        <div style={{ fontSize: 64, marginBottom: 12 }}>✉️</div>
        <h1 style={{ fontSize: 28, fontWeight: 900, color: "#4A9D6E", margin: "0 0 12px", letterSpacing: -0.5 }}>
          Confirm your email
        </h1>
        <p style={{ color: "#9CA3AF", fontSize: 15, lineHeight: 1.6, marginBottom: 8 }}>
          We sent a confirmation link to
        </p>
        <p style={{ color: "#E2E8F0", fontSize: 16, fontWeight: 700, marginBottom: 28, overflowWrap: "anywhere" }}>
          {email}
        </p>
        <div style={{ background: DARK_CARD, borderRadius: 16, padding: 22, border: `1.5px solid ${DARK_BORDER}`, marginBottom: 22, textAlign: "left" as const }}>
          <div style={{ fontSize: 13, color: "#9CA3AF", lineHeight: 1.7 }}>
            <div style={{ marginBottom: 8 }}>1. Open the email from Livelee</div>
            <div style={{ marginBottom: 8 }}>2. Tap &ldquo;Confirm your email&rdquo;</div>
            <div>3. You&apos;ll come right back here to set up your profile</div>
          </div>
        </div>
        <p style={{ color: "#6B7280", fontSize: 13, marginBottom: 16 }}>
          Don&apos;t see it? Check your spam folder.
        </p>
        <button onClick={resend} disabled={resendState === "sending" || resendState === "sent"} style={{ display: "block", width: "100%", padding: "13px 0", borderRadius: 16, background: "transparent", color: "#4A9D6E", fontWeight: 700, fontSize: 15, border: `1.5px solid ${G}`, cursor: "pointer", marginBottom: 10 }}>
          {resendState === "sending" ? "Sending…" : resendState === "sent" ? "Sent ✓ Check your inbox" : "Resend email"}
        </button>
        {!["idle", "sending", "sent"].includes(resendState) && (
          <div style={{ fontSize: 13, color: "#FCA5A5", marginBottom: 10 }}>{resendState}</div>
        )}
        <Link href="/login" style={{ display: "inline-block", marginTop: 6, color: "#9CA3AF", fontWeight: 700, fontSize: 14, textDecoration: "none" }}>
          Already confirmed? Sign in
        </Link>
      </div>
    </div>
  );

  return (
    <div style={{ minHeight: "100vh", background: DARK_BG, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ width: "100%", maxWidth: 420 }}>
        <div style={{ textAlign: "center", marginBottom: 28 }}>
          <h1 style={{ margin: "0 0 10px", display: "flex", justifyContent: "center" }}><LiveleeLogo height={46} /></h1>
          <p style={{ color: "#E2E8F0", fontSize: 20, fontWeight: 800, margin: "14px 0 4px" }}>Create your account</p>
          <p style={{ color: "#9CA3AF", fontSize: 14, margin: 0 }}>Start with your email. You&apos;ll set up your profile next.</p>
        </div>

        <form onSubmit={handleSignup} style={{ background: DARK_CARD, borderRadius: 24, padding: 24, border: `1.5px solid ${DARK_BORDER}` }}>
          <div style={{ marginBottom: 16 }}>
            <label style={labelStyle} htmlFor="su-email">Email</label>
            <input id="su-email" style={inputStyle} type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} required />
          </div>

          <div style={{ marginBottom: 16 }}>
            <label style={labelStyle} htmlFor="su-pass">Password</label>
            <input id="su-pass" style={inputStyle} type="password" autoComplete="new-password" placeholder="At least 8 characters" minLength={8} value={password} onChange={e => setPassword(e.target.value)} required />
          </div>

          {/* Birth date — 13+ age gate (COPPA), checked before an account exists. */}
          <div style={{ marginBottom: 20 }}>
            <label style={labelStyle} htmlFor="su-dob">Birth date</label>
            <input
              id="su-dob"
              style={inputStyle}
              type="date"
              value={birthDate}
              onChange={e => setBirthDate(e.target.value)}
              max={(() => {
                const d = new Date();
                d.setFullYear(d.getFullYear() - 13);
                return d.toISOString().split("T")[0];
              })()}
              min="1900-01-01"
              required
            />
            <div style={{ fontSize: 11, color: "#6B7280", marginTop: 6 }}>
              You must be at least 13 to join. This isn&apos;t shown on your profile.
            </div>
          </div>

          {error && (
            <div style={{ background: "#2D1515", border: "1.5px solid #7F1D1D", borderRadius: 12, padding: "10px 14px", marginBottom: 16, fontSize: 13, color: "#FCA5A5" }}>
              ⚠️ {error}
            </div>
          )}

          <button type="submit" disabled={loading} style={{
            width: "100%", padding: "15px 0", borderRadius: 16, border: "none",
            background: loading ? DARK_BORDER : `linear-gradient(135deg, ${G}, #4A9D6E)`,
            color: "#fff", fontWeight: 900, fontSize: 16,
            cursor: loading ? "not-allowed" : "pointer",
          }}>
            {loading ? "Creating account…" : "Create account"}
          </button>

          <div style={{ textAlign: "center", marginTop: 18, fontSize: 14, color: "#6B7280" }}>
            Already have an account?{" "}
            <Link href="/login" style={{ color: "#4A9D6E", fontWeight: 700, textDecoration: "none" }}>Sign in</Link>
          </div>
        </form>
      </div>
    </div>
  );
}
