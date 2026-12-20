import { useEffect, useState } from "react";
import { createClient } from "../../src/semantic/client.js";
import { openTransport } from "../../src/semantic/transport.js";
import type { Entry } from "./inbox";

export type Hit = { name: string; version: string; quote: string; score: number };
export type Reference = { note: Entry; quote: string; why?: string; includeThought?: boolean };
export type Engine = ReturnType<typeof createClient>;

// 首屏和快速记录不载入模型。查询与当前快照绑定，切换筛选时不展示上一轮的命中。
export function useKnowledge(notes: Entry[], enabled: boolean, text: string) {
  const [client] = useState(() => createClient(openTransport));
  const [phase, setPhase] = useState("idle");
  const [found, setFound] = useState<{ notes: Entry[]; text: string; hits: Hit[] }>();
  useEffect(() => {
    const off = client.subscribe((s: { phase: string }) => setPhase(s.phase));
    return () => {
      off();
      client.replace("", []);
    };
  }, [client]);
  useEffect(() => {
    if (enabled) client.replace("iphone", notes);
    else client.replace("", []);
  }, [enabled, notes, client]);
  useEffect(() => {
    if (!enabled || !text || phase !== "ready") return;
    let retired = false;
    const timer = setTimeout(async () => {
      const hits = (await client.search(text)) as Hit[];
      if (!retired) setFound({ notes, text, hits });
    }, 150);
    return () => {
      retired = true;
      clearTimeout(timer);
    };
  }, [client, notes, text, enabled, phase]);
  return { client, phase, hits: found?.text === text && found.notes === notes ? found.hits : [] };
}
