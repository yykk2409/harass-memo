"use client";
import { DEFAULT_SETTINGS, type MeetingRecord, type Settings } from "./types";

// データはこのブラウザのIndexedDBだけに保存する。サーバーにも外部にも送らない。
const DB_NAME = "memo-next";
const DB_VERSION = 2;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meetings")) db.createObjectStore("meetings", { keyPath: "id" });
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(
  store: "settings" | "meetings",
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// 古い形式(題・相手が無い)の記録も読めるようにする
const norm = (m: MeetingRecord): MeetingRecord => ({ ...m, title: m.title ?? "", who: m.who ?? "", note: m.note ?? "", transcript: m.transcript ?? [] });

export async function listMeetings(): Promise<MeetingRecord[]> {
  const all = (await tx<MeetingRecord[]>("meetings", "readonly", (s) => s.getAll())).map(norm);
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export const getMeeting = async (id: string) => {
  const m = await tx<MeetingRecord | undefined>("meetings", "readonly", (s) => s.get(id));
  return m ? norm(m) : undefined;
};
export const putMeeting = (m: MeetingRecord) => tx("meetings", "readwrite", (s) => s.put(m));
export const deleteMeeting = (id: string) => tx("meetings", "readwrite", (s) => s.delete(id));

export async function getSettings(): Promise<Settings> {
  const row = await tx<{ key: string; value: Settings } | undefined>("settings", "readonly", (s) => s.get("main"));
  return { ...DEFAULT_SETTINGS, ...(row?.value ?? {}) };
}
export const putSettings = (value: Settings) => tx("settings", "readwrite", (s) => s.put({ key: "main", value }));

export function newId(): string {
  return crypto.randomUUID();
}

export async function exportAll(): Promise<string> {
  return JSON.stringify({ v: 2, meetings: await listMeetings(), settings: await getSettings() }, null, 2);
}

export async function importAll(json: string): Promise<number> {
  const data = JSON.parse(json) as { v?: number; meetings?: MeetingRecord[]; settings?: Settings };
  if (data.v !== 2 || !Array.isArray(data.meetings)) throw new Error("形式が違います");
  for (const m of data.meetings) await putMeeting({ ...m, title: m.title ?? "", who: m.who ?? "" });
  if (data.settings) await putSettings({ ...DEFAULT_SETTINGS, ...data.settings });
  return data.meetings.length;
}
