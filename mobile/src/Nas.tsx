import { reports } from "./research";
import { NasRegistration } from "../../src/shared/NasRegistration";
import { tap } from "./haptics";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Entry } from "./inbox";

type Status = {
  scope: string;
  revision: string | null;
  address: string;
  account: string;
  pending: number;
  unbound: number;
  previous: number;
  conflicts: [string, string, boolean][];
};
type Candidate = { address: string; fingerprint: string; ca: string; verified?: boolean };

export function useNas(records: Entry[], reload: () => Promise<unknown>) {
  const [status, set] = useState<Status>();
  const [busy, working] = useState(false);
  const [error, warn] = useState("");
  const [last, checked] = useState("");
  const [restored, report] = useState(0);
  const running = useRef<Promise<void>>();
  const perform = useCallback(
    async (action: string, params: Record<string, unknown>) => {
      let attempted = false;
      let previous = 0;
      try {
        const state = await invoke<Status>("nas_status");
        set(state);
        if (action !== "auto") report(0);
        if (!state.address && (action === "auto" || action === "sync")) {
          if (action === "sync") {
            warn("");
            await reload();
          }
          return;
        }
        working(true);
        warn("");
        if (action === "connect") {
          await invoke("nas_connect", params);
          action = "sync";
          params = {};
        }
        attempted = true;
        const changed = await invoke<boolean>("nas_action", { action, ...params });
        if (changed || action === "sync") await reload();
        if (action === "relink") { previous = state.previous; return; }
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
            .then(next => {
              set(next);
              if (previous && next.scope === params.id) report(previous - next.previous);
            })
            .catch(() => warn("暂时无法确认同步状态，请稍后重试。"));
        working(false);
      }
    },
    [reload],
  );
  // 手动下拉和后台同步共用同一轮请求，避免重复写入和提前显示完成。
  const run = useCallback((action: string, params: Record<string, unknown> = {}) => {
    if (running.current) return running.current;
    const request = perform(action, params).finally(() => { running.current = undefined; });
    running.current = request;
    return request;
  }, [perform]);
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
  return { status, busy, error, label, run, restored };
}
export type Nas = ReturnType<typeof useNas>;

export function NasSettings({ nas }: { nas: Nas }) {
  const [host, enter] = useState("");
  const [account, user] = useState("owner");
  const [register, setRegister] = useState(false);
  function registration(next: boolean) {
    if (next && account === "owner") user("");
    if (next !== register) includeOld(false);
    setRegister(next);
    warn("");
  }
  const [candidate, found] = useState<Candidate>();
  const [looking, wait] = useState(false);
  const [pin, confirm] = useState(false);
  // 只有手动填写的 HTTPS 地址能使用客户端内置的信任根，局域网发现结果始终要核对。
  const verified = host.startsWith("https://") && candidate?.verified === true;
  const trusted = verified || pin;
  const [include, includeOld] = useState(false);
  const [problem, warn] = useState("");
  const [prompt, ask] = useState("");
  const { status, busy, run, label, error, restored } = nas;
  useEffect(() => { ask(""); }, [status?.scope]);
  // 注册成功后，断开再连接应直接登录。同意上传旧资料只对本次连接有效。
  useEffect(() => {
    if (status?.address) {
      setRegister(false);
      includeOld(false);
    }
  }, [status?.address]);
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
      {status?.address&&<button onClick={tap(()=>reports.schedule())}>设备状态与定时研究 ›</button>}
      <h2>{status?.address ? "个人库 · " + label : "连接个人库"}</h2>
      <div className="settings-group">
        {status?.address ? (
          <>
            <b>
              {status.account + " · " + new URL(status.address).hostname}
            </b>
            <small>
              打开应用后自动同步个人库，电脑上的记录、图片和录音也会下载到手机，离线可用。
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
            {status.previous > 0 && (
              <button disabled={busy} onClick={() => ask("relink")}>换过地址？恢复旧记录同步…</button>
            )}
            {restored > 0 && <small role="status">已恢复 {restored} 条记录的同步。</small>}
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
                  {prompt === "relink"
                    ? "请确认是原来的个人库。只恢复本机和当前 NAS 上内容一致的记录，之后的修改会同步到这里。"
                    : prompt === "include"
                    ? "将未关联其他账号的记录、图片和录音上传至个人库，可能包含演示数据。"
                    : "需要连接 NAS 才能注销设备。已下载的内容仍留在手机，待同步的记录将停止上传。"}
                </small>
                <button
                  disabled={busy}
                  onClick={() => {
                    void run(prompt, prompt === "relink" ? { id: status.scope } : {});
                    ask("");
                  }}
                >
                  确认{prompt === "relink" ? "恢复同步" : prompt === "include" ? "上传" : "断开"}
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
              placeholder="局域网 IP 或 https://notes.example.com"
              value={host}
              disabled={looking || busy}
              onChange={(e) => {
                enter(e.target.value);
                found(undefined);
                setRegister(false);
                includeOld(false);
                confirm(false);
              }}
            />
            {!candidate && <small>局域网可填 IP，公网请填完整的 HTTPS 地址。</small>}
            {!candidate ? (
              <button className="done" disabled={!host.trim() || looking || busy} onClick={tap(lookup)}>
                {looking ? "正在查找…" : "查找 NAS"}
              </button>
            ) : (
              <>
                {verified ? (
                  <small role="status">已验证服务器 {candidate.address}</small>
                ) : (
                  <>
                    {candidate.fingerprint === "@https" ? <small>请核对服务器地址 {candidate.address}</small> : (
                      <>
                        <small>请向管理员核对服务器指纹，确认是要加入的 NAS。</small>
                        <code>
                          {candidate.fingerprint.match(/.{4}/g)?.map((part, i) => (
                            <span key={i}>{part}</span>
                          ))}
                        </code>
                      </>
                    )}
                    <label>
                      <input type="checkbox" disabled={busy} checked={pin} onChange={(e) => {confirm(e.target.checked);registration(false);}} />
                      {candidate.fingerprint === "@https" ? "地址正确，我信任此服务器" : "指纹完全一致"}
                    </label>
                  </>
                )}
                {trusted && <NasRegistration server={candidate} register={register} onChange={registration} busy={busy}/>}
                <label>
                  账号 ID
                  <input
                    value={account}
                    maxLength={32}
                    disabled={busy}
                    placeholder={register ? "自选账号 ID" : "输入账号 ID"}
                    autoCapitalize="none"
                    autoCorrect="off"
                    onChange={(e) => { user(e.target.value); includeOld(false); }}
                  />
                </label>
                {!register && <small>库主使用 owner，其他成员填写自己的账号 ID。</small>}
                {register && account.trim() && (!/^[a-z][a-z0-9_-]{0,31}$/.test(account.trim()) || ["owner","constructor"].includes(account.trim())) &&
                  <small role="alert">请换一个符合要求的账号 ID。</small>}
                {!!status?.unbound && (
                  <label>
                    <input type="checkbox" checked={include} onChange={(e) => includeOld(e.target.checked)} />
                    同时上传已有的 {status.unbound} 条本机记录
                  </label>
                )}
                <button
                  className="done"
                  disabled={busy || !trusted || !/^[a-z][a-z0-9_-]{0,31}$/.test(account.trim()) || register && ["owner","constructor"].includes(account.trim())}
                  onClick={tap(() =>
                    run("connect", {
                      host,
                      account,
                      register,
                      pin: candidate.fingerprint,
                      address: candidate.address,
                      include,
                    }),
                  )}
                >
                  {register ? "设置密码并注册" : "输入密码并连接"}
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
          <p>连接后自动下载个人库里的记录、图片和录音，并同步手机上新保存的记录。</p>
          <p>手机上已有的记录可自行选择上传，草稿只留在手机。</p>
        </>
      )}
    </div>
  );
}
