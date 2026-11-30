"use client";
import { useEffect, useMemo, useState } from "react";
import { Empty } from "@/components/ui";
import { useNotes } from "@/components/useNotes";
import { getSettings, putSettings } from "@/lib/db";
import { computeTrends } from "@/lib/trends";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/types";

export default function Trends() {
  const { notes } = useNotes();
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    void getSettings().then((s) => { setSettings(s); setDraft(s.watchPhrases.join("\n")); });
  }, []);

  const t = useMemo(() => computeTrends(notes ?? [], settings.watchPhrases), [notes, settings.watchPhrases]);

  async function savePhrases() {
    const next = { ...settings, watchPhrases: draft.split("\n").map((s) => s.trim()).filter(Boolean) };
    setSettings(next);
    await putSettings(next);
  }

  const maxMonth = Math.max(1, ...t.months.map((m) => m.notes));

  return (
    <>
      <div className="pagehead">
        <h1>自分の傾向</h1>
        <div className="sub">自分のメモと発言を数えるだけ。点数や判定は出しません</div>
      </div>
      {t.total === 0 ? <Empty title="まだ数えるものがありません">面談を記録すると、ここに月ごとの件数と、自分の話した割合が出ます。</Empty> : (
        <>
          <div className="stats">
            <div className="stat"><b>{t.total}件</b><span>メモ（うち面談 {t.recorded}件）</span></div>
            <div className="stat"><b>{Math.round(t.recordedMs / 60000)}分</b><span>記録した面談の長さ</span></div>
          </div>
          <h2>月ごとの件数</h2>
          <div className="card">
            <div className="chart">
              {t.months.map((m) => (
                <div className="col" key={m.month}>
                  <div className="stack" style={{ height: `${(m.notes / maxMonth) * 100}%`, minHeight: 6 }}>
                    <i style={{ height: `${(m.recorded / m.notes) * 100}%`, background: "var(--accent)" }} />
                    <i style={{ height: `${((m.notes - m.recorded) / m.notes) * 100}%`, background: "var(--said)" }} />
                  </div>
                  <small>{Number(m.month.slice(5))}月</small>
                </div>
              ))}
            </div>
            <div className="key"><span><i style={{ background: "var(--accent)" }} />面談の記録</span><span><i style={{ background: "var(--said)" }} />手書き</span></div>
          </div>
          <h2>自分が話した割合</h2>
          <div className="panel"><table><tbody>
            {t.months.filter((m) => m.selfShare !== null).map((m) => (
              <tr key={m.month}>
                <th>{Number(m.month.slice(5))}月</th>
                <td style={{ width: "60%" }}>
                  <div className="meter" style={{ margin: "4px 0" }}><i style={{ width: `${Math.round((m.selfShare ?? 0) * 100)}%` }} /></div>
                </td>
                <td style={{ textAlign: "right" }}>{Math.round((m.selfShare ?? 0) * 100)}%</td>
              </tr>
            ))}
          </tbody></table></div>
          <p className="dim" style={{ margin: "0 4px" }}>面談で、自分が話していた時間の割合です。多い・少ないの良し悪しは決めません。</p>
        </>
      )}
      <h2>気をつけたい言い回し</h2>
      <p className="dim" style={{ margin: "0 4px 10px" }}>1行に1つ。面談の文字起こしの中の、自分の発言に何回出てきたかを数えます。</p>
      <textarea style={{ minHeight: 100 }} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={"例:\nちゃんと\nとりあえず"} />
      <div className="row" style={{ marginTop: 10 }}><button onClick={savePhrases}>保存</button></div>
      {t.phrases.length > 0 && (
        <div className="panel" style={{ marginTop: 14 }}><table><tbody>
          {t.phrases.map((p) => (
            <tr key={p.phrase}>
              <th style={{ width: "45%", color: "var(--fg)" }}>「{p.phrase}」</th>
              <td><b>{p.total}回</b> <span className="dim">{Object.entries(p.byMonth).sort().map(([m, c]) => `${Number(m.slice(5))}月 ${c}`).join(" ・ ")}</span></td>
            </tr>
          ))}
        </tbody></table></div>
      )}
    </>
  );
}
