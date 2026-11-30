"use strict";
// 会議メモ: マイクの音を16 kHzで送り、文字起こしを表示する。AIの判定は会議が終わるまで受け取らない。
const params = new URLSearchParams(location.search);
const device = (params.get("device") || "").toUpperCase();
const token = params.get("token") || "";
const $ = (id) => document.getElementById(id);

let ws = null;
let status = null;
let segments = [];
let notes = [];
let result = null;
let wantSetup = false; // 「新しい会議」を押した

const LEVELS = ["段階0", "段階1", "段階2", "段階3"];
const TYPE_LABEL = {
  mental_attack: "精神的な攻撃", isolation: "人間関係からの切り離し", excessive_demand: "過大な要求",
  insufficient_demand: "過小な要求", privacy_intrusion: "個の侵害", physical_threat: "身体的な攻撃",
  interruption_pressure: "遮り・圧力",
};

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---- 接続 ---------------------------------------------------------------
function connect() {
  if (!["A", "B"].includes(device)) {
    $("state").textContent = "URLに ?device=A または B が必要です";
    return;
  }
  $("who").textContent = device;
  $("who").className = "badge " + device;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws/memo/${device}?token=${encodeURIComponent(token)}`);
  ws.binaryType = "arraybuffer";
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = (e) => {
    $("state").textContent = e.code === 4401 ? "トークンが違います" : e.code === 4409 ? "別のタブで開かれました" : "切断。再接続中…";
    $("state").className = "pill";
    if (e.code !== 4401 && e.code !== 4409) setTimeout(connect, 2000);
  };
}

function send(cmd) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(cmd));
}

function handle(m) {
  if (m.kind === "status") { status = m; renderStatus(); }
  else if (m.kind === "snapshot") { segments = m.segments; notes = m.notes; result = m.result; renderAll(); }
  else if (m.kind === "segment") { segments = [...segments, m.segment]; renderMemo(); }
  else if (m.kind === "note") { notes = [...notes, m.note]; renderMemo(); }
}

// ---- マイク -------------------------------------------------------------
async function startMic() {
  if (!navigator.mediaDevices || !window.AudioWorkletNode) {
    $("micmsg").textContent = "このページではマイクを使えません。localhost か https で開いてください（READMEの「メモアプリ」）。";
    return;
  }
  try {
    // 音量の差で話者を分けるので、ブラウザ側の自動調整は切る
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule("worklet.js");
    const node = new AudioWorkletNode(ctx, "pcm");
    node.port.onmessage = (e) => { if (ws && ws.readyState === 1) ws.send(e.data); };
    const silent = ctx.createGain();
    silent.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(node);
    node.connect(silent).connect(ctx.destination);
    $("mic").disabled = true;
    $("micmsg").textContent = "マイクを使っています";
  } catch (err) {
    $("micmsg").textContent = "マイクを開けませんでした: " + err.message;
  }
}

// ---- 表示 ---------------------------------------------------------------
function renderStatus() {
  const s = status;
  const recording = s.state === "recording";
  const pill = $("state");
  pill.textContent = { idle: "待機中", recording: "記録中", judging: "判定中", done: "終了" }[s.state] || s.state;
  pill.className = "pill" + (recording ? " rec" : "");
  for (const d of ["A", "B"]) {
    $("dot" + d).className = "dot" + (s.devices[d].connected ? " on" : "");
    $("meter" + d).style.width = Math.max(0, Math.min(100, (s.devices[d].level_db + 70) * (100 / 60))) + "%";
  }
  $("consenttext").textContent = s.consent_text;
  $("consent").checked = !!s.consent[device];
  $("role").value = s.roles[device] || "";
  $("calnote").textContent = s.calibration.note || (s.calibration.ok ? "調整済み" : "");
  $("start").disabled = !s.can_start;
  $("startmsg").textContent = s.message || "";
  $("elapsed").textContent = recording ? fmt(s.elapsed_ms) : "";
  const showSetup = s.state === "idle" || (s.state === "done" && wantSetup);
  $("setup").classList.toggle("hidden", !showSetup);
  $("live").classList.toggle("hidden", !recording);
  $("judging").classList.toggle("hidden", s.state !== "judging");
  $("done").classList.toggle("hidden", !(s.state === "done" && !wantSetup));
  if (s.state !== "done") wantSetup = false;
}

function renderAll() { renderMemo(); renderResult(); }

function line(item, withReading) {
  const li = el("li");
  li.append(el("span", "time", fmt(item.start_ms)));
  if (item.text !== undefined && item.speaker !== undefined) {
    li.append(el("span", "badge " + (item.speaker || "none"), item.speaker || "?"));
    li.append(el("span", "text", item.text + (item.overlap ? "（重なり）" : "")));
  } else {
    li.append(el("span", "badge " + (item.device || "none"), item.device));
    li.append(el("span", "text note-line", "✎ " + item.text));
  }
  return li;
}

function renderMemo() {
  const ul = $("memo");
  ul.replaceChildren();
  if ($("hide").checked) { ul.append(el("li", "muted", "（文字を隠しています）")); return; }
  const items = [...segments, ...notes].sort((a, b) => a.start_ms - b.start_ms);
  for (const it of items) ul.append(line(it));
  window.scrollTo(0, document.body.scrollHeight);
}

function renderResult() {
  const ul = $("result");
  ul.replaceChildren();
  const box = $("resultmsg");
  box.replaceChildren();
  if (!result) return;
  if (result.status !== "ok") {
    box.append(el("p", "warn", "判定できませんでした: " + (result.error || "")));
    box.append(el("p", "muted", "ローカルLLMを起動してから「もう一度判定する」を押してください。文字起こしは保存されています。"));
  } else {
    box.append(el("p", "muted", `判定: ${result.engine}（ルーブリック${result.rubric_version}）／ 見返す候補 ${result.candidates.length} 件`));
  }
  const onlyCand = $("onlycand").checked;
  const items = [...segments, ...notes].sort((a, b) => a.start_ms - b.start_ms);
  for (const it of items) {
    const r = result.readings && result.readings[String(it.id)];
    const cand = r && result.candidates.includes(it.id);
    if (onlyCand && !cand) continue;
    const li = line(it);
    if (cand) li.classList.add("cand");
    if (r && r.level >= 1) {
      const types = (r.types || []).map((t) => TYPE_LABEL[t] || t).join("・");
      const box2 = el("div", "reading");
      box2.append(el("div", "", `AIの目安: ${LEVELS[r.level]}${types ? "（" + types + "）" : ""}`));
      if (r.quote) box2.append(el("div", "muted", "引用: 「" + r.quote + "」"));
      if (r.reason) box2.append(el("div", "muted", r.reason));
      li.append(box2);
    }
    ul.append(li);
  }
  if (!ul.children.length) ul.append(el("li", "muted", onlyCand ? "見返す候補はありませんでした。" : "発言がありません。"));
}

// ---- 操作 ---------------------------------------------------------------
$("mic").onclick = startMic;
$("consent").onchange = (e) => send({ cmd: "consent", value: e.target.checked });
$("role").onchange = (e) => send({ cmd: "role", value: e.target.value });
$("start").onclick = () => { wantSetup = false; send({ cmd: "start" }); };
$("stop").onclick = () => { if (confirm("会議を終了します。")) send({ cmd: "stop" }); };
$("rejudge").onclick = () => send({ cmd: "judge" });
$("again").onclick = () => { wantSetup = true; segments = []; notes = []; result = null; if (status) renderStatus(); renderAll(); };
$("hide").onchange = renderMemo;
$("onlycand").onchange = renderResult;
document.querySelectorAll(".calbtn").forEach((b) => (b.onclick = () => send({ cmd: "calibrate", who: b.dataset.who })));
function addNote() {
  const t = $("note").value.trim();
  if (t) send({ cmd: "note", text: t });
  $("note").value = "";
}
$("addnote").onclick = addNote;
$("note").onkeydown = (e) => { if (e.key === "Enter") addNote(); };

connect();
