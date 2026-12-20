import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "../../shared/Modal";
import type { Provider } from "../../shared/types";

type Codes = { first: string; second: string };

export function PhoneTransfer({ provider }: { provider: Provider }) {
  const [open, show] = useState(false);
  const [codes, setCodes] = useState<Codes>();
  const [unlock, next] = useState(false);
  const [error, setError] = useState("");
  const [busy, wait] = useState(false);

  const request = useRef(0);
  function close() {
    request.current++;
    wait(false);
    show(false);
    next(false);
    setCodes(undefined);
    setError("");
  }
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(close, 300000);
    const hide = () => { if (document.hidden) close(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [open, codes]);
  async function generate() {
    const id = ++request.current;
    wait(true);
    setError("");
    try {
      const result = await invoke<Codes>("phone_ai_transfer", { provider });
      if (id === request.current && !document.hidden) setCodes(result);
    } catch (e) {
      if (id === request.current) setError(typeof e === "string" ? e : "请先保存配置，再试一次。");
    } finally {
      if (id === request.current) wait(false);
    }
  }
  return <>
    <button className="btn" type="button" disabled={!provider.apiKey.trim() || !provider.model.trim()}
      onClick={() => show(true)}>导入到 iPhone</button>
    {open && <Modal title="导入到 iPhone" onClose={close}
      footer={<>
        <button className="btn" onClick={close}>{codes ? "关闭" : "取消"}</button>
        {!codes && <button className="btn primary" disabled={busy} onClick={generate}>生成传输码</button>}
        {codes && !unlock && <button className="btn primary" onClick={() => next(true)}>已扫描，显示解锁码</button>}
      </>}>
      <div className="row-title">{provider.name} · {provider.model}</div>
      {!codes ? <p>将把这项服务的网址、模型和密钥复制到你的 iPhone。请在手机「AI 设置」中点「从电脑扫码导入」。两张码一起可读取密钥，请勿截图或分享。</p> :
        <div style={{ textAlign: "center" }}>
          <p>{unlock ? "2 / 2　用同一台手机扫描解锁码，核对网址后保存。" : "1 / 2　先用手机扫描传输码，5 分钟内完成两次扫描。"}</p>
          <img src={unlock ? codes.second : codes.first} alt={unlock ? "解锁码" : "传输码"}
            draggable={false} style={{ width: "min(100%, 42vh, 390px)", imageRendering: "pixelated" }} />
        </div>}
      {error && <p role="alert">{error}</p>}
    </Modal>}
  </>;
}
