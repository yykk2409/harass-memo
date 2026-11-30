"use client";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { mmss } from "@/components/Timeline";
import { Empty } from "@/components/ui";
import { useNotes } from "@/components/useNotes";
import { exportAll, importAll } from "@/lib/db";

const noteTitle = (n: { title: string; createdAt: string }) =>
  n.title.trim() || `${new Date(n.createdAt).toLocaleDateString("ja-JP", { month: "long", day: "numeric" })}のメモ`;

export default function Home() {
  const { notes, reload } = useNotes();
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => {
    const k = q.trim();
    return (notes ?? []).filter((n) => !k || [n.title, n.who, n.note, ...(n.transcript ?? []).map((l) => l.text)].join("\n").includes(k));
  }, [notes, q]);

  async function doExport() {
    const blob = new Blob([await exportAll()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `memo-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  async function doImport(file: File) {
    try {
      setMsg(`${await importAll(await file.text())}件を読み込みました`);
      await reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <>
      <div className="pagehead">
        <h1>メモ</h1>
        <div className="sub">{notes ? `${notes.length}件` : "　"}　面談の文字起こしと、自分のメモ</div>
      </div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="文字起こしやメモから探す" style={{ marginBottom: 16 }} />
      <div className="fabs">
        <Link href="/memo/new" className="fab sub2">＋ 手書き</Link>
        <Link href="/meeting/new" className="fab">● 面談を記録</Link>
      </div>
      {notes?.length === 0 && <Empty title="まだメモがありません">面談を記録すると、文字起こしがメモになります。手書きだけのメモも作れます。</Empty>}
      {notes && notes.length > 0 && shown.length === 0 && <p className="dim">見つかりません。</p>}
      {shown.map((n) => {
        const first = n.transcript?.[0]?.text;
        return (
          <Link key={n.id} href={`/memo/${n.id}`} className={`item ${n.durationMs > 0 ? "rec" : "hand"}`}>
            <div className="head">
              <b>{n.durationMs > 0 ? "面談" : "手書き"}</b>
              <span>{new Date(n.createdAt).toLocaleDateString("ja-JP", { year: "numeric", month: "numeric", day: "numeric" })}</span>
              {n.who && <span>・{n.who}</span>}
              {n.durationMs > 0 && <span className="chip">{mmss(n.durationMs)}</span>}
            </div>
            <div className="ttl">{noteTitle(n)}</div>
            <div className="body dim">{n.note || first || "（空）"}</div>
          </Link>
        );
      })}
      <h2>バックアップ</h2>
      <div className="row">
        <button onClick={doExport}>書き出す</button>
        <button onClick={() => fileRef.current?.click()}>読み込む</button>
        <input ref={fileRef} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && doImport(e.target.files[0])} />
        {msg && <span className="dim">{msg}</span>}
      </div>
    </>
  );
}
