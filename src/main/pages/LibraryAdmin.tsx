import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, Library, Plus, Users } from "lucide-react";
import { Confirm, Modal } from "../../shared/Modal";
import "./library-admin.css";

const modes = { write:"读写", read:"只读", append:"仅追加" };
type Mode = keyof typeof modes;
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
const titles = { "add-user":"新增用户", "add-library":"新建共享库", "rename-library":"修改库名", pair:"生成配对码" };
const describe = (u:User) => u.name===u.id ? u.name : u.name+" · "+u.id;

export function LibraryAdmin({identity,onChanged,onClose}:{identity:string;onChanged:()=>void;onClose:()=>void}){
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
          setNotice("已创建个人库。生成配对码后，新用户就能连接设备。");
          break;
        case "add-library":
          setLibraryId(libraries.find(l=>l.name===request.name)?.id??"");
          setNotice("共享库已创建，请为成员分配权限。");
          break;
        case "rename-library": setNotice("已更新库名"); break;
        case "set-role": setNotice("已更新访问权限"); break;
        case "revoke": setNotice("已撤销设备的访问权限"); break;
        case "pair":
          if(!code || Date.now()>=start+300000)throw Error();
          setTicket({code,expires:start+300000});
          break;
      }
    }catch(e){
      if(serial.current===current)setError(request.action==="pair"?"未能生成配对码，请检查连接及设备权限后重试。":String(e));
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
    setNotice("配对码已过期，需要时请重新生成。");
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
      setNotice("已复制配对码，请通过私密渠道发送。");
    }catch{
      setError("复制失败，请显示配对码并手动复制。");
    }
  }
  function submit(){
    const value=name.trim();
    if(!value)return;
    if(editor==="add-user"){
      if(!/^[a-z][a-z0-9_-]{0,31}$/.test(login)){
        setError("用户 ID 以小写字母开头，最多 32 位，可用小写字母、数字、下划线和连字符。");
        return;
      }
      void run({action:editor,user:login,name:value});
    }else if(editor==="add-library")void run({action:editor,name:value});
    else if(editor==="rename-library"&&library)void run({action:editor,library:library.id,name:value});
    else if(editor==="pair"&&user){
      const request:Action={action:editor,user:user.id,label:value,mode};
      if(user.id==="owner"){
        setConfirm({title:"为库主生成配对码？",text:"「"+value+"」将以库主身份访问个人资料和已加入的共享库，设备权限为「"+modes[mode]+"」。请只在自己的可信设备上使用。",label:"确认生成",request});
      }else void run(request);
    }
  }
  function setRole(member:User,role:Role){
    if(!library)return;
    const request:Action={action:"set-role",library:library.id,user:member.id,role};
    if(role==="none")setConfirm({title:"移除共享库权限？",text:describe(member)+" 将无法再访问「"+library.name+"」。已下载的资料仍会留在对方设备上。",label:"移除权限",request});
    else void run(request);
  }
  // 共用 Modal 处理键盘焦点。确认时替换原弹窗，避免两个弹窗同时响应 Esc。
  if(confirm)return <Confirm title={confirm.title} text={confirm.text} confirmLabel={confirm.label}
    onCancel={()=>setConfirm(undefined)} onConfirm={()=>{setConfirm(undefined);void run(confirm.request);}}/>;
  return <Modal title="用户与共享库" onClose={onClose} footer={<>
    <span className={"row-sub"+(error?" bad":"")} role="status">{error||notice||(busy?"正在连接 NAS…":"更改会立即在 NAS 上生效。")}</span>
    <button type="button" className="btn sm" onClick={onClose}>完成</button>
  </>}>
    <fieldset className="library-admin" disabled={busy}>
      <div className="la-tabs">
        <button type="button" aria-pressed={tab==="users"} onClick={()=>{edit();setTab("users");}}><Users size={15}/>用户与设备</button>
        <button type="button" aria-pressed={tab==="libraries"} onClick={()=>{edit();setTab("libraries");}}><Library size={15}/>共享库</button>
      </div>
      {!data ? !busy&&<button type="button" className="btn" onClick={()=>void run({action:"list"})}>重新加载</button> :
        tab==="users" ? <>
          {until===undefined ? <div className="row-sub">更新 NAS 上的 MagpieClip 服务后，可在这里开放注册。</div> :
            <div className="la-panel la-registration">
              <div className="la-row">
                <strong role="status">自助注册 · {until===0?"已关闭":until===-1?"持续开放中":
                  "开放至 "+new Date(until).toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit",second:"2-digit"})}</strong>
                {until!==0 ? <button type="button" className="btn sm" onClick={()=>void run({action:"set-registration",mode:"closed"})}>关闭注册</button> :
                  <div className="la-buttons">
                    <button type="button" className="btn sm primary" onClick={()=>void run({action:"set-registration",mode:"30m"})}>开放 30 分钟</button>
                    <button type="button" className="btn sm" onClick={()=>setConfirm({
                      title:"持续开放注册？",text:"任何能连接这台 NAS 的人都可以注册账号并保存资料，直到你手动关闭注册。如果只邀请几位朋友，建议开放 30 分钟。",
                      label:"持续开放",request:{action:"set-registration",mode:"open"}
                    })}>持续开放</button>
                  </div>}
              </div>
              <div className="row-sub">开放期间，任何能连接这台 NAS 的人都可注册个人库。关闭后已有账号仍可登录。</div>
            </div>}
          <div className="la-row">
            <select className="model-choice" aria-label="当前用户" value={user?.id} onChange={e=>{edit();setUserId(e.target.value);}}>
              {data.users.map(u=><option key={u.id} value={u.id}>{describe(u)}</option>)}
            </select>
            <button type="button" className="btn sm" onClick={()=>edit("add-user")}><Plus size={14}/>新增用户</button>
          </div>
          {editor==="add-user"&&<div className="row-sub">每位用户都有独立的个人库。需要协作时，再到「共享库」分配权限。</div>}
        </> : <div className="la-row">
          {library?<select className="model-choice" aria-label="当前共享库" value={library.id}
            onChange={e=>{edit();setLibraryId(e.target.value);}}>
            {data.libraries.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}
          </select>:<span>还没有共享库</span>}
          {library&&<button type="button" className="btn sm" onClick={()=>edit("rename-library")}>改名</button>}
          <button type="button" className="btn sm" onClick={()=>edit("add-library")}><Plus size={14}/>新建共享库</button>
        </div>}
      {editor&&<form className="la-panel" autoComplete="off" onSubmit={e=>{e.preventDefault();e.stopPropagation();submit();}}>
        <div className="la-fields">
          <label className="field"><span>{editor==="add-user"?"显示名称":editor==="pair"?"设备名称":"共享库名称"}</span>
            <input autoFocus required maxLength={60} value={name} onChange={e=>setName(e.target.value)}
              placeholder={editor==="add-user"?"例如 小林":editor==="pair"?"例如 书房的 Mac":"例如 项目资料"}/>
          </label>
          {editor==="add-user"&&<label className="field"><span>用户 ID</span>
            <input required maxLength={32} spellCheck={false} value={login} placeholder="例如 lin" onChange={e=>setLogin(e.target.value.trim())}/>
          </label>}
          {editor==="pair"&&<label className="field"><span>设备权限</span>
            <select className="model-choice" value={mode} onChange={e=>setMode(e.target.value as Mode)}>
              {Object.entries(modes).map(([id,text])=><option key={id} value={id}>{text}</option>)}
            </select>
          </label>}
        </div>
        {editor==="pair"&&<p className="row-sub">{mode==="append"?"可阅读和新增资料，不能修改或删除已有资料。":mode==="read"?"只能查看资料，建议在设备上选择「仅 NAS」。":"共享库的访问范围仍受成员权限限制。"}生成后，该用户之前的配对码会失效。</p>}
        <div className="la-buttons">
          <button type="button" className="btn sm" onClick={()=>edit()}>取消</button>
          <button type="submit" className="btn sm primary" disabled={!name.trim()||editor==="add-user"&&!login}>{titles[editor]}</button>
        </div>
      </form>}
      {ticket&&user&&<div className="la-panel">
        <div className="row-title">已为 {describe(user)} 生成一次性配对码</div>
        <div className="row-sub">5 分钟内有效。请在新设备的「存储与同步」里选择「MagpieClip 知识服务」并粘贴。</div>
        {visible&&<textarea readOnly aria-label="一次性配对码" value={ticket.code} onFocus={e=>e.target.select()} spellCheck={false}/>}
        <div className="la-buttons">
          <button type="button" className="btn sm" onClick={()=>edit()}>清除显示</button>
          <button type="button" className="btn sm" onClick={()=>Date.now()>=ticket.expires?expire():setVisible(!visible)}>{visible?"隐藏":"显示"}配对码</button>
          <button type="button" className="btn sm primary" onClick={()=>void copy()}><Copy size={13}/>复制配对码</button>
        </div>
      </div>}
      {data&&!editor&&tab==="users"&&<>
        <div className="la-row">
          <strong>已配对设备 · {devices.length}</strong>
          <button type="button" className="btn sm" onClick={()=>void run({action:"list"})}>刷新</button>
          {!ticket&&<button type="button" className="btn sm primary" onClick={()=>edit("pair")}>生成配对码</button>}
        </div>
        <div className="la-list">
          {!devices.length&&<p className="row-sub">该用户尚未连接设备。已设置密码可直接登录，也可使用配对码。</p>}
          {devices.map(d=><div className="la-row" key={d.id}>
            <div>{d.label}<div className="row-sub">{modes[d.mode]}{d.admin?" · 管理员":""}</div></div>
            {d.current||d.admin?<span className="row-sub">{d.current?"当前设备":"管理员设备"}</span>:
              <button type="button" className="btn sm danger" onClick={()=>setConfirm({title:"撤销设备访问？",text:"「"+d.label+"」将断开连接，已下载的资料仍会保留。知道密码的人仍可重新登录。",label:"撤销访问",request:{action:"revoke",device:d.id}})}>撤销访问</button>}
          </div>)}
        </div>
      </>}
      {data&&library&&!editor&&tab==="libraries"&&<>
        <div><strong>成员权限 · {library.members.length} 人可访问</strong>
          <div className="row-sub">仅影响此共享库。设为「可编辑」后，成员可以新增、修改和删除资料。</div></div>
        <div className="la-list">
          {data.users.map(u=><label className="la-row" key={u.id}>
            <span>{describe(u)}</span>
            <select className="model-choice" value={library.members.find(m=>m.user===u.id)?.role??"none"}
              onChange={e=>setRole(u,e.target.value as Role)}>
              <option value="none">无权访问</option><option value="read">只读</option><option value="write">可编辑</option>
            </select>
          </label>)}
        </div>
      </>}
    </fieldset>
  </Modal>;
}
