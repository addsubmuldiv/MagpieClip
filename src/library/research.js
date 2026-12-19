import {resultScopes} from "./research-query.js";
import {progressView} from "./progress-view.js";
import {digestView} from "./digest-view.js";
import {loadResearch,uid} from "./research-store.js";
import {replicaPair,visibleTopics} from "./research-replicas.js";
import {classify,evidence,mergeTopics,related,suggestTopics,sourceGroups,sourceCount} from "./research-engine.js";
import {combineRelations,dismissLink,prepareInsights} from "./research-insights.js";
import {topicAdvisor,topicOverview} from "./topic-advisor.js";
import {orderNav,arrangeNav} from "./nav-order.js";
import {researchAI,resetAnalyses} from "./research-ai.js";
import {aiClassify} from "./research-classify.js";
import {connections,reports} from "./research-workspace.js";
import {openStudy} from "./online.js";
import {attachmentImage} from "./attachments.js";
import {parse,split,key} from "./notes.js";
import "./research.css";

const $=id=>document.getElementById(id);
function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function action(label,fn,style=""){
  const b=el("button",label,style);
  b.type="button";b.onclick=fn;return b;
}
function box(title){
  const d=el("dialog",null,"researchDialog"),content=el("div",null,"researchContent");
  const header=el("header");
  header.append(el("h2",title),action("关闭",()=>d.close(),"link"));
  d.append(header,content);
  document.body.append(d);
  d.onclose=()=>d.remove();
  d.showModal();
  return {d,content};
}
const rootOf=name=>name.split(":")[0];
const label=k=>k==="nas"?"NAS":"本地";
const msg=e=>String(e).replace(/^Error: /,"");
const topicFile=t=>"topics/"+t.id+".md";
const byDate=(a,b)=>(+b.date||0)-(+a.date||0);
const dateLabel=n=>Number.isFinite(+n.date)?n.date.toLocaleDateString("zh-CN"):"时间未知";
export function mountResearch({semantic,storage,notify,openNote,markdown,reload,onHypothesis}){
  const button=$("research"),list=$("researchTopics"),workspace=el("div",null,"researchWorkspace");
  workspace.hidden=true;workspace.setAttribute("role","main");
  document.body.append(workspace);
  let roots=new Map(),epoch=0,queue=Promise.resolve(),targetName="",feedback=null,hub=null,libraryId="";
  const progress=progressView({visit,notify,storage:localStorage,
    openTopic:(r,t,tab)=>center(r,topicFile(t),tab),
    refresh:()=>{if(hub)center(hub.root,hub.page,hub.tab,true);}
  });
  const today=()=>center(preferred(),"today");
  $("today").onclick=today;
  semantic.subscribe(({phase})=>{
    if(phase==="ready")hub?.refreshQuestion?.();
    if(phase!=="error"&&phase!=="idle")return;
    if(![...roots.values()].some(r=>r.insightsPending))return;
    for(const r of roots.values())r.insightsPending=false;
    window.dispatchEvent(new Event("research-updated"));
  });
  semantic.onInsights(()=>{
    for(const r of roots.values()){
      if(!r.busy&&!r.error&&r.data){
        r.insights=prepareInsights(r.data,(name,version)=>semantic.insights(name,version));
        r.insightsPending=false;
      }
    }
    if(hub?.tab==="研究线索"||hub?.tab==="关系图")center(hub.root,hub.page,hub.tab,true);
    drawFeedback(feedback?.querySelector("details")?.open);
    window.dispatchEvent(new Event("research-updated"));
  });
  function close(){
    if(!hub)return;
    hub=null;
    workspace.hidden=true;workspace.replaceChildren();
    document.body.classList.remove("research-open");
    drawSide();
  }
  function visit(n,quote){
    if(!roots.get(rootOf(n.name))?.data?.docs.some(doc=>doc.name===n.name))return notify("资料已变化，请重新选择。");
    close();openNote(n.name);
    if(!quote)return;
    const content=document.querySelector("#view .read");
    if(!content)return;
    // 在渲染后的正文定位，跳过个人想法。复杂 Markdown 无法逐字定位时保留完整阅读页。
    const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);
    for(let text=walker.nextNode();text;text=walker.nextNode()){
      if(text.parentElement.closest(".thought"))continue;
      const at=text.data.indexOf(quote);
      if(at<0)continue;
      const range=document.createRange();
      range.setStart(text,at);range.setEnd(text,at+quote.length);
      const selection=document.getSelection();
      selection.removeAllRanges();selection.addRange(range);
      text.parentElement.scrollIntoView({block:"center"});break;
    }
  }
  const preferred=()=>[...roots.values()].find(r=>!r.error)||[...roots.values()][0];
  function entries(scope){
    const items=[];
    for(const r of scope?[scope]:roots.values()){
      if(!r.data)continue;
      const byId=new Map();
      for(const t of r.data.rules.topics){
        const item={id:r.key+":"+t.id,title:(roots.size>1?label(r.key)+" · ":"")+t.title,names:[],rows:[],r,t};
        items.push(item);byId.set(t.id,item);
      }
      for(const n of r.data.docs)for(const id of n.topicIds){
        byId.get(id)?.names.push(n.name);byId.get(id)?.rows.push(n);
      }
    }
    return orderNav(scope?items:visibleTopics([...roots.values()],items),"topics");
  }
  function drawSide(){
    list.replaceChildren();
    const items=entries();
    for(const {id,title,rows,r,t} of items.slice(0,5)){
      const row=el("div",null,"topicNavRow");
      const b=action("",()=>center(r,topicFile(t)));
      b.classList.toggle("active",hub?.root===r&&hub.page===topicFile(t));
      b.title=title;b.append(el("span",title,"ellipsis"));
      if(rows.length)b.append(el("small",sourceGroups(rows).length));
      row.append(b,arrangeNav(row,{id,key:"topics",redraw:drawSide,label:title}));
      list.append(row);
    }
    const firstError=[...roots.values()].find(r=>r.error&&(!r.shared||preferred()?.error));
    const all=action(firstError?"课题读取异常 · 查看":items.length?"查看全部课题 →":"管理课题 →",()=>center(firstError||hub?.root),"topicAll");
    list.append(all);
    $("today").classList.toggle("active",hub?.page==="today");
    button.classList.toggle("active",!!hub&&hub.page!=="today"&&!list.querySelector(".active"));
    button.title=[...roots.values()].map(r=>label(r.key)+" · "+(r.error||r.status)).join("\n");
  }
  function refresh(r){
    if(roots.get(r.key)!==r)return;
    if(!r.busy){
      r.insightsPending=!!r.data&&!r.error&&["indexing","ready"].includes(semantic.status().phase);
      semantic.research(libraryId,[...roots.values()].filter(item=>!item.busy&&!item.error&&item.data));
    }
    drawSide();
    if(hub?.root===r||hub?.page==="today"||hub?.tab==="研究线索"||hub?.page==="home"&&r.shared)center(hub.root,hub.page,hub.tab,true);
    window.dispatchEvent(new Event("research-updated"));
    if(rootOf(targetName)===r.key||!r.busy)drawFeedback();
  }
  function load(result,notes,repair=false){
    const token=++epoch;
    const last=libraryId===result.status?.identity?hub:null;
    if(!last)close();
    document.querySelectorAll("dialog.researchDialog,dialog.researchClassify").forEach(d=>d.close());
    roots=new Map();
    const {identity,nas:connection,readonly,sharedResearch,mode,report}=result.status||{};
    progress.context(identity);
    semantic.research(identity,[]);
    const shared=sharedResearch===true,conflict=!!report?.Ok?.research_conflicts?.length;
    if(libraryId!==identity){resetAnalyses();libraryId=identity;}
    if(!identity){close();drawSide();window.dispatchEvent(new Event("research-updated"));return;}
    for(const k of shared&&mode==="nasFirst"?["nas","local"]:["local","nas"]){
      if(!result.folders.includes(k+":"))continue;
      const nas=k==="nas", rows=notes.filter(n=>!n.trash&&rootOf(n.name)===k);
      const r={key:k,shared,conflict,busy:true,status:"正在读取课题…",error:"",data:null};
      roots.set(k,r);
      const check=()=>{if(token!==epoch)throw Error("已重新加载");};
      const io=storage({
        identity,nas,check,saving:delta=>{r.saving=(r.saving||0)+delta;},
        acceptReplicaLinks:shared||!mode?.endsWith("First"),
      });
      const run=async()=>{
        try{
          check();
          if(readonly||nas&&connection!=="online")throw Error("NAS 未完整连接，暂不写入。");
          r.data=await loadResearch(rows,io);
          check();
          if(result.status.completeRoots?!result.status.completeRoots.includes(k):result.skipped||result.errors?.length)throw Error("有资料未读完整，暂停更新 Wiki。");
          if(!(nas&&result.status.service===true)){
            r.status="已归类，正在保存快照和 Wiki…";refresh(r);
            await r.data.publish(repair);
          }
          r.status="已整理 "+rows.length+" 条资料";
        }catch(e){r.error=msg(e);}
        finally{r.busy=false;refresh(r);}
      };
      queue=queue.then(run,run);
    }
    if(last){
      const next=roots.get(last.root.key);
      if(next)center(next,last.page,last.tab,true);
      else close();
    }
    drawSide();
    window.dispatchEvent(new Event("research-updated"));
  }
  async function save(r,edit){
    if(r.busy||r.error||r!==roots.get(r.key))throw Error("请等待整理完成或刷新后再试。");
    const next=structuredClone(r.data.rules);
    edit(next);
    await r.data.saveRules(next);
    notify("已保存研究规则，正在更新 Wiki");
    await reload();
  }
  function checkbox(parent,text,checked){
    const l=el("label"),input=el("input");
    input.type="checkbox";input.checked=checked;
    l.append(input,text);parent.append(l);return input;
  }
  function createTopic(){
    const first=hub?.root?.shared&&hub.root.error?preferred():hub?.root||preferred();
    if(!first)return notify("请先读取知识库。");
    if(roots.size===1||hub||first.shared&&!first.conflict){
      if(first.busy||first.error)return center(first);
      return editTopic(first);
    }
    const {d,content}=box("选择课题保存位置");
    content.append(el("p",first.shared?"两个位置的研究记录有冲突，请选择保存位置。":"每个位置独立管理课题，自动归类只匹配该位置的摘录。"));
    for(const r of roots.values())content.append(action(label(r.key),()=>{
      d.close();
      if(r.busy||r.error)center(r);
      else editTopic(r);
    }));
  }
  function editTopic(r,topic,suggestion){
    const {d,content}=box(topic?"编辑课题":"新建课题");
    const fields={},advanced=el("details"),initial=topic||suggestion;
    advanced.append(el("summary","高级匹配规则"));
    for(const [name,title,hint] of [["title","课题名称","例如 多智能体协作研究"],["question","你想研究什么？","描述你关心的问题和想验证的猜想"],["terms","匹配词","用逗号分隔，命中任一词即可"],["exclude","排除词","命中后不自动归入"]]){
      const l=el("label",title),field=el(name==="question"?"textarea":"input");
      field.value=Array.isArray(initial?.[name])?initial[name].join("，"):initial?.[name]||"";
      field.placeholder=hint;field.maxLength=name==="title"?80:600;
      if(name==="question")field.rows=3;
      fields[name]=field;l.append(field);
      (name==="terms"||name==="exclude"?advanced:content).append(l);
    }
    content.append(topicAdvisor(fields,suggestion?.notes||[]),advanced);
    const history=!topic&&checkbox(content,"从已有收藏中寻找相关资料",true);
    const auto=checkbox(content,"自动匹配今后新增的摘录",topic?.auto!==false);
    const cross=checkbox(content,"寻找与其他课题的联系",topic?.cross!==false);
    const status=el("p","","danger"),bar=el("footer");
    async function apply(remove){
      const title=fields.title.value.trim();
      if(!remove&&!title)return status.textContent="请填写课题名称。";
      if(!remove&&r.data.rules.topics.some(t=>t.id!==topic?.id&&key(t.title)===key(title)))return status.textContent="该课题已存在。";
      bar.inert=true;
      try{
        await save(r,rules=>{
          if(remove){
            rules.topics=rules.topics.filter(t=>t.id!==topic.id);
            for(const [id,ids] of Object.entries(rules.assign)){
              if(!ids.includes(topic.id))continue;
              rules.assign[id]=ids.filter(t=>t!==topic.id);
              if(!rules.assign[id].length)delete rules.assign[id];
            }
          }else{
            const t={...topic,id:topic?.id||uid(),title,question:fields.question.value.trim(),terms:split(fields.terms.value),exclude:split(fields.exclude.value),auto:auto.checked,cross:cross.checked};
            if(!topic&&!history.checked)t.skipIds=r.data.docs.map(n=>n.id);
            if(!auto.checked){
              // 停止自动归类时保留已关联的资料。手动指定始终由 rules.assign 管理。
              t.includeIds=r.data.docs.filter(n=>topic?n.directIds.includes(t.id):
                history.checked&&classify(n,[{...t,auto:true}]).length).map(n=>n.id);
            }
            if(suggestion)(rules.ignored??=[]).push(suggestion.key);
            if(topic)rules.topics=rules.topics.map(old=>old.id===t.id?t:old);
            else rules.topics.push(t);
          }
        });
        d.close();
      }catch(e){status.textContent=msg(e);}
      finally{bar.inert=false;}
    }
    if(topic){
      const del=action("删除课题",()=>{
        if(del.dataset.ready)return apply(true);
        del.dataset.ready="1";del.textContent="确认删除课题";
        status.textContent="只移除课题和归类规则，保留原笔记。";
      },"danger");bar.append(del);
    }
    bar.append(action(topic?"保存更改":"创建课题",()=>apply(false),"primary"));
    content.append(el("small",label(r.key)+" · 根据标题、标签、正文和摘要在此位置归类，手动指定优先。"),status,bar);
    fields.title.focus();
  }
  function merge(r){
    const {d,content}=box("合并课题");
    content.append(el("p","合并后保留资料、标签和手动归类，旧课题页将归档，原文件不移动。"));
    const choices=r.data.rules.topics.map(t=>({t,check:checkbox(content,t.title,false)}));
    const title=el("input"),name=el("label","合并后的课题名称");
    title.maxLength=80;name.append(title);content.append(name);
    const question=el("textarea"),goal=el("label","研究问题");
    question.maxLength=600;goal.append(question);content.append(goal);
    const error=el("p","","danger"),bar=el("footer");
    const ok=action("确认合并",async()=>{
      const ids=choices.filter(c=>c.check.checked).map(c=>c.t.id);
      if(ids.length<2)return error.textContent="请至少选择两个课题。";
      if(!title.value.trim())return error.textContent="请填写合并后的课题名称。";
      bar.inert=true;
      try{
        await save(r,next=>mergeTopics(next,ids,{title:title.value.trim(),question:question.value.trim()},r.data.docs));
        d.close();
      }catch(e){error.textContent=msg(e);}
      finally{bar.inert=false;}
    },"primary");
    bar.append(action("取消",()=>d.close()),ok);content.append(error,bar);
  }
  function assign(r,n){
    const {d,content}=box("指定课题");
    content.append(el("h3",n.title),el("small","可选择多个课题。手动指定后不再自动变更，可随时恢复自动归类。"));
    const chosen=new Set(n.topicIds);
    for(const t of r.data.rules.topics){
      const l=el("label"),input=el("input");input.type="checkbox";input.checked=chosen.has(t.id);
      input.onchange=()=>input.checked?chosen.add(t.id):chosen.delete(t.id);
      l.append(input,t.title);content.append(l);
    }
    const bar=el("footer"),error=el("p","","danger");
    async function apply(auto){
      bar.inert=true;
      try{
        await save(r,next=>{
          if(auto)delete next.assign[n.id];else next.assign[n.id]=[...chosen];
          if(next.rejected)delete next.rejected[n.id];
          if(next.classified)delete next.classified[n.id];
        });
        d.close();
      }catch(e){error.textContent=msg(e);}
      finally{bar.inert=false;}
    }
    bar.append(action("恢复自动归类",()=>apply(true)),action("保存指定",()=>apply(false),"primary"));
    content.append(error,bar);
  }
  function ask(question,rows,checked){
    const groups=rows&&resultScopes(rows);
    const targets=[...roots.values()].filter(r=>!groups?.size||groups.has(r.key));
    const start=r=>center(r,"ask","概览",false,{
      question,selection:groups?{mode:"results",results:groups.get(r.key)||[],checked}:undefined
    });
    if(!targets.length)return notify("请先刷新知识库。");
    if(targets.length===1)return start(targets[0]);
    const {d,content}=box("选择提问位置");
    content.append(el("p","一次只使用一个位置的资料。"));
    for(const r of targets){
      const b=action(label(r.key)+(groups?" · "+(groups.get(r.key)?.length||0)+" 条结果":""),()=>{
        d.close();start(r);
      },"link");
      content.append(b);
    }
  }
  function showReports(r,t,write){
    const identity=libraryId,key=r.key,page=hub.page,tab=hub.tab;
    const live=()=>identity===libraryId?roots.get(key):null;
    const restore=state=>{
      const root=live();
      if(!root||root.busy||root.error)return notify("资料暂不可用，请刷新后再试。");
      if(t&&!root.data.rules.topics.some(x=>x.id===t.id))return notify("原课题已移出，请重新选择。");
      center(root,page,tab,false,state);
    };
    hub.refreshQuestion=reports(hub.content,r,t,visit,write,semantic,{live,restore,initial:hub.question});
  }
  function center(r=preferred(),page="home",tab="概览",preserve=false,question=null){
    if(!r)return notify("请先读取知识库。");
    const scroll=preserve?workspace.scrollTop:0;
    // 重载时先保留正在看的页。规则变更后课题可能已被删除或合并。
    if(r.data&&!["today","log.md","ask"].includes(page)&&!Object.hasOwn(r.data.pages,page))page="home";
    const source=preserve?hub?.source:null;
    const content=el("div",null,"researchContent");
    hub={root:r,page,tab,content,source,question:preserve?hub?.question:question,
      days:preserve?hub?.days??30:30};
    document.body.classList.add("research-open");
    workspace.hidden=false;workspace.replaceChildren(content);
    drawSide();
    const head=el("header");
    if(page==="today"){
      head.append(el("h1","今天"),action("返回摘录",close,"link"));
      content.append(head);progress.today(content,[...roots.values()]);
      workspace.scrollTop=scroll;return;
    }
    head.append(page==="home"||!r.data?el("h1","研究课题"):action("← 全部课题 · "+label(r.key),()=>center(r),"link"),
      action("返回摘录",close,"link"));
    content.append(head);
    if(page==="home"||!r.data)home(r);
    else if(page==="ask"){
      content.append(el("h1","问知识库"));
      if(r.busy||r.error)content.append(el("p",r.error||r.status));
      else showReports(r,null,save);
    }else{
      const topic=r.data.rules.topics.find(t=>topicFile(t)===page);
      if(topic){
        if(!preserve)progress.remember(r,topic);
        topicView(r,topic,tab);
      }
      else wiki(r,page);
    }
    workspace.scrollTop=scroll;
  }
  function wiki(r,page,overview=false){
    const {content}=hub;
    const display=el("div",null,"read wikiPage");
    content.append(display);
    if(page==="log.md"){
      display.textContent="正在读取…";
      r.data.io.read(page).then(raw=>display.replaceChildren(el("pre",raw||"暂无更新记录"))).catch(e=>display.textContent=msg(e));
    }else{
      const raw=r.data.pages[page];
      // 课题页的标题和索引入口由工作区提供，导出的 Markdown 保持完整。
      markdown(display,overview?raw.replace(/^# .*\n\n\[返回研究索引\]\(\.\.\/index\.md\)\n/,""):raw,href=>{
        const base="https://wiki.invalid/.magpieclip-research/";
        let url;
        try{url=new URL(href,base+page);}catch{return;}
        if(url.origin!=="https://wiki.invalid")return;
        if(url.href.startsWith(base)){
          const file=url.href.slice(base.length);
          if(Object.hasOwn(r.data.pages,file))return ()=>center(r,file);
        }
        let path;
        try{path=decodeURIComponent(url.pathname.slice(1));}catch{return;}
        const n=r.data.docs.find(n=>n.name===r.key+":"+path);
        if(n)return ()=>visit(n);
      });
    }
  }
  function topicView(r,t,tab){
    const {content}=hub;
    const editable=!r.busy&&!r.error;
    const members=r.data.docs.filter(n=>n.topicIds.includes(t.id)).sort(byDate);
    const rows=sourceGroups(members);
    const title=el("header");
    title.append(el("h1",t.title));
    if(editable){
      const tools=el("div",null,"researchBar");
      if(tab==="概览"&&rows.some(n=>evidence(n)))tools.append(topicOverview(t,rows,visit,
        (item,sources)=>recordClaim(r,sources[0].note,item,sources)));
      tools.append(action("查找已有工作",()=>openStudy({query:t.question||t.title,topics:[t.title],root:r}),"link"),
        action("编辑课题",()=>editTopic(r,t),"link"));
      title.append(tools);
    }
    content.append(title);
    if(r.busy||r.error)content.append(el("small",r.error||r.status,r.error?"danger":""));
    const tabs=el("div",null,"topicTabs");
    for(const name of ["概览","相关资料","研究线索","关系图","问答与报告","进展报告","时间线","Wiki"]){
      const b=action(name+(name==="相关资料"?" · "+sourceCount(members):""),()=>center(r,topicFile(t),name));
      b.setAttribute("aria-pressed",String(tab===name));
      tabs.append(b);
    }
    content.append(tabs);
    if(tab==="Wiki")return wiki(r,topicFile(t),true);
    if(tab==="概览"){
      if(t.terms.length)content.append(el("small","匹配词 · "+t.terms.join("、")));
      if(!r.feed&&!r.error)content.append(el("small",r.feedError||"正在读取研究进展…"));
      return progress.overview(content,r,t);
    }
    if(tab==="关系图"||tab==="问答与报告"||tab==="进展报告"){
      if(!r.feed&&!r.feedError&&!r.error){
        content.append(el("p","正在读取假设与实验…"));return;
      }
      if(r.feedError)content.append(el("p","假设与实验暂不可用，请刷新重试。","danger"));
    }
    if(tab==="进展报告"){
      if(r.feed&&!r.error)hub.refreshDigest=digestView(content,r,t,{
        visit,save:editable?save:null,onHypothesis:editable?onHypothesis:null,
        showStudy:progress.showStudy,days:hub.days,setDays:days=>{hub.days=days;},
        explore:({n,links,question,citations})=>{
          const results=resultScopes([n,...links.map(link=>link.note)]).get(r.key);
          if(!results?.length)return notify("原文已变化，请重新选择。");
          center(r,"ask","概览",false,{
            question:question.slice(0,380)+" 请逐项核对各课题的条件、反例和替代解释，给出可推翻判断的对照实验。",
            selection:{mode:"results",results,checked:true},planSources:citations
          });
        }
      });
      return;
    }
    if(tab==="关系图")return connections(content,r,t,visit,other=>center(r,topicFile(other),"关系图"));
    if(tab==="问答与报告"){
      showReports(r,t,editable?save:null);
      return;
    }
    if(!rows.length){
      content.append(el("p","还没有相关资料。可在摘录中点「指定课题」，或编辑课题调整匹配条件。"));
      return;
    }
    if(tab==="研究线索"){
      // 每次只对当前资料寻找关联，避免打开大课题时两两比较所有正文。
      const field=el("label","从这份资料出发"),pick=el("select"),panel=el("div",null,"researchPanel");
      rows.forEach((n,i)=>pick.add(new Option(n.title,i)));
      pick.selectedIndex=Math.max(0,rows.findIndex(n=>n.id===hub.source));
      pick.onchange=()=>{
        hub.source=rows[pick.selectedIndex].id;
        panel.replaceChildren();
        renderClues(panel,r,rows[pick.selectedIndex],true);
      };
      field.append(pick);content.append(field,panel);pick.onchange();return;
    }
    let lastDate="";
    for(const n of rows){
      const date=dateLabel(n);
      if(tab==="时间线"){
        if(date!==lastDate)content.append(el("h3",date,"topicDay"));
        content.append(action(n.title,()=>visit(n),"timelineItem"));
        lastDate=date;
      }else{
        const card=el("div",null,"topicCard"),head=el("div",null,"researchBar");
        head.append(action(n.title,()=>visit(n),"topicName"),el("small",date));
        if(editable)head.append(action("指定课题",()=>assign(r,n),"link"));
        card.append(head);
        for(const pic of [n,...n.attachments.filter(a=>a.topicIds.includes(t.id))]){
          if(!pic.images.length)continue;
          const jump=action("查看原图 · "+pic.images.length+" 张",()=>visit(pic),"link");
          jump.prepend(attachmentImage(pic,pic.image,true));
          card.append(jump);
        }
        if(n.summary||n.body)card.append(el("p",(n.summary||n.body).slice(0,240)));
        if(n.tags.length)card.append(el("small",n.tags.join(" · ")));
        content.append(card);
      }
    }
  }
  function home(r){
    const {content}=hub,bar=el("div",null,"researchBar");
    content.append(bar);
    if(roots.size>1&&!replicaPair([...roots.values()])?.sameRules()){
      for(const other of roots.values())bar.append(action(label(other.key),()=>center(other),other===r?"active":""));
      if(r.shared&&r.conflict)bar.append(el("small","研究记录有冲突，已分开显示。","danger"));
    }
    bar.append(el("small",r.error||r.status,r.error?"danger":""));
    if(r.error)bar.append(action("刷新重试",()=>reload(),"link"));
    if(!r.data)return;
    const {rules,docs}=r.data,editable=!r.busy&&!r.error;
    const tools=el("div",null,"researchBar");
    if(editable)tools.append(action("＋ 新建课题",()=>editTopic(r),"primary"));
    if(editable)tools.append(action("问知识库",()=>center(r,"ask")));
    if(editable&&rules.topics.length>1)tools.append(action("合并课题",()=>merge(r)));
    tools.append(action("Wiki 索引",()=>center(r,"index.md")),action("更新日志",()=>center(r,"log.md")));
    if(editable)tools.append(action("检查并重建",()=>reload(true)));
    const auto=docs.filter(n=>!Object.hasOwn(rules.assign,n.id)&&!n.sourceId&&n.body.trim());
    if(editable&&rules.topics.length&&auto.length)tools.append(aiClassify(auto,rules.topics,(items,reviewed)=>save(r,next=>{
      for(const item of items)next.assign[item.id]=item.topicIds;
      for(const doc of reviewed)(next.classified??={})[doc.id]=doc.classificationKey;
    })));
    content.append(tools,el("small",(r.shared?"":"每个位置单独管理课题。")+"归类只关联资料，不移动文件。"));
    if(!rules.topics.length)content.append(el("p","写下想持续研究的问题，系统会从现有摘录中寻找相关资料。"));
    for(const {t,id,rows} of entries(r)){
      const card=el("div",null,"topicCard"),head=el("div",null,"researchBar");
      head.append(action(t.title,()=>center(r,topicFile(t)),"topicName"),el("small",sourceCount(rows)));
      if(editable)head.append(action("编辑规则",()=>editTopic(r,t),"link"));
      head.append(arrangeNav(card,{id,key:"topics",redraw:()=>center(r,"home","概览",true),label:t.title}));
      card.append(head);
      if(t.question)card.append(el("p",t.question));
      if(t.terms.length)card.append(el("small",t.terms.join(" · ")));
      content.append(card);
    }
    const suggested=editable?suggestTopics(docs,rules):[];
    if(editable&&suggested.length){
      content.append(el("h3","推荐研究方向"));
      for(const t of suggested){
        const card=el("div",null,"topicCard"),source=el("details"),actions=el("div",null,"researchBar");
        source.append(el("summary","查看 "+t.notes.length+" 条相关资料 · 近 30 天 "+t.recent+" 条"));
        for(const n of t.notes)source.append(action(n.title,()=>visit(n),"link"));
        actions.append(action("查看并创建",()=>editTopic(r,null,t),"primary"),
          action("忽略",()=>save(r,next=>(next.ignored??=[]).push(t.key)).catch(e=>notify(msg(e)))));
        card.append(el("b",t.title),el("p",t.question),source,actions);
        content.append(card);
      }
    }
    const manual=docs.filter(n=>Object.hasOwn(rules.assign,n.id));
    if(manual.length){
      const review=el("details");
      review.append(el("summary","手动归类 · "+manual.length));
      for(const n of manual)review.append(action(n.title,()=>visit(n),"link"));
      content.append(review);
    }
    const pending=docs.filter(n=>!n.topicIds.length);
    content.append(el("h3","待归类 · "+pending.length));
    for(const n of pending){
      const line=el("div",null,"researchBar");
      line.append(action(n.title,()=>visit(n),"ellipsis"));
      if(editable&&rules.topics.length)line.append(action("指定课题",()=>assign(r,n),"link"));
      content.append(line);
    }
    content.append(el("small","删除笔记后仍会保留首次保存的原始资料。"));
  }
  async function original(r,n){
    const {content}=box("原始资料");
    try{
      const raw=await r.data.io.read("originals/"+n.id+".md");
      if(!raw)throw Error("尚无快照，请在研究课题中检查并重建。");
      const first=parse({raw,name:n.name});
      content.append(el("small","首次归档 · "+n.id));
      if(first.magpieOriginal)content.append(el("h3","AI 整理前正文"),el("pre",first.magpieOriginal));
      for(const picture of first.images)content.append(attachmentImage(first,picture));
      content.append(el("h3","首次保存的 Markdown"),el("pre",raw.replace(/^image: "data:image[^\n]+/m,"[原图见上方]")));
    }catch(e){content.textContent=msg(e);}
  }
  function recordClaim(r,n,proposal,sources){
    const {content,d}=box("观点与证据 · "+label(r.key));
    const form=el("label","观点或待验证假设"),field=el("textarea");
    field.placeholder="写下判断、前提条件或下一步实验";field.rows=4;field.maxLength=6000;
    if(proposal)field.value=[proposal.reason,proposal.limit,proposal.hypothesis,proposal.experiment].filter(Boolean).join("\n");
    form.append(field);content.append(form);
    const refs=(sources||[{note:n,text:n.body.slice(0,6000)}]).map(row=>{
      const input=el("textarea");input.rows=3;input.maxLength=800;
      const best=evidence(row.note);
      input.value=(row.text.includes(best)&&best?best:row.text.slice(0,300));
      content.append(el("b",row.note.title),input);
      return {input,note:row.note};
    });
    const error=el("p","","danger"),bar=el("footer");
    const add=action("保存到 Wiki",async()=>{
      try{
        add.disabled=true;
        const text=field.value.trim();
        if(!text)throw Error("请填写观点。");
        const sources=refs.map(({note,input})=>{
          const quote=input.value.trim();
          if(!quote||!note.body.includes(quote))throw Error("请逐字引用对应正文中的证据。");
          return {id:note.id,version:note.version,quote};
        });
        const claim={id:uid(),kind:proposal?"AI 推断 · "+proposal.kind:"个人观点",text,sources};
        await save(r,next=>(next.claims??=[]).push(claim));
        d.close();
      }catch(e){error.textContent=msg(e);}
      finally{add.disabled=false;}
    },"primary");
    bar.append(add);content.append(el("small","可修改观点和证据摘句。证据必须来自对应正文，来源版本发生变化时将提示复核。"),error,bar);
    field.focus();
  }
  function drawFeedback(expanded){
    if(!feedback?.isConnected)return;
    const r=roots.get(rootOf(targetName));
    const n=r?.data?.docs.find(doc=>doc.name===targetName);
    feedback.replaceChildren();
    if(!n){
      if(r?.busy)feedback.append(el("small","正在整理研究线索…"));
      if(r?.error)feedback.append(action("课题暂不可用 · 查看原因",()=>center(r),"link"));
      return;
    }
    const {rules}=r.data;
    const bar=el("div",null,"researchBar");
    for(const t of rules.topics)if(n.topicIds.includes(t.id)){
      const chip=action(t.title,()=>center(r,topicFile(t)),"researchChip");
      chip.title=n.reasons.find(reason=>reason.id===t.id)?.reason||
        (n.directIds.includes(t.id)?"手动指定":"来自关联文档");
      bar.append(chip);
    }
    if(!r.error&&!r.busy)bar.append(action(rules.topics.length?"指定课题":"新建课题",()=>rules.topics.length?assign(r,n):editTopic(r),"link"));
    bar.append(action("原始资料",()=>original(r,n),"link"));
    feedback.append(bar);
    renderClues(feedback,r,n,expanded??(!!n.magpieId&&n.magpieId===focus));
  }
  function renderClues(panel,r,n,expanded){
    const {rules}=r.data;
    const all=[r,...[...roots.values()].filter(other=>other!==r&&other.data)];
    const topics=all.flatMap(other=>other.data.rules.topics);
    const versions=new Set([n.version]);
    const candidates=all.flatMap(other=>other.data.docs).filter(other=>{
      if(versions.has(other.version))return false;
      versions.add(other.version);return true;
    });
    const local=r.insights?.get(n.name);
    const hints=local?.hints??n.hints;
    const fallback=related(n,candidates,topics);
    const relations=combineRelations(local?.links,fallback);
    const editable=!r.error&&!r.busy;
    const apply=edit=>save(r,edit).catch(e=>notify(msg(e)));
    const more=el("details"),lead=el("summary","研究线索 · "+relations.length+" 条参考"+(relations.some(s=>s.cross)?" · 含跨课题启发":""));
    const parent=n.sourceId&&r.data.docs.find(doc=>doc.id===n.sourceId);
    const siblings=n.attachments;
    if(siblings.length)lead.textContent+=" · "+siblings.reduce((sum,p)=>sum+p.images.length,0)+" 张关联图";
    if(parent)lead.textContent+=" · 已关联文档";
    if(hints.length)lead.textContent+=" · 有待确认课题";
    more.append(lead);
    if(parent)more.append(action("关联文档 · "+parent.title,()=>visit(parent),"link"));
    for(const pic of siblings)more.append(action("查看配图 · "+pic.title,()=>visit(pic),"link"));
    if(n.reasons.length)more.append(el("small",n.reasons.map(item=>item.reason).join("，")));
    if(editable)for(const hint of hints){
      const t=rules.topics.find(t=>t.id===hint.id);
      if(!t)continue;
      const line=el("div",null,"researchBar");
      line.append(el("span","建议归入「"+t.title+"」 · "+hint.reason),
        action("确认归入",()=>apply(next=>next.assign[n.id]=[...n.topicIds,hint.id]),"link"),
        action("不相关",()=>apply(next=>((next.rejected??={})[n.id]??=[]).push(t.id)),"link"));
      more.append(line);
    }
    if(editable&&n.rejected.length)more.append(action("恢复忽略的课题建议",()=>apply(next=>delete next.rejected[n.id]),"link"));
    if(!relations.length&&!parent&&!siblings.length&&!hints.length){
      more.append(el("p","还没有找到独立的参考资料。"));
      if(editable&&rules.topics.length)more.append(action("检查课题归属",()=>assign(r,n),"link"));
    }
    for(const row of relations){
      const card=el("div",null,"topicCard");
      card.append(el("small",(row.cross?"跨课题启发":"相关资料")+(row.kind?" · "+row.kind:"")+" · "+label(rootOf(row.note.name))+" · "+dateLabel(row.note)+" · 版本 "+row.note.version.slice(0,8)),action(row.note.title,()=>visit(row.note,row.quote),"topicName"),
        el("p",row.reason));
      if(row.sourceQuote)card.append(el("small","本篇原文"),el("blockquote",row.sourceQuote),el("small","对照原文"));
      if(row.quote)card.append(el("blockquote",row.quote));
      card.append(el("small","待验证 · "+row.prompt));
      if(editable&&r.key===rootOf(row.note.name)){
        if(onHypothesis&&n.body.trim())card.append(action("加入假设",()=>onHypothesis(n,
          {reason:row.reason,hypothesis:"",experiment:row.prompt,kind:"待验证",relation:row},
          [{note:n,text:row.sourceQuote||evidence(n)},{note:row.note,text:row.quote}]),"link"));
        card.append(action("忽略联系",()=>apply(next=>dismissLink(next,n,row.note)),"link"));
      }
      more.append(card);
    }
    if(editable&&n.dismissed.length){
      const hidden=el("details");
      hidden.append(el("summary","已忽略的联系 · "+n.dismissed.length));
      for(const id of n.dismissed){
        const target=r.data.docs.find(doc=>doc.id===id);
        hidden.append(action("恢复 · "+(target?.title||"已移出资料"),()=>apply(next=>{
          next.dismissed[n.id]=next.dismissed[n.id].filter(i=>i!==id);
          if(next.dismissed[id])next.dismissed[id]=next.dismissed[id].filter(i=>i!==n.id);
        }),"link"));
      }
      more.append(hidden);
    }
    const claims=(rules.claims||[]).filter(c=>!c.report&&c.sources.some(s=>s.id===n.id));
    for(const c of claims){
      const card=el("div",null,"topicCard");
      card.append(el("b",c.kind),el("p",c.text));
      for(const s of c.sources){
        const source=r.data.docs.find(doc=>doc.id===s.id);
        if(!source){card.append(el("small","来源已移出，待复核"));continue;}
        card.append(action(source.title,()=>visit(source),"link"),el("blockquote",s.quote));
        if(source.version!==s.version)card.append(el("small","来源已变化，请复核","danger"));
      }
      if(editable)card.append(action("移除观点",event=>{
        const b=event.currentTarget;
        if(!b.dataset.ready){b.dataset.ready="1";b.textContent="确认移除";return;}
        save(r,next=>next.claims=next.claims.filter(v=>v.id!==c.id)).catch(e=>notify(msg(e)));
      },"link"));
      more.append(card);
    }
    if(n.body.trim()){
      if(editable)more.append(action("查找已有工作",()=>openStudy({query:n.title,
        topics:rules.topics.filter(t=>n.topicIds.includes(t.id)).map(t=>t.title),root:r}),"link"));
      if(editable)more.append(action("记录观点",()=>recordClaim(r,n),"link"));
      // 阅读可以跳转到其他位置，发送给研究模型的候选必须限制在当前库并逐段预览。
      const candidates=relations.filter(row=>rootOf(row.note.name)===r.key);
      if(editable&&onHypothesis)more.append(action("加入假设",()=>onHypothesis(n,{hypothesis:evidence(n)},[{note:n,text:evidence(n)}]),"link"));
      more.append(researchAI(n,candidates,visit,editable?(item,rows)=>recordClaim(r,n,item,rows):null,editable?onHypothesis:null,
        ()=>roots.get(r.key)===r&&!r.busy&&!r.error));
    }
    more.open=expanded;
    panel.append(more);
  }
  button.onclick=()=>center(hub?.root);
  $("addTopic").onclick=createTopic;
  let focus="";
  return {
    load,close,save,ask,
    start(){if(roots.size&&progress.start())today();},
    progress(data,open){
      hub?.refreshDigest?.();
      if(!progress.update(data,open))return;
      if(hub?.page==="today"||hub?.page.startsWith("topics/")&&hub.tab==="概览")
        center(hub.root,hub.page,hub.tab,true);
    },
    list:()=>[...roots.values()],
    updateFeed(r){
      if(hub?.page==="today"||hub?.root===r&&hub.page.startsWith("topics/")&&["概览","关系图","问答与报告","进展报告"].includes(hub.tab))
        center(hub.root,hub.page,hub.tab,true);
    },
    activate:name=>visit({name}),
    filterTopics:()=>entries().map(({id,title,names})=>({id,title,names})),
    focus(id){close();focus=id;},
    attach(node,n){feedback=node;targetName=n.name;drawFeedback();}
  };
}
