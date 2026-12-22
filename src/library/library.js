import {mediaTools} from "../desktop/mediaTools";
import {richEditor} from "../shared/richEditor";
import {readPhoto} from "../shared/photo";
import {preferences} from "../desktop/storage.js";
import {resolveEdit} from "../core/draft-library.js";
import {chooseDocument,resolveDocument,validLink} from "../shared/documentLinks";
import "./pane-widths.js";
import "../shared/documentLinks.css";
import {attachmentImage,clearAttachments,recordingPlayers} from "./attachments.js";
import {createLibrary} from "../core/library.js";
import {mountSync} from "./sync.js";
import {backgroundRefresh} from "./background-refresh.js";
import {mountSearch} from "./search.js";
import {createClient} from "../semantic/client.js";
import {openTransport} from "../semantic/transport.js";
import "./search.css";
import {richText} from "../shared/richText.js";
import {initLibraryI18n} from "./i18n.js";
import {t} from "../shared/i18n";
const $=id=>document.getElementById(id);
import {desktop} from "../desktop/library.js";

import {mountResearch} from "./research.js";
import {desktopReports} from "./deep.js";
import {desktopJobs} from "./feed-jobs.js";
import {mountFeed} from "./feed.js";
import {mountDrafts} from "./drafts.js";
import {organize,organizeBatch} from "./organize.js";
import {trackReading,moveBookmark} from "./reading.js";
import {orderNav,arrangeNav} from "./nav-order.js";
import {decorate,icon} from "./icons.js";
import {key,split,patchNote} from "./notes.js";

let folders=[],folder="",scope="all",anchor="",checked=new Set();
const isTrash=()=>scope==="trash";
const storage=desktop.storage;
const semantic=createClient(openTransport);
const library=createLibrary(storage,semantic);
const directory=()=>library.current?.dir||"";
const place=path=>path.replace(/^nas:/,"NAS / ").replace(/^local:/,"本地 / ").replace(/ \/ $/,"");
let identity="",loading=true;
async function post(cmd,data={}){
  if(cmd==="new"||cmd==="link"){
    try{return await (cmd==="new"?desktop.newClip(folder||null):desktop.openUrl(data.url));}
    catch(error){notify(String(error));}
    return;
  }
  try{
    const value=await library.load(data.canApply);
    if(!value)return;
    loading=false;
    const {result,changed,snapshot}=value;
    const next=snapshot.identity;
    feed.context(next,result.status.service===true);
    if(changed){
      clearAttachments();
      identity=next;
      sync.reset();
      folder="";scope="all";selected=anchor="";checked.clear();filters.clear();untagged=false;
      search.set("");
      hideUndo();$("message").hidden=true;
      drafts.reset();drafts.refresh();
    }
    $("location").title=$("location").textContent=result.dir;
    sync.update(result);
    folders=snapshot.folders;
    if(!folders.includes(folder))folder="";
    const incoming=snapshot.notes;
    research.load(result,incoming,data.repair);
    const target=preferences.consumeFocus(incoming);
    if(target){
      research.focus(target.magpieId);
      scope="all";folder="";filters.clear();untagged=false;
      search.set("");selected=target.name;
    }
    finish(result);
    if(changed&&!target)research.start();
    reports.resume();
  }catch(error){
    if(data.canApply){sync.failure(error);return;}
    loading=false;
    library.reset();
    reports.resetLibrary();
    drafts.reset();
    clearAttachments();
    feed.context("",false);
    identity="";
    research.load({},[]);
    sync.failure(error);
    folders=[];finish({});
  }
}
function openSettings(page){
  return desktop.settings(page).catch(error=>notify(String(error)));
}
$("settings").onclick=()=>openSettings();
$("nasAccount").onclick=()=>openSettings($("nasAccount").dataset.page||"nas-login");
desktop.onStorageChanged(()=>{
  drafts.reset();
  clearAttachments();
  library.reset();identity="";feed.context("",false);research.load({},[]);sync.reset();
  loading=true;folders=[];finish({});
  void post("load");
});
function el(tag,text,cls){
  const e=document.createElement(tag);
  if(text!=null)e.textContent=text;
  if(cls)e.className=cls;
  return e;
}
function button(label,action,cls){
  const e=el("button",label,cls);
  e.type="button";e.onclick=action;
  return e;
}
let notes=[],grouped=[],visible=[],selected="",filters=new Set(),untagged=false,desc=true;
let counts=new Map(),timer,words=[],similar=new Map(),limit=80,titleSort=0;
function notify(s){
  clearTimeout(timer);$("message").textContent=s;$("message").hidden=false;
  timer=setTimeout(()=>$("message").hidden=true,4500);
}
function link(raw){
  try{const u=new URL(raw);if(["http:","https:"].includes(u.protocol)&&!u.username&&!u.password)return u.href;}catch{}
  return "";
}
function markdown(parent,raw,follow){
  richText(parent,raw,{follow,open:url=>post("link",{url})});
}
function renderBody(parent,n,body,thought=""){
  const photo=(file,alt)=>{
    const img=attachmentImage(n,file);
    const zoom=button("",e=>{
      e.preventDefault();e.stopPropagation();
      if(img.naturalWidth)showImage(n,img.src);
    },"zoom");
    zoom.setAttribute("aria-label","放大"+alt);
    zoom.append(img);
    return zoom;
  };
  const used=new Set();
  const options={files:n.images,photo,used,open:url=>post("link",{url})};
  if(thought){
    const aside=el("div",null,"thought");
    aside.append(el("b","我的想法"));richText(aside,thought,options);parent.append(aside);
  }
  richText(parent,body,options);
  const paragraph=parent.lastElementChild;
  if(body.trim()===n.title.trim()&&paragraph?.matches("p")&&!paragraph.childElementCount&&
     paragraph.textContent.trim()===n.title.trim())paragraph.remove();
  const extra=n.images.flatMap((file,i)=>used.has(i)?[]:[photo(file,"图片"+(i+1))]);
  if(extra.length){
    const gallery=el("div",null,extra.length>1?"originals":"");
    gallery.append(...extra);parent.append(gallery);
  }
}
function highlight(root){
  if(!words.length)return;
  const regex=new RegExp(words.map(w=>w.replace(/[.*+?^$()|[\]\\]/g,"\\$&")).join("|"),"giu");
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
  for(const node of nodes){
    let at=0;const parts=[];
    for(const m of node.data.matchAll(regex)){
      parts.push(node.data.slice(at,m.index),el("mark",m[0]));at=m.index+m[0].length;
    }
    if(parts.length)node.replaceWith(...parts,node.data.slice(at));
  }
}
const multiTags=$("multiTags");
multiTags.onchange=()=>{
  if(multiTags.checked||filters.size<2)return;
  const last=[...filters].pop();
  filters.clear();
  filters.add(last);
  refresh();
};
function choose(tag){
  if(document.body.classList.contains("research-open"))reset();
  untagged=false;
  if(scope==="none")scope="all";
  if(!multiTags.checked)filters.clear();
  if(filters.has(tag))filters.delete(tag);else filters.add(tag);
  refresh();
}
function reset(next="all",path="",query=""){
  research.close();
  scope=next;folder=path;checked.clear();anchor="";
  filters.clear();untagged=next==="none";search.set(query);refresh();
}
function sidebar(){
  $("all").classList.toggle("active",scope==="all"&&!filters.size&&!document.querySelector(".collections .active"));
  $("none").classList.toggle("active",untagged);
  const live=grouped.filter(n=>!n.trash);
  const totals={
    all:live.length,pictures:live.filter(n=>n.image).length,favorites:live.filter(n=>n.favorite).length,
    later:live.filter(n=>n.later).length,trash:grouped.length-live.length,none:live.filter(n=>!n.tags.length).length
  };
  for(const [id,count] of Object.entries(totals)){
    $(id).querySelector("small").textContent=loading||!count?"":count;
    if(id!=="all"&&id!=="none")$(id).classList.toggle("active",scope===id);
  }
  $("addFolder").hidden=sync.readOnly;

  const tree=$("folders");tree.replaceChildren();
  const flat=folders.includes("local:")&&!folders.some(path=>path.startsWith("nas:"));
  for(const path of [...folders].sort((a,b)=>a.localeCompare(b,"zh-CN"))){
    const row=el("div"),root=path.endsWith(":");
    if(root&&flat)continue;
    const b=button(root?place(path):path.split(/[:/]/).pop(),()=>reset("folder",path),folder===path?"active":"");
    b.style.paddingLeft=(root?9:(flat?9:19)+12*(path.split("/").length-1))+"px";
    b.title=place(path);
    const more=button("⋯",e=>folderMenu(path,e),"more");
    more.setAttribute("aria-label","管理 "+place(path));
    more.hidden=sync.readOnly;
    if(!sync.readOnly)row.oncontextmenu=e=>folderMenu(path,e);
    row.append(b,more);tree.append(row);
  }
  if(!tree.childElementCount&&!loading)tree.append(el("small",sync.unavailable?"暂时无法读取文件夹":"还没有文件夹"));
  drawTags();
  if(tagsPage.open)drawTags(true);
}
function drawTags(full=false){
  const box=$(full?"tagRows":"filters");
  const term=key($(full?"findTag":"tagQuery").value.trim());
  const tags=orderNav([...counts].filter(([id])=>id.includes(term)).map(([id,t])=>({id,...t})),"tags");
  const shown=full||term?tags:tags.filter(({id},i)=>i<5||filters.has(id));
  if(!full){
    $("none").hidden=!!term;
    $("allTags").hidden=shown.length===tags.length;
    $("allTags").textContent="查看全部 "+tags.length+" 个标签";
  }
  box.replaceChildren();
  for(const t of shown){
    const {id,label}=t,row=el("div");
    const pick=button("",()=>{
      if(full)tagsPage.close();
      choose(id);
    },filters.has(id)?"active":"");
    pick.setAttribute("aria-pressed",String(filters.has(id)));
    pick.title=label;pick.append(el("span","# "+label),el("small",t.total));
    row.append(pick,arrangeNav(row,{id,key:"tags",label,redraw:()=>{
      drawTags();if(full)drawTags(true);
    }}));
    if(!sync.readOnly){
      if(full)row.append(button("管理",()=>edit(null,t),"link"));
      else row.oncontextmenu=e=>popup(e,[["重命名或合并",()=>edit(null,t)],["移除标签…",()=>{edit(null,t);$("remove").click();},"danger"]]);
    }
    box.append(row);
  }
  if(!shown.length)box.append(el("small",term?"没有匹配的标签":"打开摘录可添加标签"));
}
function refresh(preserve=false,matchesOnly=false){
  const previous=selected;
  const query=search.text();
  ({visible,words,similar}=search.run({notes,grouped},query));
  if(!matchesOnly)menu.hidden=true;
  const shown=new Set(visible.map(n=>n.name));
  checked=new Set([...checked].filter(id=>shown.has(id)));
  if(!visible.some(n=>n.name===selected))selected=visible[0]?.name||"";
  $("stats").textContent=loading?"读取中…":!notes.length&&sync.unavailable?"等待连接":!visible.length&&search.pending?"搜索中…":visible.length+" 条摘录"+(filters.size>1?" · 同时包含所选标签":"");
  if(!matchesOnly)sidebar();
  if(!preserve){limit=80;$("list").scrollTop=0;}
  list();
  if(!matchesOnly||!previous||previous!==selected)read();
}
function list(){
  search.showSelection(checked.size);
  const box=$("list");const pos=box.scrollTop;box.replaceChildren();
  box.classList.toggle("multi",checked.size>0);
  const table=$("layout").value==="table";
  if(table&&visible.length){
    const header=el("div",null,"columns");
    header.append(button("标题"+(titleSort>0?" ↑":titleSort?" ↓":""),()=>{titleSort=titleSort===1?-1:1;refresh();}),el("span","标签"),button("日期"+(titleSort?"":desc?" ↓":" ↑"),()=>$("order").click()));
    box.append(header);
  }
  for(const n of visible.slice(0,limit)){
    const row=el("div",null,"cardRow");row.dataset.name=n.name;
    const card=button("",e=>selectCard(n,e),"card"+(n.name===selected?" active":""));
    const tick=el("input");tick.hidden=sync.readOnly;tick.type="checkbox";tick.checked=checked.has(n.name);
    tick.setAttribute("aria-label","选择 "+n.title);
    tick.onclick=e=>selectCard(n,e,true);
    const more=button("⋯",e=>noteMenu(n,e),"more");
    more.setAttribute("aria-label","更多操作 "+n.title);
    row.oncontextmenu=e=>noteMenu(n,e);
    row.classList.toggle("checked",tick.checked);
    const hit=similar.get(n);
    const preview=hit?.quote||[n.summary,n.body,n.thought].find(text=>text.trim()&&text.trim()!==n.title.trim());
    const summary=(preview||"").slice(0,2500).replace(/!\[图片[1-8]\](?![[(])|!\[[^\]]*\]\([^)]+\)/g," ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g,"$1").replace(/^ *(?:~{3,}|\x60{3,}).*$|^(?:#{1,6}|>|[-*])\s+(?:\[[ xX]\] )?|^ *\|.*\| *$|(\*\*|~~|==|\x60+)/gm,"").replace(/\s+/g," ").trim();
    const index=!hit&&words.length?key(summary).indexOf(words[0]):-1;
    const start=Math.max(0,index-25);
    if(n.image&&$("layout").value==="cards"){
      card.append(attachmentImage(n,n.image,true));
    }
    card.append(el("b",(n.later?"◷ ":"")+(n.pinned?"↑ ":"")+(n.favorite?"★ ":"")+n.title));
    if(summary)card.append(el("p",(start?"…":"")+summary.slice(start,start+155)));
    card.append(el("small",(n.replica?"本地 + NAS · ":n.name.startsWith("nas:")?"NAS · ":"本地 · ")+(isNaN(n.date)?"日期未知":n.date.toLocaleDateString("zh-CN"))+"  ·  "+(n.tags.map(t=>"#"+t).join(" ")||"未分类"),"ellipsis"));
    if(table){
      const date=isNaN(n.date)?"未知":n.date.toLocaleDateString("zh-CN");
      card.querySelector("small").remove();
      const tags=el("small",n.tags.join("、")||"未分类","ellipsis");
      tags.title=tags.textContent;
      card.append(tags,el("small",date));
      card.title=n.title+" · "+place(n.folder);
    }
    highlight(card);
    if(n.audio?.length)card.querySelector("b").prepend(el("span",n.audio.length===1?"录音":n.audio.length+" 段录音","semantic-match"));
    if(hit){
      card.querySelector("b").prepend(el("span","语义相近","semantic-match"));
      card.title=(card.title||n.title)+"\n"+summary;
    }
    row.append(card,tick,more);box.append(row);
  }
  if(visible.length>limit)box.append(button("加载更多",()=>{limit+=80;list();}));
  if(!visible.length&&!search.pending){
    const text=t(loading?"lib.empty.loading":notes.length?(isTrash()&&!search.text()?"lib.empty.trash":"lib.empty.noMatch"):sync.unavailable?"lib.empty.unavailable":isTrash()?"lib.empty.trash":"lib.empty.none");
    box.append(el("p",text,"empty"));
  }
  box.scrollTop=pos;
  $("selection").hidden=!checked.size||sync.readOnly;
  $("selection").querySelector("span").textContent=checked.size===visible.length?"已选全部 "+checked.size+" 条":"已选 "+checked.size+" 条";
  $("selectAll").hidden=checked.size===visible.length;
  $("selectAll").textContent="全选 "+visible.length+" 条";
}
function showRelated(root,n){
  const resolve=link=>{
    // 仅一端可用时，先按完整的相对路径找原件，避免同名同时间的其他目录造成歧义。
    const prefix=link.name.slice(0,link.name.indexOf(":")+1);
    if(link.created&&!folders.includes(prefix)){
      const name=link.name.replace(/^(local|nas):/,prefix==="local:"?"nas:":"local:");
      return grouped.find(row=>!row.trash&&row.name===name&&row.created===link.created);
    }
    return resolveDocument(link,grouped);
  };
  const open = doc => {
    selected=doc.name;
    reset();
  };
  const area=el("div",null,"related-docs");
  if(n.image){
    const original=identity;
    const update=link=>{
      if(identity!==original)return notify("知识库已变化，请重新选择。");
      changeNotes([n],()=>({magpieDocument:link})).catch(e=>notify("关联失败，请重试（"+(e instanceof Error?e.message:String(e))+"）"));
    };
    const link=n.magpieDocument;
    if(validLink(link)){
      const doc=resolve(link);
      if(doc)area.append(button("关联文档 · "+doc.title,()=>open(doc),"link"));
      else area.append(el("small","关联文档暂不可用 · "+link.title));
    }
    if(!sync.readOnly){
      area.append(button(validLink(link)?"更换文档":"关联文档",()=>{
        const docs=grouped.filter(row=>!row.trash&&row.name!==n.name&&row.replica!==n.name);
        chooseDocument(async()=>({docs,partial:false}),update);
      }));
      if(validLink(link))area.append(button("解除关联",()=>update(null)));
    }
  }
  for(const picture of grouped){
    if(!picture.image||picture.trash||!validLink(picture.magpieDocument)||picture.magpieDocument.created!==n.created)continue;
    const target=resolve(picture.magpieDocument);
    if(!target||(target.name!==n.name&&target.replica!==n.name))continue;
    const jump=button("关联图片 · "+picture.title,()=>open(picture),"link");
    jump.prepend(attachmentImage(picture,picture.image,true));
    area.append(jump);
  }
  if(area.childElementCount)root.append(area);
}

function read(){
  const n=visible.find(n=>n.name===selected);
  const view=$("view");stopReading();view.replaceChildren();view.scrollTop=0;
  if(!n){
    const empty=el("div",null,"readerEmpty");
    if(loading||search.pending)return;
    if(!notes.length&&sync.unavailable){
      empty.append(icon("offline",32),el("h2",t("lib.empty.offlineTitle")),el("p",t("lib.empty.offlineSub")),button(t("lib.empty.storage"),()=>openSettings("storage"),"primary"),button(t("lib.empty.reload"),()=>post("load")));
    }else if(notes.length||isTrash()){
      empty.append(icon("search",32),el("h2",t(isTrash()&&!search.text()?"lib.empty.trash":"lib.empty.noMatch")),button(t("lib.empty.viewAll"),()=>reset(),"link"));
    }else{
      empty.append(icon("all",32),el("h2",t("lib.empty.firstTitle")),el("p",t("lib.empty.firstSub",{hotkey:/Mac/.test(navigator.platform)?"Option + Q":"Alt + Q"})),button(t("lib.newClip"),()=>post("new"),"primary"));
    }
    view.append(empty);return;
  }
  const root=el("div"),meta=el("div",null,"meta"),content=el("div",null,"read");
  const raw=button("查看原文",()=>{
    const show=raw.textContent==="查看原文";
    raw.textContent=show?"返回阅读":"查看原文";
    if(show)content.replaceChildren(el("pre",n.raw));else render();
  });
  meta.append(el("span",(isNaN(n.date)?"日期未知":n.date.toLocaleString("zh-CN",{dateStyle:"medium",timeStyle:"short"}))+(n.app?"  ·  "+n.app:"")),raw);
  const toolbar=el("div",null,"tools");
  const title=el("h1",n.title);
  if(!n.trash&&!sync.readOnly){
    title.title="双击编辑标题";title.ondblclick=()=>write(n,"title");
    const editLabel=n.audio?.length?(n.body.trim()?"校对转写":"补充转写"):"编辑";
    const editButton=button(editLabel,()=>write(n,"body")),favorite=button(n.favorite?"已收藏":"收藏",()=>toggle(n,"favorite"));
    editButton.prepend(icon("edit"));favorite.prepend(icon("favorites"));
    if(n.favorite)favorite.className="starred";
    toolbar.append(editButton,favorite);
  }else if(n.trash&&!sync.readOnly){
    toolbar.append(button("恢复",()=>run("restore",[n])),button("彻底删除",()=>removeNotes([n]),"danger"));
  }else toolbar.append(el("small","只读"));
  const more=button("",e=>noteMenu(n,e));more.append(icon("more",20));more.setAttribute("aria-label","更多操作");more.title="更多操作";
  toolbar.append(more);
  const where=el("small",place(n.folder)+(n.replica?" · 两处相同，修改后需同步":"")+(n.trash?" · 删除于 "+new Date(n.trash.deletedAt).toLocaleString():""));
  root.append(toolbar,meta,where,title);
  if(n.audio?.length){
    const playback=el("div");
    playback.id="readerRecordings";
    playback.dataset.name=n.name;
    playback.dataset.version=n.version||"";
    playback.append(...recordingPlayers(n));
    root.append(playback);
  }
  const summary=el("div",null,"summary");
  if(n.summary)markdown(summary,n.summary);
  const showSummary=n.summary.trim()&&![n.title.trim(),n.body.trim()].includes(n.summary.trim());
  if(showSummary&&n.summaryPosition!=="bottom")root.append(summary);
  if(n.magpieOriginal){
    const original=el("details",null,"prior-text");
    original.append(el("summary",n.audio?.length?"整理前的转写":"整理前的正文"),el("pre",n.magpieOriginal));
    root.append(original);
  }
  if(n.source){
    const url=link(n.source);
    const source=url?button("↗ "+n.source,()=>post("link",{url}),"link ellipsis"):el("small",n.source);
    source.title=n.source;root.append(source);
  }
  const chips=el("div",null,"tags");
  for(const t of n.tags)chips.append(button("# "+t,()=>choose(key(t)),"tag"));
  const editBtn=button(n.tags.length?"编辑标签":"＋ 添加标签",()=>edit(n));editBtn.id="edit";if(!n.trash&&!sync.readOnly)chips.append(editBtn);
  root.append(chips);
  const controls=el("div",null,"reading");
  if(!n.trash&&!sync.readOnly)controls.append(button(n.later?"移出稍后阅读":"稍后阅读",()=>toggle(n,"later")));
  root.append(controls);
  const researchPanel=el("div",null,"researchPanel");
  if(!n.trash){root.append(researchPanel);showRelated(root,n);}
  root.append(content);
  if(showSummary&&n.summaryPosition==="bottom")root.append(summary);
  view.append(root);
  function render(){
    content.replaceChildren();
    renderBody(content,n,n.body,n.thought);
    highlight(content);
  }
  if(!n.trash)research.attach(researchPanel,n);
  render();highlight(root.querySelector("h1"));
  if(!n.trash)stopReading=trackReading(identity,n,view,root,raw,controls);

}
function edit(note,tag){
  const d=$("editor"),input=$("labels");
  if(sync.readOnly)return;
  const dir=directory(),editingIdentity=identity;
  $("heading").textContent=note?"编辑摘录标签":"管理标签 · "+tag.label;
  $("hint").textContent=note?"用逗号分隔，留空可移除全部标签。":"将影响 "+tag.total+" 条摘录。输入已有标签名会合并。";
  input.value=note?note.tags.join("，"):tag.label;
  $("remove").hidden=!!note;
  $("choices").replaceChildren();$("existing").replaceChildren();
  for(const t of counts.values()){
    $("choices").append(el("option",t.label));
    if(note)$("existing").append(button("# "+t.label,()=>{
      const values=split(input.value);
      input.value=(values.some(v=>key(v)===key(t.label))?values.filter(v=>key(v)!==key(t.label)):[...values,t.label]).join("，");
    },"tag"));
  }
  function save(remove){
    let changes=[];
    if(note)changes=[{name:note.name,version:note.version,tags:split(input.value)}];
    else {
      const label=input.value.trim().replace(/^#+/,"");
      if(!remove&&(!label||/[,，、]/.test(label))){$("hint").textContent="请输入一个标签名。";return;}
      const affected=notes.filter(n=>!n.trash&&n.tags.some(t=>key(t)===key(tag.label)));
      if(!affected.length){$("hint").textContent="标签已变化，请关闭窗口后重试。";return;}
      changes=affected.map(n=>({name:n.name,version:n.version,tags:split(n.tags.map(t=>key(t)===key(tag.label)?(remove?"":label):t).join(","))}));
      // WKWebView 不提供原生确认框。只提交用户看到的这批文件和版本。
      const batch=$("batch");
      $("batchSummary").textContent=(remove
        ? "从 "+affected.length+" 条摘录中移除标签「"+tag.label+"」"
        : "将 "+affected.length+" 条摘录的「"+tag.label+"」改为「"+label+"」")+"？正文会保留。";
      $("batchCancel").onclick=()=>batch.close();
      $("batchApply").textContent=remove?"确认移除":"确认修改";
      $("batchApply").onclick=()=>{batch.close();submit(changes);};
      batch.onclose=()=>{$("batchApply").onclick=null;};
      batch.showModal();
      return;
    }
    submit(changes);
  }
  function submit(changes){
    if(dir!==directory()||editingIdentity!==identity){d.close();notify("存储位置已变化，请刷新后重试。");return;}
    d.close();manageNotes("tags",changes).catch(e=>notify(String(e)));
  }
  d.querySelector("form").onsubmit=e=>{e.preventDefault();save(false);};
  $("remove").onclick=()=>save(true);
  $("cancel").onclick=()=>d.close();
  d.showModal();input.select();
}
$("tagQuery").oninput=()=>drawTags();
$("findTag").oninput=()=>drawTags(true);
$("manage").onclick=$("allTags").onclick=()=>{
  $("findTag").value="";
  drawTags(true);
  tagsPage.show();
  $("findTag").focus();
};
$("all").onclick=()=>reset();
$("none").onclick=()=>reset("none");
$("order").onclick=()=>{titleSort=0;desc=!desc;$("order").textContent=desc?"最新优先 ↓":"最早优先 ↑";refresh();};
$("new").onclick=()=>post("new");
$("reload").onclick=()=>post("load");
let searchTimer;
$("query").oninput=()=>{
  clearTimeout(searchTimer);
  searchTimer=setTimeout(()=>{searchTimer=null;refresh();},130);
};
document.onkeydown=e=>{
  if(document.querySelector("dialog[open]"))return;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){
    e.preventDefault();research.close();$("query").select();return;
  }
  if(e.key==="Escape"&&!menu.hidden){menu.hidden=true;return;}
  if(document.body.classList.contains("research-open")){
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="f"){e.preventDefault();reset();$("query").select();}
    else if(e.key==="Escape")research.close();
    return;
  }
  if(e.key==="Escape"&&e.target===$("tagQuery")&&e.target.value){e.preventDefault();e.target.value="";drawTags();return;}
  if(e.key==="Escape"&&checked.size){checked.clear();list();return;}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="a"&&$("list").contains(e.target)&&!sync.readOnly){
    e.preventDefault();$("selectAll").click();return;
  }
  if(e.key==="Delete"&&$("list").contains(e.target)&&!sync.readOnly&&selected){
    const focused=e.target.closest(".cardRow")?.dataset.name;
    if(e.target!==$("list")&&!focused)return;
    e.preventDefault();
    if(focused){
      if(!checked.has(focused))checked.clear();
      anchor=selected=focused;list();read();
    }
    const targets=checked.size?selectedNotes():visible.filter(x=>x.name===selected);
    if(targets.length)removeNotes(targets);
    return;
  }
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="f"){e.preventDefault();$("query").select();}
  if(e.key==="Escape")reset();
};
function finish(m){
      if(sync.readOnly)checked.clear();
      ({notes,grouped,counts}=library.current??{notes:[],grouped:[],counts:new Map()});
      filters=new Set([...filters].filter(t=>counts.has(t)));
      refresh(true);
      if(m.skipped)notify("跳过 "+m.skipped+" 个无法读取或超过 4 MB 的文件。");
}


const menu=$("actionsMenu");
function popup(event,options){
  event.preventDefault();
  menu.replaceChildren();
  for(const [name,handler,cls] of options){
    const item=button(name,()=>{menu.hidden=true;handler();},cls);
    item.setAttribute("role","menuitem");menu.append(item);
  }
  const rect=event.currentTarget.getBoundingClientRect();
  menu.hidden=false;
  menu.style.left=Math.max(4,Math.min(event.clientX||rect.left,innerWidth-menu.offsetWidth-6))+"px";
  menu.style.top=Math.max(4,Math.min(event.clientY||rect.bottom,innerHeight-menu.offsetHeight-6))+"px";
  menu.firstElementChild.focus();
}
document.addEventListener("pointerdown",e=>{if(!menu.contains(e.target))menu.hidden=true;});
// 切换右键对象时阅读区会恢复书签，只有列表和导航的滚动才影响菜单位置。
document.addEventListener("scroll",e=>{
  if(e.target===$("list")||e.target===$("navScroll"))menu.hidden=true;
},true);
window.addEventListener("resize",()=>menu.hidden=true);
menu.onkeydown=e=>{
  if(!["ArrowUp","ArrowDown"].includes(e.key))return;
  e.preventDefault();
  const items=Array.from(menu.children);
  items[(items.indexOf(document.activeElement)+(e.key==="ArrowDown"?1:-1)+items.length)%items.length].focus();
};
function selectCard(n,e,checkbox=false){
  const id=n.name;
  if(sync.readOnly){selected=id;list();read();return;}
  if(e.shiftKey&&!anchor)anchor=selected;
  if(e.shiftKey&&visible.some(x=>x.name===anchor)){
    const start=visible.findIndex(x=>x.name===anchor),end=visible.indexOf(n);
    if(!e.ctrlKey&&!e.metaKey)checked.clear();
    for(const item of visible.slice(Math.min(start,end),Math.max(start,end)+1))checked.add(item.name);
  }else{
    if(checkbox||e.ctrlKey||e.metaKey){
      if(!checkbox&&!checked.size&&selected&&selected!==id)checked.add(selected);
      if(checked.has(id))checked.delete(id);else checked.add(id);
    }else checked.clear();
    anchor=id;
  }
  selected=id;list();read();$("list").focus({preventScroll:true});
}
function selectedNotes(){return visible.filter(n=>checked.has(n.name));}
$("later").onclick=()=>reset("later");
$("pictures").onclick=()=>reset("pictures");
$("favorites").onclick=()=>reset("favorites");
$("trash").onclick=()=>reset("trash");
$("selectAll").onclick=()=>{if(sync.readOnly)return;checked=new Set(visible.map(n=>n.name));list();};
$("clear").onclick=()=>{checked.clear();list();};
$("actions").onclick=e=>popup(e,batchActions(selectedNotes()));
$("addFolder").onclick=()=>folderEditor(folder||folders[0]);
function folderMenu(path,e){
  const options=[["新建子文件夹",()=>folderEditor(path)]];
  if(!path.endsWith(":"))options.push(["重命名文件夹",()=>folderEditor(path,true)]);
  popup(e,options);
}
function folderSelect(paths,value){
  const select=el("select");
  select.setAttribute("aria-label","目标文件夹");
  for(const path of paths)select.append(new Option(place(path),path,false,path===value));
  return select;
}
function folderEditor(path,rename=false){
  if(!path)return notify("没有可用的文件夹，请检查「设置」中的存储位置。");
  const field=el("input");field.placeholder="文件夹名称";field.required=true;
  const params=[field];
  const parent=folderSelect(folders,path);
  if(rename)field.value=path.split(/[:/]/).pop();
  else params.unshift(parent);
  command(rename?"重命名文件夹":"新建文件夹",rename?"将更改「"+place(path)+"」内全部文件和子目录的路径，包括未在知识库显示的文件。外部链接可能失效。":"请选择上级文件夹并输入名称。",params,rename?"重命名":"新建",async()=>{
    const name=field.value.trim();
    if(!name||/[\\/:*?"<>|\x00-\x1f]/.test(name)||/^\.+$/.test(name))throw Error("请输入有效的文件夹名称。");
    const target=rename?path.slice(0,path.length-path.split(/[:/]/).pop().length)+name:parent.value+(parent.value.endsWith(":")?"":"/")+name;
    await manageNotes(rename?"renameFolder":"mkdir",rename?[{name:path,version:""}]:[],target);
    if($("folders").hidden)document.querySelector('[aria-controls="folders"]').click();
    reset("folder",target);
  });
}
function command(title,text,params,label,action){
  const originalDir=directory(),originalIdentity=identity;
  const d=$("command"),form=d.querySelector("form"),ok=$("commandOK");
  d.querySelector("h2").textContent=title;d.querySelector("p").textContent=text;
  $("commandError").textContent="";$("params").replaceChildren(...params);
  ok.textContent=label;ok.classList.toggle("dangerFill",/彻底删除|移入.*回收站|放弃修改/.test(label));
  $("commandBack").onclick=()=>d.close();
  d.oncancel=e=>{if(ok.disabled)e.preventDefault();};
  form.onsubmit=async e=>{
    e.preventDefault();if(ok.disabled)return;
    ok.disabled=$("commandBack").disabled=true;
    try{
      if(directory()!==originalDir||identity!==originalIdentity)throw Error("存储位置已变化，请关闭后重新选择。");
      if(await action()!==false)d.close();
    }
    catch(error){$("commandError").textContent=String(error);}
    finally{ok.disabled=$("commandBack").disabled=false;}
  };
  d.showModal();d.querySelector("input,textarea")?.focus();
}
function item(n){return {name:n.name,version:n.version};}
let undoTimer;
function hideUndo(){
  clearTimeout(undoTimer);
  $("undo").hidden=true;$("undo").onclick=null;
}
function offerUndo(rows){
  const source=identity;
  const bar=$("undo");
  bar.textContent="已将 "+rows.length+" 条摘录移入回收站　撤销";
  bar.hidden=false;bar.disabled=false;
  bar.onclick=async()=>{
    if(source!==identity||sync.readOnly)return hideUndo();
    bar.disabled=true;
    try{await manageNotes("restore",rows);hideUndo();}
    catch(e){notify(String(e));bar.disabled=false;}
  };
  clearTimeout(undoTimer);undoTimer=setTimeout(hideUndo,10000);
}
function showFailures(action,items,target,results){
  const d=$("failures"),retry=$("retryFailures"),source=identity;
  const failed=new Set(results.filter(x=>x.result.Err!=null).map(x=>x.name));
  const pending=items.filter(i=>failed.has(i.name));
  d.querySelector("p").textContent="成功 "+(results.length-failed.size)+" 条，失败 "+failed.size+" 条。再次尝试前会重新核对文件版本。";
  $("failureRows").replaceChildren(...results.map(r=>el("li",place(r.name)+"　"+(r.result.Err||"已完成"),r.result.Err?"danger":"")));
  $("dismissFailures").onclick=()=>d.close();
  retry.onclick=async()=>{
    if(identity!==source||sync.readOnly){d.close();return notify("知识库已变化，请重新选择。");}
    d.close();
    try{await manageNotes(action,pending,target);}
    catch(e){notify(String(e));}
  };
  d.showModal();
}
async function manageNotes(action,items,target=""){
  if(sync.readOnly||loading)throw Error("请先重新连接并读取知识库。");
  const outcome=await library.manage(action,items,target);
  if(!outcome)return;
  const {results,done}=outcome,multi=items.length>1;
  if(action!=="export"){
    if(done.length&&["edit","move"].includes(action))selected=done[0].result.Ok;
    if(action==="move"||action==="renameFolder"){
      stopReading();
      for(const r of done){
        if(action==="move")moveBookmark(identity,r.name,r.result.Ok);
        else for(const n of notes)if(n.name.startsWith(r.name+"/"))moveBookmark(identity,n.name,target+n.name.slice(r.name.length));
      }
    }
    checked.clear();
    await post("load");
  }
  if(!outcome.current())return;
  if(action==="trash"&&done.length){
    const versions=new Map(items.map(i=>[i.name,i.version]));
    offerUndo(done.map(r=>({name:r.result.Ok,version:versions.get(r.name)})));
  }else if(done.length){
    const message=({tags:"已更新标签",export:"已导出",purge:"已彻底删除",restore:"已恢复",move:"已移动",edit:"已保存",mkdir:"已新建文件夹",renameFolder:"已重命名"})[action];
    notify(message+(multi?" "+done.length+" 条":""));
  }
  if(done.length!==results.length)showFailures(action,items,target,results);
  return done;
}
function run(action,rows){manageNotes(action,rows.map(item)).catch(e=>notify(String(e)));}
async function changeNotes(rows,changes){
  return manageNotes("edit",rows.map(n=>({...item(n),raw:patchNote(n,changes(n))})));
}
function toggle(n,field){changeNotes([n],()=>({[field]:!n[field]})).catch(e=>notify(String(e)));}
async function copy(text){
  try{await navigator.clipboard.writeText(text);notify("已复制");}
  catch{notify("复制失败，请手动选择文本后复制。");}
}
function removeNotes(rows){
  if(!rows.length||sync.readOnly)return;
  const purge=!!rows[0].trash,summary=el("div",null,"removalList");
  const places=new Set(rows.map(n=>n.name.startsWith("nas:")?"NAS":"本地"));
  const where=[...places].join("和");
  for(const n of rows){
    const line=el("div");
    line.append(el("b",n.title),el("small",place(n.trash?.original||n.name)));
    summary.append(line);
  }
  const dual=sync.dual();
  const mirror=!purge&&rows.some(n=>n.replica||n.name.startsWith("nas:"))?"　版本一致的同步副本也会移入回收站。":dual?"　只处理清单中的文件。":"";
  const label=purge?"彻底删除":"移入回收站";
  const detail=purge?"无法撤销，已保存的历史版本不会一并清除。":"30 天内可从回收站恢复。";
  const items=rows.flatMap(n=>!purge&&n.replica?[item(n),{...item(n),name:n.replica}]:[item(n)]);
  command(label+" · "+rows.length+" 条","位置为"+where+"。"+detail+mirror,[summary],label,()=>manageNotes(purge?"purge":"trash",items));
}
function moveNotes(rows){
  const target=folderSelect(folders,folder);
  command("移动 "+rows.length+" 条摘录","选择目标文件夹。跨位置移动会更改文件的存储设备。",[target],"移动",()=>{
    if(!target.value)throw Error("请先选择目标文件夹。");
    const items=rows.filter(n=>n.folder!==target.value).map(item);
    if(!items.length)throw Error("已在这个文件夹中。");
    return manageNotes("move",items,target.value);
  });
}
function batchTags(rows){
  const mode=el("select"),tags=el("input");
  mode.setAttribute("aria-label","标签操作");tags.placeholder="多个标签用逗号分隔";tags.required=true;
  mode.append(new Option("添加标签","add"),new Option("移除标签","remove"),new Option("替换全部标签","replace"));
  command("修改 "+rows.length+" 条摘录的标签","替换会移除原有标签。",[mode,tags],"应用",()=>{
    const values=split(tags.value),ids=new Set(values.map(key));
    if(!values.length)throw Error("请输入标签。");
    return changeNotes(rows,n=>({tags:mode.value==="add"?split([...n.tags,...values].join(",")):mode.value==="remove"?n.tags.filter(t=>!ids.has(key(t))):values}));
  });
}
function organizeSelected(rows){
  const source=identity,dir=directory();
  organizeBatch(rows,async proposals=>{
    if(source!==identity||dir!==directory()||sync.readOnly)throw Error("知识库已更改，请重新选择。");
    const edits=proposals.map(({note,changes})=>({note,raw:patchNote(note,changes)})).filter(e=>e.raw!==e.note.raw);
    if(!edits.length)return notify("没有需要写入的修改。");
    const done=await manageNotes("edit",edits.map(({note,raw})=>({...item(note),raw})));
    if(!done?.length||source!==identity)return;
    const undo=[];
    for(const {note,raw} of edits){
      const current=notes.find(n=>n.name===note.name&&n.raw===raw);
      if(current&&done.some(r=>r.name===note.name))undo.push({...item(current),raw:note.raw});
    }
    if(!undo.length)return;
    const bar=$("undo");
    hideUndo();
    bar.textContent="已整理 "+undo.length+" 条摘录　撤销";
    bar.hidden=false;bar.disabled=false;
    bar.onclick=async()=>{
      if(identity!==source||sync.readOnly)return hideUndo();
      bar.disabled=true;
      try{await manageNotes("edit",undo);hideUndo();}
      catch(e){notify(String(e));bar.disabled=false;}
    };
    undoTimer=setTimeout(hideUndo,30000);
  });
}
function batchActions(rows){
  const common=[["导出 Markdown…",()=>run("export",rows)],[rows[0].trash?"彻底删除…":"移入回收站…",()=>removeNotes(rows),"danger"]];
  if(rows[0].trash)return [["恢复",()=>run("restore",rows)],...common];
  const actions=[];
  for(const [field,yes,no] of [["later","加入稍后阅读","移出稍后阅读"],["favorite","收藏","取消收藏"]]){
    for(const value of [true,false]){
      const targets=rows.filter(n=>n[field]!==value);
      if(targets.length)actions.push([value?yes:no,()=>changeNotes(targets,()=>({[field]:value})).catch(e=>notify(String(e)))]);
    }
  }
  return [["批量 AI 整理…",()=>organizeSelected(rows)],...actions,["批量编辑标签…",()=>batchTags(rows)],["移动到…",()=>moveNotes(rows)],...common];
}
function noteMenu(n,e){
  if(!checked.has(n.name))checked.clear();
  anchor=selected=n.name;
  const rows=checked.size>1?selectedNotes():[n];
  if(sync.readOnly)popup(e,[["复制正文",()=>copy(n.body)],["复制 Markdown",()=>copy(n.raw)]]);
  else if(rows.length>1||n.trash)popup(e,batchActions(rows));
  else singleMenu(n,e,rows);
  // 先取得触发按钮的位置再更新阅读区，避免重新渲染后菜单跳到窗口角落。
  const listBox=$("list");
  listBox.classList.toggle("multi",checked.size>0);
  for(const row of listBox.querySelectorAll(".cardRow")){
    const current=row.dataset.name;
    row.classList.toggle("checked",checked.has(current));
    row.querySelector(".card").classList.toggle("active",current===selected);
    row.querySelector("input").checked=checked.has(current);
  }
  $("selection").hidden=!checked.size;
  read();
}
function singleMenu(n,e,rows){
  const options=[
    ["编辑摘录",()=>write(n)],["AI 智能整理…",()=>organizeSelected(rows)],
    [n.pinned?"取消置顶":"置顶",()=>toggle(n,"pinned")],[n.favorite?"取消收藏":"收藏",()=>toggle(n,"favorite")],
    [n.later?"移出稍后阅读":"稍后阅读",()=>toggle(n,"later")],
    ["历史版本",()=>sync.history(n)],["编辑标签",()=>edit(n)],["移动到…",()=>moveNotes(rows)],
    ["复制正文",()=>copy(n.body)],["复制 Markdown",()=>copy(n.raw)]];
  if(n.magpieId&&n.body.trim())options.splice(2,0,["深度研究…",()=>reports.study(n.magpieId,n.body).catch(e=>notify(String(e)))]);
  if(link(n.source))options.push(["打开原文",()=>post("link",{url:link(n.source)})]);
  if(n.source)options.push(["复制来源",()=>copy(n.source)]);
  popup(e,[...options,...batchActions(rows).slice(-2)]);
}


function write(n,focus="title",ai=false,entry=null){
  if(sync.readOnly)return;
  const originalIdentity=identity;
  const d=$("write"),form=d.querySelector("form"),fields=["title","source","summary","tags","thought","body"];
  for(const name of fields)$(name+"Input").value=name==="tags"?n.tags.join("，"):n[name];
  $("bodyLabelText").textContent=n.audio?.length?"转写文字 · 可边听边改":"正文";
  // 复用阅读页的播放器，进入校对时保留进度，也避免再次从 NAS 读取整段录音。
  const recordings=$("writeRecordings"),reader=$("readerRecordings");
  const reuse=n.audio?.length&&reader?.dataset.name===n.name&&reader.dataset.version===(n.version||"");
  recordings.hidden=!n.audio?.length;
  document.querySelectorAll("audio").forEach(player=>player.pause());
  recordings.replaceChildren(...(reuse?reader.children:recordingPlayers(n)));
  d.onclose=()=>{
    editor.destroy();
    recordings.querySelectorAll("audio").forEach(player=>player.pause());
    if(reuse&&reader.isConnected)reader.replaceChildren(...recordings.children);
    else recordings.replaceChildren();
  };
  const files=[...n.images];
  const retained=()=>n.images.map((_,i)=>i).filter(i=>files.includes(n.images[i]));
  const added=()=>files.filter(file=>!n.images.includes(file));
  let original=n.magpieOriginal||"";
  let summaryPosition=n.summaryPosition;
  const values=()=>({
    ...Object.fromEntries(fields.map(name=>[name,$(name+"Input").value])),
    summaryPosition,magpieOriginal:original,originalCount:String(retained().length),
    retainedPhotos:JSON.stringify(retained()),addedPhotos:JSON.stringify(added())
  });
  const before=values(),initial=JSON.stringify(before),dir=directory();
  if(entry?.values.summaryPosition)summaryPosition=entry.values.summaryPosition;
  if(entry)for(const name of fields)$(name+"Input").value=entry.values[name]??before[name];
  if(entry?.values.magpieOriginal)original=entry.values.magpieOriginal;
  if(entry?.values.addedPhotos){
    try{
      const kept=JSON.parse(entry.values.retainedPhotos??before.retainedPhotos);
      const recovered=JSON.parse(entry.values.addedPhotos);
      if(!Array.isArray(kept)||kept.some((i,j)=>!Number.isInteger(i)||!n.images[i]||(j&&i<=kept[j-1]))||
        !Array.isArray(recovered)||recovered.length+kept.length>8||
        recovered.some(src=>typeof src!=="string"||!/^data:image\/(?:jpeg|png);base64,[a-zA-Z0-9+/]+=*$/.test(src)))throw Error();
      files.splice(0,files.length,...kept.map(i=>n.images[i]),...recovered);
    }catch{return notify("草稿图片损坏，已保留原草稿。");}
  }
  drafts.edit({...n,identity},values,entry?.id);
  const body=$("bodyInput"),fileInput=$("morePictures");
  const report=message=>{$("writeError").textContent=message;};
  async function addPictures(inputs){
    if(!inputs.length||form.inert)return;
    if(files.length+inputs.length>8)return report("每条最多 8 张图片。");
    report("");
    form.inert=$("writeSave").disabled=true;
    const batch=[];
    try{
      for(const input of inputs)batch.push(await readPhoto(input));
    }catch(error){report(error.message);return;}
    finally{form.inert=$("writeSave").disabled=false;}
    editor.insert(batch);
  }
  const editor=richEditor($("noteEditor"),body,{
    files,image:file=>attachmentImage(n,file),attach:addPictures,error:report
  });
  $("addPicture").onclick=()=>fileInput.click();
  fileInput.onchange=()=>{void addPictures([...fileInput.files]);fileInput.value="";};
  report("");
  $("keepEdit").disabled=false;
  const refreshEditor=()=>{editor.sync();drafts.changed();};
  $("mediaTools").onclick=()=>mediaTools(values(),files.length,async i=>{
    const file=files[i];
    return file.startsWith("data:")?file:desktop.readAttachment(n.name,file);
  },next=>{
    original=next.magpieOriginal||original;
    for(const name of ["title","summary","body","tags"])$(name+"Input").value=next[name];
    refreshEditor();
  },n.audio?.length?"voice":"index");
  $("organize").onclick=()=>organize(values(),position=>{if(position)summaryPosition=position;refreshEditor();});
  const close=async keep=>{
    if($("writeSave").disabled)return;
    form.inert=$("writeSave").disabled=$("keepEdit").disabled=true;
    try{
      if(keep)await drafts.keep();else await drafts.clear();
      d.close();
    }catch(error){$("writeError").textContent=String(error);}
    finally{form.inert=$("writeSave").disabled=$("keepEdit").disabled=false;}
  };
  $("keepEdit").onclick=()=>close(true);
  const back=()=>{
    if($("writeSave").disabled)return;
    if(!entry&&JSON.stringify(values())===initial)close(false);
    else {
      const keep=button("保留本机草稿",async()=>{$("command").close();await close(true);},"link");
      command("要放弃修改吗？","放弃后将删除本次编辑草稿，原笔记保持不变。",[keep],"放弃修改",()=>close(false));
    }
  };
  d.oncancel=e=>{e.preventDefault();back();};
  $("writeBack").onclick=back;
  form.onsubmit=async e=>{
    e.preventDefault();
    if($("writeSave").disabled)return;
    const data=values();
    if(!data.title.trim()||(!data.body.trim()&&!files.length&&!n.audio?.length)){$("writeError").textContent="请填写标题和正文。";return;}
    form.inert=$("writeSave").disabled=$("writeBack").disabled=$("organize").disabled=true;
    try{
      if(directory()!==dir||identity!==originalIdentity||sync.readOnly)throw Error("存储位置已变化，请先复制修改后的内容。");
      const changed=Object.fromEntries(Object.entries(data).filter(([k,v])=>v!==before[k]));
      if("tags" in changed)changed.tags=split(changed.tags);
      if(added().length||retained().length!==n.images.length){
        const raw=patchNote(n,{...changed,...(added().length?{images:added()}:{}),retainedImages:retained()});
        await manageNotes("edit",[{...item(n),raw}]);
      }else if(Object.keys(changed).length)await changeNotes([n],()=>changed);
      await drafts.clear();
      d.close();
    }catch(e){$("writeError").textContent=String(e);}
    finally{form.inert=$("writeSave").disabled=$("writeBack").disabled=$("organize").disabled=false;}
  };
  d.onkeydown=e=>{
    if(!e.isComposing&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="s"){
      e.preventDefault();if(!$("command").open&&!$("suggestion").open&&!document.querySelector(".media-tools[open]"))form.requestSubmit();
    }
  };
  d.showModal();
  const input=$(focus+"Input");
  if(focus==="body")editor.focus();
  else input.select();
  if(ai)$("organize").click();
}
function resumeEdit(entry){
  const {note:n,conflict}=resolveEdit(entry,{identity,notes,readOnly:sync.readOnly});
  if(!conflict)return write(n,"body",false,entry);
  const fields=["title","tags","summary","thought","source","body"];
  const panes=el("div",null,"compareDraft");
  for(const [label,values] of [["当前文件",n],["编辑草稿",entry.values]]){
    const section=el("div");section.append(el("b",label),el("pre",fields.map(k=>values[k]).filter(Boolean).join("\n\n")));
    panes.append(section);
  }
  command("原文件已变化","可对照后继续编辑。保存时，草稿中的同名字段将替换当前文件。",[panes],"用草稿继续编辑",()=>write(n,"body",false,entry));
}
let stopReading=()=>{};
const research=mountResearch({schedule:id=>reports.schedule(id),semantic,storage:desktop.research,notify,markdown,onHypothesis:(...args)=>feed.hypothesis(...args),reload:(repair=false)=>post("load",{repair}),openNote:name=>{
  const n=grouped.find(row=>row.name===name||row.replica===name);
  if(!n)return notify("原文已移动，请刷新后重试。");
  selected=n.name;reset();
}});
const reports=desktopReports({library,semantic,research,reload:()=>requestRefresh(),open:n=>{selected=n.name;reset();}});
const feed=mountFeed({createJobs:desktopJobs(storage.manage),research,notify,directory,reload:()=>post("load"),openSettings});
const drafts=mountDrafts({notify,resume:resumeEdit,page:research.page});
const tagsPage=research.page($("manage"),"管理标签");
tagsPage.content.append($("tagManager"));
$("tagManager").hidden=false;
const requestRefresh=backgroundRefresh(
  ()=>loading||library.reading||!menu.hidden||!!document.querySelector("dialog[open],.studyRunning,.researchWorkspace:not([hidden]) textarea")||
    feed.busy()||research.list().some(r=>r.busy||r.saving||r.feedLoading&&!r.feed&&!r.feedError),
  canApply=>post("load",{canApply})
);
const sync=mountSync({$,storage,command,notify,el,page:research.page,openStorage:()=>openSettings("storage"),load:()=>post("load"),requestRefresh,notes:()=>notes});
const search=mountSearch(q=>reset("all","",q),()=>({tags:[...filters],scope,folder,untagged,desc,titleSort}),{
  onAsk(question,filtered){
    if(searchTimer){clearTimeout(searchTimer);searchTimer=null;refresh();}
    if(loading||search.pending)return notify("正在查找原文，请稍后再试。");
    research.ask(question,checked.size?selectedNotes():filtered?visible:null,checked.size>0);
  },
  topics:()=>research.filterTopics(),refresh:()=>refresh(true),semantic,onMatches:()=>refresh(true,true),notify
});
decorate();
initLibraryI18n(() => { if (!loading) { list(); read(); } });
const layout=$("layout");
layout.value=preferences.layout();
layout.onchange=()=>{
  document.body.dataset.layout=layout.value;titleSort=0;
  preferences.setLayout(layout.value);
  refresh(true);
};
document.body.dataset.layout=layout.value;
$("stats").textContent="读取中…";
desktop.onClipsChanged(requestRefresh);
post("load");

function showImage(n,url){
  const d=el("dialog",null,"lightbox"),img=el("img");
  img.src=url;img.alt=n.title;
  const save=el("a","保存图片");save.href=url;save.download=url.startsWith("data:image/png")?"clip.png":"clip.jpg";
  const bar=el("header");
  bar.append(save,button("关闭",()=>d.close()));
  d.append(bar,img);d.onclose=()=>d.remove();
  img.onclick=()=>img.classList.toggle("full");
  document.body.append(d);d.showModal();
}
