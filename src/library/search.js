import {key} from "./notes.js";
import {bodyKey,sourceKey,cacheIdentities} from "../clip/identity.js";

// 中文、英文和代码共用相邻双字符倒排表。压缩到 16 位只会增加候选，命中后仍核对原文。
// 内存索引随知识库快照重建，避免在客户端持久化 NAS 正文或附件。
function pair(s,i) { return (s.charCodeAt(i-1)*257+s.charCodeAt(i)) & 65535; }
function addGroup(groups,value,n){
  if(!value)return;
  if(!groups.has(value))groups.set(value,[]);
  groups.get(value).push(n);
}
function category(n){
  try {return new URL(n.source).hostname.toLowerCase() || n.app || "其他"; }
  catch {return n.app || (n.source?"其他":"无来源");}
}
export function buildIndex(notes){
  const postings=[],last=new Uint32Array(65536);
  const sites=new Map(),sources=new Map(),duplicates=new Map(),images=new Map();
  const rows=notes.map((n,i)=>{
    const text=n.search;
    for(let j=1;j<text.length;j++){
      const id=pair(text,j);
      if(last[id]===i+1)continue;
      (postings[id]??=[]).push(i);
      last[id]=i+1;
    }
    const site=category(n),source=sourceKey(n.source);
    if(!n.trash){
      addGroup(sites,site,n);
      addGroup(sources,source,n);
      if(n.image)for(const file of new Set(n.images))addGroup(images,file,n);
      else addGroup(duplicates,bodyKey(n.body),n);
    }
    return {n,text,title:key(n.title),tags:n.tags.map(key),site:key(site),source:key(source)};
  });
  const repeated=new Map(),related=new Map();
  for(const groups of [duplicates,images,sources]){
    const target=groups===sources?related:repeated;
    for(const group of groups.values())if(group.length>1)for(const n of group)target.set(n,group[0].name);
  }
  return {notes,rows,postings,sites,sources,repeated,related};
}

// 英文单词容忍一次增删、替换或相邻换位；引号中的短语和代码参数仍然精确匹配。
function near(a,b){
  if(Math.abs(a.length-b.length)>1)return false;
  let i=0;
  while(i<a.length&&a[i]===b[i])i++;
  if(a.length!==b.length)return a.length>b.length?a.slice(i+1)===b.slice(i):b.slice(i+1)===a.slice(i);
  return a.slice(i+1)===b.slice(i+1)||
    (a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2)===b.slice(i+2));
}
function field(index,name,v){
  switch(name){
    case "tag":return r=>r.tags.includes(v.replace(/^#/,""));
    case "site":return r=>r.site===v||r.site.endsWith("."+v);
    case "source":return r=>r.source===v;
    case "folder":return r=>key(r.n.folder)===v;
    case "type":if(v==="image")return r=>!!r.n.image;break;
    case "is":switch(v){
      case "favorite":case "later":case "read":case "pinned":return r=>!!r.n[v];
      case "unread":return r=>!r.n.read;
      case "untagged":return r=>!r.tags.length;
      case "thought":return r=>!!r.n.thought.trim();
      case "duplicate":return r=>index.repeated.has(r.n);
      case "related":return r=>index.related.has(r.n);
    }break;
    case "after":case "before":{
      if(!/^\d{4}-\d\d-\d\d$/.test(v))break;
      const time=Date.parse(v+"T00:00:00");
      return r=>name==="after"?r.n.date>=time:r.n.date<time;
    }
    case "days":if(/^\d+$/.test(v)){
      const start=new Date();
      start.setHours(0,0,0,0);
      start.setDate(start.getDate()+1-Number(v));
      return r=>r.n.date>=start;
    }
  }
}

export function queryIndex(index,query){
  const filters=[],terms=[];
  let groups;
  for(const token of key(query).match(/(?:"(?:\\.|[^"\\])*"|[^"\s])+/gu)||[]){
    const neg=/^-[^-]/.test(token),part=neg?token.slice(1):token;
    const value=part.replace(/"((?:\\.|[^"\\])*)"/gu,(_,s)=>s.replace(/\\(["\\])/g,"$1"));
    if(!value)continue;
    const colon=value.indexOf(":");
    const test=colon>0&&!part.startsWith('"')&&field(index,value.slice(0,colon),value.slice(colon+1));
    if(test){
      filters.push(r=>test(r)!==neg);
      if(!neg&&value==="is:duplicate")groups=index.repeated;
      if(!neg&&value==="is:related")groups=index.related;
    }else if(neg)filters.push(r=>!r.text.includes(value));
    else terms.push({value,fuzzy:part===value&&/^[a-z]{5,48}$/.test(value)});
  }
  // 与最稀疏的倒排表求交。一次相邻换位至多破坏三个相邻对。
  let candidates;
  for(const {value,fuzzy} of terms){
    if(value.length<2)continue;
    const lists=[];
    for(let i=1;i<value.length;i++)lists.push(index.postings[pair(value,i)]||[]);
    lists.sort((a,b)=>a.length-b.length);
    const ids=fuzzy?new Set(lists.slice(0,4).flat()):new Set(lists[0]);
    if(candidates)for(const id of ids)if(!candidates.has(id))ids.delete(id);
    candidates=ids;
    if(!ids.size)break;
  }
  const scores=new Map();
  function evaluate(row){
    if(!filters.every(f=>f(row)))return;
    let score=0;
    for(const {value,fuzzy} of terms){
      if(row.text.includes(value)){
        score+=row.title===value?20:row.title.includes(value)?12:row.tags.includes(value)?9:6;
      }else{
        if(!fuzzy)return;
        let found=false;
        for(const match of row.text.matchAll(/[a-z]+/g)){
          if(near(value,match[0])){found=true;break;}
        }
        if(!found)return;
        score++;
      }
    }
    scores.set(row.n,score);
  }
  if(candidates)for(const id of candidates)evaluate(index.rows[id]);
  else index.rows.forEach(evaluate);
  return {
    words:terms.map(t=>t.value),
    matches:n=>scores.has(n),
    compare:(a,b)=>(groups?groups.get(a).localeCompare(groups.get(b)):0)||scores.get(b)-scores.get(a)
  };
}

export function savedQuery(query,{scope,folder,tags=[],untagged}={}){
  const parts=[query.trim()];
  if(folder)parts.push("folder:"+JSON.stringify(folder));
  if(untagged)parts.push("is:untagged");
  if(scope==="pictures")parts.push("type:image");
  if(scope==="favorites")parts.push("is:favorite");
  if(["later","unread","read"].includes(scope))parts.push("is:"+scope);
  for(const t of tags)parts.push("tag:"+JSON.stringify(t));
  return parts.filter(Boolean).join(" ");
}

const storage="magpieclip.collections.v1";
function node(tag,text=""){
  const el=document.createElement(tag);
  el.textContent=text;
  return el;
}
function button(label,click){
  const el=node("button",label);
  el.type="button";
  el.onclick=click;
  return el;
}
export function mountSearch(apply,current=()=>({})){
  const root=document.getElementById("smart"),query=document.getElementById("query");
  const heading=node("section"),list=node("div"),pick=node("select");
  list.className="collections";
  const group=node("div"),toggle=button("智能集合",()=>{});
  group.id="collectionGroup";
  toggle.setAttribute("aria-controls",group.id);
  toggle.setAttribute("aria-expanded","true");
  heading.append(toggle);
  pick.setAttribute("aria-label","按来源或重复内容筛选");
  let index,collection=[];
  try{
    const data=JSON.parse(localStorage.getItem(storage));
    if(Array.isArray(data))collection=data.filter(x=>typeof x?.name==="string"&&typeof x.query==="string");
  }catch{/* 存储不可用时仍可搜索 */}
  const help=node("dialog");
  help.id="searchHelp";
  help.innerHTML='<h2>搜索与智能集合</h2><p>多个条件用空格分开，结果需同时满足。保存后，符合条件的新摘录会自动加入。</p><div></div><footer></footer>';
  const examples=[
    ["tag:论文 site:github.com","标签与网站"],['"多卡训练" -安装',"精确短语和排除词"],
    ["is:unread days:30","近 30 天未读"],["is:thought","有个人想法"],["type:image","图片与识别文字"],
    ["is:later","稍后阅读"],["after:2026-01-01 before:2026-02-01","按日期范围"],
    ["is:duplicate","相同正文或相同图片"],["is:related","相同原文链接或来源名称"]
  ];
  for(const [q,title] of examples){
    const b=button(title,()=>{help.close();apply(q);query.focus();});
    b.append(node("small",q));
    help.querySelector("div").append(b);
  }
  help.querySelector("footer").append(button("关闭",()=>help.close()));
  const hint=button("?",()=>help.showModal());
  hint.title="查看搜索示例";
  hint.setAttribute("aria-label",hint.title);
  const filter=button("筛选",()=>{
    const d=node("dialog");d.id="visualFilters";
    const form=node("form");
    form.append(node("h2","筛选摘录"),node("p","将所选条件加入当前搜索，可修改搜索框中的条件。"));
    const values=[];
    function select(label,options){
      const field=node("label",label),picker=node("select");
      picker.append(new Option("不限",""));
      for(const [title,value] of options)picker.append(new Option(title,value));
      field.append(picker);form.append(field);values.push(picker);
    }
    select("时间",[["今天","days:1"],["最近 7 天","days:7"],["最近 30 天","days:30"],["最近 90 天","days:90"]]);
    select("状态",[["未读","is:unread"],["已读","is:read"],["收藏","is:favorite"],["置顶","is:pinned"],["稍后阅读","is:later"]]);
    select("内容",[["含图片","type:image"],["有个人想法","is:thought"],["重复内容","is:duplicate"],["同源摘录","is:related"]]);
    const tags=new Set((index?.notes||[]).filter(n=>!n.trash).flatMap(n=>n.tags));
    select("标签",Array.from(tags,t=>[t,"tag:"+JSON.stringify(t)]));
    select("来源",Array.from(index?.sites.keys()||[],s=>[s,"site:"+JSON.stringify(s)]));
    const actions=node("footer"),submit=node("button","应用筛选");
    submit.className="primary";
    actions.append(button("取消",()=>d.close()),submit);form.append(actions);d.append(form);
    form.onsubmit=e=>{
      e.preventDefault();d.close();
      query.value=[query.value.trim(),...values.map(v=>v.value)].filter(Boolean).join(" ");
      query.dispatchEvent(new Event("input"));query.focus();
    };
    d.onclose=()=>d.remove();
    document.body.append(d);d.showModal();
  });
  query.parentElement.append(filter,hint);
  query.parentElement.classList.add("smart-query");
  const dialog=node("dialog");
  dialog.id="collectionEditor";
  dialog.innerHTML='<form><h2>智能集合</h2><label>名称<input required maxlength="60" placeholder="例如 近期论文"></label><label>搜索条件<input required placeholder="例如 tag:论文 days:30"></label><small>保存到此设备。移除集合不会删除摘录。</small><p role="alert"></p><footer><button class="danger" type="button">移除集合</button><button type="button">取消</button><button class="primary">保存</button></footer></form>';
  document.body.append(help,dialog);
  const [name,rule]=dialog.querySelectorAll("input"),[remove,cancel]=dialog.querySelectorAll("button");
  const error=dialog.querySelector("p");
  cancel.onclick=()=>dialog.close();
  function edit(old){
    name.value=old?.name||"";
    rule.value=old?.query??savedQuery(query.value,current());
    remove.hidden=!old;
    error.textContent="";
    function save(next){
      try{localStorage.setItem(storage,JSON.stringify(next));}
      catch{error.textContent="无法保存集合，请检查此设备的可用空间。";return false;}
      collection=next;
      dialog.close();
      draw();
      return true;
    }
    remove.onclick=()=>{if(save(collection.filter(x=>x!==old)))query.dispatchEvent(new Event("input"));};
    dialog.querySelector("form").onsubmit=e=>{
      e.preventDefault();
      const item={name:name.value.trim(),query:rule.value.trim()};
      if(!item.name||!item.query){error.textContent="请填写名称和搜索条件。";return;}
      if(collection.some(x=>x!==old&&x.name===item.name)){error.textContent="名称已使用，请换一个。";return;}
      if(save(old?collection.map(x=>x===old?item:x):[...collection,item]))apply(item.query);
    };
    dialog.showModal();
    name.focus();
  }
  function draw(){
    list.replaceChildren();
    for(const item of collection){
      const row=node("div"),open=button(item.name,()=>apply(item.query)),more=button("⋯",()=>edit(item));
      more.setAttribute("aria-label","编辑集合 "+item.name);
      open.title=item.query;
      row.append(open,more);
      list.append(row);
    }
  }
  heading.append(button("＋ 保存",()=>edit()));
  group.append(pick,list);root.append(heading,group);
  draw();
  pick.onchange=()=>{if(pick.value)apply(pick.value);};
  function sources(){
    pick.replaceChildren(new Option("来源与查重…",""),
      new Option("重复内容 · "+index.repeated.size,"is:duplicate"),
      new Option("同源摘录 · "+index.related.size,"is:related"));
    for(const [title,map,fieldName] of [["网站与应用",index.sites,"site"],["同一篇原文",index.sources,"source"]]){
      const group=node("optgroup");
      group.label=title;
      for(const [value,rows] of [...map].sort((a,b)=>b[1].length-a[1].length)){
        if(fieldName==="source"&&rows.length<2)continue;
        const option=new Option(value+" · "+rows.length,fieldName+":"+JSON.stringify(value));
        group.append(option);
      }
      if(group.children.length)pick.append(group);
    }
  }
  return {run(notes,text){
    if(index?.notes!==notes){
      index=buildIndex(notes);
      sources();
      cacheIdentities(notes.filter(n=>!n.trash)).catch(()=>{});
    }
    pick.value=text;
    if(pick.selectedIndex<0)pick.selectedIndex=0;
    const state=current();
    const active=state.scope==="all"&&!state.tags?.length?collection.findIndex(c=>c.query===text):-1;
    for(const [i,row] of Array.from(list.children).entries())row.firstChild.classList.toggle("active",i===active);
    return queryIndex(index,text);
  }};
}
