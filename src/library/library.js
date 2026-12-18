import {marked} from "./vendor/marked.js";
const $=id=>document.getElementById(id);
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";

let revision=0;
async function post(cmd,data={}){
  try {
    if(cmd==="new") return await invoke("new_clip");
    if(cmd==="link") return await invoke("open_url",data);
    if(cmd==="tags"){
      await invoke("update_tags",{...data,dir:$("location").title});
      notify("标签已更新");
    }
    const id=++revision;
    const result=await invoke("load_library");
    if(id!==revision)return;
    $("location").title=$("location").textContent=result.dir;
    incoming=result.rows.map(parse);
    finish(result);
    if(result.errors.length)notify(result.errors.join("；"));
  } catch(error){notify(String(error));if(cmd==="tags")post("load");}
}
let local;
const dialog=$("locations");
function mode(){
  const value=$("mode").value;
  $("localRow").hidden=value==="nas";
  $("remote").hidden=value==="local";
  $("address").disabled=value==="local";
  $("connect").textContent=value==="local"?"保存":"验证并保存";
}
$("mode").onchange=mode;
$("storage").onclick=async()=>{
  try{
    const info=await invoke("storage_info");
    for(const k of ["mode","address","user"])$(k).value=info.prefs[k];
    local=info.prefs.local;
    $("localPath").textContent=info.local;
    $("password").placeholder=info.connected?"已连接，留空沿用当前密码":"";
    $("storageError").textContent="";
    mode();dialog.showModal();
  }catch(e){notify(String(e));}
};
$("pick").onclick=async()=>{
  try{
    const path=await invoke("choose_folder");
    if(path){local=path;$("localPath").textContent=path;}
  }catch(e){$("storageError").textContent=String(e);}
};
$("back").onclick=()=>dialog.close();
dialog.oncancel=e=>{if($("connect").disabled)e.preventDefault();};
dialog.onclose=()=>{$("password").value="";};
dialog.querySelector("form").onsubmit=async e=>{
  e.preventDefault();
  $("connect").disabled=$("back").disabled=true;
  $("storageError").textContent="正在检查保存位置…";
  const prefs={mode:$("mode").value,local,address:$("address").value.trim(),user:$("user").value.trim()};
  try{
    await invoke("configure_storage",{prefs,password:$("password").value});
    dialog.close();post("load");
  }catch(error){$("storageError").textContent=String(error);}
  finally{$("connect").disabled=$("back").disabled=false;}
};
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
let notes=[],visible=[],incoming=[],selected="",filters=new Set(),untagged=false,manage=false,desc=true;
let counts=new Map(),timer,words=[],limit=80;
const key=s=>s.normalize("NFKC").toLowerCase();
const split=s=>[...new Map(s.split(/[,，、\n]/).map(x=>x.trim().replace(/^#+/,"")).filter(Boolean).map(x=>[key(x),x])).values()];
function notify(s){
  clearTimeout(timer);$("message").textContent=s;$("message").hidden=false;
  timer=setTimeout(()=>$("message").hidden=true,4500);
}
function parse(row){
  const meta={};
  let body=row.raw.replace(/\r\n/g,"\n");
  if(body.startsWith("---\n")){
    const end=body.indexOf("\n---\n",3);
    if(end>=0){
      for(const line of body.slice(4,end).split("\n")){
        const m=/^(title|tags|created|app|source):\s*(.*)$/.exec(line);
        if(m)try{meta[m[1]]=JSON.parse(m[2]);}catch{meta[m[1]]=m[2];}
      }
      body=body.slice(end+5);
    }
  }
  body=body.trim();
  const match=/^(?:## 我的想法\n([\s\S]*?)\n+)?## 摘录(?:\n|$)/.exec(body);
  const thought=match?.[1]?.trim()||"";
  if(match)body=body.slice(match[0].length).trim();
  const title=String(meta.title||body.split("\n")[0].replace(/^#+\s*/,"").slice(0,90)||row.name.slice(row.name.indexOf(":")+1));
  const tags=split(String(meta.tags||""));
  const date=new Date(Date.parse(meta.created)||Date.parse(row.date));
  const source=String(meta.source||""),app=String(meta.app||"");
  const search=key([title,body,thought,source,app,...tags].join("\n"));
  return {name:row.name,version:row.version,title,body,thought,source,app,tags,date,search,raw:row.raw};
}
function link(raw){
  try{const u=new URL(raw);if(["http:","https:"].includes(u.protocol)&&!u.username&&!u.password)return u.href;}catch{}
  return "";
}
// 不挂载来自文件的 HTML，不自动请求远程图片。只复制可阅读的元素和网页链接。
function markdown(parent,raw){
  const tmp=document.createElement("template");
  try {tmp.innerHTML=marked.parse(raw,{breaks:true});}catch{parent.append(el("pre",raw));return;}
  const allowed=new Set("p h1 h2 h3 h4 h5 h6 br hr em i strong b code pre ul ol li del blockquote table thead tbody tr td th a s sup sub".split(" "));
  function copy(node,target){
    if(node.nodeType===3){target.append(node.data);return;}
    const name=node.localName;
    if(name==="img"){target.append(node.alt||"［图片］");return;}
    if(!allowed.has(name)){if(node.nodeType===1 && !["script","style"].includes(name))target.append(node.textContent);return;}
    const child=el(name);
    if(name==="a"){
      const url=link(node.getAttribute("href"));
      if(url){child.href=url;child.onclick=e=>{e.preventDefault();post("link",{url});};}
    }
    target.append(child);
    for(const sub of node.childNodes)copy(sub,child);
  }
  for(const n of tmp.content.childNodes)copy(n,parent);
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
function choose(tag){
  untagged=false;
  if(filters.has(tag))filters.delete(tag);else filters.add(tag);
  refresh();
}
function reset(only=false){
  filters.clear();untagged=only;$("query").value="";refresh();
}
function sidebar(){
  $("all").classList.toggle("active",!untagged&&!filters.size);
  $("none").classList.toggle("active",untagged);
  $("all").querySelector("small").textContent=notes.length;
  $("none").querySelector("small").textContent=notes.filter(n=>!n.tags.length).length;
  const box=$("filters");box.replaceChildren();
  for(const [id,t] of counts){
    const row=el("div");
    const pick=button("",()=>manage?edit(null,t):choose(id),filters.has(id)?"active":"");
    pick.title=t.label;pick.append(el("span","# "+t.label),el("small",t.total));
    row.append(pick);
    if(manage)row.append(button("⋯",()=>edit(null,t)));
    box.append(row);
  }
  if(!counts.size)box.append(el("small","打开摘录可添加标签"));
}
function refresh(preserve=false){
  words=key($("query").value.trim()).split(/\s+/).filter(Boolean);
  visible=notes.filter(n=>(!untagged||!n.tags.length)&&[...filters].every(id=>n.tags.some(t=>key(t)===id))&&words.every(w=>n.search.includes(w)));
  visible.sort((a,b)=>desc?b.date-a.date:a.date-b.date);
  if(!visible.some(n=>n.name===selected))selected=visible[0]?.name||"";
  $("stats").textContent=visible.length+" 条摘录"+(filters.size>1?" · 同时包含所选标签":"");
  sidebar();
  if(!preserve){limit=80;$("list").scrollTop=0;}
  list();read();
}
function list(){
  const box=$("list");const pos=box.scrollTop;box.replaceChildren();
  for(const n of visible.slice(0,limit)){
    const card=button("",()=>{
      selected=n.name;box.querySelector(".active")?.classList.remove("active");card.classList.add("active");read();
    },"card"+(n.name===selected?" active":""));
    const summary=(n.body||n.thought).replace(/\s+/g," ");
    const index=words.length?key(summary).indexOf(words[0]):-1;
    const start=Math.max(0,index-25);
    card.append(el("b",n.title),el("p",(start?"…":"")+summary.slice(start,start+155)),
      el("small",(n.name.startsWith("nas:")?"NAS · ":"本地 · ")+(isNaN(n.date)?"日期未知":n.date.toLocaleDateString("zh-CN"))+"  ·  "+(n.tags.map(t=>"#"+t).join(" ")||"未分类"),"ellipsis"));
    highlight(card);box.append(card);
  }
  if(visible.length>limit)box.append(button("加载更多",()=>{limit+=80;list();}));
  if(!visible.length)box.append(el("p",notes.length?"没有匹配的摘录":"按 Alt + Q 收藏第一条摘录","empty"));
  box.scrollTop=pos;
}
function read(){
  const n=visible.find(n=>n.name===selected);
  const view=$("view");view.replaceChildren();view.scrollTop=0;
  if(!n){if(notes.length)view.append(button("清空筛选和搜索",()=>reset()));return;}
  const root=el("div"),meta=el("div",null,"meta"),content=el("div",null,"read");
  const raw=button("查看原文",()=>{
    const show=raw.textContent==="查看原文";
    raw.textContent=show?"返回阅读":"查看原文";
    if(show)content.replaceChildren(el("pre",n.raw));else render();
  });
  meta.append(el("span",(isNaN(n.date)?"日期未知":n.date.toLocaleString("zh-CN",{dateStyle:"medium",timeStyle:"short"}))+(n.app?"  ·  "+n.app:"")),raw);
  root.append(meta,el("h1",n.title));
  if(n.source){
    const url=link(n.source);
    const source=url?button("↗ "+n.source,()=>post("link",{url}),"link ellipsis"):el("small",n.source);
    source.title=n.source;root.append(source);
  }
  const chips=el("div",null,"tags");
  for(const t of n.tags)chips.append(button("# "+t,()=>choose(key(t)),"tag"));
  const editBtn=button(n.tags.length?"编辑标签":"＋ 添加标签",()=>edit(n));editBtn.id="edit";chips.append(editBtn);
  root.append(chips,content);view.append(root);
  function render(){
    content.replaceChildren();
    if(n.thought){
      const aside=el("div",null,"thought");aside.append(el("b","我的想法"));markdown(aside,n.thought);content.append(aside);
    }
    markdown(content,n.body);highlight(content);
  }
  render();highlight(root.querySelector("h1"));
}
function edit(note,tag){
  const d=$("editor"),input=$("labels");
  const dir=$("location").title;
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
      const affected=notes.filter(n=>n.tags.some(t=>key(t)===key(tag.label)));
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
    if(dir!==$("location").title){d.close();notify("存储位置已变化，请刷新后重试。");return;}
    d.close();post("tags",{changes});
  }
  d.querySelector("form").onsubmit=e=>{e.preventDefault();save(false);};
  $("remove").onclick=()=>save(true);
  $("cancel").onclick=()=>d.close();
  d.showModal();input.select();
}
$("manage").onclick=()=>{manage=!manage;$("manage").textContent=manage?"完成":"管理";sidebar();};
$("all").onclick=()=>reset();
$("none").onclick=()=>reset(true);
$("order").onclick=()=>{desc=!desc;$("order").textContent=desc?"最新优先 ↓":"最早优先 ↑";refresh();};
$("new").onclick=()=>post("new");
$("reload").onclick=()=>post("load");
let searchTimer;
$("query").oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>refresh(),130);};
document.onkeydown=e=>{
  if(dialog.open||$("editor").open)return;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="f"){e.preventDefault();$("query").select();}
  if(e.key==="Escape")reset();
};
function finish(m){
      notes=incoming;const map=new Map();
      for(const n of notes)for(const t of n.tags){
        const id=key(t);
        if(!map.has(id))map.set(id,{label:t,total:0});
        map.get(id).total++;
      }
      counts=new Map([...map].sort((a,b)=>b[1].total-a[1].total||a[1].label.localeCompare(b[1].label,"zh-CN")));
      filters=new Set([...filters].filter(t=>counts.has(t)));
      refresh(true);
      if(m.skipped)notify("跳过 "+m.skipped+" 个无法读取或超过 4 MB 的文件。");
}
listen("clips-changed",()=>post("load"));
post("load");
