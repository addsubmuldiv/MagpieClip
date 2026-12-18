import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Confirm } from "../../shared/Modal";

type Mode = "local" | "nas" | "localFirst" | "nasFirst";
type Preferences = {
  mode: Mode;
  local: string | null;
  address: string;
  user: string;
  sync_minutes: number;
  offline_cache: boolean;
};
type StorageInfo = {
  prefs: Preferences;
  identity: string;
  connected: boolean;
  local: string;
  estimatedBytes: number | null;
  cacheBytes: number;
  cachedAt: number | null;
};

const size = (n: number) => n < 1024 ? n + " B" :
  n < 1048576 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(1) + " MiB";

export default function StoragePage() {
  const [saved, setSaved] = useState<StorageInfo>();
  const [prefs, setPrefs] = useState<Preferences>();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);

  async function reload() {
    setError("");
    try {
      const info = await invoke<StorageInfo>("storage_info");
      setSaved(info);
      setPrefs(info.prefs);
      setPassword("");
    } catch (e) {
      setError(String(e));
    }
  }
  useEffect(() => {
    void reload();
    // 主窗口关闭时只会隐藏，不能让输入的密码留在表单中。
    const off = listen("settings://hidden", () => { setPassword(""); setConfirm(false); });
    return () => { void off.then(f => f()); };
  }, []);

  if (!prefs || !saved) return error ? <div role="alert">{error} <button className="btn" onClick={reload}>重新读取</button></div> : <div>正在读取保存位置…</div>;

  const dual = prefs.mode.endsWith("First");
  const remote = prefs.mode !== "local";
  const same = saved.prefs.address === prefs.address.trim() && saved.prefs.user === prefs.user.trim();
  const cached = !!saved.cachedAt || saved.prefs.offline_cache;
  const patch = (changes: Partial<Preferences>) => {
    setNotice("");
    setError("");
    setPrefs(current => current && { ...current, ...changes });
  };

  async function pick() {
    try {
      const local = await invoke<string | null>("choose_folder");
      if (local) patch({ local });
    } catch (e) { setError(String(e)); }
  }

  const submit = async (clear = false) => {
    if (busy) return;
    setConfirm(false);
    setBusy(true);
    setError("");
    setNotice(clear ? "正在清除副本…" : "正在检查保存位置…");
    try {
      if (clear) {
        await invoke("clear_offline_cache", { identity: saved.identity });
      } else {
        await invoke("configure_storage", {
          prefs: {
            ...prefs, address: prefs.address.trim(), user: prefs.user.trim(),
            offline_cache: prefs.mode === "nas" && prefs.offline_cache,
            sync_minutes: dual ? prefs.sync_minutes : 0,
          },
          password: remote ? password : "",
        });
      }
      setPassword("");
      await reload();
      setNotice(clear ? "已清除本机副本" : "保存位置已更新");
    } catch (e) {
      setNotice("");
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return <>
    <form id="storageForm" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy}>
        <div className="card">
          <label className="row-between">
            <span className="row-title">保存顺序</span>
            <select className="model-choice" value={prefs.mode} onChange={e => patch({ mode: e.target.value as Mode })}>
              <option value="local">仅本地</option>
              <option value="nas">仅 NAS</option>
              <option value="localFirst">本地优先，失败时保存到 NAS</option>
              <option value="nasFirst">NAS 优先，失败时保存到本地</option>
            </select>
          </label>
          {prefs.mode !== "nas" && <div className="row-between sep">
            <div><div className="row-title">本地文件夹</div><div className="row-sub">{prefs.local || saved.local}</div></div>
            <button type="button" className="btn sm" onClick={pick}>选择文件夹</button>
          </div>}
          <div className="row-sub">新摘录按此顺序保存。已打开的摘录窗口沿用原来的位置。</div>
        </div>
        {remote && <div className="card nas-fields">
          <label className="field wide"><span>NAS 文件夹地址</span>
            <input type="url" required placeholder="https://nas.example.com:5006/Notes/Clips/" value={prefs.address}
              onChange={e => { setPassword(""); patch({ address: e.target.value, offline_cache: false }); }} />
          </label>
          <label className="field"><span>用户名</span><input autoComplete="off" value={prefs.user}
            onChange={e => { setPassword(""); patch({ user: e.target.value, offline_cache: false }); }} /></label>
          <label className="field"><span>密码</span>
            <input type="password" autoComplete="off" value={password} placeholder={same && saved.connected ? "留空沿用当前密码" : ""}
              onChange={e => { setPassword(e.target.value); setError(""); setNotice(""); }} />
          </label>
          <div className="row-sub wide">请使用已有的 WebDAV 文件夹和受信任的 HTTPS 证书。密码仅用于本次运行，重启后需重新连接。</div>
        </div>}
        {dual && <div className="card">
          <label className="row-between"><span className="row-title">双向同步</span>
            <select className="model-choice" value={prefs.sync_minutes} onChange={e => patch({ sync_minutes: Number(e.target.value) })}>
              {[0,5,15,60,360].map((n,i) => <option key={n} value={n}>{["仅手动","每 5 分钟","每 15 分钟","每小时","每 6 小时"][i]}</option>)}
            </select>
          </label>
          <div className="row-sub">两个文件夹中的摘录会互相复制。请使用专用目录，遇到冲突会保留双方内容。</div>
        </div>}
        {prefs.mode === "nas" && <div className="card">
          <label className="row-between"><span className="row-title">在此设备保留只读离线副本</span>
            <span className="switch"><input type="checkbox" checked={prefs.offline_cache} onChange={e => patch({offline_cache:e.target.checked})} /><span className="knob" /></span>
          </label>
          <div className="row-sub">正文和图片会保存到本机，离线时可搜索和阅读。
            {same && saved.estimatedBytes != null ? "预计占用 "+size(saved.estimatedBytes)+"。" : "首次完整读取后显示占用。"}
            {same && !!saved.cachedAt && "已有副本 "+size(saved.cacheBytes)+" · "+new Date(saved.cachedAt).toLocaleString()}
          </div>
          {same && cached && <button type="button" className="btn sm danger" onClick={() => setConfirm(true)}>清除本机副本</button>}
        </div>}
        {cached && !(same && prefs.mode === "nas" && prefs.offline_cache) &&
          <p className="row-sub warn">保存后将清除原知识库的离线副本，NAS 原件会保留。</p>}
      </fieldset>
    </form>
    <footer className="save-bar settings-save">
      <span className={error ? "row-sub bad" : "row-sub"} role="status">{error || notice}</span>
      <button type="button" className="btn" disabled={busy} onClick={()=>{setNotice("");void reload();}}>撤销修改</button>
      <button form="storageForm" className="btn primary" disabled={busy} type="submit">{remote ? "验证并保存" : "保存"}</button>
    </footer>
    {confirm && <Confirm title="清除本机副本？" text="将关闭离线阅读，并移除本机缓存的正文和图片。NAS 原件会保留。"
      confirmLabel="清除副本" onCancel={()=>setConfirm(false)} onConfirm={()=>void submit(true)} />}
  </>;
}
