import {desktop} from "../desktop/library.js";
import {requestAI,describeProgress} from "./ai-request.js";
import {createClassification,batchSize,recommend} from "../core/classification.js";
import {runBatch} from "../core/batch.js";
import {failedRow} from "./ai-batch-ui.js";
import "./research-classify.css";

function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function button(text,onclick,cls){
  const b=el("button",text,cls);
  b.type="button";b.onclick=onclick;
  return b;
}
function choice(title,checked,onChange){
  const label=el("label"),box=el("input");
  box.type="checkbox";box.checked=checked;
  box.onchange=()=>onChange(box.checked);
  label.append(box,title);
  return label;
}
export function aiClassify(docs,topics,onApply){
  const start=button("AI 辅助归类",open,"link");
  start.disabled=!docs.length||!topics.length;
  if(start.disabled)start.title=topics.length?"没有待归类资料":"请先创建项目";
  return start;

  function open(){
    const d=el("dialog",null,"researchClassify");
    d.setAttribute("aria-label","AI 辅助归类");
    const info=el("p"),status=el("p"),list=el("div"),footer=el("footer");
    status.setAttribute("role","status");
    const selected=new Set(),proposals=new Set(),reviewed=new Set();
    const filters=el("div"),scope=el("select"),since=el("input"),fresh=el("input");
    scope.setAttribute("aria-label","按现有项目筛选");
    scope.add(new Option("全部资料",""));scope.add(new Option("待归类","?"));
    for(const t of topics)scope.add(new Option(t.title,t.id));
    since.type="date";since.setAttribute("aria-label","起始日期");
    fresh.type="checkbox";fresh.checked=true;
    const freshLabel=el("label");freshLabel.append(fresh,"跳过已核对且资料与规则都没变的记录");
    filters.append(scope," 从 ",since," 起",freshLabel);
    const retry=button("仅重试失败项",()=>run(true));
    const pause=button("暂停",()=>{
      paused=!paused;pause.textContent=paused?"继续":"暂停";
      if(paused)status.textContent="完成当前资料后暂停。";
      else proceed?.();
    });
    retry.hidden=pause.hidden=true;
    let filtered=[],failed=[],paused=false,proceed;
    const planner=createClassification(docs,topics),payloads=new Map();
    function filter(){
      filtered=planner.filter({scope:scope.value,since:since.value,fresh:fresh.checked});
      page(0);
    }
    scope.onchange=since.onchange=fresh.onchange=filter;
    const prev=button("上一批",()=>page(offset-batchSize));
    const next=button("下一批",()=>page(offset+batchSize));
    const back=button("关闭",close);
    const ok=button("确认发送",()=>run(false),"primary");
    const settings=button("模型设置",()=>desktop.settings("model").catch(e=>{status.textContent=String(e);}),"link");
    let model,offset=0,phase="setup",controller,token=0;
    function update(){
      if(phase==="review"){
        ok.textContent="完成核对 · 应用 "+proposals.size+" 条";
        ok.disabled=!reviewed.size;
      }else if(phase==="setup"){
        ok.textContent=model?.ready?"确认发送 · "+selected.size+" 次请求":"重新检查";
        ok.disabled=!selected.size;
      }
    }
    function page(from){
      offset=from;
      prev.disabled=from===0;
      next.disabled=from+batchSize>=filtered.length;
      selected.clear();payloads.clear();list.replaceChildren();
      status.textContent=filtered.length?"资料 "+(from+1)+"–"+Math.min(from+batchSize,filtered.length)+" / "+filtered.length+"，展开核对本批内容。":"没有符合条件的资料。可更改筛选或取消跳过已核对记录。";
      for(const doc of filtered.slice(from,from+batchSize)){
        selected.add(doc);
        const details=el("details");
        const snapshot=planner.preview(doc),candidates=snapshot.topics;
        payloads.set(doc,snapshot);
        details.append(el("summary","查看发送内容 · "+candidates.length+" 个候选项目"),el("p",[doc.summary,snapshot.note.body].filter(Boolean).join("\n")));
        for(const t of candidates)details.append(el("p",[t.title,t.question,"关键词 "+t.terms.join("、"),"排除 "+t.exclude.join("、")].join("\n")));
        list.append(choice(doc.title,true,v=>{if(v)selected.add(doc);else selected.delete(doc);update();}),details);
      }
      update();
    }
    async function inspect(){
      if(phase!=="setup"&&!(phase==="review"&&failed.length))return;
      const before=phase;
      const id=++token;
      if(before==="review")retry.disabled=true;else ok.disabled=true;
      try{
        const current=await desktop.model("classify");
        if(id!==token||phase!==before)return;
        model=current;
        info.textContent=model?.ready?"将此位置的项目定义及勾选资料的标题、摘要、正文节选（首、中、尾及项目相关片段，共最多 2,000 字）逐篇发送至 "+model.name+" · "+model.model+"。每批最多 20 篇，手动归类的资料已跳过。":"请先设置用于归类的模型。";
      }catch(e){if(id!==token||phase!==before)return;model=null;info.textContent=String(e);}
      if(before==="review")retry.disabled=!model?.ready;
      update();
    }
    function close(){
      if(phase==="saving")return;
      if(phase==="running"){controller.abort();proceed?.();return;}
      d.close();
    }
    async function run(retrying){
      if(phase==="review"&&!retrying){
        phase="saving";retry.disabled=ok.disabled=back.disabled=true;list.inert=true;
        try{await onApply([...proposals],reviewed);d.close();}
        catch(e){status.textContent=String(e);phase="review";retry.disabled=back.disabled=list.inert=false;update();}
        return;
      }
      if(phase!==(retrying?"review":"setup"))return;
      if(!model?.ready){inspect();return;}
      phase="running";controller=new AbortController();
      ok.hidden=settings.hidden=prev.hidden=next.hidden=filters.hidden=retry.hidden=true;
      pause.hidden=paused=false;pause.textContent="暂停";
      const batch=retrying?failed:[...selected];
      if(!retrying)list.replaceChildren();
      else list.querySelectorAll(".failed").forEach(node=>node.remove());
      failed=[];back.textContent="停止生成";
      const signal=controller.signal;
      for await(const result of runBatch(batch,{signal,
        wait:()=>paused?new Promise(done=>{proceed=done;}):undefined,
        run:(doc,index)=>{
          const prefix="正在归类 "+index+" / "+batch.length+" · "+doc.title;
          status.textContent=prefix;
          return recommend(requestAI,model,payloads.get(doc),signal,
            progress=>{if(!paused)status.textContent=prefix+" · "+describeProgress(progress);});
        }
      })){
        const doc=result.item;
        if("error" in result){failed.push(doc);list.append(failedRow(doc.title,result.error));continue;}
        const {matches,reason}=result.value;
        reviewed.add(doc);
        if(!matches.length){list.append(el("p",doc.title+" · 暂不归类\n"+reason));continue;}
        const item={id:doc.id,topicIds:matches.map(t=>t.id)};
        const old=topics.filter(t=>doc.topicIds.includes(t.id)).map(t=>t.title).join("、")||"待归类";
        list.append(choice(doc.title,false,v=>{if(v)proposals.add(item);else proposals.delete(item);update();}),
          el("p",old+" → "+matches.map(t=>t.title).join("、")+"\n"+reason));
      }
      if(!d.open)return;
      phase="review";back.textContent="关闭";ok.hidden=false;
      pause.hidden=true;settings.hidden=retry.hidden=!failed.length;
      retry.textContent="仅重试失败项 · "+failed.length+" 次";
      info.textContent="完成核对会记住已成功检查的资料。勾选后替换对应项目并设为手动归类，未勾选的归属不变。";
      status.textContent=(controller.signal.aborted?"已停止。":"")+"已检查 "+reviewed.size+" 条，失败 "+failed.length+" 条，尚未保存更改。";
      update();
    }
    footer.append(settings,prev,next,pause,retry,back,ok);
    d.append(el("h2","AI 辅助归类"),info,filters,status,list,footer);
    d.oncancel=e=>{e.preventDefault();close();};
    d.onclose=()=>{controller?.abort();proceed?.();window.removeEventListener("focus",inspect);d.remove();};
    document.body.append(d);d.showModal();
    filter();window.addEventListener("focus",inspect);inspect();
  }
}
