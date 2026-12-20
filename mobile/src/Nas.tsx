import { tap } from "./haptics";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Entry } from "./inbox";

type Status = {
  address: string;
  account: string;
  pull: boolean;
  pending: number;
  unbound: number;
  conflicts: [string, string, boolean][];
};
type Candidate = { address: string; fingerprint: string };

export function useNas(records: Entry[], reload: () => Promise<unknown>) {
  const [status, set] = useState<Status>();
  const [busy, working] = useState(false);
  const [error, warn] = useState("");
  const [last, checked] = useState("");
  const lock = useRef(false);
  const run = useCallback(
    async (action: string, params: Record<string, unknown> = {}) => {
      if (lock.current) return;
      lock.current = true;
      let attempted = false;
      try {
        let state = await invoke<Status>("nas_status");
        set(state);
        if (action === "auto" && !state.address) return;
        working(true);
        warn("");
        if (action === "connect") {
          await invoke("nas_connect", params);
          action = "sync";
        }
        attempted = true;
        const changed = await invoke<boolean>("nas_action", { action, ...params });
        if (changed) await reload();
        checked(
          action === "disconnect"
            ? ""
            : new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
        );
      } catch (e) {
        warn(String(e));
        if (attempted) await reload();
      } finally {
        if (attempted)
          await invoke<Status>("nas_status")
            .then(set)
            .catch(() => {});
        lock.current = false;
        working(false);
      }
    },
    [reload],
  );
  useEffect(() => {
    const sync = () => {
      if (!document.hidden) void run("auto");
    };
    const next = setTimeout(sync, 800);
    const timer = setInterval(sync, 60000);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("online", sync);
    return () => {
      clearTimeout(next);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("online", sync);
    };
  }, [records, run]);
  const label = busy
    ? "同步中…"
    : status?.conflicts.length
      ? status.conflicts.length + " 条待核对"
      : error
        ? "同步未完成"
        : status?.pending
          ? status.pending + " 条待同步"
          : last
            ? "已同步 " + last
            : "已连接 NAS";
  return { status, busy, error, label, run };
}
export type Nas = ReturnType<typeof useNas>;

export function NasSettings({ nas }: { nas: Nas }) {
  const [host, enter] = useState("");
  const [account, user] = useState("owner");
  const [candidate, found] = useState<Candidate>();
  const [looking, wait] = useState(false);
  const [pin, confirm] = useState(false);
  const [include, includeOld] = useState(false);
  const [pull, download] = useState(false);
  const [problem, warn] = useState("");
  const [prompt, ask] = useState("");
  const { status, busy, run, label, error } = nas;
  async function lookup() {
    wait(true);
    enter(host.trim());
    warn("");
    confirm(false);
    try {
      found(await invoke<Candidate>("nas_lookup", { host: host.trim() }));
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="nas">
      <h2>{status?.address ? "个人库 · " + label : "连接个人库"}</h2>
      <div className="settings-group">
        {status?.address ? (
          <>
            <b>
              {status.account} · {new URL(status.address).hostname}
            </b>
            <small>
              打开应用后自动同步新记录、图片、录音和修改。
              {status.pull ? "也接收电脑新建的摘录。" : "电脑新建的摘录不下载。"}
              电脑同步同一账号的个人库后即可查看。
            </small>
            <button disabled={busy} onClick={tap(() => run("sync"))}>
              立即同步
            </button>
            {status.conflicts.map(([id, title, missing]) => (
              <div key={id}>
                <b>{title}</b>
                <small>
                  {missing
                    ? "在 NAS 上找不到原文件，可能已移动或删除。"
                    : "两端都有修改。保留两份会把本机版本另存为新记录并同步，原记录使用 NAS 版本。"}
                </small>
                <button disabled={busy} onClick={() => void run("resolve", { id })}>
                  {missing ? "只保留在本机" : "保留两份"}
                </button>
              </div>
            ))}
            {status.unbound > 0 && (
              <button disabled={busy} onClick={() => ask("include")}>
                同步已有的 {status.unbound} 条本机记录…
              </button>
            )}
            <button className="danger" disabled={busy} onClick={() => ask("disconnect")}>
              断开连接…
            </button>
            {prompt && (
              <div>
                <small>
                  {prompt === "include"
                    ? "将未关联其他账号的记录、图片和录音上传至个人库，可能包含演示数据。"
                    : "需要连接 NAS 才能注销设备。已下载的内容仍留在手机，待同步的记录将停止上传。"}
                </small>
                <button
                  disabled={busy}
                  onClick={() => {
                    void run(prompt);
                    ask("");
                  }}
                >
                  确认{prompt === "include" ? "上传" : "断开"}
                </button>
                <button onClick={() => ask("")}>取消</button>
              </div>
            )}
          </>
        ) : (
          <>
            <label htmlFor="nas-host">
              <b>NAS 地址</b>
            </label>
            <input
              id="nas-host"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              enterKeyHint="go"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !candidate && host.trim() && !looking && !busy) {
                  event.currentTarget.blur();
                  void lookup();
                }
              }}
              aria-label="NAS 地址"
              placeholder="例如 192.168.1.10"
              value={host}
              disabled={looking || busy}
              onChange={(e) => {
                enter(e.target.value);
                found(undefined);
                confirm(false);
              }}
            />
            {!candidate && <small>请将 iPhone 与 NAS 连到同一个局域网。</small>}
            {!candidate ? (
              <button className="done" disabled={!host.trim() || looking || busy} onClick={tap(lookup)}>
                {looking ? "正在查找…" : "查找 NAS"}
              </button>
            ) : (
              <>
                <small>请与电脑「存储与同步」中的服务器指纹核对。</small>
                <code>
                  {candidate.fingerprint.match(/.{4}/g)?.map((part, i) => (
                    <span key={i}>{part}</span>
                  ))}
                </code>
                <label>
                  <input type="checkbox" checked={pin} onChange={(e) => confirm(e.target.checked)} />
                  指纹完全一致
                </label>
                <label>
                  账号 ID
                  <input
                    value={account}
                    autoCapitalize="none"
                    autoCorrect="off"
                    onChange={(e) => user(e.target.value)}
                  />
                </label>
                <small>库主使用 owner，其他成员填写自己的账号 ID。</small>
                <label>
                  <input type="checkbox" checked={pull} onChange={(e) => download(e.target.checked)} />
                  同时下载个人库里的电脑摘录
                </label>
                {!!status?.unbound && (
                  <label>
                    <input type="checkbox" checked={include} onChange={(e) => includeOld(e.target.checked)} />
                    同时上传已有的 {status.unbound} 条本机记录
                  </label>
                )}
                <button
                  className="done"
                  disabled={busy || !pin || !account.trim()}
                  onClick={tap(() =>
                    run("connect", {
                      host,
                      account,
                      pin: candidate.fingerprint,
                      address: candidate.address,
                      include,
                      pull,
                    }),
                  )}
                >
                  输入密码并连接
                </button>
              </>
            )}
          </>
        )}
        {(problem || error) && <p role="alert">{problem || error}</p>}
      </div>
      {!status?.address && (
        <>
          <h2>哪些内容会同步？</h2>
          <p>默认只上传连接后保存的记录，包括图片和原录音。草稿始终留在手机。</p>
          <p>可以另选上传已有记录或下载电脑摘录。</p>
        </>
      )}
    </div>
  );
}
