"use client";
import type { ReactNode } from "react";

export function Segmented<T extends string>({ value, options, onChange, kind }: {
  value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; kind?: boolean;
}) {
  return (
    <div className={`seg ${kind ? "k" : ""}`} role="radiogroup">
      {options.map((o) => (
        <button key={o.v} type="button" role="radio" aria-checked={value === o.v} data-k={o.v} className={value === o.v ? "on" : ""} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <svg width="64" height="64" viewBox="0 0 64 64" fill="none" aria-hidden>
        <circle cx="32" cy="32" r="30" stroke="#ffffff18" />
        <path d="M14 32h6l4-10 6 20 6-28 5 24 4-6h5" stroke="#8fd3b9" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div style={{ color: "var(--fg)", fontWeight: 700, marginBottom: 6 }}>{title}</div>
      <p>{children}</p>
    </div>
  );
}

/** 話した時間の内訳（自分/相手/重なり/無音）。点数ではなく割合だけ。 */
export function Donut({ parts, center, sub }: { parts: { v: number; color: string }[]; center: string; sub: string }) {
  const total = parts.reduce((s, p) => s + p.v, 0) || 1;
  const R = 46, C = 2 * Math.PI * R;
  let off = 0;
  return (
    <svg width="132" height="132" viewBox="0 0 120 120" role="img" aria-label="話した時間の内訳">
      <circle cx="60" cy="60" r={R} fill="none" stroke="#ffffff0d" strokeWidth="12" />
      {parts.map((p, i) => {
        const len = (p.v / total) * C;
        const el = <circle key={i} cx="60" cy="60" r={R} fill="none" stroke={p.color} strokeWidth="12" strokeDasharray={`${Math.max(0, len - 2)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 60 60)" strokeLinecap="butt" />;
        off += len;
        return el;
      })}
      <text x="60" y="58" textAnchor="middle" fill="#f1efea" fontSize="17" fontWeight="700">{center}</text>
      <text x="60" y="74" textAnchor="middle" fill="#9a9892" fontSize="8">{sub}</text>
    </svg>
  );
}

import { CHOICE_LABEL, TIERS, type AsrChoice } from "@/lib/asr-tiers";

export function AsrPicker({ choice, onChange }: { choice: AsrChoice; onChange: (c: AsrChoice) => void }) {
  return (
    <>
      <label>文字起こしの精度</label>
      <select value={choice} onChange={(e) => onChange(e.target.value as AsrChoice)}>
        {(Object.keys(CHOICE_LABEL) as AsrChoice[]).map((c) => (
          <option key={c} value={c}>{CHOICE_LABEL[c]}</option>
        ))}
      </select>
      <p className="dim" style={{ margin: "8px 4px 0" }}>
        大きいモデルほど日本語の認識が良くなります（高精度 {TIERS.accurate.size}・標準 {TIERS.balanced.size}）。初回だけダウンロードします。
      </p>
    </>
  );
}
