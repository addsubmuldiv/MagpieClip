import {uid} from "./research-store.js";
import {analysisDialog} from "./research-ai.js";
import {linkedHypotheses} from "./study-log.js";
import {experimentRecords,graphRows,makeReport,reportMarkdown,reportStatus} from "./research-report.js";
import {scopeDocuments,questionSuggestions,canResume} from "./research-query.js";
import {locateCitation,prepareQuestion} from "./research-conversation.js";
import {createResearchMemory} from "../core/research-memory.js";
import {runHarness,toolRequest,parseCalls,stepText,callText,maxRounds} from "../core/knowledge-harness.js";
import {sameEvidence,historyFor} from "../core/retrieval.js";
import {createEvidenceMemory} from "../core/evidence-memory.js";
import "./research-workspace.css";

function el(name,text,cls){
  const n=document.createElement(name);
  if(text!=null)n.textContent=text;
  if(cls)n.className=cls;
  return n;
}
function button(label,fn,style="link"){
  const b=el("button",label,style);
  b.type="button";b.onclick=fn;return b;
}
function check(label,value=false){
  const l=el("label"),input=el("input");
  input.type="checkbox";input.checked=value;
  l.append(input,label);return {l,input};
}
export function sourceLink(n,doc,ref,visit,index){
  const line=el("div",null,"researchBar");
  if(index)line.append(el("small","["+index+"]"));
  const title=doc?.title||ref.title||"原资料";
  if(doc)line.append(button(title,()=>visit(doc,ref.version===doc.version?ref.quote:"")));
  else line.append(el("span",title+" 已移出","danger"));
  line.append(el("small","版本 "+ref.version.slice(0,12)));
  if(doc&&(doc.version!==ref.version||!doc.body.includes(ref.quote)))line.append(el("b","待复核","danger"));
  n.append(line);
  if(ref.quote)n.append(el("blockquote",ref.quote));
}

export function connections(parent,r,topic,visit,showTopic){
  const {rules,docs}=r.data;
  const privateIds=new Set(rules.topics.filter(t=>t.cross===false).map(t=>t.id));
  const rows=graphRows(topic,docs,rules.claims||[],linkedHypotheses(r),rules.topics,r.insights)
    .filter(row=>!row.topic||topic.cross!==false&&!privateIds.has(row.topic));
  const controls=el("div",null,"researchBar"),kind=el("select");
  kind.setAttribute("aria-label","筛选联系");
  for(const k of new Set(["全部联系",...rows.map(row=>row.kind)]))kind.add(new Option(k,k));
  const body=el("div",null,"studyTree");
  const toggle=button("改用列表",()=>{
    toggle.textContent=body.classList.toggle("linear")?"查看关系图":"改用列表";
  });
  controls.append(kind,toggle);
  parent.append(controls,body);
  function draw(){
    body.replaceChildren(el("strong",topic.question||topic.title));
    for(const row of rows){
      if(kind.selectedIndex&&kind.value!==row.kind)continue;
      const line=el("details"),head=el("summary");
      head.append(el("small",row.kind),el("span",row.title));line.append(head);
      if(row.text)line.append(el("p",row.text));
      if(row.topic){
        const other=rules.topics.find(t=>t.id===row.topic);
        if(other)line.append(button("打开「"+other.title+"」",()=>showTopic(other)));
      }
      for(const ref of row.refs)sourceLink(line,docs.find(doc=>doc.id===ref.id),ref,visit);
      body.append(line);
    }
    if(!rows.length)body.append(el("p","添加资料或记录第一条假设后，可在这里查看它们之间的联系。"));
  }
  kind.onchange=draw;draw();
}

export function download(claim,stale){
  const blob=new Blob([reportMarkdown(claim,stale)],{type:"text/markdown;charset=utf-8"});
  const link=el("a");
  link.download="MagpieClip-"+claim.id+".md";link.href=URL.createObjectURL(blob);
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

// 原文在回答旁展开，保留当前问题、滚动位置和勾选。原始 Markdown 作为文本展示，避免加载外部资源。
function citationViewer(host,refs,live,selection,dialog){
  const panel=el("div",null,"citationReader");
  panel.hidden=true;
  host.append(panel);
  function clear(){panel.hidden=true;panel.replaceChildren();}
  dialog?.addEventListener("close",clear);
  return index=>{
    const ref=refs[index-1];
    const link=button("["+index+"]",()=>{
      const hit=locateCitation(live(),selection,ref);
      const back=button("收起原文",()=>{clear();link.focus();});
      const header=el("div",null,"researchBar");
      header.append(el("b","["+index+"] "+ref.title),back);
      panel.hidden=false;panel.replaceChildren(header);
      if(!hit){
        panel.append(el("p","原文已变化或暂不可用，请重新核对。","danger"));
        back.focus();return;
      }
      const content=el("div",null,"citationText"),mark=el("mark",ref.quote);
      content.tabIndex=0;
      content.append(hit.body.slice(0,hit.start),mark,hit.body.slice(hit.end));
      panel.append(content);content.focus({preventScroll:true});
      panel.scrollIntoView({block:"nearest"});
      content.scrollTop=mark.offsetTop-Math.max(0,(content.clientHeight-mark.offsetHeight)/2);
    },"citationIndex link");
    link.title="定位原文 · "+ref.title;
    link.setAttribute("aria-label","查看引文 "+index+" "+ref.title);
    return link;
  };
}

function launchQuestion(task,live,restore){
  const {title,selection,refs,prior}=task;
  const valid=()=>task.valid(live());
  const reselect=()=>restore({selection,question:title});
  analysisDialog({
    ...task.request,session:{question:title,valid,reselect,selection,refs,prior},
    progress:"正在分析，请稍候。",review:"模型推断，点击编号核对原文。",
    render(raw,output,dialog){
      const {items,claim}=task.result(raw);
      const layout=el("div",null,"citationLayout"),answer=el("div");
      layout.append(answer);
      const citation=citationViewer(layout,refs,live,selection,dialog);
      for(const item of items){
        const line=el("p",item.text+" ");
        for(const index of item.refs)line.append(citation(index));
        answer.append(el("h3",item.heading),line);
      }
      for(const [i,ref] of refs.entries()){
        const details=el("details");
        details.append(el("summary","["+(i+1)+"] "+ref.title),el("blockquote",ref.quote));answer.append(details);
      }
      const next=el("div",null,"researchBar");
      function resume(state){
        if(valid()){dialog.close();restore(state);return;}
        next.replaceChildren(el("p","原文或可用范围已变化，请重新核对。"),
          button("重新选材",()=>{dialog.close();reselect();}),
          button("导出 Markdown",()=>download(claim,["原文尚未重新核对"])));
      }
      const follow=text=>resume(task.follow(claim,text));
      next.append(button("继续追问",()=>follow(""),"primary"),
        button("查找反例",()=>follow("哪些原文可能反驳上一轮的判断？适用条件有何差异？")),
        button("设计验证",()=>follow("如何用最小实验验证这个判断？")),
        button("查看报告与写入差异",()=>resume({selection,question:title,turns:prior,claim,refs})));
      output.append(layout,next);
    }
  });
}

export function reports(parent,r,topic,visit,save,semantic,{live,restore,initial,identity}){
  const {rules,docs}=r.data;
  const history=topic?(rules.claims||[]).filter(c=>c.report?.topic===topic.id).reverse():[];
  const experiments=()=>topic?experimentRecords(linkedHypotheses(r),topic.id):[];
  const bar=el("div",null,"researchBar"),range=el("select"),topics=el("div",null,"researchBar");
  const open=rules.topics.filter(t=>t.cross!==false);
  range.setAttribute("aria-label","提问范围");
  const preset=initial?.selection;
  if(preset?.mode==="results")range.add(new Option(preset.checked?"已勾选资料":"本次搜索结果","results"));
  if(topic)range.add(new Option("本项目","current"));
  if(topic?.cross!==false){
    range.add(new Option("全部资料","all"));
    if(open.length)range.add(new Option("指定项目","selected"));
  }
  const topicChoices=open.map(t=>{
    const {input,l}=check(t.title,preset?.ids?.includes(t.id)??(t.id===topic?.id));
    topics.append(l);
    input.onchange=changeScope;
    return {input,id:t.id};
  });
  if(preset){
    if(![...range.options].some(o=>o.value===preset.mode)){
      parent.append(el("p","原提问范围已不可用，请返回重新选择资料。","danger"));
      return;
    }
    range.value=preset.mode;
  }
  range.onchange=changeScope;
  bar.append(el("small",(r.key==="nas"?"NAS":"本地")+" · 提问范围"),range);
  if(open.length<rules.topics.length)bar.append(el("small","关闭跨项目联系的资料只能在所属项目内提问。"));
  const question=el("textarea"),label=el("label","想从资料里弄清什么？"),follow=el("div",null,"researchBar");
  question.maxLength=500;question.rows=2;question.value=initial?.question??topic?.question??"";
  question.placeholder="例如，哪些证据支持这个判断？有没有例外？";label.append(question);
  const preview=el("div"),status=el("small"),controls=el("div",null,"researchBar"),suggestions=el("div",null,"researchBar");
  const scope=el("div",null,"questionSources"),sources=el("details"),count=el("summary");
  sources.append(count,scope);
  status.setAttribute("role","status");
  const ask=button("基于原文回答",()=>generate(false),"primary");
  const deep=button("展开分析",()=>generate(true));
  const local=button("整理原文（离线）",()=>generate(null));
  const trace=el("details"),editor=el("div",null,"researchBar");
  const extra=button("AI 补查",extend);
  const keep=button("记住这次研究",()=>editName());
  const moreActions=el("details");
  moreActions.append(el("summary","更多操作"),extra,deep,keep);
  controls.append(ask,local,moreActions);
  const coverage=el("small");
  const memory=createEvidenceMemory(localStorage,identity&&identity+"."+r.key);
  const researchStore=createResearchMemory(localStorage,identity&&identity+"."+r.key);
  const shelf=el("details"),memoryCount=el("summary"),saved=el("div",null,"questionSources");
  shelf.append(memoryCount,saved);
  parent.append(bar,coverage,topics,follow,label,suggestions,shelf,trace,sources,controls,editor,status,preview);
  let picks=[],runs=[],turns=[],timer,sequence=0,touched=false,selectedDocs=[],seeds=[],restored;
  const currentScope=()=>({mode:range.value,topic:topic?.id,ids:topicChoices.filter(t=>t.input.checked).map(t=>t.id),
    results:range.value==="results"?preset.results:undefined,checked:preset?.checked});
  const query=()=>question.value.trim();
  const selected=()=>picks.filter(v=>v.checked);
  let memories=[],pinned=[];
  let threads=[],steps=[],round=0,stopped=false;
  function editName(thread){
    const name=el("input");
    name.maxLength=160;name.value=thread?.label||query().slice(0,160);
    name.setAttribute("aria-label","研究名称");
    editor.replaceChildren(el("small","本机只记住名称和原文位置。相关提问会带回原句。"),name,
      button("保存研究",()=>{
        if(!name.value.trim()){name.focus();return;}
        const ok=thread?researchStore.rename(thread.id,name.value):researchStore.save(name.value,selected());
        updateMemory(ok);
        if(ok){editor.replaceChildren();status.textContent="已加入本机记忆。";}
      }),button("取消",()=>editor.replaceChildren()));
    name.focus();name.select();
  }
  function refreshMemory(){
    threads=researchStore.list(selectedDocs);
    memories=memory.list(selectedDocs);
    pinned=pinned.filter(ref=>memories.some(m=>sameEvidence(ref,m)));
    memoryCount.textContent="本机记忆 · 当前范围 "+memories.length+" 段 · "+threads.length+" 项研究";
    saved.replaceChildren(el("small","仅在相关时优先选用。资料改动后需重新记住。"));
    for(const thread of threads){
      const card=el("div",null,"questionSource");
      card.append(el("strong",thread.label),el("small",thread.refs.length+" 段"),
        button("继续研究",()=>{
          clearTurns();preview.replaceChildren();pinned=[];seeds=[];
          question.value=thread.label;
          restored=thread.refs.map(({note,quote})=>({id:note.id,version:note.version,quote}));
          sources.open=true;schedule(0);question.focus();
        }),button("改名",()=>editName(thread)),button("忘记研究",()=>updateMemory(researchStore.forget(thread.id))));
      saved.append(card);
    }
    for(const ref of memories){
      const card=el("div",null,"questionSource");
      card.append(el("strong",ref.note.title),button("加入本次提问",()=>{
        if(selected().length>=12){status.textContent="请先取消一段原文。";return;}
        // 保留用户手动勾选和取消过的资料，重新绘制时不恢复自动推荐。
        if(!pinned.some(p=>sameEvidence(p,ref)))pinned.push(ref);
        restored=[...selected(),ref].map(({note,quote})=>({id:note.id,version:note.version,quote}));
        sources.open=true;schedule(0);question.focus();
      }),button("忘记",()=>updateMemory(memory.set(ref,false))),el("p",ref.quote));
      saved.append(card);
    }
    const clear=button("清空本库记忆",()=>{
      clear.textContent="确认清空本库所有范围的记忆";
      clear.onclick=()=>updateMemory(memory.clear()&&researchStore.clear());
    });
    saved.append(clear);
    for(const row of picks){
      if(row.toggle)row.toggle.textContent=memoryLabel(row);
    }
  }
  const remembered=row=>memories.some(ref=>sameEvidence(ref,row));
  const memoryLabel=row=>remembered(row)?"忘记":"记住原句";
  function updateMemory(ok){
    if(!ok){status.textContent="未能更新记忆，请核对原文或本机存储空间。";return;}
    refreshMemory();
  }
  function refreshCount(){
    const amount=selected().length;
    count.textContent="已选 "+amount+" 段原文 · "+selectedDocs.length+" 份资料可查"+(amount>12?"，最多选 12 段":"");
    if(range.value==="results"&&selectedDocs.some(n=>n.thought?.trim()))
      count.textContent+=" · 默认不含我的想法，可展开附上";
    keep.disabled=!amount||amount>12;
    extra.disabled=!steps.length||!query()||!selectedDocs.length||amount>10||round>=maxRounds||stopped;
    extra.title=amount>10?"补查最多可带 10 段原文":stopped?"没有更多新原文":round>=maxRounds?"本次问题已补查两次":"预览后发送问题和所选原文";
    ask.disabled=deep.disabled=local.disabled=!amount||amount>12;
  }
  function setQuestion(value,refs=[]){
    restored=null;
    seeds=refs;pinned=[];
    question.value=value;
    schedule(0);
    question.focus();
  }
  function clearTurns(){
    turns=[];follow.replaceChildren();
  }
  function changeScope(){
    restored=null;
    if(seeds.length||turns.length)question.value="";
    seeds=[];pinned=[];
    clearTurns();preview.replaceChildren();
    topics.hidden=range.value!=="selected";
    selectedDocs=scopeDocuments(r.key,r.data,currentScope());
    refreshMemory();
    coverage.hidden=range.value!=="results";
    if(!coverage.hidden){
      const excluded=preset.results.length-selectedDocs.length;
      coverage.textContent="仅查找这 "+preset.results.length+" 份资料"+
        (excluded?"，其中 "+excluded+" 份因跨项目限制、重复、已变动或无可引用正文而排除。":"。");
    }
    suggestions.replaceChildren();
    const active=activeTopics(currentScope());
    const subject=active.length===1?active[0]:null;
    for(const q of questionSuggestions(subject,selectedDocs,r.insights)){
      suggestions.append(button(q.text,()=>{clearTurns();setQuestion(q.text,q.refs);}));
    }
    schedule(0);
  }
  function activeTopics(selection){
    if(selection.mode==="current")return [topic];
    if(selection.mode==="all"||selection.mode==="results")return open;
    return open.filter(t=>selection.ids.includes(t.id));
  }
  function schedule(delay){
    clearTimeout(timer);
    const token=++sequence;
    steps=[];round=0;stopped=false;trace.hidden=true;
    editor.replaceChildren();
    touched=false;
    picks=[];runs=[];scope.replaceChildren();refreshCount();
    count.textContent="正在从 "+selectedDocs.length+" 份资料中查找原文…";
    status.textContent="";
    suggestions.hidden=!!query()||!!turns.length;
    timer=setTimeout(()=>choose(token),delay);
  }
  question.oninput=()=>{seeds=[];restored=null;preview.replaceChildren();schedule(260);};
  async function choose(token){
    if(!parent.isConnected||sequence!==token)return;
    const previous=turns.at(-1);
    const text=query();
    const active=()=>parent.isConnected&&sequence===token;
    const result=await runHarness(selectedDocs,text,semantic,{threads,
      previous:previous?.sources,previousTitle:previous?.title,memories,seeds:[...pinned,...seeds],restored,active
    });
    if(!active())return;
    paint(result);
  }
  function extend(){
    const token=sequence,text=query(),refs=selected(),previous={steps,round,refs};
    const snapshot=new Map(selectedDocs.map(n=>[n.id,n.version]));
    function active(){
      if(!parent.isConnected||token!==sequence||query()!==text||round!==previous.round||
        selected().length!==refs.length||!refs.every(r=>r.checked))return false;
      const root=live();
      if(root?.key!==r.key||!root.data||root.busy||root.error)return false;
      const current=scopeDocuments(root.key,root.data,currentScope());
      return current.length===snapshot.size&&current.every(n=>snapshot.get(n.id)===n.version);
    }
    analysisDialog({...toolRequest(text,refs,steps),title:"AI 补查",beforeSend:active,
      progress:"正在规划补查…",review:"检查下方步骤。执行时只在本机查找，不会自动发送新原文。",
      render(raw,output,dialog){
        const calls=parseCalls(raw,refs.length);
        if(!calls.length){if(active()){stopped=true;refreshCount();}output.append(el("p","没有需要补查的内容。"));return;}
        for(const call of calls)output.append(el("p",callText(call)));
        const execute=button("在本机执行",async()=>{
          execute.disabled=true;
          const valid=()=>dialog.open&&active();
          try{
            const result=await runHarness(selectedDocs,text,semantic,{
              threads,memories,active:valid,preserveSelection:true,excluded:picks.filter(p=>p.excluded),
              extension:{...previous,raw}
            });
            if(!valid())throw Error();
            for(const row of result.rows){
              if(picks.some(p=>p.excluded&&sameEvidence(p,row)))row.excluded=true;
            }
            result.rows.push(...picks.filter(p=>!result.rows.some(row=>sameEvidence(row,p))));
            const checkedRuns=runs.map(run=>run.input.checked);
            touched=true;
            sources.open=true;trace.open=true;
            paint(result);
            runs.forEach((run,i)=>run.input.checked=!!checkedRuns[i]);
            if(result.stopped)status.textContent="没有补到新的原文。";
            dialog.close();
          }catch{output.append(el("p","资料或选择已变化，请重新补查。"));}
        },"primary");
        output.append(execute);
      }
    });
  }
  function paint(result){
    const text=query(),{rows:options,selected:recommended}=result;
    ({steps,round,stopped}=result);
    trace.hidden=!text;
    trace.replaceChildren(el("summary","查找过程 · "+steps.length+" 步"),...steps.map(s=>el("p",stepText(s))));
    scope.replaceChildren();runs=[];editor.replaceChildren();
    picks=options.map(row=>({...row,checked:recommended.has(row)})).sort((a,b)=>Number(b.checked)-Number(a.checked));
    let shown=0;
    const more=button("查看更多原文",draw);
    function draw(){
      more.remove();
      for(const row of picks.slice(shown,shown+20)){
        const {note,quote}=row;
        const {l,input}=check(note.title,row.checked);
        input.onchange=()=>{
          touched=true;row.checked=input.checked;row.excluded=!row.checked;
          if(!row.checked&&row.thoughtBox){
            row.thoughtBox.checked=false;row.includeThought=false;
          }
          if(!row.checked)pinned=pinned.filter(ref=>!sameEvidence(ref,row));
          refreshCount();
        };
        const card=el("div",null,"questionSource");
        row.toggle=button(memoryLabel(row),()=>updateMemory(memory.set(row,!remembered(row))));
        card.append(l,el("small",[row.why||"其他资料",row.kind].filter(Boolean).join(" · ")),row.toggle,el("p",quote));
        if(note.thought?.trim()){
          const thought=check("本次附上我的想法，仅供背景");
          row.thoughtBox=thought.input;
          thought.input.onchange=()=>{
            touched=true;row.includeThought=thought.input.checked;
            if(row.includeThought){row.checked=input.checked=true;row.excluded=false;}
            refreshCount();
          };
          card.append(thought.l,el("small",note.thought.slice(0,400)));
        }
        scope.append(card);
      }
      shown+=20;
      if(picks.length>shown)scope.append(more);
    }
    draw();
    if(range.value==="current")runs=experiments().map(record=>{
      const {l,input}=check("附上实验 · "+record.title);
      input.onchange=()=>{touched=true;};
      const details=el("details");
      details.append(el("summary","查看本地实验记录"),el("p",record.text));
      scope.append(l,details);return {record,input};
    });
    refreshCount();
    status.textContent=!picks.length?(range.value==="selected"&&!currentScope().ids.length?"请先勾选项目。":"这个范围内还没有可引用的正文。"):
      !recommended.size?(text?"没有找到相关原文，仅保存链接时，请先补充正文。也可展开手动选择。":"输入问题自动选材，也可以展开手动选择。"):
      "本地整理不联网。AI 只在确认后发送预览内容，实验记录仅在本机附入报告。";
    if(restored)touched=true;
    if(!recommended.size&&range.value==="results"){
      status.append(button("改为查找全部资料",()=>{range.value="all";changeScope();}));
    }
  }

  function review(claim,host,draft,selection){
    const targets=draft?activeTopics(selection):[topic];
    const destination=el("select");
    destination.setAttribute("aria-label","报告写入项目");
    destination.add(new Option("选择写入项目",""));
    for(const t of targets)destination.add(new Option(t.title,t.id));
    destination.value=claim.report.topic;
    const stale=reportStatus(claim,docs,experiments());
    const card=el("div",null,"topicCard"),footer=el("div",null,"researchBar");
    card.append(el("h3",claim.report.title),el("small",new Date(claim.report.at).toLocaleString("zh-CN")));
    const diff=el("div");
    const citation=citationViewer(card,claim.sources,live,selection??{mode:"history",topic:topic.id});
    function paragraph(tag,text){
      const numbers=text.match(/(?:\[\d+\])+$/)?.[0]||"";
      const line=el(tag,text.slice(0,text.length-numbers.length));
      for(const [label,num] of numbers.matchAll(/\[(\d+)\]/g)){
        line.append(claim.sources[+num-1]?citation(+num):label);
      }
      return line;
    }
    const confirm=button("确认追加到 Wiki",async()=>{
      confirm.disabled=true;
      try{
        const target=targets.find(t=>t.id===destination.value);
        if(!target||!host.isConnected||!canResume(live(),selection,claim.sources,turns)||
          reportStatus(claim,docs,experiments()).length)throw Error("来源已变化，请重新生成。");
        const result={...claim,report:{...claim.report,topic:target.id}};
        await save(r,next=>{
          if(next.claims?.some(c=>c.id===claim.id))throw Error("这份报告已收录。");
          (next.claims??=[]).push(result);
        });
      }catch(e){confirm.disabled=false;card.append(el("p",String(e),"danger"));}
    },"primary");
    function showDiff(){
      const target=targets.find(t=>t.id===destination.value);
      const old=(rules.claims||[]).findLast(c=>c.report?.topic===target?.id&&c.report?.title===claim.report.title);
      confirm.disabled=!target;
      diff.replaceChildren();
      if(target&&save)diff.append(el("p","将追加到「"+target.title+"」"+(old?"，原版本保留":"")));
      const before=(old?.text||"").split("\n\n"),after=claim.text.split("\n\n");
      for(const line of before.filter(s=>s&&!after.includes(s)))diff.append(el("del",line));
      for(const line of after)diff.append(paragraph(before.includes(line)?"p":"ins",line));
    }
    if(draft){card.append(diff);destination.onchange=showDiff;showDiff();}
    else for(const line of claim.text.split("\n\n"))card.append(paragraph("p",line));
    for(const msg of stale)card.append(el("p",msg,"danger"));
    for(const e of claim.report.experiments)card.append(el("pre",e.text));
    for(const [i,s] of claim.sources.entries()){
      sourceLink(card,docs.find(doc=>doc.id===s.id),s,visit,i+1);
    }
    footer.append(button("导出 Markdown",()=>download(claim,stale)));
    if(draft&&rules.claims?.some(c=>c.id===claim.id))footer.append(el("small","已收录到 Wiki"));
    else if(draft&&save&&targets.length){
      if(selection.mode!=="current")footer.append(destination);
      footer.append(confirm);
    }
    card.append(footer);host.append(card);
  }

  function generate(mode){
    const title=query()||"原文整理";
    if(!query()&&mode!==null){status.textContent="请先输入问题。";question.focus();return;}
    const refs=selected(),selection=currentScope();
    const snapshots=runs.filter(v=>v.input.checked).map(v=>v.record);
    const expected=refs.map(({note,quote})=>({id:note.id,version:note.version,quote}));
    if(!canResume(live(),selection,expected,turns)||refs.length>12){
      status.textContent="原文选择已变化，请重新核对。";return;
    }
    status.textContent="";
    if(mode===null){
      const items=refs.map((row,i)=>({heading:"原文节选",text:row.quote,refs:[i+1]}));
      const claim=makeReport({id:selection.mode==="current"?topic.id:""},title,items,refs,snapshots,uid());
      preview.replaceChildren();
      review(claim,preview,true,selection);
      preview.scrollIntoView({block:"nearest"});
      return;
    }
    const task=prepareQuestion({title,mode,selection,rows:refs,prior:historyFor(title,refs,turns),experiments:snapshots,id:uid()});
    launchQuestion(task,live,restore);
  }
  changeScope();
  if(initial?.planSources)restored=initial.planSources;
  if(initial?.turns?.length){
    turns=initial.turns;
    follow.append(el("small","追问「"+turns.at(-1).title.slice(0,55)+"」 · 仅附上相关的最近问答"),
      button("开始新问题",()=>{clearTurns();preview.replaceChildren();setQuestion("");}));
  }
  if(initial?.claim){
    restored=initial.refs;
    review(initial.claim,preview,true,currentScope());
    requestAnimationFrame(()=>preview.scrollIntoView({block:"nearest"}));
  }else if(initial)question.focus({preventScroll:true});
  if(history.length)parent.append(el("h3","报告历史 · "+history.length));
  for(const claim of history){
    const details=el("details");
    const stale=reportStatus(claim,docs,experiments()).length;
    details.append(el("summary",claim.report.at.slice(0,10)+" · "+claim.report.title+(stale?" · 待复核":"")));
    review(claim,details,false);parent.append(details);
  }
  return ()=>{if(!touched&&parent.isConnected)schedule(0);};
}
