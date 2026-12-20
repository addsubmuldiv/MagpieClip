import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Server = { address:string; fingerprint:string; ca:string };

// 只在核对服务器后加载。查询失败时仍允许已有账号登录，实际创建时由服务端再次检查。
export function NasRegistration({server,register,onChange,busy}:{
  server:Server; register:boolean; onChange:(next:boolean)=>void; busy:boolean;
}){
  const [refresh,reload]=useState(0);
  const [state,set]=useState<"loading"|"open"|"closed"|"error">("loading");
  useEffect(()=>{
    let active=true;
    set("loading");
    invoke<boolean>("registration_status",{address:server.address,ca:server.ca,pin:server.fingerprint})
      .then(open=>{if(active)set(open?"open":"closed");})
      .catch(()=>{if(active)set("error");});
    return ()=>{active=false;};
  },[server,refresh]);
  if(state==="open")return <>
    <div className="nas-methods" role="group" aria-label="个人库账号">
      <button type="button" disabled={busy} aria-pressed={!register} onClick={()=>onChange(false)}>登录</button>
      <button type="button" disabled={busy} aria-pressed={register} onClick={()=>onChange(true)}>注册新账号</button>
    </div>
    {register&&<small className="row-sub">注册后自动连接独立的个人库。账号 ID 以小写字母开头，最多 32 位，可含小写字母、数字、下划线和连字符。</small>}
  </>;
  return <div className="nas-inline">
    <small className="row-sub" role="status">{state==="loading"?"正在查询注册状态…":state==="closed"?"暂未开放注册。已有账号可直接登录，新用户请联系管理员。":"暂时无法查询注册状态，已有账号仍可登录。"}</small>
    {state!=="loading"&&<button type="button" className="btn sm" disabled={busy} onClick={()=>reload(n=>n+1)}>刷新</button>}
  </div>;
}
