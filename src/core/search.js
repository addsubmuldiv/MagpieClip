import {key} from "../library/notes.js";
import {bodyKey,sourceKey} from "./identity.js";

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
  const byName=new Map();
  for(const row of rows){
    if(row.n.trash)continue;
    byName.set(row.n.name,row);
    if(row.n.replica)byName.set(row.n.replica,row);
  }
  return {notes,rows,postings,sites,sources,repeated,related,byName};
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
function field(index,name,v,topics){
  switch(name){
    case "tag":return r=>r.tags.includes(v.replace(/^#/,""));
    case "site":return r=>r.site===v||r.site.endsWith("."+v);
    case "source":return r=>r.source===v;
    case "folder":return r=>key(r.n.folder)===v;
    case "location":if(v==="local"||v==="nas")return r=>r.n.folder.startsWith(v+":");break;
    case "topic":if(v){
      const names=new Set(topics?.find(t=>key(t.id)===v)?.names);
      return r=>names.has(r.n.name);
    }break;
    case "type":
      if(v==="image")return r=>!!r.n.image;
      if(v==="audio")return r=>!!r.n.audio?.length;
      if(v==="link")return r=>/^https?:\/\//i.test(r.n.source);
      if(v==="plain")return r=>!r.n.image&&!r.n.audio?.length&&!r.n.source;
      if(v==="text")return r=>!!r.n.body.trim();
      break;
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

function tokens(query){
  return query.match(/(?:"(?:\\.|[^"\\])*"|[^"\s])+/gu)||[];
}
function unquote(part){
  return part.replace(/"((?:\\.|[^"\\])*)"/gu,(_,s)=>s.replace(/\\(["\\])/g,"$1"));
}
export function queryIndex(index,query,topics=[],lookup){
  const filters=[],terms=[];
  let groups;
  for(const token of tokens(key(query))){
    const neg=/^-[^-]/.test(token),part=neg?token.slice(1):token;
    const value=unquote(part);
    if(!value)continue;
    const colon=value.indexOf(":");
    const test=colon>0&&!part.startsWith('"')&&field(index,value.slice(0,colon),value.slice(colon+1),topics);
    if(test){
      filters.push(r=>test(r)!==neg);
      if(!neg&&value==="is:duplicate")groups=index.repeated;
      if(!neg&&value==="is:related")groups=index.related;
    }else if(neg)filters.push(r=>!r.text.includes(value));
    else terms.push({value,fuzzy:part===value&&/^[a-z]{5,48}$/.test(value),
      natural:part===value&&!/^--|[_/:=+#@.]/.test(value)});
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
  // 引号、代码参数和查重分组保留原有匹配规则。语义补充只放宽正向关键词。
  const words=terms.map(t=>t.value),similar=new Map();
  const text=!groups&&terms.every(t=>t.natural)?words.join(" "):"";
  for(const hit of lookup?.(text)||[]){
    const row=index.byName.get(hit.name);
    if(!text||!row||hit.version!==row.n.version||scores.has(row.n)||!filters.every(f=>f(row)))continue;
    if(hit.score>(similar.get(row.n)?.score??0))similar.set(row.n,hit);
  }
  return {
    words,similar,
    matches:n=>scores.has(n)||similar.has(n),
    compare:(a,b)=>(groups?groups.get(a).localeCompare(groups.get(b)):0)||
      Number(scores.has(b))-Number(scores.has(a))||
      (scores.has(a)?scores.get(b)-scores.get(a):similar.get(b).score-similar.get(a).score)
  };
}

// 每次只保留当前查询。更换快照、切到全文或清空搜索时，旧请求即使晚到也不能更新界面。
export function semanticSearch(client,refresh,display){
  let current;
  const waiting=()=>!!current?.text&&!current.hits&&["indexing","ready"].includes(client.status().phase);
  function run(){
    const state=client.status(),request=current;
    if(state.phase==="ready"&&request?.text&&!request.started){
      request.started=true;
      client.search(request.text).then(hits=>finish(hits,false),()=>finish([],true));
      function finish(hits,failed){
        if(current!==request)return;
        request.hits=hits;request.failed=failed;
        refresh();
      }
    }
    display(state,request?.failed);
  }
  client.subscribe(()=>{
    run();
    // 若索引未建成就失败，尚无 search 请求能结束等待状态。
    if(client.status().phase==="error"&&current?.text&&!current.started)refresh();
  });
  return {
    get pending(){return waiting();},
    clear(){current=undefined;},
    lookup(text){
      if(current?.text!==text)current={text};
      run();
      return current.hits||[];
    }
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

// 保存与筛选沿用原来的查询格式。界面只拆出能识别的条件，保留引号、排除词和代码参数。
export function splitQuery(text){
  const terms=[],filters=[];
  for(const raw of tokens(text)){
    const neg=raw.startsWith("-"),part=neg?raw.slice(1):raw,colon=part.indexOf(":");
    const name=key(part.slice(0,colon)),value=unquote(part.slice(colon+1));
    if(colon>0&&field(null,name,key(value)))filters.push({raw,name,value,neg});
    else terms.push(raw);
  }
  return {keywords:terms.join(" "),filters};
}

// 相同查询在宿主侧只需提供界面选择。未指定位置时合并副本，明确位置或课题时按原文件查找。
export function searchNotes(snapshot,query,{scope="all",folder="",tags=[],untagged=false,desc=true,titleSort=0}={},
    {previous,topics=[],lookup,onIndex}={}){
  const notes=folder||/(?:^|\s)-?(?:folder|location|topic):/i.test(query)?snapshot.notes:snapshot.grouped;
  const index=previous?.notes===notes?previous:buildIndex(notes);
  if(index!==previous)onIndex?.(index);
  const trash=scope==="trash";
  const result=queryIndex(index,query,topics,lookup);
  const visible=notes.filter(n=>!!n.trash===trash&&(!folder||n.folder===folder)&&
    (scope!=="favorites"||n.favorite)&&(scope!=="pictures"||n.image)&&(scope!=="later"||n.later)&&
    (!untagged||!n.tags.length)&&tags.every(id=>n.tags.some(t=>key(t)===key(id)))&&result.matches(n));
  visible.sort((a,b)=>result.compare(a,b)||(trash?0:Number(b.pinned)-Number(a.pinned))||
    (titleSort&&titleSort*a.title.localeCompare(b.title,"zh-CN"))||
    (desc?1:-1)*((b.trash?.deletedAt||b.date)-(a.trash?.deletedAt||a.date)));
  return {index,visible,words:result.words,similar:result.similar};
}
