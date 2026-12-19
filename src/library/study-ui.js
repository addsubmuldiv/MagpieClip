import {invoke} from "@tauri-apps/api/core";
import {inspectLibrary,repairRules} from "./study-log.js";
import {uid} from "./research-store.js";
import {evidence} from "./research-engine.js";
import {priorWork} from "./research-digest.js";

const fields={
  input:"实验输入",env:"环境与版本",baseline:"对比基线",variables:"控制变量",
  metrics:"指标与判断标准",result:"结果或观测值",reason:"失败原因或不可比说明",link:"脚本、数据或报告位置"
};
function safeUrl(link){
  try{
    const url=new URL(link);
    if(["https:","http:"].includes(url.protocol)&&!url.username&&!url.password)return url.href;
  }catch{}
}
export function studyTools({el,button,dialog,visit,change,reload,notify,openStudy,drawSources}){
  let undo=null;
  function urlLink(node,link){
    const url=safeUrl(link);
    if(url)node.append(button("打开来源",()=>invoke("open_url",{url}).catch(e=>notify(String(e)))));
    else if(link)node.append(el("p",String(link)));
  }
  function update(r,h,apply,comment){
    return change(r,data=>{
      const item=data.hypotheses.find(row=>row.id===h.id);
      if(!item)throw Error("找不到这条假设。");
      apply(item);
      if(comment)(item.history??=[]).push({at:Date.now(),status:item.status,comment});
    });
  }
  function experiment(r,h){
    const box=dialog("实验记录"),form=el("form"),inputs={};
    box.append(form);
    for(const [key,label] of Object.entries({title:"实验名称",...fields})){
      const wrap=el("label",label),input=inputs[key]=el("textarea");
      input.required=key==="title";input.rows=key==="title"||key==="link"?1:2;
      input.maxLength=3000;
      input.value=key==="title"?h.experiment||h.text:key==="metrics"?h.criteria||"":key==="env"?h.scope||"":"";
      wrap.append(input);form.append(wrap);
    }
    const comparable=el("input");comparable.type="checkbox";comparable.checked=true;
    const mark=el("label","结果可与基线比较");mark.prepend(comparable);
    const save=el("button","保存实验","primary"),error=el("p",null,"danger");
    save.type="submit";form.append(mark,error,save);
    form.onsubmit=async e=>{
      e.preventDefault();
      const row=Object.fromEntries(Object.entries(inputs).map(([k,node])=>[k,node.value.trim()]));
      if(!row.title){inputs.title.focus();return;}
      if(!comparable.checked&&!row.reason){error.textContent="请注明不可比较的原因。";return;}
      save.disabled=true;
      const ok=await update(r,h,item=>(item.experiments??=[]).push({...row,comparable:comparable.checked,id:uid(),at:Date.now()}),"记录实验「"+row.title+"」");
      if(ok)box.close();
      else error.textContent="资料可能已更新，请核对后再试。";
      save.disabled=false;
    };
  }
  function evidencePicker(r,h){
    const box=dialog("补充证据"),query=el("input"),select=el("select"),kind=el("select"),quote=el("textarea");
    const saved=priorWork(r.feed.data.online,h.topics).filter(row=>!h.evidence?.some(e=>e.url===row.url));
    const type=el("select"),source=el("div");
    type.setAttribute("aria-label","资料类型");
    type.add(new Option("知识库摘录","notes"));type.add(new Option("已保存的论文与已有工作","work"));
    const paper=()=>type.value==="work"?saved[+select.value]:null;
    query.placeholder="搜索同一位置的资料";
    select.setAttribute("aria-label","证据出处");kind.setAttribute("aria-label","证据立场");
    for(const k of ["支持","反对","待判断"])kind.append(new Option(k,k));
    quote.rows=4;quote.placeholder="从资料复制一段原文";
    const save=button("保存证据",async()=>{
      const row=paper();
      if(row){
        save.disabled=true;
        const {title,url,excerpt}=row;
        const ok=await update(r,h,item=>{
          if(item.evidence?.some(e=>e.url===url))throw Error("这份资料已收录。");
          (item.evidence??=[]).push({id:uid(),title,url,excerpt,kind:kind.value,updated:Date.now()});
        },"添加"+kind.value+"证据「"+title+"」");
        if(ok)box.close();else error.textContent="资料可能已更新，请核对后再试。";
        save.disabled=false;return;
      }
      const n=r.data.docs.find(n=>n.id===select.value),text=quote.value.trim();
      if(!text||!n?.body.includes(text)){error.textContent="请引用所选资料中的原文。";return;}
      save.disabled=true;
      if(await update(r,h,item=>(item.evidence??=[]).push({id:uid(),title:n.title,kind:kind.value,updated:Date.now(),source:{id:n.id,version:n.version,quote:text}}),"添加"+kind.value+"证据「"+n.title+"」"))box.close();
      else error.textContent="资料可能已更新，请核对后再试。";
      save.disabled=false;
    },"primary");
    const error=el("p",null,"danger");
    select.onchange=()=>{
      const row=paper();
      source.replaceChildren();quote.readOnly=!!row;error.textContent="";
      if(row){
        urlLink(source,row.url);quote.value=row.excerpt||"只有标题，请先打开来源核对。";
        save.disabled=false;return;
      }
      const n=r.data.docs.find(n=>n.id===select.value);
      quote.value=n?evidence(n):"";save.disabled=!n;
    };
    query.oninput=()=>{
      select.replaceChildren();
      if(type.value==="work")saved.forEach((row,i)=>select.add(new Option(row.title,String(i))));
      else for(const n of r.data.docs.filter(n=>n.body.trim()&&n.search.includes(query.value.toLowerCase())).slice(0,80))
        select.append(new Option(n.title,n.id));
      select.onchange();
    };
    type.onchange=()=>{query.hidden=type.value==="work";kind.value="待判断";query.oninput();};
    quote.maxLength=1200;
    if(saved.length)box.append(type);
    box.append(query,select,source,quote,kind,error,save);
    query.oninput();
  }
  function drawStudy(card,r,h){
    if(h.scope)card.append(el("p","适用范围　"+h.scope));
    if(h.criteria)card.append(el("p","判断标准　"+h.criteria));
    if(h.restart&&h.status==="已搁置")card.append(el("p",h.silenced?"已关闭重启提醒":"重启条件　"+h.restart));
    for(const item of h.evidence||[]){
      const block=el("details");
      block.append(el("summary",item.kind+" · "+item.title));
      if(item.source)drawSources(block,r,[item.source],visit);
      if(item.excerpt)block.append(el("p",item.excerpt));
      urlLink(block,item.url);
      for(const kind of ["支持","反对","待判断"])if(kind!==item.kind)
        block.append(button("改为"+kind,()=>update(r,h,current=>{Object.assign(current.evidence.find(e=>e.id===item.id),{kind,updated:Date.now()});},
          "「"+item.title+"」从"+item.kind+"改为"+kind)));
      card.append(block);
    }
    for(const run of h.experiments||[]){
      const detail=el("details");
      detail.append(el("summary","实验 · "+run.title+(run.comparable?"":" · 不可比较")),el("small",new Date(run.at).toLocaleString()));
      for(const [key,label] of Object.entries(fields))if(run[key]&&key!=="link")
        detail.append(el("p",label+"　"+run[key]));
      urlLink(detail,run.link);
      card.append(detail);
    }
    if(h.history?.length){
      const block=el("details");block.append(el("summary","判断记录 · "+h.history.length));
      for(const item of h.history){
        block.append(el("p",new Date(item.at).toLocaleString()+"　"+item.status+"　"+(item.comment||"")));
        const prev=item.previous;
        if(prev?.text)block.append(el("small",["调整前",prev.text,prev.scope,prev.criteria,prev.result].filter(Boolean).join(" · ")));
      }
      card.append(block);
    }
    card.append(button("补充证据",()=>evidencePicker(r,h)),button("记录实验",()=>experiment(r,h)),
      button("查找已有工作",()=>openStudy({root:r,topics:h.topics,query:h.text,accept:async input=>{
        const {title,url,excerpt}=input;
        if(!safeUrl(url))throw Error("来源网址无效。");
        const ok=await update(r,h,item=>{
          item.evidence??=[];
          if(!item.evidence.some(e=>e.url===url))
            item.evidence.push({id:uid(),kind:"待判断",updated:Date.now(),title,url,excerpt});
        },"收录联网证据「"+title+"」");
        if(!ok)throw Error("未能保存，请刷新再试。");
      }})));
  }
  function preview(r,repair){
    const box=dialog("核对调整"),{rules,docs}=r.data;
    const desc=el("p"),error=el("p",null,"danger");
    if(repair.type==="assign"){
      const select=el("select");
      select.setAttribute("aria-label","归入课题");
      for(const t of rules.topics)select.append(new Option(t.title,t.id));
      select.onchange=()=>{
        repair.topic=select.value;
        desc.textContent="将「"+docs.find(n=>n.id===repair.doc).title+"」手动归入「"+select.selectedOptions[0].text+"」，保留文件位置。";
      };
      select.onchange();box.append(select);
    }else if(repair.type==="merge"){
      const names=repair.ids.map(id=>rules.topics.find(t=>t.id===id).title);
      const total=docs.filter(n=>n.topicIds.some(id=>repair.ids.includes(id))).length;
      desc.textContent="合并「"+names.join("」与「")+"」，沿用第一个课题的名称，涉及 "+total+" 条资料。合并后重新匹配。";
    }else desc.textContent="原文仍包含这段引文。确认后更新引用的版本记录，保留观点和原文。";
    box.append(desc);
    if(repair.quote)box.append(el("blockquote",repair.quote));
    const confirm=button("确认调整",async()=>{
      confirm.disabled=true;
      try{
        const next=repairRules(r.data,repair);
        await r.data.saveRules(next);
        undo={identity:r.feedIdentity,key:r.key,rules,after:JSON.stringify(next)};
        box.close();await reload();
      }catch(e){error.textContent=String(e);confirm.disabled=false;}
    },"primary");
    box.append(el("p","可在本窗口的体检页撤销最近一次调整。再次调整或关闭窗口后无法撤销。"),error,confirm);
  }
  function health(r,parent){
    if(undo&&undo.identity===r.feedIdentity&&undo.key===r.key){
      parent.append(button("撤销上次调整",async()=>{
        if(undo?.after!==JSON.stringify(r.data.rules)){notify("课题已变化，无法安全撤销。");return;}
        try{await r.data.saveRules(undo.rules);undo=null;await reload();}
        catch(e){notify(String(e));}
      }));
    }
    const issues=inspectLibrary(r.data,r.feed.data);
    parent.append(el("p",(r.key==="nas"?"NAS":"本地")+" · "+(issues.length?"有 "+issues.length+" 项建议复核":"未发现需要复核的项目")));
    let cursor=0;
    const more=button("查看更多",show);
    function show(){
      more.remove();
      for(const {title,text,doc,repair} of issues.slice(cursor,cursor+30)){
        const row=el("div",null,"feedCard");
        row.append(el("b",title),el("p",text));
        if(doc)row.append(button("打开「"+doc.title+"」",()=>visit(doc)));
        if(repair)row.append(button("预览调整",()=>preview(r,repair)));
        parent.append(row);
      }
      cursor+=30;if(cursor<issues.length)parent.append(more);
    }
    show();
  }
  return {drawStudy,health};
}
