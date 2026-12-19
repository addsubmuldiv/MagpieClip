import {key} from "./notes.js";
import {bodyKey,sourceKey,cacheIdentities} from "../clip/identity.js";
import {orderNav,arrangeNav} from "./nav-order.js";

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
function joinQuery(keywords,filters){
  return [keywords.trim(),...filters.map(f=>f.raw)].filter(Boolean).join(" ");
}
const flags={
  "is:unread":"未读","is:read":"已读","is:favorite":"收藏","is:later":"稍后阅读","is:pinned":"置顶",
  "type:text":"有正文","type:image":"含图片","is:thought":"有个人想法","is:untagged":"无标签",
  "is:duplicate":"重复内容","is:related":"同源摘录","location:local":"本地","location:nas":"NAS"
};
function describe({name,value,neg},topics){
  let title=flags[name+":"+key(value)];
  switch(name){
    case "days":title=value==="1"?"今天":"近 "+value+" 天";break;
    case "after":title="从 "+value+" 起";break;
    case "before":title="截至 "+shiftDay(value,-1);break;
    case "site":title="来源 · "+value;break;
    case "source":title="原文 · "+value;break;
    case "tag":title="# "+value;break;
    case "folder":title=value.replace(/^local:/,"本地 / ").replace(/^nas:/,"NAS / ");break;
    case "topic":title="课题 · "+(topics.find(t=>key(t.id)===key(value))?.title||"暂不可用");break;
  }
  return (neg?"排除 ":"")+title;
}
function drawChips(box,filters,topics,remove){
  box.replaceChildren();
  for(const f of filters){
    const label=describe(f,topics),b=button("",()=>remove(f));
    b.append(node("span",label),node("span","×"));
    b.title=label;b.setAttribute("aria-label","移除筛选 "+label);
    box.append(b);
  }
}
// 日期输入为含首尾的自然日，before 沿用早期查询的开区间。按日历运算，避免夏令时偏移。
function shiftDay(value,days){
  const date=new Date(value+"T00:00:00Z");
  date.setUTCDate(date.getUTCDate()+days);
  return Number.isNaN(date.valueOf())?"":date.toISOString().slice(0,10);
}
function filterForm(form,text,index,topics){
  const parts=splitQuery(text);
  const terms=node("input");terms.type="search";terms.value=parts.keywords;terms.placeholder="搜索关键词（可留空）";
  terms.setAttribute("aria-label","搜索关键词");
  const fields=node("div"),chips=node("div"),clear=button("清空条件",()=>{parts.filters=[];render();});
  chips.className="query-chips";fields.className="search-fields";
  form.append(terms,chips,fields);
  function set(raw,replace=[]){
    parts.filters=parts.filters.filter(f=>f.neg||!replace.includes(f.name));
    if(raw)parts.filters.push(...splitQuery(raw).filters);
    render();
  }
  function remove(f){parts.filters=parts.filters.filter(x=>x!==f);render();}
  function select(label,options,empty){
    const row=node("label",label),picker=node("select");
    picker.append(new Option(empty||"不限",""));
    for(const [value,title] of options)picker.append(new Option(title,value));
    row.append(picker);fields.append(row);
    return picker;
  }
  function render(){
    fields.replaceChildren();
    const positive=parts.filters.filter(f=>!f.neg);
    const value=name=>positive.find(f=>f.name===name)?.value;
    const time=select("时间",[["1","今天"],["7","近 7 天"],["30","近 30 天"],["90","近 90 天"],["custom","自定义日期"]]);
    const days=value("days");
    if(days&&!Array.from(time.options).some(o=>o.value===days))time.append(new Option("近 "+days+" 天",days));
    time.value=days||(value("after")||value("before")?"custom":"");
    const dates=node("div");dates.className="date-range";
    const from=node("input"),to=node("input");
    from.type=to.type="date";from.max=to.max="9999-12-30";
    from.setAttribute("aria-label","开始日期");to.setAttribute("aria-label","结束日期（含当天）");
    from.value=value("after")||"";to.value=value("before")?shiftDay(value("before"),-1):"";
    dates.append(from,node("small","至"),to);fields.append(dates);
    dates.hidden=time.value!=="custom";
    const replaceRange=["days","after","before"];
    time.onchange=()=>{
      if(time.value==="custom"){
        parts.filters=parts.filters.filter(f=>f.neg||!replaceRange.includes(f.name));
        updateChips();
        dates.hidden=false;from.focus();return;
      }
      set(time.value?"days:"+time.value:"",replaceRange);
    };
    from.onchange=to.onchange=()=>{
      to.setCustomValidity(from.value&&to.value&&from.value>to.value?"结束日期不能早于开始日期。":"");
      const range=[from.value&&"after:"+from.value,to.value&&"before:"+shiftDay(to.value,1)];
      parts.filters=parts.filters.filter(f=>f.neg||!replaceRange.includes(f.name));
      parts.filters.push(...splitQuery(range.filter(Boolean).join(" ")).filters);
      updateChips();
    };
    function options(name,items){
      const row=node("div"),group=node("div");row.append(node("span",name),group);
      for(const raw of items){
        const [fieldName,fieldValue]=raw.split(":");
        const active=positive.find(f=>f.name===fieldName&&key(f.value)===fieldValue);
        const control=button(flags[raw],()=>{
          if(active)return remove(active);
          const opposite=raw==="is:read"?"unread":raw==="is:unread"?"read":"";
          if(opposite)parts.filters=parts.filters.filter(f=>f.neg||f.name!=="is"||key(f.value)!==opposite);
          set(raw,fieldName==="location"?["location"]:[]);
        });
        control.setAttribute("aria-pressed",String(!!active));
        group.append(control);
      }
      fields.append(row);
    }
    options("状态",["is:unread","is:read","is:favorite","is:later","is:pinned"]);
    options("内容",["type:text","type:image","is:thought","is:untagged"]);
    function add(name,label,items){
      const options=items.filter(([v])=>!positive.some(f=>f.name===name&&key(f.value)===key(v)));
      if(!items.length)return;
      const picker=select(label,options,"添加"+label+"…");
      picker.disabled=!options.length;
      picker.onchange=()=>{if(picker.value)set(name+":"+JSON.stringify(picker.value));};
    }
    add("topic","课题",topics.map(t=>[t.id,t.title]));
    const tags=new Set(index.notes.filter(n=>!n.trash).flatMap(n=>n.tags));
    add("tag","标签",[...tags].sort((a,b)=>a.localeCompare(b,"zh-CN")).map(t=>[t,t]));
    const byCount=([,a],[,b])=>b.length-a.length;
    for(const [name,label,map] of [["site","来源",index.sites],["source","同一原文",index.sources]]){
      const options=[...map].filter(([,rows])=>name==="site"||rows.length>1).sort(byCount)
        .map(([v,rows])=>[v,v+" · "+rows.length]);
      if(!options.length)continue;
      const picker=select(label,options);
      picker.value=options.find(([v])=>key(v)===key(value(name)||""))?.[0]||"";
      picker.onchange=()=>set(picker.value?name+":"+JSON.stringify(picker.value):"",[name]);
    }
    options("位置",["location:local","location:nas"]);
    options("查重",["is:duplicate","is:related"]);
    updateChips();
  }
  function updateChips(){
    drawChips(chips,parts.filters,topics,remove);
    clear.disabled=!parts.filters.length;
  }
  render();
  return {fields,clear,read:()=>joinQuery(terms.value,parts.filters)};
}
export function mountSearch(apply,current=()=>({}),{topics=()=>[],refresh,notify,semantic,onMatches,onAsk}={}){
  const root=document.getElementById("smart"),query=document.getElementById("query");
  const heading=node("section"),list=node("div"),toggle=button("常用搜索",null);
  list.id="collectionGroup";list.className="collections";
  toggle.setAttribute("aria-controls",list.id);
  heading.append(toggle);root.append(heading,list);
  let index,collection=[],conditions=[];
  const text=()=>joinQuery(query.value,conditions);
  const fullQuery=()=>savedQuery(text(),current());
  function modePicker(value){
    const select=node("select");
    select.className="search-mode";
    select.setAttribute("aria-label","搜索方式");
    select.append(new Option("智能","smart"),new Option("全文","full"));
    select.value=value==="smart"?"smart":"full";
    select.title="智能搜索优先显示关键词匹配，再补充意思相近的摘录。全文搜索只按关键词查找。";
    return select;
  }
  const mode=modePicker("smart"),progress=node("small");
  mode.onchange=()=>{refresh();query.focus();};
  progress.setAttribute("role","status");
  progress.hidden=true;
  const smart=semanticSearch(semantic,onMatches,({phase,done,total},failed)=>{
    const message=mode.disabled||mode.value!=="smart"?"":phase==="indexing"?
      "正在准备智能搜索 "+done+" / "+total+"，可先搜全文":
      phase==="error"||failed?"智能搜索暂不可用，已改用全文搜索":"";
    if(progress.textContent!==message)progress.textContent=message;
    progress.hidden=!message;
  });
  query.addEventListener("input",smart.clear);
  function set(value){
    const parts=splitQuery(value);
    query.value=parts.keywords;conditions=parts.filters;
  }
  try{
    const data=JSON.parse(localStorage.getItem(storage));
    if(Array.isArray(data))collection=data.filter(x=>typeof x?.name==="string"&&typeof x.query==="string")
      .map(x=>({...x,id:x.id||"legacy:"+x.name}));
  }catch{/* 存储不可用时仍可搜索 */}
  function showFilters(old,saveAs=false){
    if(!index)return;
    const d=node("dialog"),form=node("form");
    d.id=saveAs?"collectionEditor":"visualFilters";
    form.append(node("h2",old?"编辑常用搜索":saveAs?"保存为常用搜索":"筛选摘录"));
    const name=node("input"),error=node("p");
    const picker=modePicker(old?old.mode:mode.value);
    if(saveAs){
      name.required=true;name.maxLength=60;name.placeholder="例如 近期论文";name.value=old?.name||"";
      const label=node("label","名称");label.append(name);form.append(label);
      const method=node("label","搜索方式 ");method.append(picker);form.append(method);
      form.append(node("small","保存在此设备。新摘录符合条件时会自动显示。"));
    }
    const filters=filterForm(form,old?.query??fullQuery(),index,topics());
    const help=node("details");
    help.append(node("summary","高级搜索示例"),node("small",'用空格组合多个条件。例如「"多卡训练" -安装」查找完整短语并排除含有“安装”的内容。输入 tag:论文 site:github.com 可以同时限制标签和来源。'));
    if(saveAs&&!old){
      const more=node("details");
      more.append(node("summary","调整筛选"),filters.fields);
      form.append(more);
    }else form.append(help);
    const actions=node("footer"),submit=node("button",saveAs?"保存":"应用筛选");
    submit.className="primary";error.setAttribute("role","alert");
    function persist(next){
      try{localStorage.setItem(storage,JSON.stringify(next));}
      catch{error.textContent="无法保存，请检查此设备的可用空间。";return false;}
      collection=next;d.close();draw();return true;
    }
    if(old){
      const remove=button("移除",()=>{
        if(remove.dataset.confirm){
          if(persist(collection.filter(x=>x!==old)))refresh();
        }else{
          remove.dataset.confirm="1";remove.textContent="确认移除";
          error.textContent="只移除常用搜索，已保存的摘录不受影响。";
        }
      });
      remove.className="danger";actions.append(remove);
    }
    if(!saveAs||old)actions.append(filters.clear);
    actions.append(button("取消",()=>d.close()),submit);
    form.append(error,actions);d.append(form);
    form.onsubmit=e=>{
      e.preventDefault();
      const q=filters.read();
      if(saveAs){
        const item={id:old?.id||crypto.getRandomValues(new Uint32Array(4)).join("-"),name:name.value.trim(),query:q,mode:picker.value};
        if(!item.name||!q){error.textContent="请填写名称，并输入关键词或选择筛选条件。";return;}
        if(collection.some(x=>x!==old&&x.name===item.name)){error.textContent="名称已使用，请换一个。";return;}
        if(!persist(old?collection.map(x=>x===old?item:x):[...collection,item]))return;
        mode.value=item.mode;
        if(list.hidden)toggle.click();
        notify?.("已保存到常用搜索");
      }else d.close();
      if(current().scope==="trash"&&!saveAs){set(q);refresh();}
      else apply(q);
      query.focus();
    };
    d.onclose=()=>d.remove();
    document.body.append(d);d.showModal();
  }
  const filter=button("筛选",()=>showFilters());
  query.parentElement.append(mode,filter);
  query.parentElement.classList.add("smart-query");
  const bar=node("div"),chips=node("div"),save=button("保存为常用搜索",()=>showFilters(null,true));
  bar.className="search-options";chips.className="query-chips";bar.hidden=true;
  const ask=button("问知识库",()=>onAsk(splitQuery(text()).keywords,!!fullQuery()));
  ask.className="ask-results";
  ask.title="先在本机选择原文，确认后才发送给 AI";
  bar.append(chips,ask,save);query.parentElement.after(progress,bar);
  function showSelection(count){
    ask.textContent=count?"问选中资料":fullQuery()?"基于结果提问":"问知识库";
    ask.setAttribute("aria-label",ask.textContent);
  }
  function updateActive(){
    const q=fullQuery();
    const active=current().scope!=="trash"&&collection.find(item=>{
      const {keywords,filters}=splitQuery(item.query);
      return joinQuery(keywords,filters)===q&&(!keywords||(item.mode||"full")===mode.value);
    });
    save.hidden=!q||!!active||current().scope==="trash";
    ask.hidden=!onAsk||current().scope==="trash";
    showSelection(0);
    bar.hidden=!chips.childElementCount&&ask.hidden&&save.hidden;
    for(const row of list.children)row.firstChild.classList.toggle("active",row.dataset.id===active?.id);
  }
  function draw(){
    list.replaceChildren();root.hidden=!collection.length;
    for(const item of orderNav(collection,"searches")){
      const row=node("div"),open=button(item.name,()=>{
        mode.value=item.mode==="smart"?"smart":"full";
        apply(item.query);
      }),more=button("⋯",()=>showFilters(item,true));
      row.dataset.id=item.id;
      more.setAttribute("aria-label","编辑常用搜索 "+item.name);
      open.title=item.name;
      const pin=arrangeNav(row,{id:item.id,key:"searches",redraw:draw,label:item.name});
      row.append(open,pin,more);list.append(row);
    }
    updateActive();
  }
  draw();
  window.addEventListener("research-updated",()=>{if(/(?:^|\s)-?topic:/i.test(text()))refresh();});
  return {set,text,showSelection,get pending(){return smart.pending;},run(notes,q){
    if(index?.notes!==notes){
      smart.clear();
      index=buildIndex(notes);
      cacheIdentities(notes.filter(n=>!n.trash)).catch(()=>{});
    }
    const state=current(),parts=splitQuery(savedQuery(q,state));
    const activeTopics=parts.filters.some(f=>f.name==="topic")?topics():[];
    drawChips(chips,parts.filters,activeTopics,f=>{
      const next=joinQuery(parts.keywords,parts.filters.filter(x=>x!==f));
      if(state.scope==="trash"){set(next);refresh();}
      else apply(next);
    });
    mode.disabled=state.scope==="trash";
    mode.hidden=mode.disabled;
    updateActive();
    return queryIndex(index,q,activeTopics,value=>smart.lookup(mode.disabled||mode.value==="full"?"":value));
  }};
}
