import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, useLocale } from "../../shared/i18n";
import { Confirm, Modal } from "../../shared/Modal";
import "./nas-account.css";

export type NasServer = {name:string; address:string; ca:string; fingerprint:string; verified?:boolean};
type Device = {id:string; label:string; user:string; mode:"read"|"write"|"append"; admin:boolean; current:boolean};
export type Account = {
  user:{id:string; name:string};
  fingerprint:string;
  hasPassword:boolean;
  canSetPassword:boolean;
  devices:Device[];
};
const modeText = (m: "read" | "write" | "append") => t(`nas.mode.${m}`);

export function Fingerprint({value}:{value:string}){
  return <code className="nas-fingerprint">{value.match(/.{1,8}/g)?.join(" ")}</code>;
}

// 只有手动查找且已由客户端核验身份的服务器可以直接登录。广播结果仍需手动确认。
export function NasDiscovery({trusted,onTrust}:{
  trusted?:NasServer; onTrust:(server?:NasServer)=>void;
}){
  useLocale();
  const [servers,setServers]=useState<NasServer[]>([]);
  const [index,setIndex]=useState(0);
  const [host,setHost]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const serial=useRef(0);
  const selected=servers[index];
  async function discover(address:string){
    const id=++serial.current;
    onTrust();
    setError("");
    setServers([]);
    setIndex(0);
    setBusy(true);
    try{
      const found=await invoke<NasServer[]>("discover_services",{host:address});
      if(id!==serial.current)return;
      const valid=found.filter(s=>s.verified===true ? !!address :
        s.fingerprint==="@https"||/^[0-9a-f]{64}$/i.test(s.fingerprint));
      setServers(valid);
      if(valid.length===1&&valid[0].verified===true)onTrust(valid[0]);
      if(!valid.length)setError(t(address?"nas.notFoundHost":"nas.notFoundLan"));
    }catch{
      if(id===serial.current)setError(t("nas.discoverErr"));
    }finally{if(id===serial.current)setBusy(false);}
  }
  useEffect(()=>{
    void discover("");
    return ()=>{serial.current++;};
  },[]);
  return <div className="nas-discovery">
    <div className="nas-inline">
      {selected?<select className="model-choice" aria-label={t("nas.selectAria")} value={index}
        onChange={e=>{
          const next=Number(e.target.value);
          onTrust(servers[next]?.verified===true?servers[next]:undefined);
          setIndex(next);
        }}>
        {servers.map((s,i)=><option key={i} value={i}>{s.name} · {s.address}</option>)}
      </select>:<span className="row-sub" role="status">{busy?t("nas.searching"):error}</span>}
      <button type="button" className="btn sm" onClick={()=>{setHost("");void discover("");}} disabled={busy}>{t("nas.research")}</button>
    </div>
    <div className="nas-inline">
      <input placeholder={t("nas.hostPh")} aria-label={t("nas.hostAria")} autoComplete="off"
        value={host} onChange={e=>{
          serial.current++;setBusy(false);setServers([]);onTrust();
          setHost(e.target.value.trim());setError(t("nas.enterHint"));
        }}
        onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();if(host)void discover(host);}}}/>
      <button type="button" className="btn sm" disabled={!host} onClick={()=>void discover(host)}>{t("nas.find")}</button>
    </div>
    {selected?.verified===true ? <div className="nas-verify" role="status">
      <strong>{t(trusted===selected?"nas.verified":"nas.reverify")}</strong>
      <div className="row-sub" style={{overflowWrap:"anywhere"}}>{selected.address}</div>
      {trusted!==selected&&<button type="button" className="btn sm" onClick={()=>void discover(host)}>{t("nas.reverifyBtn")}</button>}
    </div> : selected&&<div className="nas-verify">
      {selected.fingerprint==="@https"?<strong>{t("nas.confirmAddr",{address:selected.address})}</strong>:<>
      <strong>{t("nas.fingerprint")}</strong>
      <Fingerprint value={selected.fingerprint}/>
      <div className="row-sub">{t("nas.fingerprintHint")}</div></>}
      <label><input type="checkbox" checked={trusted===selected} required
        onChange={e=>onTrust(e.target.checked?selected:undefined)}/>{t(selected.fingerprint==="@https"?"nas.trustAddr":"nas.trustPrint")}</label>
    </div>}
  </div>;
}

type Request =
  | {action:"list"|"logout"}
  | {action:"password"; currentPassword:string; password:string}
  | {action:"revoke"; device:string};
export function serviceAccount(identity:string,request:Request){
  return invoke<Account|null>("service_account",{identity,request});
}

export function AccountSettings({account,identity,local,onChange,onLogout,onClose}:{
  account:Account; identity:string; local:string; onChange:(data:Account)=>void;
  onLogout:()=>void; onClose:()=>void;
}){
  useLocale();
  const [editing,setEditing]=useState(false);
  const [current,setCurrent]=useState("");
  const [password,setPassword]=useState("");
  const [repeat,setRepeat]=useState("");
  const [target,setTarget]=useState<Device>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const device=account.devices.find(d=>d.current);
  const passwordTitle=t(account.hasPassword?"nas.acc.changePw":"nas.acc.setPw");
  function edit(open:boolean){
    setEditing(open);
    setCurrent("");
    setPassword("");
    setRepeat("");
    setNotice("");
    setError("");
  }
  async function run(request:Request){
    if(busy)return;
    setTarget(undefined);
    setBusy(true);
    edit(false);
    try{
      const updated=await serviceAccount(identity,request);
      if(request.action==="logout"){onLogout();return;}
      if(!updated){setError(t("nas.acc.updateService"));return;}
      onChange(updated);
      if(request.action==="password")setNotice(t("nas.acc.pwUpdated"));
      if(request.action==="revoke")setNotice(t("nas.acc.revoked"));
    }catch(e){
      setError(request.action==="password"?t("nas.acc.pwErr"):String(e));
      if(request.action==="password")setEditing(true);
    }finally{setBusy(false);}
  }
  function submit(){
    if([...password].length<10||[...password].length>128){setError(t("nas.acc.pwLen"));return;}
    if(password!==repeat){setError(t("nas.acc.pwMismatch"));return;}
    void run({action:"password",currentPassword:current,password});
  }
  if(target)return <Confirm title={t(target.current?"nas.acc.logoutTitle":"nas.acc.revokeTitle")}
    text={target.current?t("nas.acc.logoutText")+(local?" "+t("nas.acc.logoutLoc",{local}):""):
      t("nas.acc.revokeText",{label:target.label})}
    confirmLabel={t(target.current?"nas.acc.logoutBtn":"nas.acc.revokeBtn")} onCancel={()=>setTarget(undefined)}
    onConfirm={()=>void run(target.current?{action:"logout"}:{action:"revoke",device:target.id})}/>;
  return <Modal title={t("nas.acc.title")} onClose={onClose} footer={<>
    <span className={"row-sub"+(error?" bad":"")} role="status">{error||notice||(busy?t("nas.acc.connecting"):"")}</span>
    <button className="btn sm" type="button" onClick={onClose}>{t("common.done")}</button>
  </>}>
    <fieldset className="library-admin" disabled={busy}>
      <div className="la-row">
        <div><strong>{account.user.name}</strong><div className="row-sub">{t("nas.acc.idLabel",{id:account.user.id})}</div></div>
        {account.canSetPassword&&!editing&&<button type="button" className="btn sm" onClick={()=>edit(true)}>{passwordTitle}</button>}
      </div>
      {editing?<form className="la-panel" autoComplete="off" onSubmit={e=>{e.preventDefault();e.stopPropagation();submit();}}>
        {account.hasPassword&&<label className="field"><span>{t("nas.acc.curPw")}</span>
          <input type="password" required autoComplete="off" value={current} onChange={e=>setCurrent(e.target.value)}/>
        </label>}
        <div className="la-fields">
          <label className="field"><span>{t("nas.acc.newPw")}</span>
            <input type="password" required autoComplete="new-password" placeholder={t("nas.acc.pwPh")} value={password} onChange={e=>setPassword(e.target.value)}/>
          </label>
          <label className="field"><span>{t("nas.acc.confirmPw")}</span>
            <input type="password" required autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)}/>
          </label>
        </div>
        <div className="la-buttons">
          <button type="button" className="btn sm" onClick={()=>edit(false)}>{t("phone.cancel")}</button>
          <button type="submit" className="btn sm primary">{t("nas.acc.savePw")}</button>
        </div>
      </form>:<div className="row-sub">{t(account.hasPassword?"nas.acc.hasPw":"nas.acc.noPw")}
        {t(account.canSetPassword?"nas.acc.canPw":"nas.acc.noCanPw")}</div>}
      {!editing&&<>
        <div className="la-row"><strong>{t("nas.acc.devices",{count:account.devices.length})}</strong>
          <button type="button" className="btn sm" onClick={()=>void run({action:"list"})}>{t("nas.refresh")}</button>
        </div>
        <div className="la-list">
          {account.devices.map(d=><div className="la-row" key={d.id}>
            <div>{d.label}<div className="row-sub">{modeText(d.mode)}{d.current?t("nas.acc.current"):""}</div></div>
            {d.admin?<span className="row-sub">{t("nas.acc.admin")}</span>:
              (d.current||device?.mode==="write")&&<button type="button" className="btn sm danger" onClick={()=>setTarget(d)}>
                {t(d.current?"nas.acc.logoutBtn":"nas.acc.revokeBtn")}
              </button>}
          </div>)}
        </div>
        {device?.admin&&<div className="row-sub">{t("nas.acc.adminHint")}</div>}
      </>}
    </fieldset>
  </Modal>;
}
