import {invoke} from "@tauri-apps/api/core";
import {permissions,permissionsKey} from "../clip/permissions.js";
import {uid} from "./research-store.js";
import {analysisDialog} from "./research-ai.js";
import {sources,allowedUrl,results,groupRows,suggestQuery,fields,prompt,comparison,reserve,applyResults} from "./online-engine.js";
import "./online.css";

const el=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
function button(label,action,cls="link"){
  const b=el("button",label,cls);
  b.type="button";
  b.onclick=async()=>{
    b.disabled=true;
    try{await action(b);}catch(e){app?.notify(String(e).replace(/^Error: /,""));}
    finally{b.disabled=false;}
  };
  return b;
}
function checkbox(text,checked=false){
  const label=el("label"),input=el("input");
  input.type="checkbox";input.checked=checked;label.append(input,text);
  return {label,input};
}
const date=t=>new Date(t).toLocaleString("zh-CN");
const names=keys=>keys.map(k=>sources[k]).join("、");
const online=()=>permissions().network;
const cancelled="检索已取消。";
let app,clock,running=false;
const requests=new Set();
function stop(token){
  token.cancel=true;
  for(const request of token.ids)invoke("cancel_search",{request}).catch(()=>{});
}
async function search(query,channels,token){
  if(!online())throw Error("请先开启联网检索。");
  const run={id:uid(),time:Date.now(),query,sources:channels,errors:[],rows:[]};
  requests.add(token);
  try{
    const fetched=await Promise.all(channels.map(async source=>{
      const request=uid();
      token.ids.add(request);
      try{return results(source,await invoke("search_work",{query,source,request}));}
      catch(e){run.errors.push(sources[source]+" · "+String(e));return [];}
      finally{token.ids.delete(request);}
    }));
    if(token.cancel||!online())throw Error(cancelled);
    run.rows=Array.from(new Map(fetched.flat().map(r=>[r.url,r])).values());
    return run;
  }finally{requests.delete(token);}
}

export function resultCard(row){
  const card=el("article",null,"onlineItem");
  const url=allowedUrl(row.url);
  if(url)card.append(button(row.title,()=>invoke("open_url",{url})));
  else card.append(el("strong",row.title));
  const note=row.excerpt?(row.source==="paper"?"仅摘要":"仅简介"):"仅标题";
  card.append(el("small",[row.kind,row.author,row.date,note].filter(Boolean).join(" · ")));
  if(row.excerpt)card.append(el("p",row.excerpt));
  return card;
}
function summary(run){
  const extra=run.rows.length?"每个来源最多查看 8 条。":"本次未取得匹配资料，不能据此判断原创性。";
  return el("p",date(run.time)+" · "+names(run.sources)+" · "+run.rows.length+" 条。"+extra+
    "未覆盖付费全文和未公开资料。"+(run.errors.length?"\n"+run.errors.join("\n"):""));
}
export function comparePanel(query,rows){
  const d=el("dialog",null,"onlineStudy");
  const content=el("div",null,"onlineScroll"),table=el("table");
  d.append(button("关闭",()=>d.close()),el("h2","对照已有工作"),el("p","问题　"+query),
    el("p","仅根据所列公开片段比较，条件不一致时无法直接排名。"),content);
  const model=button("用 AI 分析差异",()=>analysisDialog({
    title:"对比公开资料",instructions:prompt,rows:rows.map((r,i)=>({title:(i+1)+". "+r.title,
      text:"检索问题　"+query+"\n公开片段　"+(r.excerpt||"仅有标题")})),
    progress:"正在对比各份资料的条件与结果…",review:"以下为模型推断，请逐项核对原文。",
    render(raw,output){
      const items=comparison(raw,rows.length);
      const block=el("div",null,"onlineScroll");
      block.append(matrix(rows,items));output.append(block);
    }
  }));
  const titles=el("tr"),details=el("tr");
  titles.append(el("th","公开来源"));details.append(el("th","可核对的片段"));
  for(const r of rows){
    const td=el("td");
    td.append(button(r.title,()=>invoke("open_url",{url:r.url})),el("p",[r.author,r.date].filter(Boolean).join(" · ")));
    titles.append(td);details.append(el("td",r.excerpt||"仅有标题，需查看原文"));
  }
  table.append(titles,details);
  content.append(table);
  d.append(model);
  d.onclose=()=>d.remove();
  document.body.append(d);d.showModal();
}
function matrix(rows,items){
  const table=el("table"),head=el("tr");
  head.append(el("th","比较项目"));
  for(const row of rows)head.append(el("th",row.title));
  table.append(head);
  for(const field of fields){
    const tr=el("tr");
    tr.append(el("th",field));
    for(const item of items)tr.append(el("td",item[field]));
    table.append(tr);
  }
  return table;
}

function histories(r){
  const list=r.feed?.data?.online;
  return Array.isArray(list)?list.filter(h=>h&&typeof h.query==="string"&&Array.isArray(h.sources)&&
    Array.isArray(h.errors)&&Array.isArray(h.rows)&&h.rows.every(row=>row&&allowedUrl(row.url))):[];
}
async function saveHistory(r,run,topic){
  if(!r.feed||r.error||!app?.roots().includes(r))throw Error("资料有变化，请刷新知识库后再试。");
  await r.feed.change(data=>{
    data.online??=[];
    if(data.online.some(x=>x.id===run.id))return;
    data.online.unshift({...run,topic});
  });
  app.render();
}

export function openStudy({query="",topics=[],root:r,accept}){
  const d=el("dialog",null,"onlineStudy"),header=el("header"),hint=el("p");
  const box=el("input"),panels=el("div",null,"onlineRow"),opts=el("div",null,"onlineRow");
  const location=r.key==="nas"?"NAS":"本地";
  header.append(el("h2","查找已有工作 · "+location),button("关闭",()=>d.close()));
  const terms=suggestQuery(query);
  box.placeholder="输入公开检索词，先删去敏感描述";box.maxLength=160;
  box.setAttribute("aria-label","对外发送的检索词");
  box.value=terms.en||terms.zh;
  for(const [label,value] of [["中文",terms.zh],["英文",terms.en]])if(value)panels.append(button(label+"建议",()=>{box.value=value;box.focus();}));
  const topic=el("select");topic.setAttribute("aria-label","关联课题");
  topic.add(new Option("不关联课题",""));
  for(const t of r.data?.rules?.topics||[]){
    topic.add(new Option(t.title,t.id));
    if(!topic.value&&(topics.includes(t.id)||topics.includes(t.title)))topic.value=t.id;
  }
  panels.append(topic);
  const checks=Object.entries(sources).map(([key,label])=>{
    const check=checkbox(label,key!=="web");opts.append(check.label);return [key,check.input];
  });
  const status=el("p"),out=el("div"),actions=el("div",null,"onlineRow");
  status.setAttribute("role","status");
  let active;
  const cancel=button("取消检索",()=>{if(active)stop(active);});
  cancel.hidden=true;
  const searchNow=button("确认发送并检索",async()=>{
    const channels=checks.filter(([,input])=>input.checked).map(([k])=>k);
    const term=box.value.trim();
    if(!term||!channels.length){status.textContent="请填写检索词并至少选一个来源。";return;}
    active={ids:new Set()};
    status.textContent="正在查询 "+names(channels)+"…";out.replaceChildren();
    cancel.hidden=false;
    try{
      const run=await search(term,channels,active);
      if(!d.open)return;
      status.textContent="";draw(run);
    }catch(e){status.textContent=String(e).replace(/^Error: /,"");}
    finally{active=null;cancel.hidden=true;}
  },"primary");
  const settings=button("打开联网设置",()=>invoke("open_settings",{page:"clips"}));
  function refresh(){
    hint.textContent=online()?"仅发送输入框中的检索词。课题名、原笔记和附件不会随检索发送。":
      "联网检索已关闭。在「摘录与草稿」中关闭仅本地处理并开启联网检索后再试。";
    searchNow.disabled=!online()||!!active;
    settings.hidden=online();
  }
  refresh();window.addEventListener("storage",refresh);
  actions.append(searchNow,cancel,settings);
  d.append(header,hint,box,panels,opts,actions,status,out);
  d.onclose=()=>{if(active)stop(active);window.removeEventListener("storage",refresh);d.remove();};
  document.body.append(d);d.showModal();box.focus();

  function draw(run){
    const chosen=new Set(),bar=el("div",null,"onlineRow");
    const compare=button("对比所选",()=>{
      if(!chosen.size||chosen.size>3){status.textContent="请选择一至三份资料对比。";return;}
      status.textContent="";comparePanel(run.query,[...chosen]);
    });
    const save=button("保存本次检索",async()=>{
      try{await saveHistory(r,run,topic.value);status.textContent="已保存到"+location+"的研究动态。";}
      catch(e){status.textContent=String(e);}
    });
    bar.append(compare,save);
    out.append(el("strong","检索词　"+run.query),summary(run),bar);
    if(r.feedIdentity)out.append(subscriptionControls(r,run,topic));
    for(const group of groupRows(run.rows)){
      if(group.length>1)out.append(el("p","这些版本或项目互相引用，请核对关联。"));
      for(const row of group){
        const item=resultCard(row),select=checkbox("加入对比"),buttons=el("div",null,"onlineRow");
        select.input.onchange=()=>select.input.checked?chosen.add(row):chosen.delete(row);
        buttons.append(select.label,button("保存引用",async b=>{
          try{await saveHistory(r,{...run,id:run.id+":"+row.url,rows:[row]},topic.value);b.textContent="引用已保存";}
          catch(e){status.textContent=String(e);}
        }));
        if(accept)buttons.append(button("加入假设证据",async b=>{
          try{await accept({...row,updated:Date.now()});b.textContent="已加入假设";}
          catch(e){status.textContent=String(e);}
        }));
        item.append(buttons);out.append(item);
      }
    }
  }
}

// 授权只留在确认订阅的本机。绝不从共享 Markdown 恢复联网任务或执行外部返回的命令。
const prefix=r=>"magpieclip.sub."+r.feedIdentity+"."+r.key+".";
function subscriptions(r){
  if(!r.feedIdentity)return [];
  const rows=[];
  try{
    for(const key of Object.keys(localStorage)){
      if(!key.startsWith(prefix(r)))continue;
      try{
        const sub=JSON.parse(localStorage.getItem(key));
        if(sub.id!==key||!Array.isArray(sub.sources)||!sub.sources.length||
          !sub.sources.every(s=>Object.hasOwn(sources,s))||![24,72,168].includes(sub.hours)||
          !Number.isInteger(sub.left)||sub.left<0||sub.left>500||!Array.isArray(sub.seen)||
          !Array.isArray(sub.highlights)||typeof sub.query!=="string")continue;
        rows.push(sub);
      }catch{ /* 一条损坏的配置不得影响其他订阅 */ }
    }
  }catch{ /* 暂不可用的存储不执行任务 */ }
  return rows;
}
function store(sub){localStorage.setItem(sub.id,JSON.stringify(sub));}
function subscriptionControls(r,run,topic){
  const box=el("details",null,"onlineSubscribe"),row=el("div",null,"onlineRow");
  const schedule=el("select"),budget=el("input"),alert=checkbox("有新代码或疑似反例时提醒",true);
  schedule.setAttribute("aria-label","检查间隔");
  for(const [n,label] of [[24,"每天"],[72,"每三天"],[168,"每周"]])schedule.add(new Option(label,n));
  budget.type="number";budget.value="30";budget.min=String(run.sources.length);budget.max="500";
  budget.setAttribute("aria-label","最多请求次数");
  const info=el("p");
  const save=button("确认订阅",()=>{
    if(!online()||!app?.roots().includes(r)){info.textContent="请确认联网权限并重新打开课题。";return;}
    if(!topic.value){info.textContent="请先在上方选择课题。";return;}
    if(!budget.value||!budget.checkValidity()){info.textContent="请输入 "+budget.min+" 至 500 的整数。";return;}
    const existing=subscriptions(r);
    if(existing.some(s=>s.topic===topic.value&&s.query===run.query&&names(s.sources)===names(run.sources))){
      info.textContent="已订阅，请到「研究动态 → 联网」中管理。";return;
    }
    try{
      const hours=Number(schedule.value);
      store({id:prefix(r)+uid(),query:run.query,sources:run.sources,topic:topic.value,
        hours,left:Number(budget.value),next:Date.now()+hours*3600000,seen:run.rows.map(row=>row.url),
        highlights:[],alert:alert.input.checked});
      info.textContent="已订阅，可在「研究动态 → 联网」暂停或删除。";app.render();
    }catch{info.textContent="本机未能保存订阅，请检查可用空间。";}
  },"primary");
  row.append(schedule,"最多",budget,"次请求",alert.label,save);
  box.append(el("summary","按本次检索条件订阅"),el("p","本机知识库运行期间，按所选频率向 "+names(run.sources)+
    " 发送「"+run.query+"」。每轮计 "+run.sources.length+" 次请求，失败也计入。结果仅留在本机，不自动调用模型。"),row,info);
  return box;
}

export function unreadCount(r){return subscriptions(r).filter(s=>s.unread).length;}
export function renderUpdates(r,node){
  const subs=subscriptions(r);
  if(!online())node.append(el("p","联网检索已关闭。订阅不会发出新请求。"));
  for(const sub of subs){
    const block=el("div",null,"feedCard");
    const topic=r.data.rules.topics.find(t=>t.id===sub.topic);
    const details=el("details");
    const state=!topic?"课题已移出，暂停检查":sub.paused?"已暂停":online()?"下次检查 "+date(sub.next):"等待授权";
    details.append(el("summary",(sub.unread?"● ":"")+sub.query+" · "+state),
      el("p",(topic?.title||"已移出")+" · "+names(sub.sources)+" · 每 "+sub.hours/24+" 天 · 剩余 "+sub.left+" 次请求"));
    if(sub.error)details.append(el("p",sub.error,"danger"));
    function update(patch){
      const current=subscriptions(r).find(s=>s.id===sub.id);
      if(current)store({...current,...patch});
      for(const request of requests)if(request.sub===sub.id)stop(request);
      app.render();
    }
    if(sub.unread)details.append(button("标为已读",()=>update({unread:false})));
    if(topic&&sub.left>=sub.sources.length&&sub.seen.length<2000)
      details.append(button(sub.paused?"继续订阅":"暂停",()=>update({paused:!sub.paused})));
    if(sub.left<sub.sources.length&&sub.seen.length<2000)
      details.append(button("追加 30 次请求并继续",()=>update({left:sub.left+30,paused:false,error:""})));
    details.append(button(sub.alert?"关闭提醒":"开启提醒",()=>update({alert:!sub.alert})),
      button("删除订阅",b=>{
        if(b.textContent!=="确认删除"){b.textContent="确认删除";return;}
        localStorage.removeItem(sub.id);
        for(const request of requests)if(request.sub===sub.id)stop(request);
        app.render();
      }));
    if(sub.latest){
      details.append(summary(sub.latest),el("small","最近新增 "+sub.count+" 条，以下线索尚未核实。"));
      for(const item of sub.highlights)details.append(resultCard(item));
      const all=el("details");all.append(el("summary","最近一次结果"));
      for(const item of sub.latest.rows)all.append(resultCard(item));
      details.append(all);
    }
    block.append(details);node.append(block);
  }
  const saved=histories(r);
  if(saved.length)node.append(el("h3","已保存的检索与引用"));
  for(const run of saved){
    const item=el("details",null,"feedCard"),title=r.data.rules.topics.find(t=>t.id===run.topic)?.title;
    item.append(el("summary",[title,run.query,date(run.time)].filter(Boolean).join(" · ")),summary(run));
    for(const row of run.rows)item.append(resultCard(row));
    item.append(button("移除记录",async b=>{
      if(b.textContent!=="确认移除"){b.textContent="确认移除";return;}
      await r.feed.change(data=>{data.online=data.online.filter(o=>o.id!==run.id);});app.render();
    }));
    node.append(item);
  }
}

async function tick(){
  if(running||!online())return;
  running=true;
  try{
    for(const r of app.roots()){
      if(!r.feedIdentity||r.error||r.busy||r.feedIdentity!==app.identity)continue;
      for(const sub of subscriptions(r)){
        if(!r.data.rules.topics.some(t=>t.id===sub.topic))continue;
        const next=reserve(sub,Date.now());
        if(!next)continue;
        store(next);
        if(next.paused){app.render();return;}
        const token={ids:new Set(),sub:sub.id};
        const run=await search(sub.query,sub.sources,token);
        if(token.cancel||localStorage.getItem(next.id)!==JSON.stringify(next))return;
        const after=applyResults(next,run);
        store(after);
        if(after.unread&&!sub.unread&&app.roots().includes(r))app.notify("订阅有新线索，可在研究动态中查看。");
        app.render();
        return;
      }
    }
  }catch(e){
    if(String(e)!=="Error: "+cancelled)app.notify("订阅未能更新，请检查本机存储和联网设置。");
  }finally{running=false;}
}

export function startSubscriptions(context){
  if(app?.identity&&app.identity!==context.identity)for(const req of requests)stop(req);
  app=context;
  if(!clock){
    clock=setInterval(tick,60000);
    window.addEventListener("storage",e=>{
      if(e.key&&e.key!==permissionsKey)return;
      if(!online())for(const req of requests)stop(req);
      app.render();
    });
  }
  void tick();
}
