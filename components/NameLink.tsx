"use client";
// A person's name (or avatar) that opens their profile when tapped (FIT-91).
// Stops the tap from also triggering whatever row or card it sits in, so a
// name inside a clickable notification or chat row goes to the profile.

import { useRouter } from "next/navigation";
import { profileHref } from "@/lib/profileLink";

export default function NameLink({ username, userId, children, style, title }: {
  username?: string | null;
  userId?: string | null;
  children: React.ReactNode;
  style?: React.CSSProperties;
  title?: string;
}) {
  const router = useRouter();
  const href = profileHref(username, userId);
  if (!href) return <span style={style}>{children}</span>;
  return (
    // A span with link semantics (not <a>) so it can sit inside rows that are
    // themselves buttons without nesting interactive elements in the DOM.
    <span
      role="link"
      tabIndex={0}
      title={title}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); router.push(href); }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); router.push(href); } }}
      style={{ color: "inherit", textDecoration: "none", cursor: "pointer", ...style }}
    >
      {children}
    </span>
  );
}
