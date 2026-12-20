import {uid} from "./research-store.js";
import {linkedHypotheses} from "./study-log.js";
import {digestDiff,digestModel} from "./research-digest.js";
import {reportStatus} from "./research-report.js";
import {download,sourceLink} from "./research-workspace.js";
import {resultCard,comparePanel} from "./online.js";

function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function action(text,run,cls="link"){
  const node=el("button",text,cls);
  node.type="button";node.onclick=run;return node;
}

function worksPanel(host,t,work){
  const card=el("details",null,"progressCard");
  card.append(el("summary","已保存的论文与已有工作 · "+work.length));
  if(!work.length)card.append(el("p","从「查找已有工作」保存引用或检索记录，关联这个项目后可在这里对照。"));
  else{
    const chosen=new Set();
    const compare=action("对比所选",()=>comparePanel(t.question||t.title,[...chosen]));
    const hint=el("small","可选择 1 至 3 份公开资料。只看已保存的片段，无需联网。");
    compare.disabled=true;card.append(hint,compare);
    for(const item of work){
      const row=resultCard(item),label=el("label","加入对比"),check=el("input");
      check.type="checkbox";
      check.onchange=()=>{
        if(check.checked)chosen.add(item);else chosen.delete(item);
        compare.disabled=!chosen.size||chosen.size>3;
        hint.textContent="已选 "+chosen.size+" 份"+(chosen.size>3?"，最多选择 3 份。":"");
      };
      label.prepend(check);row.append(label);card.append(row);
    }
  }
  host.append(card);
}

function plansPanel(host,plans,onHypothesis,visit,explore){
  if(!plans.length)return;
  const panel=el("section",null,"progressSection");
  panel.append(el("h2","跨项目验证建议"));
  for(const plan of plans){
    const {n,links,question,steps,conflict}=plan;
    const card=el("details",null,"progressCard"),list=el("ol");
    card.append(el("summary",(conflict?"可能冲突 · ":"")+question));
    for(const row of links){
      card.append(el("p",row.reason),action(n.title,()=>visit(n,row.sourceQuote)),el("blockquote",row.sourceQuote),
        action(row.note.title,()=>visit(row.note,row.quote)),el("blockquote",row.quote));
      if(onHypothesis)card.append(action("用这组原文验证",()=>onHypothesis(n,{relation:row},
        [{note:n,text:row.sourceQuote},{note:row.note,text:row.quote}])));
    }
    for(const step of steps)list.append(el("li",step));
    card.append(list,action("带着这些原文继续提问",()=>explore(plan),"primary"));panel.append(card);
  }
  host.append(panel);
}

export function digestView(host,r,t,{visit,save,onHypothesis,showStudy,explore,days,setDays}){
  const bar=el("div",null,"researchBar"),range=el("select"),body=el("div",null,"digestBody");
  range.setAttribute("aria-label","报告时间范围");
  for(const n of [7,30,0])range.add(new Option(n?"近 "+n+" 天":"全部记录",String(n)));
  range.value=String(days);
  bar.append(range,el("small","按资料添加和研究记录变动时间汇总。跨项目建议仅供验证。"));
  host.append(bar,body);
  const docs=new Map(r.data.docs.map(n=>[n.id,n]));
  let snapshot,insights;
  function draw(){
    snapshot=r.feed.data;insights=r.insights;
    const model=digestModel(r.data,t,linkedHypotheses(r),snapshot.online,insights,+range.value,uid());
    const {members,work,plans,studies,issues,claim,last,history,allRuns}=model;
    body.replaceChildren();
    body.append(el("p",members.length+" 份摘录 · "+studies.length+" 条假设 · "+(claim?.report.experiments.length||0)+" 条实验记录"));
    for(const issue of new Set(issues))body.append(el("p",issue,"danger"));
    if(studies.length){
      const panel=el("section",null,"progressSection");
      panel.append(el("h2","假设与结论"));
      for(const h of studies){
        const row=action("",()=>showStudy(r,h),"progressLine");
        row.append(el("small",h.status),el("span",h.text+(h.status==="已记录结果"?" · "+h.result:"")));
        panel.append(row);
      }
      body.append(panel);
    }
    worksPanel(body,t,work);
    plansPanel(body,plans,onHypothesis,visit,explore);
    const preview=el("section",null,"progressSection");
    body.append(preview);
    preview.append(el("h2","报告预览"));
    if(!claim)preview.append(el("p","所选范围内没有可引用的原文。请扩大时间范围或补充项目资料。"));
    else{
      const diff=digestDiff(last,claim);
      if(last){
        const compare=el("details",null,"progressCard");
        compare.append(el("summary",diff.changed?"与上一版对照 · 新增 "+diff.added.length+" 段，移出 "+diff.removed.length+" 段":"与上一版内容相同"));
        for(const line of diff.removed)compare.append(el("del",line));
        for(const line of diff.added)compare.append(el("ins",line));
        if(diff.runsChanged)compare.append(el("p","实验记录已变化，请核对。"));
        preview.append(compare);
      }
      for(const line of claim.text.split("\n\n"))preview.append(el("p",line));
      const refs=el("details",null,"progressCard");
      refs.append(el("summary","核对原文与实验 · "+claim.sources.length+" 处引用"));
      claim.sources.forEach((s,i)=>sourceLink(refs,docs.get(s.id),s,visit,i+1));
      for(const x of claim.report.experiments)refs.append(el("pre",x.text));
      preview.append(refs);
      const tools=el("div",null,"researchBar"),error=el("p",null,"danger");
      tools.append(action("导出 Markdown",()=>download(claim,[])));
      if(save&&diff.changed){
        const confirm=action(last?"追加新版到 Wiki":"收录到 Wiki",async()=>{
          confirm.disabled=true;
          try{
            if(!confirm.isConnected||snapshot!==r.feed.data||insights!==r.insights||
               reportStatus(claim,r.data.docs,allRuns).length)
              throw Error("来源或实验已变化，请重新预览。");
            await save(r,next=>{(next.claims??=[]).push(claim);});
          }catch(e){error.textContent=String(e);confirm.disabled=false;}
        },"primary");
        tools.append(confirm);
      }
      preview.append(tools,error);
    }
    if(history.length)body.append(el("h3","已收录版本 · "+history.length));
    for(const item of history.reverse()){
      const row=el("details",null,"progressCard"),stale=reportStatus(item,r.data.docs,allRuns);
      row.append(el("summary",new Date(item.report.at).toLocaleString("zh-CN")+(stale.length?" · 待复核":"")));
      for(const warning of stale)row.append(el("p",warning,"danger"));
      row.append(el("p",item.text),action("导出此版本",()=>download(item,stale)));
      item.sources.forEach((s,i)=>sourceLink(row,docs.get(s.id),s,visit,i+1));
      for(const x of item.report.experiments)row.append(el("pre",x.text));
      body.append(row);
    }
  }
  range.onchange=()=>{setDays(+range.value);draw();};
  draw();
  return ()=>{if(snapshot!==r.feed.data||insights!==r.insights)draw();};
}
