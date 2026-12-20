import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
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
const modes = {write:"读写",read:"只读",append:"仅追加"};

export function Fingerprint({value}:{value:string}){
  return <code className="nas-fingerprint">{value.match(/.{1,8}/g)?.join(" ")}</code>;
}

// 只有手动查找且已由客户端核验身份的服务器可以直接登录。广播结果仍需手动确认。
export function NasDiscovery({trusted,onTrust}:{
  trusted?:NasServer; onTrust:(server?:NasServer)=>void;
}){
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
      if(!valid.length)setError(address?"未找到服务，请检查地址和 NAS 上的服务。":"未发现局域网服务，也可以输入 HTTPS 地址查找。");
    }catch{
      if(id===serial.current)setError("请检查服务器地址、HTTPS 证书或局域网连接。");
    }finally{if(id===serial.current)setBusy(false);}
  }
  useEffect(()=>{
    void discover("");
    return ()=>{serial.current++;};
  },[]);
  return <div className="nas-discovery">
    <div className="nas-inline">
      {selected?<select className="model-choice" aria-label="选择 NAS" value={index}
        onChange={e=>{
          const next=Number(e.target.value);
          onTrust(servers[next]?.verified===true?servers[next]:undefined);
          setIndex(next);
        }}>
        {servers.map((s,i)=><option key={i} value={i}>{s.name} · {s.address}</option>)}
      </select>:<span className="row-sub" role="status">{busy?"正在查找局域网内的 NAS…":error}</span>}
      <button type="button" className="btn sm" onClick={()=>{setHost("");void discover("");}} disabled={busy}>重新查找</button>
    </div>
    <div className="nas-inline">
      <input placeholder="局域网 IP 或 https://notes.example.com" aria-label="服务器地址" autoComplete="off"
        value={host} onChange={e=>{
          serial.current++;setBusy(false);setServers([]);onTrust();
          setHost(e.target.value.trim());setError("输入服务器地址后，点击「查找」。");
        }}
        onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();if(host)void discover(host);}}}/>
      <button type="button" className="btn sm" disabled={!host} onClick={()=>void discover(host)}>查找</button>
    </div>
    {selected?.verified===true ? <div className="nas-verify" role="status">
      <strong>{trusted===selected?"服务器身份已验证":"请重新验证服务器"}</strong>
      <div className="row-sub" style={{overflowWrap:"anywhere"}}>{selected.address}</div>
      {trusted!==selected&&<button type="button" className="btn sm" onClick={()=>void discover(host)}>重新验证</button>}
    </div> : selected&&<div className="nas-verify">
      {selected.fingerprint==="@https"?<strong>请确认服务器地址为 {selected.address}</strong>:<>
      <strong>服务器指纹</strong>
      <Fingerprint value={selected.fingerprint}/>
      <div className="row-sub">请向管理员或在已连接设备的「存储与同步」中核对指纹。不一致时请勿继续。</div></>}
      <label><input type="checkbox" checked={trusted===selected} required
        onChange={e=>onTrust(e.target.checked?selected:undefined)}/>{selected.fingerprint==="@https"?"我已核对地址，信任此服务器":"我已核对，指纹一致"}</label>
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
  const [editing,setEditing]=useState(false);
  const [current,setCurrent]=useState("");
  const [password,setPassword]=useState("");
  const [repeat,setRepeat]=useState("");
  const [target,setTarget]=useState<Device>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const device=account.devices.find(d=>d.current);
  const passwordTitle=account.hasPassword?"修改密码":"设置密码";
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
      if(!updated){setError("请先更新 NAS 上的 MagpieClip 服务。");return;}
      onChange(updated);
      if(request.action==="password")setNotice("密码已更新。其他设备可用账号 ID 和新密码登录。");
      if(request.action==="revoke")setNotice("已撤销该设备的访问权限。");
    }catch(e){
      setError(request.action==="password"?"未能更新密码，请检查密码和设备权限后重试。":String(e));
      if(request.action==="password")setEditing(true);
    }finally{setBusy(false);}
  }
  function submit(){
    if([...password].length<10||[...password].length>128){setError("密码长度需为 10 到 128 个字符。");return;}
    if(password!==repeat){setError("两次输入的密码不一致。");return;}
    void run({action:"password",currentPassword:current,password});
  }
  if(target)return <Confirm title={target.current?"退出当前设备？":"撤销设备访问？"}
    text={target.current?"请先完成同步并记下本地文件夹位置。退出后会切换到独立的本地文件夹，已下载的资料仍保留在原处。"+(local?"原位置为 "+local:""):
      "「"+target.label+"」将无法再连接此 NAS。已下载的资料会保留在该设备上。"}
    confirmLabel={target.current?"退出登录":"撤销访问"} onCancel={()=>setTarget(undefined)}
    onConfirm={()=>void run(target.current?{action:"logout"}:{action:"revoke",device:target.id})}/>;
  return <Modal title="我的账号与设备" onClose={onClose} footer={<>
    <span className={"row-sub"+(error?" bad":"")} role="status">{error||notice||(busy?"正在连接 NAS…":"")}</span>
    <button className="btn sm" type="button" onClick={onClose}>完成</button>
  </>}>
    <fieldset className="library-admin" disabled={busy}>
      <div className="la-row">
        <div><strong>{account.user.name}</strong><div className="row-sub">账号 ID · {account.user.id}</div></div>
        {account.canSetPassword&&!editing&&<button type="button" className="btn sm" onClick={()=>edit(true)}>{passwordTitle}</button>}
      </div>
      {editing?<form className="la-panel" autoComplete="off" onSubmit={e=>{e.preventDefault();e.stopPropagation();submit();}}>
        {account.hasPassword&&<label className="field"><span>当前密码</span>
          <input type="password" required autoComplete="off" value={current} onChange={e=>setCurrent(e.target.value)}/>
        </label>}
        <div className="la-fields">
          <label className="field"><span>新密码</span>
            <input type="password" required autoComplete="new-password" placeholder="10 到 128 个字符" value={password} onChange={e=>setPassword(e.target.value)}/>
          </label>
          <label className="field"><span>确认新密码</span>
            <input type="password" required autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)}/>
          </label>
        </div>
        <div className="la-buttons">
          <button type="button" className="btn sm" onClick={()=>edit(false)}>取消</button>
          <button type="submit" className="btn sm primary">保存密码</button>
        </div>
      </form>:<div className="row-sub">{account.hasPassword?"已设置登录密码。":"还没有设置登录密码。"}
        {account.canSetPassword?"使用账号 ID 和密码，可在其他电脑上直接登录。":"此设备不能修改密码，请在有权限的设备上设置。"}</div>}
      {!editing&&<>
        <div className="la-row"><strong>我的设备 · {account.devices.length}</strong>
          <button type="button" className="btn sm" onClick={()=>void run({action:"list"})}>刷新</button>
        </div>
        <div className="la-list">
          {account.devices.map(d=><div className="la-row" key={d.id}>
            <div>{d.label}<div className="row-sub">{modes[d.mode]}{d.current?" · 当前设备":""}</div></div>
            {d.admin?<span className="row-sub">管理员设备</span>:
              (d.current||device?.mode==="write")&&<button type="button" className="btn sm danger" onClick={()=>setTarget(d)}>
                {d.current?"退出登录":"撤销访问"}
              </button>}
          </div>)}
        </div>
        {device?.admin&&<div className="row-sub">当前设备是管理员设备，需先在 NAS 上移除管理权限才能退出。</div>}
      </>}
    </fieldset>
  </Modal>;
}
