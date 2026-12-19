import { Channel, invoke } from "@tauri-apps/api/core";
import type { AiEvent, ChatMessage } from "./types";

export interface AiStreamHandlers {
  onDelta(content: string): void;
  onDone(): void;
  onError(message: string): void;
  onStage?(stage: "thinking" | "responding"): void;
}

// 流式对话：Rust 哑管道（解决 CORS，兼容任意 OpenAI 兼容端点）
// 约定：请求发出前的配置类错误走 Promise rejection；请求/流中途错误走 onerror 事件
export function aiChat(
  messages: ChatMessage[],
  providerId: string | null,
  h: AiStreamHandlers,
  options: { signal?: AbortSignal; task?: string } = {},
): () => void {
  const { signal, task } = options;
  if (signal?.aborted) return () => {};
  const request = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  let settled = false;
  let responding = false;
  const finish = () => {
    settled = true;
    signal?.removeEventListener("abort", cancel);
  };
  const channel = new Channel<AiEvent>();
  channel.onmessage = (msg) => {
    if (settled) return;
    if (msg.type === "thinking") h.onStage?.("thinking");
    else if (msg.type === "delta") {
      if (!responding) h.onStage?.("responding");
      responding = true;
      h.onDelta(msg.content);
    } else if (msg.type === "done") {
      finish();
      h.onDone();
    } else if (msg.type === "error") {
      finish();
      h.onError(msg.message);
    }
  };
  // 后端在注册请求后立即确认。即使用户立刻关闭，也等注册完成再取消。
  const started = invoke("ai_chat", { messages, providerId, channel, request, task });
  function cancel() {
    if (settled) return;
    finish();
    void started.then(() => invoke("ai_cancel", { request })).catch(() => undefined);
  }
  signal?.addEventListener("abort", cancel, { once: true });
  started.catch((err) => {
    if (settled) return;
    finish();
    h.onError(String(err));
  });
  return cancel;
}
