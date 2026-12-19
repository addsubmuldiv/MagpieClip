import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { autoKey, getOptions, organizeFields, saveOptions, type OrganizeOptions } from "../../shared/organizeOptions.js";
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
  const [auto, setAuto] = useState(()=>localStorage.getItem(autoKey)==="yes");
  const [policy,setPolicy]=useState(readPermissions);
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
  function update(changes:Partial<ClipPermissions>){
    const next={...policy,...changes};
    try {
      savePermissions(next);
      setPolicy(next);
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
      <Toggle title="在本机自动暂存草稿" checked={!!drafts?.enabled} change={changeDrafts} disabled={!drafts || pending}
        detail="仅对当前知识库生效。编辑时会在本机保存正文和附图，关闭后已有草稿仍保留。" />
    </div>
    <p className="page-hint">自动整理与研究适用于本机新摘录。AI 处理可能产生费用，不会发送图片。恢复草稿时默认跳过。</p>
    <div className="card">
      <Toggle title="仅用本地规则自动处理" checked={policy.localOnly} change={localOnly=>update({localOnly})}
        detail="暂停本机自动发送。仍可手动使用 AI，不影响保存位置和 NAS 同步。" />
      <Toggle title="保存后自动整理" checked={policy.organize} disabled={policy.localOnly}
        change={organize=>update({organize})}
        detail="保存后发送正文前 16,000 字，包括手写内容，整理项目在「AI 整理」中选择。开启后暂停打开时的选区整理，避免重复发送。" />
      <Toggle title="打开时自动整理选区" checked={auto && !policy.organize} disabled={policy.localOnly||policy.organize}
        change={changeAuto} detail="打开快捷摘录时，立即发送选中文字的前 16,000 字，方便保存前查看结果。" />
    </div>
    <div className="card">
      <Toggle title="保存后自动研究" checked={policy.research} disabled={policy.localOnly}
        change={research=>update({research,cross:research&&policy.cross})}
        detail="研究模型接收本篇标题和正文前 6,000 字，另附同库同课题的最多两篇标题和原文片段，每段不超过 800 字。共享服务开启研究时由 NAS 分析，同库最多 5 段正文，每段最多 1,500 字。" />
      <Toggle title="允许自动研究参考其他课题" checked={policy.cross} disabled={policy.localOnly||!policy.research}
        change={cross=>update({cross})} detail="把以上候选范围扩大到同一知识库中允许跨课题联想的资料。" />
      <Toggle title="允许联网检索" checked={policy.network} disabled={policy.localOnly}
        change={network=>update({network})} detail="仅向选定来源发送你确认的检索词。未订阅时需每次确认。关闭后停止本机检索和订阅，不影响手动使用 AI。" />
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
