import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Confirm } from "../../shared/Modal";
import { NasRegistration } from "../../shared/NasRegistration";
import { LibraryAdmin } from "./LibraryAdmin";
import { AccountSettings, Fingerprint, NasDiscovery, serviceAccount, type Account, type NasServer } from "./NasAccount";

type Mode = "local" | "nas" | "localFirst" | "nasFirst";
type Preferences = {
  mode: Mode;
  local: string | null;
  address: string;
  user: string;
  account: string;
  library: string;
  library_name: string;
  sync_minutes: number;
  scheduled_only: boolean;
  sync_research: boolean;
  offline_cache: boolean;
};
type StorageInfo = {
  prefs: Preferences;
  identity: string;
  connected: boolean;
  managed: boolean;
  local: string;
  estimatedBytes: number | null;
  cacheBytes: number;
  cachedAt: number | null;
};

const size = (n: number) => n < 1024 ? n + " B" :
  n < 1048576 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(1) + " MiB";

function paired(user: string) { return /^mc1_[\w-]{32}$/.test(user); }
function pairingAddress(value: string) {
  try {
    if (!/^mc[12]\./.test(value) || value.length > 4096) return "";
    const ticket = JSON.parse(atob(value.slice(4).replaceAll("-", "+").replaceAll("_", "/")));
    const url = new URL(ticket.address);
    return url.protocol === "https:" && !url.username && !url.password && url.pathname === "/library/" &&
      !url.search && !url.hash ? url.href : "";
  } catch { return ""; }
}
type Library = { id:string; name:string; kind:"private"|"shared"; readonly:boolean };
type Membership = { user:{id:string;name:string}; libraries:Library[]; canAdmin:boolean };
const personal:Library = { id:"personal",name:"个人知识库",kind:"private",readonly:false };

// 只展示当前设备获准使用的库。即使原共享库被移除，也能选回个人库。
function LibraryChoice({saved,prefs,onSelect,onAdmin}:{
  saved:StorageInfo; prefs:Preferences; onSelect:(library:Library)=>void; onAdmin:(value:boolean)=>void;
}){
  const [list,setList]=useState<Membership|null>();
  const [refresh,setRefresh]=useState(0);
  const [loading,setLoading]=useState(true);
  const [failed,setFailed]=useState(false);
  const [admin,setAdmin]=useState(false);
  useEffect(()=>{
    const off=listen("settings://hidden",()=>setAdmin(false));
    return ()=>{void off.then(f=>f());};
  },[]);
  useEffect(()=>{
    let cancelled=false;
    setLoading(true);
    invoke<Membership|null>("service_libraries",{identity:saved.identity}).then(data=>{
      if(cancelled)return;
      setList(data);
      onAdmin(data?.canAdmin===true);
      setFailed(false);
    }).catch(()=>{
      if(!cancelled)setFailed(true);
    }).finally(()=>{if(!cancelled)setLoading(false);});
    return ()=>{cancelled=true;};
  },[saved.identity,refresh,onAdmin]);
  // 旧版单库服务返回 null。
  if(list===null && saved.prefs.library===personal.id)return null;
  const libraries=list?.libraries??[personal];
  const selected=libraries.find(l=>l.id===prefs.library);
  const missing=!selected;
  const denied=!!list&&!failed&&!list.libraries.some(l=>l.id===saved.prefs.library);
  return <>
    <div className="row-between sep">
      <div>
        <div className="row-title">知识库</div>
        {list&&<div className="row-sub">当前用户 · {list.user.name}</div>}
      </div>
      <div className="library-actions">
        {list?.canAdmin===true&&saved.connected&&!failed&&<button type="button" className="btn sm"
          onClick={()=>setAdmin(true)}>用户与共享库</button>}
        <button type="button" className="btn sm" disabled={loading}
          onClick={()=>setRefresh(n=>n+1)}>{loading?"正在读取…":"刷新列表"}</button>
      </div>
    </div>
    <label className="row-between">
      <span className="row-title">使用的库</span>
      <select className="model-choice" aria-label="使用的库" value={prefs.library}
        onChange={e=>{
          const lib=libraries.find(l=>l.id===e.target.value);
          if(lib)onSelect(lib);
        }}>
        {missing&&<option disabled value={prefs.library}>{prefs.library_name || "共享库"}</option>}
        {libraries.map(l=><option key={l.id} value={l.id}>{l.kind==="shared"?"共享 · ":"私有 · "}{l.name}{l.readonly?"（只读）":""}</option>)}
      </select>
    </label>
    {failed?<div className="row-sub warn" role="status">暂时无法更新列表，请检查 NAS 连接后刷新。</div>:
      (denied||list&&missing)&&<div className="row-sub warn" role="status">已无法访问原共享库，请切换到个人库或联系管理员。</div>}
    {selected?.readonly&&<div className="row-sub warn" role="status">你只能查看此库。建议将保存顺序设为「仅 NAS」，避免双向同步时上传失败。</div>}
    <div className="row-sub">{prefs.library===personal.id
      ?"个人库不会共享给其他成员。管理员添加你后，刷新列表即可选择共享库。"
      :"共享库的成员按授权查看或编辑资料。"}保存后只同步当前库，不会搬移其他库的资料。</div>
    {admin&&list?.canAdmin===true&&<LibraryAdmin identity={saved.identity}
      onChanged={()=>setRefresh(n=>n+1)} onClose={()=>setAdmin(false)}/>}
  </>;
}
const taskText = { pending:"排队中", running:"分析中", budget:"已达每日限额", failed:"请求失败",
  uncertain:"费用待核对，重试可能再次计费", cancelled:"已取消", done:"已完成" };
type TaskReport = { storageOnly?: boolean; paused: boolean; model: boolean; index: string;
  jobs:{id:string;path:string;status:keyof typeof taskText}[] };

function ServerTasks({identity}: {identity:string}) {
  const [report,setReport]=useState<TaskReport>();
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState("");
  async function run(action="list",id?:string) {
    setBusy(true);
    setMessage("");
    try { setReport(await invoke<TaskReport>("service_tasks",{identity,action,id})); }
    catch (e) { setMessage(String(e)); }
    finally { setBusy(false); }
  }
  useEffect(()=>{void run();},[identity]);
  if(report?.storageOnly) return <div className="card">
    <div className="row-title">NAS 仅用于存储</div>
    <div className="row-sub">电脑负责归类、整理和分析。选择本地优先，断开 NAS 后仍可在本机继续工作。</div>
  </div>;
  return <div className="card">
    <div className="row-between">
      <span className="row-title">知识库后台任务</span>
      <button type="button" className="btn sm" disabled={busy} onClick={()=>void run()}>刷新</button>
    </div>
    {message && <p role="alert" className="row-sub bad">{message}</p>}
    {report && <>
      <div className="row-between sep">
        <span className="row-sub">{report.paused?"已暂停接收新任务":report.index==="ready"?"知识索引已就绪":report.index==="failed"?"索引更新失败，请检查服务":"正在更新索引"}
          {report.model?" · 已配置研究模型":" · 仅使用本地规则"}</span>
        <button className="btn sm" type="button" disabled={busy} onClick={()=>void run(report.paused?"resume":"pause")}>{report.paused?"继续整理":"暂停整理"}</button>
      </div>
      {report.jobs.slice().reverse().map(j=><div key={j.id} className="row-between sep">
        <span className="row-sub" style={{overflowWrap:"anywhere"}}>{j.path} · {taskText[j.status]}</span>
        {j.status!=="done" && (["running","pending"].includes(j.status)?
          <button type="button" className="btn sm" disabled={busy} onClick={()=>void run("cancel",j.id)}>取消</button>:
          <button type="button" className="btn sm" disabled={busy} onClick={()=>j.status==="uncertain"?setRetry(j.id):void run("retry",j.id)}>重试</button>)}
      </div>)}
    </>}
    {retry && <Confirm title="再次请求分析？" text="上次请求可能已计费。核对用量后再决定是否重试。" confirmLabel="继续重试"
      onCancel={()=>setRetry("")} onConfirm={()=>{void run("retry",retry);setRetry("");}} />}
  </div>;
}

export default function StoragePage({loginRequested,onHandled}:{loginRequested:boolean;onHandled:()=>void}) {
  const [saved, setSaved] = useState<StorageInfo>();
  const [prefs, setPrefs] = useState<Preferences>();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [service, setService] = useState(false);
  const [byCode,setByCode]=useState(false);
  const [server,setServer]=useState<NasServer>();
  const [register,setRegister]=useState(false);
  const [repeat,setRepeat]=useState("");
  function registration(next:boolean){
    setRegister(next);setPassword("");setRepeat("");setError("");setNotice("");
    if(next && loginId==="owner")setLoginId("");
  }
  const [loginId,setLoginId]=useState("");
  const [deviceLabel,setDeviceLabel]=useState(navigator.userAgent.includes("Mac")?"Mac":"Windows");
  const [account,setAccount]=useState<Account|null>();
  const [accountError,setAccountError]=useState(false);
  const [libraryAdmin,setLibraryAdmin]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [showAccount,setShowAccount]=useState(false);
  const [switching,setSwitching]=useState(false);
  function trust(selected?:NasServer){
    setServer(selected);
    setRegister(false);setRepeat("");
    setPassword("");
    setError("");
    setNotice("");
  }

  async function reload() {
    setError("");
    try {
      const info = await invoke<StorageInfo>("storage_info");
      info.prefs.library ||= personal.id;
      setSaved(info);
      setPrefs(info.prefs);
      setService(paired(info.prefs.user)||!info.prefs.address&&!info.prefs.user);
      setAccount(undefined);
      setAccountError(false);
      setLibraryAdmin(false);
      setByCode(false);
      setServer(undefined);
      setLoginId("");
      setRegister(false);setRepeat("");
      setPassword("");
    } catch (e) {
      setError(String(e));
    }
  }
  useEffect(() => {
    void reload();
    // 主窗口关闭时只会隐藏，不能让输入的密码留在表单中。
    const off = listen("settings://hidden", () => {
      trust();setConfirm(false);setSwitching(false);setShowAccount(false);
    });
    return () => { void off.then(f => f()); };
  }, []);
  useEffect(()=>{
    if(!saved?.connected||!paired(saved.prefs.user))return;
    let cancelled=false;
    setAccountError(false);
    serviceAccount(saved.identity,{action:"list"}).then(a=>{
      if(!cancelled)setAccount(a);
    }).catch(()=>{if(!cancelled)setAccountError(true);});
    return ()=>{cancelled=true;};
  },[saved,refresh]);

  // 侧栏快捷入口只展开表单，不直接更换已保存的账号，也不提前写入同步设置。
  function beginLogin(){
    trust();setByCode(false);setService(true);
    setPrefs(current=>current&&{...current,mode:"localFirst",sync_minutes:5,scheduled_only:false,sync_research:false});
  }
  useEffect(()=>{
    if(!loginRequested||!saved||!prefs||busy)return;
    onHandled();
    if(prefs.mode==="local"&&!saved.prefs.address)beginLogin();
    else if(service&&!paired(prefs.user)&&(byCode||register)){trust();setByCode(false);}
    document.querySelector(".content")?.scrollTo(0,0);
  },[loginRequested,saved,prefs,busy,onHandled,service,byCode,register]);

  if (!prefs || !saved) return error ? <div role="alert">{error} <button className="btn" onClick={reload}>重新读取</button></div> : <div>正在读取保存位置…</div>;

  const dual = prefs.mode.endsWith("First");
  const remote = prefs.mode !== "local";
  const connecting = remote && service && !paired(prefs.user);
  const pairing = connecting && byCode;
  const login = connecting && !byCode;
  const admin=libraryAdmin||account?.devices.some(d=>d.current&&d.admin);
  const sameDevice = saved.prefs.address === prefs.address.trim() && saved.prefs.user === prefs.user.trim();
  const same = sameDevice && saved.prefs.library===prefs.library;
  const changingLibrary = sameDevice && !same;
  const shared = prefs.library!==personal.id;
  const managed = shared || login || (pairing ? password.startsWith("mc2.") :
    (sameDevice&&saved.managed)||!!prefs.account&&prefs.account!=="owner");
  const replacing = !sameDevice && (paired(saved.prefs.user) || (service && !!saved.prefs.address));
  const folderLabel = changingLibrary ? (shared?"保存后使用该共享库的独立文件夹":"保存后恢复个人库的文件夹") :
    managed ? (connecting?"连接后使用该账号的独立文件夹":saved.local) :
    prefs.local || (replacing?"请为新连接选择文件夹":saved.local);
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
        if (pairing && !pairingAddress(password)) throw Error("请粘贴 NAS 生成的完整配对码。");
        if(login){
          if(!server)throw Error("请先确认服务器身份。");
          if(!/^[a-z][a-z0-9_-]{0,31}$/.test(loginId))throw Error("请填写正确的账号 ID，以小写字母开头。");
          if(register&&(loginId==="owner"||loginId==="constructor"))throw Error("请换一个账号 ID。");
          if(register&&([...password].length<10||[...password].length>128))throw Error("密码长度应为 10 到 128 个字符。");
          if(register&&password!==repeat)throw Error("两次输入的密码不一致。");
          if(!deviceLabel.trim()||!password)throw Error("请填写设备名称和密码。");
        }
        if (dual && replacing && !managed && !prefs.local) throw Error("请为新连接选择本地文件夹。");
        await invoke("configure_storage", {
          prefs: {
            ...prefs, address: login && server ? server.address : pairing ? pairingAddress(password) : prefs.address.trim(),
            user: login ? "@login" : pairing ? "@pair" : prefs.user.trim(),
            library: connecting ? personal.id : prefs.library,
            local: managed || changingLibrary ? null : prefs.local,
            offline_cache: prefs.mode === "nas" && prefs.offline_cache,
            sync_minutes: dual ? prefs.sync_minutes : 0,
          },
          password: remote ? password : "",
          ...(login&&server?{login:{register,user:loginId,label:deviceLabel.trim(),ca:server.ca,fingerprint:server.fingerprint}}:{}),
        });
      }
      setPassword("");
      await reload();
      setNotice(clear ? "已清除本机副本" : login ? (register?"已注册并连接个人库":"已登录并连接个人库") : "保存位置已更新");
    } catch (e) {
      setNotice("");
      if(login){setPassword("");setRepeat("");}
      setError(password&&String(e).includes(password)?"验证失败，请检查登录信息后重试。":String(e));
    } finally {
      setBusy(false);
    }
  };

  const locationCard=(
    <div className="card">
      <label className="row-between">
        <span className="row-title">保存顺序</span>
        <select className="model-choice" value={prefs.mode} onChange={e => {
          const mode=e.target.value as Mode;
          if(mode==="local")trust();
          if(mode==="local" && (shared||replacing)){
            setByCode(false);setService(paired(saved.prefs.user)||!saved.prefs.address);
            patch({...saved.prefs,mode,library:personal.id,library_name:personal.name});
          }else patch({mode});
        }}>
          <option value="local">仅本地</option>
          <option value="nas">仅 NAS</option>
          <option value="localFirst">本地优先，失败时保存到 NAS</option>
          <option value="nasFirst">NAS 优先，失败时保存到本地</option>
        </select>
      </label>
      {prefs.mode !== "nas" && <div className="row-between sep">
        <div><div className="row-title">本地文件夹</div><div className="row-sub">{folderLabel}</div></div>
        {!managed&&!changingLibrary&&<button type="button" className="btn sm" onClick={pick}>选择文件夹</button>}
      </div>}
      <div className="row-sub">新摘录按此顺序保存。已打开的摘录窗口沿用原来的位置。</div>
    </div>
  );
  return <>
    <form id="storageForm" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy}>
        {!remote&&<div className="card"><div className="row-between">
          <div>
            <div className="row-title">{saved.prefs.address?"NAS 同步已暂停":"与 iPhone 同步"}</div>
            <div className="row-sub">{saved.prefs.address?"恢复后继续使用原来的连接。":"登录同一个 MagpieClip 账号，在电脑上查看手机里的记录。"}</div>
          </div>
          {saved.prefs.address?<button type="button" className="btn sm" onClick={()=>patch({mode:"localFirst"})}>恢复 NAS 同步</button>:
            <button type="button" className="btn primary" onClick={beginLogin}>登录 NAS 账号</button>}
        </div></div>}
        {!connecting&&locationCard}
        {remote && <div className="card">
          {connecting&&<div className="nas-intro">
            <div className="row-title">{pairing?"使用配对码":register?"注册 NAS 账号":"登录 NAS 账号"}</div>
            <div className="row-sub">{pairing?"使用管理员提供的一次性配对码。":register?"已有账号？选择「登录」即可使用手机上的个人库。":"选择手机连接的 NAS，用同一个 MagpieClip 账号 ID 和密码登录。"}</div>
          </div>}
          <label className="row-between"><span className="row-title">连接方式</span>
            <select className="model-choice" value={service?"service":"webdav"} onChange={e=>{
              const useService=e.target.value==="service";
              trust();setByCode(false);setService(useService);
              patch(useService===paired(saved.prefs.user)?{...saved.prefs,mode:prefs.mode}:
                {address:"",user:"",account:"",library:personal.id,library_name:personal.name,
                  local:saved.prefs.address?null:prefs.local,offline_cache:false,sync_minutes:0,sync_research:useService});
            }}>
              <option value="webdav">WebDAV 文件夹</option>
              <option value="service">MagpieClip 知识服务</option>
            </select>
          </label>
          {!service&&paired(saved.prefs.user)&&<div className="row-sub warn">切换前请先完成同步。保存后将替换当前连接，原管理员设备需要重新授权。</div>}
          {connecting&&<>
            <div className="nas-methods" role="group" aria-label="登录方式">
              <button type="button" aria-pressed={login} onClick={()=>{if(!login){trust();setByCode(false);}}}>账号登录</button>
              <button type="button" aria-pressed={pairing} onClick={()=>{if(!pairing){trust();setByCode(true);}}}>使用配对码</button>
            </div>
            {login?<div className="nas-login">
              <NasDiscovery trusted={server} onTrust={trust}/>
              {server&&<NasRegistration server={server} register={register} onChange={registration} busy={busy}/>}
              <div className="nas-fields">
                <label className="field"><span>账号 ID</span>
                  <input required value={loginId} maxLength={32} autoComplete="off" spellCheck={false} placeholder={register?"自选账号 ID":"与手机相同，库主为 owner"}
                    onChange={e=>setLoginId(e.target.value.trim())}/>
                </label>
                <label className="field"><span>设备名称</span>
                  <input required value={deviceLabel} maxLength={60} autoComplete="off" onChange={e=>setDeviceLabel(e.target.value)}/>
                </label>
                <label className="field wide"><span>{register?"设置密码":"登录密码"}</span>
                  <input required type="password" disabled={!server} autoComplete={register?"new-password":"off"} value={password} placeholder={!server?"请先确认服务器身份":register?"10 到 128 个字符":"输入 MagpieClip 密码"}
                    onChange={e=>{setPassword(e.target.value);setError("");}}/>
                </label>
                {register&&<label className="field wide"><span>确认密码</span>
                  <input required type="password" autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)}/>
                </label>}
              </div>
            </div>:<>
            <label className="field wide"><span>一次性配对码</span>
              <input type="password" autoComplete="off" required value={password} placeholder="粘贴你在 NAS 上生成的配对码"
                onChange={e=>{setPassword(e.target.value.trim());setError("");}} />
            </label>
            <div className="row-sub">{pairingAddress(password)||"配对码 5 分钟内有效。请核对地址，只使用自己 NAS 上生成的配对码。"}</div>
            </>}
          </>}
          {service&&!connecting&&<>
            <div className="row-between sep">
              <div>
                <div className="row-title">账号 ID · {account?.user.id||saved.prefs.account||"owner"}{admin?"（管理员）":""}</div>
                <div className="row-sub">{prefs.address} · 已配对</div>
              </div>
              <div className="library-actions">
                {account&&<button className="btn sm" type="button" onClick={()=>setShowAccount(true)}>我的账号与设备</button>}
                {(account!==undefined||accountError||!saved.connected)&&!admin&&<button type="button" className="btn sm" onClick={()=>setSwitching(true)}>更换连接</button>}
                {accountError&&<button type="button" className="btn sm" onClick={()=>setRefresh(n=>n+1)}>重试</button>}
              </div>
            </div>
            {accountError&&<div className="row-sub warn">暂时无法读取账号，请检查 NAS 连接。</div>}
            {account&&account.fingerprint!=="@https"&&<details className="nas-print"><summary>服务器指纹 · 供其他设备核对</summary>
              <Fingerprint value={account.fingerprint}/>
            </details>}
          </>}
          {service && <div className="row-sub">{login?"登录后使用该账号的独立文件夹。原本地摘录会保留，不会自动上传。":"系统会记住这台设备。首次同步前，请确认本地文件夹和同步范围。"}</div>}
          {service && sameDevice && !connecting &&
            <LibraryChoice key={saved.identity} saved={saved} prefs={prefs} onAdmin={setLibraryAdmin} onSelect={l=>{
              const original=l.id===saved.prefs.library;
              patch({library:l.id,library_name:l.name,local:original?saved.prefs.local:null,
                offline_cache:original&&saved.prefs.offline_cache});
            }}/>}
        </div>}
        {remote && service && same && !connecting && saved.connected && <ServerTasks key={saved.identity} identity={saved.identity}/>}
        {remote && !service && <div className="card nas-fields">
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
        {connecting&&locationCard}
        {dual && <div className="card">
          <label className="row-between"><span className="row-title">双向同步</span>
            <select className="model-choice" value={prefs.sync_minutes} onChange={e => patch({ sync_minutes: Number(e.target.value) })}>
              {[0,5,15,60,360].map((n,i) => <option key={n} value={n}>{["仅手动","每 5 分钟","每 15 分钟","每小时","每 6 小时"][i]}</option>)}
            </select>
          </label>
          <div className="row-sub">{prefs.sync_minutes===0?"仅在点击「立即同步」时交换两边的摘录和图片。":"应用运行时按此间隔核对两边的摘录和图片。"}请使用专用目录。</div>
          {prefs.sync_minutes>0 && <>
            <label className="row-between sep"><span className="row-title">有变化时自动同步</span>
              <span className="switch"><input type="checkbox" checked={!prefs.scheduled_only}
                onChange={e=>patch({scheduled_only:!e.target.checked})}/><span className="knob"/></span>
            </label>
            <div className="row-sub">{service
              ?"保存后自动同步，每 5 秒检查一次其他设备的变化。旧版 NAS 服务按上面的间隔检查。"
              :"保存后自动同步。其他设备的变化按上面的间隔检查。"}</div>
          </>}
          <label className="row-between sep"><span className="row-title">同步研究数据</span>
            <span className="switch"><input type="checkbox" aria-label="同步研究数据" checked={prefs.sync_research} onChange={e=>patch({sync_research:e.target.checked})}/><span className="knob"/></span>
          </label>
          <div className="row-sub">随摘录同步项目规则、手动归类、研究动态、假设、证据和实验记录。模型密钥和自动处理设置留在本机。</div>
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
      <button form="storageForm" className="btn primary" disabled={busy||login&&!server} type="submit">{login?(register?"注册并连接":"登录并保存"):remote?"验证并保存":"保存"}</button>
    </footer>
    {confirm && <Confirm title="清除本机副本？" text="将关闭离线阅读，并移除本机缓存的正文和图片。NAS 原件会保留。"
      confirmLabel="清除副本" onCancel={()=>setConfirm(false)} onConfirm={()=>void submit(true)} />}
    {account&&showAccount&&<AccountSettings identity={saved.identity} account={account} local={saved.local}
      onClose={()=>setShowAccount(false)} onChange={setAccount}
      onLogout={()=>{setShowAccount(false);void reload();setNotice("已退出，当前仅使用本地文件夹。");}}/>}
    {switching&&!admin&&<Confirm title="更换 NAS 连接？" text="请先完成同步。更换后本机将停止同步原账号，本地文件仍会保留。如果原设备有管理权限，需要在 NAS 上重新授权。"
      confirmLabel="继续更换" onCancel={()=>setSwitching(false)} onConfirm={()=>{
        setSwitching(false);trust();setByCode(false);
        patch({address:"",user:"",account:"",library:personal.id,library_name:personal.name,local:null,offline_cache:false,sync_minutes:0});
      }}/>}
  </>;
}
