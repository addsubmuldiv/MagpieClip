import {uid} from "./research-store.js";
import {analysisDialog} from "./research-ai.js";
import {linkedHypotheses} from "./study-log.js";
import {citationRows,experimentRecords,graphRows,makeReport,reportMarkdown,reportStatus} from "./research-report.js";
import {scopeDocuments,defaultCitations,questionSuggestions,canResume} from "./research-query.js";
import {locateCitation,prepareQuestion} from "./research-conversation.js";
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

export function reports(parent,r,topic,visit,save,semantic,{live,restore,initial}){
  const {rules,docs}=r.data;
  const history=topic?(rules.claims||[]).filter(c=>c.report?.topic===topic.id).reverse():[];
  const experiments=()=>topic?experimentRecords(linkedHypotheses(r),topic.id):[];
  const bar=el("div",null,"researchBar"),range=el("select"),topics=el("div",null,"researchBar");
  const open=rules.topics.filter(t=>t.cross!==false);
  range.setAttribute("aria-label","提问范围");
  const preset=initial?.selection;
  if(preset?.mode==="results")range.add(new Option(preset.checked?"已勾选资料":"本次搜索结果","results"));
  if(topic)range.add(new Option("本课题","current"));
  if(topic?.cross!==false){
    range.add(new Option("全部资料","all"));
    if(open.length)range.add(new Option("指定课题","selected"));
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
  if(open.length<rules.topics.length)bar.append(el("small","关闭跨课题联系的资料只能在所属课题内提问。"));
  const question=el("textarea"),label=el("label","想从资料里弄清什么？"),follow=el("div",null,"researchBar");
  question.maxLength=500;question.rows=2;question.value=initial?.question??topic?.question??"";
  question.placeholder="例如，哪些证据支持这个判断？有没有例外？";label.append(question);
  const preview=el("div"),status=el("small"),controls=el("div",null,"researchBar"),suggestions=el("div",null,"researchBar");
  const scope=el("div",null,"questionSources"),sources=el("details"),count=el("summary");
  sources.append(count,scope);
  status.setAttribute("role","status");
  const ask=button("带引用问答",()=>generate(false),"primary");
  const deep=button("深度研究",()=>generate(true));
  const local=button("本地整理报告",()=>generate(null));
  controls.append(ask,deep,local);
  const coverage=el("small");
  parent.append(bar,coverage,topics,follow,label,suggestions,sources,controls,status,preview);
  let picks=[],runs=[],turns=[],timer,sequence=0,touched=false,selectedDocs=[],seeds=[],restored;
  const currentScope=()=>({mode:range.value,topic:topic?.id,ids:topicChoices.filter(t=>t.input.checked).map(t=>t.id),
    results:range.value==="results"?preset.results:undefined,checked:preset?.checked});
  const query=()=>question.value.trim();
  const selected=()=>picks.filter(v=>v.checked);
  function refreshCount(){
    const amount=selected().length;
    count.textContent="已选 "+amount+" 段原文 · "+selectedDocs.length+" 份资料可查"+(amount>12?"，最多选 12 段":"");
    ask.disabled=deep.disabled=local.disabled=!amount||amount>12;
  }
  function setQuestion(value,refs=[]){
    restored=null;
    seeds=refs;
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
    seeds=[];
    clearTurns();preview.replaceChildren();
    topics.hidden=range.value!=="selected";
    selectedDocs=scopeDocuments(r.key,r.data,currentScope());
    coverage.hidden=range.value!=="results";
    if(!coverage.hidden){
      const excluded=preset.results.length-selectedDocs.length;
      coverage.textContent="仅查找这 "+preset.results.length+" 份资料"+
        (excluded?"，其中 "+excluded+" 份因跨课题限制、重复、已变动或无可引用正文而排除。":"。");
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
    const text=[query(),previous?.title].filter(Boolean).join(" ");
    let hits;
    if(text&&semantic.status().phase==="ready"){
      try{hits=await semantic.citations(text,selectedDocs);}catch{/* 仍可根据原文查找 */}
      if(semantic.status().phase!=="ready")hits=undefined;
    }
    if(!parent.isConnected||sequence!==token)return;
    const options=citationRows(selectedDocs,text,hits);
    // 追问时保留上轮原文，即使这次同一文档命中了另一句。
    const linked=restored||previous?.sources||seeds;
    for(const ref of linked){
      const note=selectedDocs.find(n=>n.id===ref.id&&n.version===ref.version&&n.body.includes(ref.quote));
      if(note&&!options.some(o=>o.note===note&&o.quote===ref.quote)){
        options.push({note,quote:ref.quote,score:0,why:previous?"上轮引用":"问题来源"});
      }
    }
    const recommended=restored?new Set(options.filter(row=>restored.some(s=>s.id===row.note.id&&
      s.version===row.note.version&&s.quote===row.quote))):defaultCitations(options,linked);
    picks=options.map(row=>({...row,checked:recommended.has(row)})).sort((a,b)=>Number(b.checked)-Number(a.checked));
    let shown=0;
    const more=button("查看更多原文",draw);
    function draw(){
      more.remove();
      for(const row of picks.slice(shown,shown+20)){
        const {note,quote}=row;
        const {l,input}=check(note.title,row.checked);
        input.onchange=()=>{touched=true;row.checked=input.checked;refreshCount();};
        const card=el("div",null,"questionSource");
        card.append(l,el("small",[row.why||"其他资料",row.kind].filter(Boolean).join(" · ")),el("p",quote));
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
    status.textContent=!picks.length?(range.value==="selected"&&!currentScope().ids.length?"请先勾选课题。":"这个范围内还没有可引用的正文。"):
      !recommended.size?(text?"没有找到相关原文，请换个问法或展开手动选择。":"输入问题自动选材，也可以展开手动选择。"):
      "本地整理不联网。AI 只在确认后发送预览内容，实验记录仅在本机附入报告。";
    if(!recommended.size&&range.value==="results"){
      status.append(button("改为查找全部资料",()=>{range.value="all";changeScope();}));
    }
  }

  function review(claim,host,draft,selection){
    const targets=draft?activeTopics(selection):[topic];
    const destination=el("select");
    destination.setAttribute("aria-label","报告写入课题");
    destination.add(new Option("选择写入课题",""));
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
    const task=prepareQuestion({title,mode,selection,rows:refs,prior:turns,experiments:snapshots,id:uid()});
    launchQuestion(task,live,restore);
  }
  changeScope();
  if(initial?.planSources)restored=initial.planSources;
  if(initial?.turns?.length){
    turns=initial.turns;
    follow.append(el("small","追问「"+turns.at(-1).title.slice(0,55)+"」 · 确认后会附带最近 "+turns.length+" 轮问答"),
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
