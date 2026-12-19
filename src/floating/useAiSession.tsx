// 每个结果面板只保留一个在途任务。运行号守住异步读图、系统翻译和最后一次合帧，
// AbortSignal 则实际停止网络请求，避免关闭窗口后后台继续读模型输出。
import { useCallback, useEffect, useRef, useState } from "react";
import { aiChat, type AiStreamHandlers } from "../shared/ai";
import type { ChatMessage } from "../shared/types";
import { t } from "../shared/i18n";

export function useAiSession() {
  const runIdRef = useRef(0);
  const streamingRef = useRef(false);
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<{
    started: number;
    stage: "waiting" | "thinking" | "responding";
  } | null>(null);

  const newRun = useCallback(() => {
    ++runIdRef.current;
    streamingRef.current = false;
    active.current?.abort();
    active.current = null;
    setProgress(null);
    return runIdRef.current;
  }, []);
  useEffect(() => () => {
    ++runIdRef.current;
    active.current?.abort();
  }, []);

  function send(
    messages: ChatMessage[],
    handlers: AiStreamHandlers,
    timeout?: number,
  ) {
    const controller = new AbortController();
    active.current = controller;
    const start = performance.now();
    setProgress({ started: start, stage: "waiting" });
    const timer = timeout ? window.setTimeout(() => {
      controller.abort();
      finish();
      handlers.onError(t("floating.aiTimeout"));
    }, timeout) : undefined;
    controller.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    function finish() {
      window.clearTimeout(timer);
      active.current = null;
      setProgress(null);
    }
    aiChat(messages, null, {
      onDelta: handlers.onDelta,
      onStage: (stage) => setProgress({ started: start, stage }),
      onDone: () => { finish(); handlers.onDone(); },
      onError: (error) => { finish(); handlers.onError(error); },
    }, { task: "floating", signal: controller.signal });
  }

  return { runIdRef, streamingRef, newRun, send, progress };
}

// 每秒只更新小计时器，避免长篇 Markdown 被反复排版。
export function Elapsed({ started }: { started: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    const timer = window.setInterval(() => {
      setSeconds(Math.floor((performance.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [started]);
  return <small>{seconds}s</small>;
}
