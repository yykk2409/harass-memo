"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const I = (d: string) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

const TABS = [
  { href: "/", label: "メモ", icon: I("M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h6") },
  { href: "/meeting/new", label: "記録", icon: I("M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4") },
  { href: "/practice", label: "練習", icon: I("M4 5h16v11H9l-5 4z") },
  { href: "/trends", label: "傾向", icon: I("M5 20V11M12 20V4M19 20v-6") },
];

export function TabBar() {
  const path = usePathname();
  const active = (h: string) => (h === "/" ? path === "/" || path.startsWith("/memo") : h === "/meeting/new" ? path.startsWith("/meeting") || path.startsWith("/join") : path.startsWith(h));
  return (
    <nav className="tabbar" aria-label="メインメニュー">
      {TABS.map((t) => (
        <Link key={t.href} href={t.href} className={active(t.href) ? "on" : ""} aria-current={active(t.href) ? "page" : undefined}>
          {t.icon}
          <span>{t.label}</span>
        </Link>
      ))}
    </nav>
  );
}
