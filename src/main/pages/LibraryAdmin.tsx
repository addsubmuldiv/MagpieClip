import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, Library, Plus, Users } from "lucide-react";
import { getLocale, t, useLocale } from "../../shared/i18n";
import { Confirm, Modal } from "../../shared/Modal";
import "./library-admin.css";

type Mode = "write" | "read" | "append";
const modeIds: Mode[] = ["write", "read", "append"];
const modeText = (m: Mode) => t(`nas.mode.${m}`);
type Role = "read" | "write" | "none";
type User = { id:string; name:string };
type Device = { id:string; label:string; user:string; mode:Mode; admin:boolean; current:boolean };
type Library = { id:string; name:string; members:{user:string; role:Exclude<Role,"none">}[] };
type Directory = { users:User[]; devices:Device[]; libraries:Library[]; registrationUntil?:number };
type Action =
  | { action:"list" }
  | { action:"set-registration"; mode:"closed"|"30m"|"open" }
  | { action:"add-user"; user:string; name:string }
  | { action:"add-library"; name:string }
  | { action:"rename-library"; library:string; name:string }
  | { action:"set-role"; user:string; library:string; role:Role }
  | { action:"pair"; user:string; label:string; mode:Mode }
  | { action:"revoke"; device:string };
type Confirmation = { title:string; text:string; label:string; request:Action };
type Editor = "add-user" | "add-library" | "rename-library" | "pair";
const editorTitleKey: Record<Editor, string> = {
  "add-user": "adm.addUser",
  "add-library": "adm.addLibrary",
  "rename-library": "adm.renameLibrary",
  pair: "adm.pair",
};
const describe = (u:User) => u.name===u.id ? u.name : u.name+" · "+u.id;

export function LibraryAdmin({identity,onChanged,onClose}:{identity:string;onChanged:()=>void;onClose:()=>void}){
  useLocale();
  const [data,setData]=useState<Directory>();
  const [tab,setTab]=useState<"users"|"libraries">("users");
  const [userId,setUserId]=useState("");
  const [libraryId,setLibraryId]=useState("");
  const [editor,setEditor]=useState<Editor>();
  const [name,setName]=useState("");
  const [login,setLogin]=useState("");
  const [mode,setMode]=useState<Mode>("write");
  const [confirm,setConfirm]=useState<Confirmation>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  // 一次性配对码单独保存，不能随管理员列表继续留在界面中。
  const [ticket,setTicket]=useState<{code:string;expires:number}>();
  const [visible,setVisible]=useState(false);
  const serial=useRef(0);
  const user=data?.users.find(u=>u.id===userId)??data?.users[0];
  const library=data?.libraries.find(l=>l.id===libraryId)??data?.libraries[0];
  const devices=data?.devices.filter(d=>d.user===user?.id)??[];
  function edit(kind?:Editor){
    setEditor(kind);
    setName(kind==="rename-library"&&library ? library.name : "");
    setLogin("");
    setMode("write");
    setTicket(undefined);
    setVisible(false);
    setError("");
    setNotice("");
  }
  async function run(request:Action){
    const current=++serial.current;
    const start=Date.now();
    setBusy(true);
    setError("");
    setNotice("");
    try{
      const {users,devices,libraries,registrationUntil,ticket:code}=await invoke<Directory & {ticket?:string}>("service_admin",{identity,request});
      if(request.action==="add-library"||request.action==="rename-library"||request.action==="set-role")onChanged();
      if(serial.current!==current)return;
      setData({users,devices,libraries,registrationUntil});
      // 关闭注册和刷新列表不应丢弃正在填写的用户，或清除刚发出的配对码。
      if(request.action==="set-registration"||request.action==="list")return;
      edit();
      switch(request.action){
        case "add-user":
          setUserId(request.user);
          setNotice(t("adm.userAdded"));
          break;
        case "add-library":
          setLibraryId(libraries.find(l=>l.name===request.name)?.id??"");
          setNotice(t("adm.libAdded"));
          break;
        case "rename-library": setNotice(t("adm.libRenamed")); break;
        case "set-role": setNotice(t("adm.roleUpdated")); break;
        case "revoke": setNotice(t("adm.deviceRevoked")); break;
        case "pair":
          if(!code || Date.now()>=start+300000)throw Error();
          setTicket({code,expires:start+300000});
          break;
      }
    }catch(e){
      if(serial.current===current)setError(request.action==="pair"?t("adm.pairErr"):String(e));
    }finally{
      if(serial.current===current)setBusy(false);
    }
  }
  useEffect(()=>{
    void run({action:"list"});
    return ()=>{serial.current++;};
  },[identity]);
  const until=data?.registrationUntil;
  useEffect(()=>{
    // 到期后重新读取服务端状态，避免其他管理员已延长开放时间却显示为关闭。
    if(!until||until<0||busy||confirm)return;
    const delay=until-Date.now();
    const timer=window.setTimeout(()=>void run({action:"list"}),delay>0?delay+500:30000);
    return ()=>clearTimeout(timer);
  },[until,busy,confirm,identity]);
  function expire(){
    setTicket(undefined);
    setVisible(false);
    setNotice(t("adm.ticketExpired"));
    setError("");
  }
  useEffect(()=>{
    if(!ticket)return;
    const timer=window.setTimeout(expire,Math.max(0,ticket.expires-Date.now()));
    const check=()=>{if(Date.now()>=ticket.expires)expire();};
    window.addEventListener("focus",check);
    return ()=>{clearTimeout(timer);window.removeEventListener("focus",check);};
  },[ticket]);
  async function copy(){
    if(!ticket || Date.now()>=ticket.expires){expire();return;}
    try{
      await invoke("copy_pair_ticket",{ticket:ticket.code});
      setError("");
      setNotice(t("adm.ticketCopied"));
    }catch{
      setError(t("adm.ticketCopyErr"));
    }
  }
  function submit(){
    const value=name.trim();
    if(!value)return;
    if(editor==="add-user"){
      if(!/^[a-z][a-z0-9_-]{0,31}$/.test(login)){
        setError(t("adm.idInvalid"));
        return;
      }
      void run({action:editor,user:login,name:value});
    }else if(editor==="add-library")void run({action:editor,name:value});
    else if(editor==="rename-library"&&library)void run({action:editor,library:library.id,name:value});
    else if(editor==="pair"&&user){
      const request:Action={action:editor,user:user.id,label:value,mode};
      if(user.id==="owner"){
        setConfirm({title:t("adm.ownerPairTitle"),text:t("adm.ownerPairText",{label:value,mode:modeText(mode)}),label:t("adm.ownerPairConfirm"),request});
      }else void run(request);
    }
  }
  function setRole(member:User,role:Role){
    if(!library)return;
    const request:Action={action:"set-role",library:library.id,user:member.id,role};
    if(role==="none")setConfirm({title:t("adm.removeRoleTitle"),text:t("adm.removeRoleText",{user:describe(member),library:library.name}),label:t("adm.removeRoleBtn"),request});
    else void run(request);
  }
  // 共用 Modal 处理键盘焦点。确认时替换原弹窗，避免两个弹窗同时响应 Esc。
  if(confirm)return <Confirm title={confirm.title} text={confirm.text} confirmLabel={confirm.label}
    onCancel={()=>setConfirm(undefined)} onConfirm={()=>{setConfirm(undefined);void run(confirm.request);}}/>;
  return <Modal title={t("adm.title")} onClose={onClose} footer={<>
    <span className={"row-sub"+(error?" bad":"")} role="status">{error||notice||(busy?t("nas.acc.connecting"):t("adm.immediate"))}</span>
    <button type="button" className="btn sm" onClick={onClose}>{t("common.done")}</button>
  </>}>
    <fieldset className="library-admin" disabled={busy}>
      <div className="la-tabs">
        <button type="button" aria-pressed={tab==="users"} onClick={()=>{edit();setTab("users");}}><Users size={15}/>{t("adm.tabUsers")}</button>
        <button type="button" aria-pressed={tab==="libraries"} onClick={()=>{edit();setTab("libraries");}}><Library size={15}/>{t("adm.tabLibraries")}</button>
      </div>
      {!data ? !busy&&<button type="button" className="btn" onClick={()=>void run({action:"list"})}>{t("adm.reload")}</button> :
        tab==="users" ? <>
          {until===undefined ? <div className="row-sub">{t("adm.regUpgrade")}</div> :
            <div className="la-panel la-registration">
              <div className="la-row">
                <strong role="status">{t("adm.selfReg")}{until===0?t("adm.regClosed"):until===-1?t("adm.regOpen"):
                  t("adm.regUntil",{time:new Date(until).toLocaleTimeString(getLocale()==="en"?"en-US":"zh-CN",{hour:"2-digit",minute:"2-digit",second:"2-digit"})})}</strong>
                {until!==0 ? <button type="button" className="btn sm" onClick={()=>void run({action:"set-registration",mode:"closed"})}>{t("adm.regCloseBtn")}</button> :
                  <div className="la-buttons">
                    <button type="button" className="btn sm primary" onClick={()=>void run({action:"set-registration",mode:"30m"})}>{t("adm.reg30m")}</button>
                    <button type="button" className="btn sm" onClick={()=>setConfirm({
                      title:t("adm.regAlwaysTitle"),text:t("adm.regAlwaysText"),
                      label:t("adm.regAlways"),request:{action:"set-registration",mode:"open"}
                    })}>{t("adm.regAlways")}</button>
                  </div>}
              </div>
              <div className="row-sub">{t("adm.regHint")}</div>
            </div>}
          <div className="la-row">
            <select className="model-choice" aria-label={t("adm.curUser")} value={user?.id} onChange={e=>{edit();setUserId(e.target.value);}}>
              {data.users.map(u=><option key={u.id} value={u.id}>{describe(u)}</option>)}
            </select>
            <button type="button" className="btn sm" onClick={()=>edit("add-user")}><Plus size={14}/>{t("adm.addUser")}</button>
          </div>
          {editor==="add-user"&&<div className="row-sub">{t("adm.addUserHint")}</div>}
        </> : <div className="la-row">
          {library?<select className="model-choice" aria-label={t("adm.curLibrary")} value={library.id}
            onChange={e=>{edit();setLibraryId(e.target.value);}}>
            {data.libraries.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
          </select>:<span>{t("adm.noLibraries")}</span>}
          {library&&<button type="button" className="btn sm" onClick={()=>edit("rename-library")}>{t("adm.rename")}</button>}
          <button type="button" className="btn sm" onClick={()=>edit("add-library")}><Plus size={14}/>{t("adm.addLibrary")}</button>
        </div>}
      {editor&&<form className="la-panel" autoComplete="off" onSubmit={e=>{e.preventDefault();e.stopPropagation();submit();}}>
        <div className="la-fields">
          <label className="field"><span>{t(editor==="add-user"?"adm.fieldDisplayName":editor==="pair"?"adm.fieldDeviceName":"adm.fieldLibName")}</span>
            <input autoFocus required maxLength={60} value={name} onChange={e=>setName(e.target.value)}
              placeholder={t(editor==="add-user"?"adm.phUser":editor==="pair"?"adm.phDevice":"adm.phLib")}/>
          </label>
          {editor==="add-user"&&<label className="field"><span>{t("adm.fieldUserId")}</span>
            <input required maxLength={32} spellCheck={false} value={login} placeholder={t("adm.phUserId")} onChange={e=>setLogin(e.target.value.trim())}/>
          </label>}
          {editor==="pair"&&<label className="field"><span>{t("adm.fieldMode")}</span>
            <select className="model-choice" value={mode} onChange={e=>setMode(e.target.value as Mode)}>
              {modeIds.map((id)=><option key={id} value={id}>{modeText(id)}</option>)}
            </select>
          </label>}
        </div>
        {editor==="pair"&&<p className="row-sub">{t(mode==="append"?"adm.modeAppendHint":mode==="read"?"adm.modeReadHint":"adm.modeWriteHint")}{t("adm.pairInvalidate")}</p>}
        <div className="la-buttons">
          <button type="button" className="btn sm" onClick={()=>edit()}>{t("phone.cancel")}</button>
          <button type="submit" className="btn sm primary" disabled={!name.trim()||editor==="add-user"&&!login}>{t(editorTitleKey[editor])}</button>
        </div>
      </form>}
      {ticket&&user&&<div className="la-panel">
        <div className="row-title">{t("adm.ticketTitle",{user:describe(user)})}</div>
        <div className="row-sub">{t("adm.ticketSub")}</div>
        {visible&&<textarea readOnly aria-label={t("adm.ticketAria")} value={ticket.code} onFocus={e=>e.target.select()} spellCheck={false}/>}
        <div className="la-buttons">
          <button type="button" className="btn sm" onClick={()=>edit()}>{t("adm.ticketClear")}</button>
          <button type="button" className="btn sm" onClick={()=>Date.now()>=ticket.expires?expire():setVisible(!visible)}>{t(visible?"adm.ticketHide":"adm.ticketShow")}</button>
          <button type="button" className="btn sm primary" onClick={()=>void copy()}><Copy size={13}/>{t("adm.ticketCopy")}</button>
        </div>
      </div>}
      {data&&!editor&&tab==="users"&&<>
        <div className="la-row">
          <strong>{t("adm.pairedCount",{count:devices.length})}</strong>
          <button type="button" className="btn sm" onClick={()=>void run({action:"list"})}>{t("nas.refresh")}</button>
          {!ticket&&<button type="button" className="btn sm primary" onClick={()=>edit("pair")}>{t("adm.pair")}</button>}
        </div>
        <div className="la-list">
          {!devices.length&&<p className="row-sub">{t("adm.noDevices")}</p>}
          {devices.map(d=><div className="la-row" key={d.id}>
            <div>{d.label}<div className="row-sub">{modeText(d.mode)}{d.admin?t("adm.adminSuffix"):""}</div></div>
            {d.current||d.admin?<span className="row-sub">{t(d.current?"nas.acc.thisDevice":"nas.acc.admin")}</span>:
              <button type="button" className="btn sm danger" onClick={()=>setConfirm({title:t("nas.acc.revokeTitle"),text:t("adm.revokeConfirmText",{label:d.label}),label:t("nas.acc.revokeBtn"),request:{action:"revoke",device:d.id}})}>{t("nas.acc.revokeBtn")}</button>}
          </div>)}
        </div>
      </>}
      {data&&library&&!editor&&tab==="libraries"&&<>
        <div><strong>{t("adm.members",{count:library.members.length})}</strong>
          <div className="row-sub">{t("adm.membersHint")}</div></div>
        <div className="la-list">
          {data.users.map(u=><label className="la-row" key={u.id}>
            <span>{describe(u)}</span>
            <select className="model-choice" value={library.members.find(m=>m.user===u.id)?.role??"none"}
              onChange={e=>setRole(u,e.target.value as Role)}>
              <option value="none">{t("adm.roleNone")}</option><option value="read">{t("adm.roleRead")}</option><option value="write">{t("adm.roleWrite")}</option>
            </select>
          </label>)}
        </div>
      </>}
    </fieldset>
  </Modal>;
}
