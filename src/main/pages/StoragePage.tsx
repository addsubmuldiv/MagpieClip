import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t, useLocale } from "../../shared/i18n";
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
  n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";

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
const personal:Library = { id:"personal",name:"",kind:"private",readonly:false };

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
        <div className="row-title">{t("st.libraryTitle")}</div>
        {list&&<div className="row-sub">{t("st.curMember",{name:list.user.name})}</div>}
      </div>
      <div className="library-actions">
        {list?.canAdmin===true&&saved.connected&&!failed&&<button type="button" className="btn sm"
          onClick={()=>setAdmin(true)}>{t("adm.title")}</button>}
        <button type="button" className="btn sm" disabled={loading}
          onClick={()=>setRefresh(n=>n+1)}>{t(loading?"st.loadingList":"st.refreshList")}</button>
      </div>
    </div>
    <label className="row-between">
      <span className="row-title">{t("st.libUsing")}</span>
      <select className="model-choice" aria-label={t("st.libUsing")} value={prefs.library}
        onChange={e=>{
          const lib=libraries.find(l=>l.id===e.target.value);
          if(lib)onSelect(lib);
        }}>
        {missing&&<option disabled value={prefs.library}>{prefs.library_name || t("st.sharedFallback")}</option>}
        {libraries.map(l=><option key={l.id} value={l.id}>{t(l.kind==="shared"?"st.prefixShared":"st.prefixPrivate")}{l.id===personal.id?t("st.personalName"):l.name}{l.readonly?t("st.readonlySuffix"):""}</option>)}
      </select>
    </label>
    {failed?<div className="row-sub warn" role="status">{t("st.listFailed")}</div>:
      (denied||list&&missing)&&<div className="row-sub warn" role="status">{t("st.libDenied")}</div>}
    {selected?.readonly&&<div className="row-sub warn" role="status">{t("st.readonlyHint")}</div>}
    <div className="row-sub">{t(prefs.library===personal.id?"st.personalHint":"st.sharedHint")}{t("st.syncOnlyCur")}</div>
    {admin&&list?.canAdmin===true&&<LibraryAdmin identity={saved.identity}
      onChanged={()=>setRefresh(n=>n+1)} onClose={()=>setAdmin(false)}/>}
  </>;
}
type TaskStatus = "pending" | "running" | "budget" | "failed" | "uncertain" | "cancelled" | "done";
type TaskReport = { storageOnly?: boolean; paused: boolean; model: boolean; index: string;
  jobs:{id:string;path:string;status:TaskStatus}[] };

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
    <div className="row-title">{t("st.storageOnlyTitle")}</div>
    <div className="row-sub">{t("st.storageOnlySub")}</div>
  </div>;
  return <div className="card">
    <div className="row-between">
      <span className="row-title">{t("st.bgTasks")}</span>
      <button type="button" className="btn sm" disabled={busy} onClick={()=>void run()}>{t("nas.refresh")}</button>
    </div>
    {message && <p role="alert" className="row-sub bad">{message}</p>}
    {report && <>
      <div className="row-between sep">
        <span className="row-sub">{t(report.paused?"st.bgPaused":report.index==="ready"?"st.bgReady":report.index==="failed"?"st.bgFailed":"st.bgIndexing")}
          {t(report.model?"st.bgHasModel":"st.bgLocalOnly")}</span>
        <button className="btn sm" type="button" disabled={busy} onClick={()=>void run(report.paused?"resume":"pause")}>{t(report.paused?"st.bgResume":"st.bgPause")}</button>
      </div>
      {report.jobs.slice().reverse().map(j=><div key={j.id} className="row-between sep">
        <span className="row-sub" style={{overflowWrap:"anywhere"}}>{j.path} · {t(`st.task.${j.status}`)}</span>
        {j.status!=="done" && (["running","pending"].includes(j.status)?
          <button type="button" className="btn sm" disabled={busy} onClick={()=>void run("cancel",j.id)}>{t("st.bgCancel")}</button>:
          <button type="button" className="btn sm" disabled={busy} onClick={()=>j.status==="uncertain"?setRetry(j.id):void run("retry",j.id)}>{t("st.bgRetry")}</button>)}
      </div>)}
    </>}
    {retry && <Confirm title={t("st.retryTitle")} text={t("st.retryText")} confirmLabel={t("st.retryConfirm")}
      onCancel={()=>setRetry("")} onConfirm={()=>{void run("retry",retry);setRetry("");}} />}
  </div>;
}

export default function StoragePage({loginRequested,onHandled}:{loginRequested:boolean;onHandled:()=>void}) {
  useLocale();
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

  if (!prefs || !saved) return error ? <div role="alert">{error} <button className="btn" onClick={reload}>{t("clips.reload")}</button></div> : <div>{t("st.loadingPage")}</div>;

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
  const folderLabel = changingLibrary ? t(shared?"st.folderAfterShared":"st.folderAfterPersonal") :
    managed ? (connecting?t("st.folderAfterConnect"):saved.local) :
    prefs.local || (replacing?t("st.folderChooseNew"):saved.local);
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
    setNotice(t(clear ? "st.clearing" : "st.checking"));
    try {
      if (clear) {
        await invoke("clear_offline_cache", { identity: saved.identity });
      } else {
        if (pairing && !pairingAddress(password)) throw Error(t("st.errPairCode"));
        if(login){
          if(!server)throw Error(t("st.errTrust"));
          if(!/^[a-z][a-z0-9_-]{0,31}$/.test(loginId))throw Error(t("st.errLoginId"));
          if(register&&(loginId==="owner"||loginId==="constructor"))throw Error(t("st.errReservedId"));
          if(register&&([...password].length<10||[...password].length>128))throw Error(t("st.errPwLen"));
          if(register&&password!==repeat)throw Error(t("st.errPwMismatch"));
          if(!deviceLabel.trim()||!password)throw Error(t("st.errDevicePw"));
        }
        if (dual && replacing && !managed && !prefs.local) throw Error(t("st.errPickFolder"));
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
      setNotice(t(clear ? "st.cleared" : login ? (register?"st.registered":"st.loggedIn") : "st.updated"));
    } catch (e) {
      setNotice("");
      if(login){setPassword("");setRepeat("");}
      setError(password&&String(e).includes(password)?t("st.authFailed"):String(e));
    } finally {
      setBusy(false);
    }
  };

  const locationCard=(
    <div className="card">
      <label className="row-between">
        <span className="row-title">{t("st.modeTitle")}</span>
        <select className="model-choice" value={prefs.mode} onChange={e => {
          const mode=e.target.value as Mode;
          if(mode==="local")trust();
          if(mode==="local" && (shared||replacing)){
            setByCode(false);setService(paired(saved.prefs.user)||!saved.prefs.address);
            patch({...saved.prefs,mode,library:personal.id,library_name:t("st.personalName")});
          }else patch({mode});
        }}>
          <option value="local">{t("st.mode.local")}</option>
          <option value="nas">{t("st.mode.nas")}</option>
          <option value="localFirst">{t("st.mode.localFirst")}</option>
          <option value="nasFirst">{t("st.mode.nasFirst")}</option>
        </select>
      </label>
      {prefs.mode !== "nas" && <div className="row-between sep">
        <div><div className="row-title">{t("st.localFolder")}</div><div className="row-sub">{folderLabel}</div></div>
        {!managed&&!changingLibrary&&<button type="button" className="btn sm" onClick={pick}>{t("st.chooseFolder")}</button>}
      </div>}
      <div className="row-sub">{t("st.modeHint")}</div>
    </div>
  );
  return <>
    <form id="storageForm" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy}>
        {!remote&&<div className="card"><div className="row-between">
          <div>
            <div className="row-title">{t(saved.prefs.address?"st.syncPausedTitle":"st.syncPhoneTitle")}</div>
            <div className="row-sub">{t(saved.prefs.address?"st.syncPausedSub":"st.syncPhoneSub")}</div>
          </div>
          {saved.prefs.address?<button type="button" className="btn sm" onClick={()=>patch({mode:"localFirst"})}>{t("st.resumeSync")}</button>:
            <button type="button" className="btn primary" onClick={beginLogin}>{t("st.loginBtn")}</button>}
        </div></div>}
        {!connecting&&locationCard}
        {remote && <div className="card">
          {connecting&&<div className="nas-intro">
            <div className="row-title">{t(pairing?"st.pairTitle":register?"st.regTitle":"st.loginBtn")}</div>
            <div className="row-sub">{t(pairing?"st.pairSub":register?"st.regSub":"st.loginSub")}</div>
          </div>}
          <label className="row-between"><span className="row-title">{t("st.connType")}</span>
            <select className="model-choice" value={service?"service":"webdav"} onChange={e=>{
              const useService=e.target.value==="service";
              trust();setByCode(false);setService(useService);
              patch(useService===paired(saved.prefs.user)?{...saved.prefs,mode:prefs.mode}:
                {address:"",user:"",account:"",library:personal.id,library_name:t("st.personalName"),
                  local:saved.prefs.address?null:prefs.local,offline_cache:false,sync_minutes:0,sync_research:useService});
            }}>
              <option value="webdav">{t("st.connWebdav")}</option>
              <option value="service">{t("st.connService")}</option>
            </select>
          </label>
          {!service&&paired(saved.prefs.user)&&<div className="row-sub warn">{t("st.switchWebdavWarn")}</div>}
          {connecting&&<>
            <div className="nas-methods" role="group" aria-label={t("st.loginMethodsAria")}>
              <button type="button" aria-pressed={login} onClick={()=>{if(!login){trust();setByCode(false);}}}>{t("st.methodAccount")}</button>
              <button type="button" aria-pressed={pairing} onClick={()=>{if(!pairing){trust();setByCode(true);}}}>{t("st.pairTitle")}</button>
            </div>
            {login?<div className="nas-login">
              <NasDiscovery trusted={server} onTrust={trust}/>
              {server&&<NasRegistration server={server} register={register} onChange={registration} busy={busy}/>}
              <div className="nas-fields">
                <label className="field"><span>{t("st.accountId")}</span>
                  <input required value={loginId} maxLength={32} autoComplete="off" spellCheck={false} placeholder={t(register?"st.accountIdRegPh":"st.accountIdLoginPh")}
                    onChange={e=>setLoginId(e.target.value.trim())}/>
                </label>
                <label className="field"><span>{t("adm.fieldDeviceName")}</span>
                  <input required value={deviceLabel} maxLength={60} autoComplete="off" onChange={e=>setDeviceLabel(e.target.value)}/>
                </label>
                <label className="field wide"><span>{t(register?"st.setPw":"st.loginPw")}</span>
                  <input required type="password" disabled={!server} autoComplete={register?"new-password":"off"} value={password} placeholder={t(!server?"st.pwPhTrust":register?"nas.acc.pwPh":"st.pwPhLogin")}
                    onChange={e=>{setPassword(e.target.value);setError("");}}/>
                </label>
                {register&&<label className="field wide"><span>{t("nas.acc.confirmPw")}</span>
                  <input required type="password" autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)}/>
                </label>}
              </div>
            </div>:<>
            <label className="field wide"><span>{t("st.pairCodeLabel")}</span>
              <input type="password" autoComplete="off" required value={password} placeholder={t("st.pairCodePh")}
                onChange={e=>{setPassword(e.target.value.trim());setError("");}} />
            </label>
            <div className="row-sub">{pairingAddress(password)||t("st.pairCodeHint")}</div>
            </>}
          </>}
          {service&&!connecting&&<>
            <div className="row-between sep">
              <div>
                <div className="row-title">{t("nas.acc.idLabel",{id:account?.user.id||saved.prefs.account||"owner"})}{admin?t("st.adminTag"):""}</div>
                <div className="row-sub">{prefs.address}{t("st.pairedSuffix")}</div>
              </div>
              <div className="library-actions">
                {account&&<button className="btn sm" type="button" onClick={()=>setShowAccount(true)}>{t("nas.acc.title")}</button>}
                {(account!==undefined||accountError||!saved.connected)&&!admin&&<button type="button" className="btn sm" onClick={()=>setSwitching(true)}>{t("st.switchConn")}</button>}
                {accountError&&<button type="button" className="btn sm" onClick={()=>setRefresh(n=>n+1)}>{t("st.bgRetry")}</button>}
              </div>
            </div>
            {accountError&&<div className="row-sub warn">{t("st.accLoadErr")}</div>}
            {account&&account.fingerprint!=="@https"&&<details className="nas-print"><summary>{t("st.printSummary")}</summary>
              <Fingerprint value={account.fingerprint}/>
            </details>}
          </>}
          {service && <div className="row-sub">{t(login?"st.serviceLoginHint":"st.servicePairHint")}</div>}
          {service && sameDevice && !connecting &&
            <LibraryChoice key={saved.identity} saved={saved} prefs={prefs} onAdmin={setLibraryAdmin} onSelect={l=>{
              const original=l.id===saved.prefs.library;
              patch({library:l.id,library_name:l.name,local:original?saved.prefs.local:null,
                offline_cache:original&&saved.prefs.offline_cache});
            }}/>}
        </div>}
        {remote && service && same && !connecting && saved.connected && <ServerTasks key={saved.identity} identity={saved.identity}/>}
        {remote && !service && <div className="card nas-fields">
          <label className="field wide"><span>{t("st.webdavUrl")}</span>
            <input type="url" required placeholder="https://nas.example.com:5006/Notes/Clips/" value={prefs.address}
              onChange={e => { setPassword(""); patch({ address: e.target.value, offline_cache: false }); }} />
          </label>
          <label className="field"><span>{t("st.webdavUser")}</span><input autoComplete="off" value={prefs.user}
            onChange={e => { setPassword(""); patch({ user: e.target.value, offline_cache: false }); }} /></label>
          <label className="field"><span>{t("st.webdavPw")}</span>
            <input type="password" autoComplete="off" value={password} placeholder={same && saved.connected ? t("st.webdavKeepPw") : ""}
              onChange={e => { setPassword(e.target.value); setError(""); setNotice(""); }} />
          </label>
          <div className="row-sub wide">{t("st.webdavHint")}</div>
        </div>}
        {connecting&&locationCard}
        {dual && <div className="card">
          <label className="row-between"><span className="row-title">{t("st.syncIntervalTitle")}</span>
            <select className="model-choice" value={prefs.sync_minutes} onChange={e => patch({ sync_minutes: Number(e.target.value) })}>
              {[0,5,15,60,360].map((n) => <option key={n} value={n}>{t(`st.interval.${n}`)}</option>)}
            </select>
          </label>
          <div className="row-sub">{t(prefs.sync_minutes===0?"st.intervalManualHint":"st.intervalAutoHint")}</div>
          {prefs.sync_minutes>0 && <>
            <label className="row-between sep"><span className="row-title">{t("st.autoSyncTitle")}</span>
              <span className="switch"><input type="checkbox" checked={!prefs.scheduled_only}
                onChange={e=>patch({scheduled_only:!e.target.checked})}/><span className="knob"/></span>
            </label>
            <div className="row-sub">{t(service?"st.autoSyncServiceHint":"st.autoSyncWebdavHint")}</div>
          </>}
          <label className="row-between sep"><span className="row-title">{t("st.syncResearchTitle")}</span>
            <span className="switch"><input type="checkbox" aria-label={t("st.syncResearchTitle")} checked={prefs.sync_research} onChange={e=>patch({sync_research:e.target.checked})}/><span className="knob"/></span>
          </label>
          <div className="row-sub">{t("st.syncResearchHint")}</div>
        </div>}
        {prefs.mode === "nas" && <div className="card">
          <label className="row-between"><span className="row-title">{t("st.offlineTitle")}</span>
            <span className="switch"><input type="checkbox" checked={prefs.offline_cache} onChange={e => patch({offline_cache:e.target.checked})} /><span className="knob" /></span>
          </label>
          <div className="row-sub">{t("st.offlineHint")}
            {same && saved.estimatedBytes != null ? t("st.offlineEst",{size:size(saved.estimatedBytes)}) : t("st.offlineFirst")}
            {same && !!saved.cachedAt && t("st.offlineCur",{size:size(saved.cacheBytes),time:new Date(saved.cachedAt).toLocaleString()})}
          </div>
          {same && cached && <button type="button" className="btn sm danger" onClick={() => setConfirm(true)}>{t("st.clearCache")}</button>}
        </div>}
        {cached && !(same && prefs.mode === "nas" && prefs.offline_cache) &&
          <p className="row-sub warn">{t("st.clearCacheWarn")}</p>}
      </fieldset>
    </form>
    <footer className="save-bar settings-save">
      <span className={error ? "row-sub bad" : "row-sub"} role="status">{error || notice}</span>
      <button type="button" className="btn" disabled={busy} onClick={()=>{setNotice("");void reload();}}>{t("st.undo")}</button>
      <button form="storageForm" className="btn primary" disabled={busy||login&&!server} type="submit">{t(login?(register?"st.submitReg":"st.submitLogin"):remote?"st.submitVerify":"st.submitSave")}</button>
    </footer>
    {confirm && <Confirm title={t("st.clearTitle")} text={t("st.clearText")}
      confirmLabel={t("st.clearCache")} onCancel={()=>setConfirm(false)} onConfirm={()=>void submit(true)} />}
    {account&&showAccount&&<AccountSettings identity={saved.identity} account={account} local={saved.local}
      onClose={()=>setShowAccount(false)} onChange={setAccount}
      onLogout={()=>{setShowAccount(false);void reload();setNotice(t("st.loggedOut"));}}/>}
    {switching&&!admin&&<Confirm title={t("st.switchTitle")} text={t("st.switchText")}
      confirmLabel={t("st.switchConfirm")} onCancel={()=>setSwitching(false)} onConfirm={()=>{
        setSwitching(false);trust();setByCode(false);
        patch({address:"",user:"",account:"",library:personal.id,library_name:t("st.personalName"),local:null,offline_cache:false,sync_minutes:0});
      }}/>}
  </>;
}
