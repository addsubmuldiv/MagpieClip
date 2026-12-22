import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, useLocale } from "../../shared/i18n";
import { Modal } from "../../shared/Modal";
import type { Provider } from "../../shared/types";

type Codes = { first: string; second: string };

export function PhoneTransfer({ provider }: { provider: Provider }) {
  useLocale();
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
      if (id === request.current) setError(typeof e === "string" ? e : t("phone.saveFirst"));
    } finally {
      if (id === request.current) wait(false);
    }
  }
  return <>
    <button className="btn" type="button" disabled={!provider.apiKey.trim() || !provider.model.trim()}
      onClick={() => show(true)}>{t("phone.import")}</button>
    {open && <Modal title={t("phone.import")} onClose={close}
      footer={<>
        <button className="btn" onClick={close}>{t(codes ? "phone.close" : "phone.cancel")}</button>
        {!codes && <button className="btn primary" disabled={busy} onClick={generate}>{t("phone.generate")}</button>}
        {codes && !unlock && <button className="btn primary" onClick={() => next(true)}>{t("phone.showUnlock")}</button>}
      </>}>
      <div className="row-title">{provider.name} · {provider.model}</div>
      {!codes ? <p>{t("phone.intro")}</p> :
        <div style={{ textAlign: "center" }}>
          <p>{t(unlock ? "phone.step2" : "phone.step1")}</p>
          <img src={unlock ? codes.second : codes.first} alt={t(unlock ? "phone.altUnlock" : "phone.altTransfer")}
            draggable={false} style={{ width: "min(100%, 42vh, 390px)", imageRendering: "pixelated" }} />
        </div>}
      {error && <p role="alert">{error}</p>}
    </Modal>}
  </>;
}
