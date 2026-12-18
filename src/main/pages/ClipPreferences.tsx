import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { autoKey, getOptions, organizeFields, saveOptions, type OrganizeOptions } from "../../shared/organizeOptions.js";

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
  const [auto, setAuto] = useState(()=>localStorage.getItem(autoKey)==="yes");
  const [drafts, setDrafts] = useState<DraftOptions>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function load(){
    setError("");
    try { setDrafts(await invoke<DraftOptions>("draft_options")); }
    catch(e){ setError(String(e)); }
  }
  useEffect(()=>{ void load(); },[]);

  function changeAuto(enabled:boolean){
    try {
      localStorage.setItem(autoKey,enabled?"yes":"no");
      setAuto(enabled);
      setError("");
    } catch { setError("未能保存，请检查本机存储空间。"); }
  }
  async function changeDrafts(enabled:boolean){
    if(!drafts || pending)return;
    setPending(true);
    setError("");
    try {
      setDrafts(await invoke<DraftOptions>("draft_options",{enabled,identity:drafts.identity}));
    } catch(e){ setError(String(e)); }
    finally { setPending(false); }
  }
  return <div className="clip-prefs">
    <div className="card">
      <Toggle title="自动整理新摘录" checked={auto} change={changeAuto}
        detail="下次打开快捷摘录时，自动把选中正文的前 16,000 个字符发给默认 AI 模型。纯图片和恢复的草稿不会自动发送。" />
      <Toggle title="在本机自动暂存草稿" checked={!!drafts?.enabled} change={changeDrafts} disabled={!drafts || pending}
        detail="仅对当前知识库生效。编辑时会在本机保存正文和附图，关闭后已有草稿仍保留。" />
    </div>
    {error && <div role="alert" className="row-sub bad">{error} <button className="btn sm" onClick={load}>重新读取</button></div>}
  </div>;
}

const options = Object.entries(organizeFields) as [keyof typeof organizeFields, string][];

export function OrganizePreferences() {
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
    <p className="page-hint">这里设置快捷摘录和知识库整理的默认选项。批量整理会保留原有标题，润色需每次手动开启。</p>
    <div className="card">
      {options.map(([key,title])=><Toggle key={key} title={title} checked={value[key]} change={on=>update({[key]:on})} />)}
    </div>
    {error && <p className="row-sub bad" role="alert">{error}</p>}
    <div className="card">
      <label className="row-between">
        <span className="row-title">摘要位置</span>
        <select className="model-choice" disabled={!value.summary} value={value.position} onChange={e=>update({position:e.target.value as OrganizeOptions["position"]})}>
          <option value="top">顶部</option><option value="bottom">底部</option>
        </select>
      </label>
      <label className="row-between sep">
        <span className="row-title">标注密度</span>
        <select className="model-choice" disabled={!value.bold&&!value.highlight} value={value.density} onChange={e=>update({density:e.target.value as OrganizeOptions["density"]})}>
          <option value="low">精简</option><option value="medium">适中</option><option value="high">详细</option>
        </select>
      </label>
    </div>
  </div>;
}
