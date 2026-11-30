"use client";
import { useCallback, useEffect, useState } from "react";
import { listMeetings } from "@/lib/db";
import type { MeetingRecord } from "@/lib/types";

export function useNotes() {
  const [notes, setNotes] = useState<MeetingRecord[] | null>(null);
  const reload = useCallback(async () => setNotes(await listMeetings()), []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { notes, reload };
}
