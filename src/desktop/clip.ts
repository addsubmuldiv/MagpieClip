import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {getCurrentWindow} from "@tauri-apps/api/window";
import type {Entry,Options} from "../core/drafts.js";
import type {DocumentLink} from "../shared/documentLinks";

export interface Draft {text:string; html:string; app:string; folder:string; source?:string; recovery?:Entry}

export const clipHost={
  initial:()=>invoke<Draft>("clip_draft"),
  documents:()=>invoke<{docs:DocumentLink[];partial:boolean}>("clip_documents"),
  recognize:(image:string)=>invoke<string>("clip_image_ocr",{image}),
  settings:(page:string)=>invoke<void>("open_settings",{page}),
};

// 新摘录由桌面端恢复到独立窗口，已有文档的编辑草稿则返回给知识库核对版本。
export const draftHost={
  options:()=>invoke<Options>("draft_options"),
  configure:(enabled:boolean,identity:string)=>invoke<Options>("draft_options",{enabled,identity}),
  store:(record:Entry & {updated:number})=>invoke<void>("draft_store",{record}),
  remove:(key:Pick<Entry,"id"|"identity">)=>invoke<void>("draft_delete",key),
  list:(summary:boolean)=>invoke("draft_list",{summary}),
  resume:(key:Pick<Entry,"id"|"identity">)=>invoke<Entry|null>("draft_resume",key),
  exportText:(content:string)=>invoke<boolean>("draft_export",{content}),
  close:(cancel:boolean)=>invoke<void>("draft_close",{cancel}),
  onClose:(fn:()=>void)=>getCurrentWindow().listen("draft-close",fn),
  onChanged:(fn:()=>void)=>listen("drafts-changed",fn),
  onOptions:(fn:()=>void)=>listen("draft-options-changed",fn),
};
