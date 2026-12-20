import { feedback } from "./haptics";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, ExternalLink, Share } from "lucide-react";

export function webSource(text: string) {
  if (!/^https?:\/\/[^\s]+$/i.test(text)) return;
  try {
    const url = new URL(text);
    if (url.hostname && !url.username && !url.password) return url;
  } catch {
    return;
  }
}

export function SourceActions({ source, only }: { source: string; only: boolean }) {
  const [status, setStatus] = useState("");
  const url = webSource(source);
  if (!url) return <p className="origin">来源 · {source}</p>;
  async function act(action: "open" | "copy" | "share") {
    setStatus("");
    try {
      await invoke("source_action", { url: source, action });
      if (action === "copy") {
        setStatus("链接已复制");
        void feedback("selection");
      }
    } catch {
      setStatus(action === "open" ? "无法打开网页，请复制链接后在浏览器中打开。" : "未能完成操作，请重试。");
    }
  }
  return (
    <div className="source-card">
      <small>{only ? "只保存了网址" : "来源"}</small>
      <strong>{url.hostname}</strong>
      {url.href !== url.origin + "/" && (
        <div className="source-path">{url.pathname + url.search + url.hash}</div>
      )}
      <div className="source-tools">
        <button className="soft" onClick={() => act("open")}>
          <ExternalLink size={16} />
          打开原文
        </button>
        <button aria-label="复制链接" onClick={() => act("copy")}>
          <Copy size={19} />
        </button>
        <button aria-label="分享链接" onClick={() => act("share")}>
          <Share size={19} />
        </button>
      </div>
      {status && <small role="status">{status}</small>}
    </div>
  );
}
