import { usePushPage } from "./navigation";
import { feedback, tap } from "./haptics";
import { NasSettings, type Nas } from "./Nas";
// 偏好只留在当前设备，旧版没有设置时沿用现有行为。保存失败时保留上次生效的值。
import { useEffect, useLayoutEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { version } from "../src-tauri/tauri.conf.json";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Globe,
  Moon,
  Search,
  Smartphone,
  Sparkles,
  Sun,
  SunMoon,
  HardDrive,
} from "lucide-react";
import logo from "../../src-tauri/icons/128x128@2x.png";
import "./settings.css";

import { preferencesKey as key } from "./captureAI";
const themes = [
  { id: "system", name: "跟随系统", Icon: SunMoon },
  { id: "light", name: "浅色", Icon: Sun },
  { id: "dark", name: "深色", Icon: Moon },
] as const;
type Preferences = {
  theme: (typeof themes)[number]["id"];
  preview: boolean;
  autoIndex: boolean;
  smart: boolean;
  online: boolean;
};

export function loadPreferences(): Preferences {
  const defaults: Preferences = { theme: "system", autoIndex: false, preview: true, smart: true, online: true };
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "{}");
    return {
      theme: themes.find((t) => t.id === saved.theme)?.id ?? defaults.theme,
      autoIndex: saved.autoIndex === true,
      preview: saved.preview !== false,
      smart: saved.smart !== false,
      online: saved.online !== false,
    };
  } catch {
    return defaults;
  }
}

export function useAppearance(theme: Preferences["theme"]) {
  useLayoutEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      document.documentElement.dataset.theme = theme === "system" ? (system.matches ? "dark" : "light") : theme;
    };
    sync();
    void invoke("native_appearance", { theme }).catch(() => {});
    system.addEventListener("change", sync);
    return () => system.removeEventListener("change", sync);
  }, [theme]);
}

const inboxOptions = [
  { id: "autoIndex", label: "自动生成标题和标签", hint: "保存后只补全空白项。默认在本机处理，可在 AI 设置中另行允许在线补全。", Icon: Sparkles },
  { id: "preview", label: "列表内容预览", hint: "关闭后只显示记录类型、时间和标记。", Icon: Eye },
  { id: "smart", label: "默认智能搜索", hint: "在本机查找关键词和意思相近的摘录。", Icon: Search },
] as const;
const onlineOption = {
  id: "online",
  label: "使用在线 AI",
  hint: "使用在线模型时会发送相关正文、图片或问题。关闭后只在本机处理。",
  Icon: Globe,
} as const;

const deviceStatus: Record<string, string> = {
  available: "可用",
  deviceNotEligible: "系统未允许此设备向 App 提供模型，可能与机型或地区有关。",
  appleIntelligenceNotEnabled: "请在系统设置的「Apple 智能与 Siri」中开启 Apple 智能。",
  modelNotReady: "模型正在准备中。请连接无线网络和电源，稍后再试。",
  unsupportedOS: "需要 iOS 26 或更新版本。",
  unknown: "暂时无法确认模型状态，请稍后重试。",
};

function bytesLabel(bytes: number) {
  const power = Math.min(3, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return Number((bytes / 1024 ** power).toFixed(1)) + " " + ["B", "KB", "MB", "GB"][power];
}

type Usage = { records: number; bytes: number };
export function Settings({
  nas,
  value,
  change,
  back,
  issue,
  retry,
  latest,
  openSync,
}: {
  openSync: boolean;
  nas: Nas;
  value: Preferences;
  change: (next: Preferences) => void;
  back: () => void;
  issue: string;
  latest?: string;
  retry: () => Promise<unknown>;
}) {
  const [usage, setUsage] = useState<Usage | null>();
  const [sync, setSync] = useState(openSync);
  const [model, setModel] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const check = () => {
      if (document.hidden) return;
      void invoke<string>("model_status").then(result => {
        if (active) setModel(result);
      }).catch(() => { if (active) setModel("unknown"); });
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);
  useEffect(() => {
    if (busy) return;
    let active = true;
    invoke<Usage>("library_usage")
      .then((stats) => {
        if (active) setUsage(stats);
      })
      .catch(() => {
        if (active) setUsage(null);
      });
    return () => {
      active = false;
    };
  }, [busy, issue, latest]);

  function save(update: Partial<Preferences>) {
    if (update.theme === value.theme) return;
    const next = { ...value, ...update };
    try {
      localStorage.setItem(key, JSON.stringify(next));
      change(next);
      void feedback("selection");
      setError("");
    } catch {
      setError("未能保存设置，请检查本机空间后重试。");
    }
  }

  const preference = ({ id, label, hint, Icon }: (typeof inboxOptions)[number] | typeof onlineOption) => (
    <button
      key={id}
      className="setting-line"
      role="switch"
      aria-checked={value[id]}
      aria-label={label}
      aria-describedby={"hint-" + id}
      onClick={() => save({ [id]: !value[id] })}
    >
      <Icon size={20} />
      <span>
        <b>{label}</b>
        <small id={"hint-" + id}>{hint}</small>
      </span>
      <span className="setting-switch" aria-hidden="true" />
    </button>
  );
  const settingsPage = usePushPage(back, undefined, !openSync);
  const syncPage = usePushPage(() => (openSync ? back() : setSync(false)), undefined, sync);
  const syncView = sync && (
    <main ref={syncPage.page} key="sync" className="settings overlay" aria-label="NAS 同步">
      <header>
        <button onClick={syncPage.dismiss}>
          <ChevronLeft size={23} />
          {openSync ? "知识库" : "设置"}
        </button>
        <h1>NAS 同步</h1>
      </header>
      <NasSettings nas={nas} />
    </main>
  );
  if (openSync) return syncView;
  return (
    <>
      <main ref={settingsPage.page} className="settings overlay" aria-label="设置" aria-hidden={sync}>
        <header>
          <button onClick={settingsPage.dismiss} aria-label="返回知识库">
            <ChevronLeft size={23} />
            知识库
          </button>
          <h1>设置</h1>
        </header>
        {error && <p role="alert">{error}</p>}
        <div className="settings-group device">
          <div className="setting-line">
            <span className="setting-icon">
              <Smartphone size={23} />
            </span>
            <span>
              <b>{nas.status?.address ? "本机与 NAS" : "仅存本机"}</b>
              <small>文字、图片和录音保存在这台 iPhone 上。</small>
            </span>
          </div>
          <div className="usage" aria-live="polite">
            <span>
              本机记录<b>{usage ? usage.records + " 条" : usage === null ? "暂不可用" : "读取中"}</b>
            </span>
            <span>
              资料大小<b>{usage ? bytesLabel(usage.bytes) : usage === null ? "暂不可用" : "读取中"}</b>
            </span>
          </div>
          <button className="setting-line connection" onClick={tap(() => setSync(true))}>
            <HardDrive size={20} />
            <span>
              <b>{nas.status?.address ? "个人库同步" : "连接 NAS 同步"}</b>
            </span>
            {nas.status?.address && <small>{nas.label}</small>}
            <ChevronRight size={18} />
          </button>
          {(issue || usage === null || busy) && (
            <div className="setting-line">
              <small>{issue || "暂时无法统计资料"}</small>
              <button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await retry();
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? "正在重试…" : "重试"}
              </button>
            </div>
          )}
        </div>

        <h2>外观</h2>
        <div className="themes" role="group" aria-label="应用外观">
          {themes.map(({ id, name, Icon }) => (
            <button key={id} aria-pressed={value.theme === id} onClick={() => save({ theme: id })}>
              <Icon size={16} />
              {name}
            </button>
          ))}
        </div>

        <h2>浏览与查找</h2>
        <div className="settings-group">{inboxOptions.map(preference)}</div>
        <h2>AI 与知识库问答</h2>
        <div className="settings-group">
          {preference(onlineOption)}
          <button
            className="setting-line"
            aria-label="AI 设置"
            onClick={() => {
              setError("");
              void feedback();
              void invoke("ai_settings").catch(() => setError("暂时无法打开 AI 设置，请重试。"));
            }}
          >
            <Sparkles size={20} />
            <span>
              <b>AI 设置</b>
              <small>选择轻量备用模型、按功能分配模型或扫码导入。</small>
            </span>
            <ChevronRight size={18} />
          </button>
          <div className="setting-line capability">
            <Smartphone size={20} />
            <span>
              <b>设备端 AI · {model === undefined ? "检查中" : model === "available" ? "可用" : "不可用"}</b>
              {model && model !== "available" && <small>{deviceStatus[model] ?? deviceStatus.unknown}</small>}
            </span>
          </div>
        </div>
        <small className="settings-version">
          <img alt="" src={logo} />
          MagpieClip {version}
        </small>
      </main>
      {syncView}
    </>
  );
}
