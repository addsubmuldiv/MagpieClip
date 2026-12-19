import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, RefreshCw } from "lucide-react";
import { t } from "../../shared/i18n";
import { day, readCatalog, textModels } from "../../shared/modelCatalog";
import type { Provider } from "../../shared/types";
import type { ProviderPreset } from "../../shared/providerPresets";

export const catalogSlot = (id: string) => "magpieclip.models.v1." + id;

export function ModelChoice({ provider, preset, open, choose }: {
  provider: Provider; preset?: ProviderPreset; open: boolean; choose: (model: string) => void;
}) {
  const { id, model } = provider;
  const baseUrl = provider.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = provider.apiKey.trim();
  const [models, setModels] = useState<string[]>();
  const [status, setStatus] = useState("");
  const [expanded, expand] = useState(false);
  const [query, search] = useState("");
  const [revision, refresh] = useState(0);
  const forced = useRef(false);

  useEffect(() => {
    const force = forced.current;
    forced.current = false;
    setModels(undefined);
    setStatus("");
    if (!open || !baseUrl || (preset && !apiKey)) return;
    let disposed = false;
    let timer: number;
    const slot = catalogSlot(id);
    async function load() {
      let scope = "";
      let remaining = 0;
      // 凭据更换后不能显示另一账号的私有模型，缓存只保存摘要和模型名。
      try {
        const input = new TextEncoder().encode(JSON.stringify([baseUrl, apiKey]));
        scope = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", input))).join(".");
        if (disposed) return;
        const cache = readCatalog(localStorage.getItem(slot), scope);
        if (cache) {
          setModels(cache.ids);
          remaining = cache.remaining;
        }
      } catch { /* 缓存不可用时仍可直接刷新 */ }
      if (disposed) return;
      async function fetchList() {
        setStatus("model.loading");
        try {
          const ids = textModels(await invoke<string[]>("list_ai_models", { baseUrl, apiKey }));
          if (disposed) return;
          if (!ids.length) throw "empty";
          setModels(ids);
          setStatus("");
          try {
            if (scope) localStorage.setItem(slot, JSON.stringify({ scope, ids, at: Date.now() }));
          } catch { /* 磁盘空间不足不影响当前选择 */ }
        } catch (err) {
          if (!disposed) setStatus(err === "denied" ? "model.denied" :
            err === "address" ? "model.addressError" : "model.unavailable");
        }
        if (!disposed && preset) timer = window.setTimeout(fetchList, day);
      }
      if (force) void fetchList();
      else if (preset) timer = window.setTimeout(fetchList, remaining || 650);
    }
    void load();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [id, baseUrl, apiKey, preset, open, revision]);

  const matches = (models ?? preset?.models ?? []).filter(name =>
    name.toLowerCase().includes(query.trim().toLowerCase()));
  const busy = status === "model.loading";
  const canLoad = !!baseUrl && (!preset || !!apiKey);
  return <div className="field model-picker" onKeyDown={e => {
    if (expanded && e.key === "Escape") { e.stopPropagation(); expand(false); }
  }}>
    <span>{t("model.fModel")}</span>
    <div className="model-tools">
      <input aria-label={t("model.fModel")} value={model} spellCheck={false}
        placeholder={t("model.manual")} onChange={e => choose(e.target.value)} />
      <button type="button" className="btn sm" title={t("model.browse")} aria-label={t("model.browse")}
        aria-expanded={expanded} onClick={() => {search(""); expand(!expanded);}}>
        <ChevronDown size={15} />
      </button>
      <button type="button" className="btn sm" title={t("model.refresh")} aria-label={t("model.refresh")}
        disabled={!canLoad || busy} onClick={() => {forced.current = true; refresh(n => n + 1); search(""); expand(true);}}>
        <RefreshCw size={13} />
      </button>
    </div>
    {status && <div role="status" className="row-sub">{t(status)}</div>}
    {expanded && open && <>
      <input autoFocus type="search" placeholder={t("model.search")} aria-label={t("model.search")}
        value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && matches.length) {
            e.preventDefault(); choose(matches[0]); expand(false);
          }
        }} />
      <div className="model-results">
        {matches.map(name => <button key={name} type="button" aria-pressed={model === name}
          onClick={() => {choose(name); expand(false);}}>{name}</button>)}
        {!matches.length && !busy && <div className="row-sub">{t("model.noMatch")}</div>}
      </div>
    </>}
  </div>;
}
