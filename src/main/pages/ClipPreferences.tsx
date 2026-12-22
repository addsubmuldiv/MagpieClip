import { useEffect, useState } from "react";
import { t, useLocale } from "../../shared/i18n";
import {draftHost} from "../../desktop/clip";
import { automatic, setAutomatic, getOptions, organizeFields, saveOptions, type OrganizeOptions } from "../../shared/organizeOptions.js";
import { readPermissions, savePermissions, type ClipPermissions } from "../../clip/permissions.js";

function Toggle({title, detail, checked, change, disabled}: {
  title: string; detail?: string; checked: boolean; change: (next:boolean)=>void; disabled?:boolean;
}) {
  return <label className="row-between sep">
    <span>
      <span className="row-title">{title}</span>
      {detail && <span className="row-sub">{detail}</span>}
    </span>
    <span className="switch">
      <input type="checkbox" aria-label={title} checked={checked} onChange={e => change(e.target.checked)} disabled={disabled} />
      <span className="knob" />
    </span>
  </label>;
}

type DraftOptions = {enabled:boolean; identity:string};

export function ClipPreferences() {
  useLocale();
  const [auto, setAuto] = useState(automatic);
  const [policy,setPolicy]=useState(readPermissions);
  const [drafts, setDrafts] = useState<DraftOptions>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function load(){
    setError("");
    try { setDrafts(await draftHost.options()); }
    catch(e){ setError(String(e)); }
  }
  useEffect(()=>{ void load(); },[]);

  function changeAuto(enabled:boolean){
    try {
      setAutomatic(enabled);
      setAuto(enabled);
      setError("");
    } catch { setError(t("clips.saveStorageError")); }
  }
  function update(changes:Partial<ClipPermissions>){
    const next={...policy,...changes};
    try {
      savePermissions(next);
      setPolicy(next);
      setError("");
    } catch { setError(t("clips.saveStorageError")); }
  }
  async function changeDrafts(enabled:boolean){
    if(!drafts || pending)return;
    setPending(true);
    setError("");
    try {
      setDrafts(await draftHost.configure(enabled,drafts.identity));
    } catch(e){ setError(String(e)); }
    finally { setPending(false); }
  }
  return <div className="clip-prefs">
    <div className="card">
      <Toggle title={t("clips.localDrafts")} checked={!!drafts?.enabled} change={changeDrafts} disabled={!drafts || pending}
        detail={t("clips.localDraftsSub")} />
    </div>
    <p className="page-hint">{t("clips.pageHint")}</p>
    <div className="card">
      <Toggle title={t("clips.localOnly")} checked={policy.localOnly} change={localOnly=>update({localOnly})}
        detail={t("clips.localOnlySub")} />
      <Toggle title={t("clips.afterSaveOrganize")} checked={policy.organize} disabled={policy.localOnly}
        change={organize=>update({organize})}
        detail={t("clips.afterSaveOrganizeSub")} />
      <Toggle title={t("clips.openOrganize")} checked={auto && !policy.organize} disabled={policy.localOnly||policy.organize}
        change={changeAuto} detail={t("clips.openOrganizeSub")} />
    </div>
    <div className="card">
      <Toggle title={t("clips.afterSaveResearch")} checked={policy.research} disabled={policy.localOnly}
        change={research=>update({research,cross:research&&policy.cross})}
        detail={t("clips.afterSaveResearchSub")} />
      <Toggle title={t("clips.allowCross")} checked={policy.cross} disabled={policy.localOnly||!policy.research}
        change={cross=>update({cross})} detail={t("clips.allowCrossSub")} />
      <Toggle title={t("clips.allowNetwork")} checked={policy.network} disabled={policy.localOnly}
        change={network=>update({network})} detail={t("clips.allowNetworkSub")} />
    </div>
    <details className="model-advanced">
      <summary>{t("clips.sendDetails")}</summary>
      <p className="row-sub">{t("clips.sendDetailsSub")}</p>
    </details>
    {error && <div role="alert" className="row-sub bad">{error} <button className="btn sm" onClick={load}>{t("clips.reload")}</button></div>}
  </div>;
}

const options = Object.keys(organizeFields) as (keyof typeof organizeFields)[];

export function OrganizePreferences() {
  useLocale();
  const [value, setValue] = useState(getOptions);
  const [error, setError] = useState("");
  function update(changes:Partial<OrganizeOptions>){
    const next = {...value,...changes};
    try {
      saveOptions(next);
      setValue(next);
      setError("");
    } catch(e){ setError(e instanceof Error ? e.message : String(e)); }
  }
  return <div className="clip-prefs">
    <p className="page-hint">{t("org.pageHint")}</p>
    <div className="card">
      {options.map((key)=><Toggle key={key} title={t(`org.field.${key}`)} checked={value[key]} change={on=>update({[key]:on})} />)}
    </div>
    {error && <p className="row-sub bad" role="alert">{error}</p>}
    <div className="card">
      <label className="row-between">
        <span className="row-title">{t("org.summaryPos")}</span>
        <select className="model-choice" disabled={!value.summary} value={value.position} onChange={e=>update({position:e.target.value as OrganizeOptions["position"]})}>
          <option value="top">{t("org.posTop")}</option><option value="bottom">{t("org.posBottom")}</option>
        </select>
      </label>
      <label className="row-between sep">
        <span className="row-title">{t("org.density")}</span>
        <select className="model-choice" disabled={!value.bold&&!value.highlight} value={value.density} onChange={e=>update({density:e.target.value as OrganizeOptions["density"]})}>
          <option value="low">{t("org.densityLow")}</option><option value="medium">{t("org.densityMed")}</option><option value="high">{t("org.densityHigh")}</option>
        </select>
      </label>
    </div>
  </div>;
}
