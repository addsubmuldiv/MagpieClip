import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, useLocale } from "./i18n";

type Server = { address:string; fingerprint:string; ca:string };

// 只在核对服务器后加载。查询失败时仍允许已有账号登录，实际创建时由服务端再次检查。
export function NasRegistration({server,register,onChange,busy}:{
  server:Server; register:boolean; onChange:(next:boolean)=>void; busy:boolean;
}){
  useLocale();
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
    <div className="nas-methods" role="group" aria-label={t("nas.regAria")}>
      <button type="button" disabled={busy} aria-pressed={!register} onClick={()=>onChange(false)}>{t("nas.regLogin")}</button>
      <button type="button" disabled={busy} aria-pressed={register} onClick={()=>onChange(true)}>{t("nas.regSignUp")}</button>
    </div>
    {register&&<small className="row-sub">{t("nas.regHint")}</small>}
  </>;
  return <div className="nas-inline">
    <small className="row-sub" role="status">{state==="loading"?t("nas.regLoading"):state==="closed"?t("nas.regClosed"):t("nas.regError")}</small>
    {state!=="loading"&&<button type="button" className="btn sm" disabled={busy} onClick={()=>reload(n=>n+1)}>{t("nas.refresh")}</button>}
  </div>;
}
