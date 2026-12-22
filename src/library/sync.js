import {attachmentImage,recordingPlayers} from "./attachments.js";
import {parse} from "./notes.js";
import {createSync} from "../core/sync.js";
import {t} from "../shared/i18n";
import "./sync.css";

const timestamp=time=>new Date(time).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
const rawText=n=>n.raw.replace(/^image: "data:image[^\n]+/m,"[图片]");
const fields=[
  ["正文",n=>n.body],["我的想法",n=>n.thought],["标签",n=>n.tags.join("、")],
  ["标题",n=>n.title],["摘要",n=>n.summary],["来源",n=>n.source],
  ["标记",n=>[n.later&&"稍后阅读",n.pinned&&"置顶",n.favorite&&"收藏"].filter(Boolean).join("、")]
];

// 只截取首尾一致区间之间的变化。大段文字不建立二次方大小的比较表，完整原文可另行展开。
function difference(text,other){
  let start=0,end=0;
  const size=Math.min(text.length,other.length);
  while(start<size&&text[start]===other[start])start++;
  while(end<size-start&&text[text.length-end-1]===other[other.length-end-1])end++;
  if(start&&/[\uD800-\uDBFF]/.test(text[start-1]))start--;
  if(end&&/[\uDC00-\uDFFF]/.test(text[text.length-end]))end--;
  const excerpt=text.slice(start,text.length-end);
  return [
    (start>60?"…":"")+text.slice(Math.max(0,start-60),start),
    (excerpt.length>400?excerpt.slice(0,400)+"…":excerpt)||"（空）",
    text.slice(text.length-end,text.length-end+60)+(end>60?"…":"")
  ];
}

export function mountSync({$,storage,command,notify,el,page,openStorage,load,requestRefresh,notes}){
  const button=$("sync"),details=$("report"),banner=$("connection");
  const account=$("nasAccount");
  function accountEntry(state){
    const local=!state.mode||state.mode==="local";
    const login=local&&!state.hasNasConnection;
    account.dataset.page=login?"nas-login":"storage";
    const key=login?"lib.nav.nasLogin":local?"lib.nav.nasResume":
      state.nas==="login"?"lib.nav.nasReconnect":state.service?"lib.nav.nasAccount":"lib.empty.storage";
    const span=account.querySelector("span");
    span.dataset.key=key;
    span.textContent=t(key);
  }
  const report=page(details,"存储与同步"),rows=el("div");
  report.content.append(rows);
  const action=(label,fn,style="")=>{
    const b=el("button",label,style);
    b.type="button";b.onclick=fn;
    return b;
  };
  function progressText(progress){
    return progress?.total?"同步中 · "+progress.done+"/"+progress.total:progress?"正在同步…":"";
  }
  const service=createSync({storage,refresh:load,requestRefresh,
    changed(onlyProgress){
      if(!onlyProgress)return render();
      button.disabled=true;
      button.textContent=progressText(service.view.progress);
    },
    completed(result){
      const r=result.Ok;
      if(r)notify("上传 "+r.uploaded+" 条，下载 "+r.downloaded+" 条"+(r.research_synced?"，研究数据已同步":"")+(r.conflicts.length||r.skipped.length?"，请查看同步详情":""));
      else notify(result.Err);
    }
  });
  const {context,current,dual,offline,incomplete,frozen,sync,failure}=service;
  const refresh=()=>load();
  banner.setAttribute("role","status");
  details.setAttribute("aria-live","polite");

  // 一次完整读取、一次完整同步和密码是否在内存里是三个不同状态。
  function render(){
    const {state,count,failed,progress}=service.view;
    accountEntry(state);
    const result=state.report?.Ok;
    const pending=result?result.conflicts.length+result.skipped.length:0;
    let status="",message="",tone="",cta="重新读取",handle=refresh;
    if(failed){
      status="读取失败";
      message="知识库读取失败，暂时无法确认笔记状态。";
    }else if(offline()){
      status=state.nas==="login"?"NAS 未连接":"NAS 离线";
      message=state.readonly
        ?"正在查看只读离线副本"+(state.cachedAt?" · "+timestamp(state.cachedAt):"")
        :dual()?"当前可读本地摘录 "+count+" 条":"此设备没有可用的离线副本。";
      if(dual()&&state.lastSync)message+="　上次完整同步 "+timestamp(state.lastSync);
      else if(!state.readonly&&state.lastRead)message+="　上次完整读取 "+timestamp(state.lastRead);
      if(state.nas==="login"){cta="重新连接";handle=openStorage;}
      else cta="重试连接";
    }else if(incomplete()){
      status="读取不完整";
      message=state.readonly?"当前为上次保存的只读副本。":"部分摘录未能读取，请检查存储位置后重试。";
    }else if(state.report?.Err){
      status="同步失败";
      message="请查看原因后重试。";cta="查看详情";handle=showReport;
    }else if(pending){
      status=pending+" 项待处理";
      message="有内容需要核对，请查看同步详情。";cta="查看详情";handle=showReport;
    }else if(dual()){
      status=state.lastSync?"上次同步 "+timestamp(state.lastSync):"尚未同步";
      if(state.lastSync)tone="ok";
    }else if(state.mode==="nas"){
      status="NAS 已连接";tone="ok";
    }
    if(message)tone="warn";
    button.hidden=!dual()||offline()||failed;
    button.disabled=!!progress;
    button.textContent=progressText(progress)||t("lib.nav.sync");
    details.hidden=!status;
    details.textContent=status;
    details.dataset.state=tone;
    details.title=status+" · 查看详情";
    details.onclick=showReport;
    if(report.open)drawReport();
    banner.replaceChildren();
    banner.hidden=!message;
    if(!message)return;
    const text=el("div");
    text.append(el("b",status),el("small",message));
    banner.append(text,action(cta,handle));
  }
  function reset(){
    report.close();
    service.reset();
    accountEntry({});
    button.hidden=details.hidden=banner.hidden=true;
    compare.close();
  }
  function update(result){
    if(service.update(result))compare.close();
  }
  function showReport(){
    report.show();
    drawReport();
  }
  function drawReport(){
    const {state,issues}=service.view;
    const target=context(),result=state.report?.Ok,params=[];
    const summary=[
      state.lastRead&&"上次完整读取 "+timestamp(state.lastRead),
      state.lastSync&&"上次完整同步 "+timestamp(state.lastSync),
      result&&"上次同步上传 "+result.uploaded+" 条，下载 "+result.downloaded+" 条",
      result?.research_synced&&"研究数据已同步"
    ].filter(Boolean).join("。");
    if(incomplete()){
      for(const reason of issues)params.push(el("p",reason));
      params.push(action("打开存储与同步",openStorage,"link"));
    }
    if(state.report?.Err)params.push(el("p",state.report.Err,"danger"));
    for(const path of result?.conflicts||[]){
      params.push(action(path+" ›",()=>{
        if(current(target))conflict(path);
        else notify("存储位置已变化，请重新查看。");
      },"link"));
    }
    for(const file of result?.research_conflicts||[]){
      params.push(action(file==="schema.md"?"比较项目规则 ›":"比较研究动态、假设和实验 ›",()=>{
        compareResearch(target,file).catch(e=>notify(String(e)));
      },"link"));
    }
    for(const text of result?.skipped||[])params.push(el("p","未同步 · "+text));
    rows.replaceChildren(el("p",summary||details.textContent),...params);
  }
  async function compareResearch(target,file){
    const {local,nas,localVersion,nasVersion}=await storage.compareResearch({...target,file});
    if(!current(target))return;
    const items=[],choice=el("select");
    choice.setAttribute("aria-label","保留的版本");
    choice.add(new Option("选择要保留的版本",""));
    for(const [key,label,raw] of [["local","本地",local],["nas","NAS",nas]]){
      if(raw==null){items.push(el("p",label+"未找到文件"));continue;}
      const panel=el("details",null,"syncRaw");
      panel.append(el("summary","查看"+label+"版本"),el("pre",raw));
      items.push(panel);
      choice.add(new Option("保留"+label+"版本",key));
    }
    command(file==="schema.md"?"项目规则冲突":"研究动态、假设和实验冲突",
      "选择后将用这份完整文件替换另一份，原有版本会备份到本地 .magpieclip-sync 文件夹。",
      [...items,choice],"保留所选版本并同步",async()=>{
        if(!choice.value)throw Error("请选择要保留的版本。");
        if(!current(target)||service.view.progress)throw Error("状态已变化，请重新查看。");
        await storage.resolveResearch({...target,file,localVersion,nasVersion,winner:choice.value});
        if(current(target))void sync(target);
      });
  }
  button.onclick=()=>{
    const target=context();
    command("双向同步","同步本地和 NAS 的摘录、图片和录音"+(service.view.state.sharedResearch?"，并合并项目规则、研究动态、假设和实验记录":"")+"。遇到冲突时等你选择。",[],"立即同步",()=>{
      if(!current(target)||service.view.progress)throw Error("状态已变化，请重新查看。");
      void sync(target);
    });
  };
  storage.onProgress(service.onProgress);
  storage.onFinished(service.onFinished);

  function picture(n){
    const pictures=document.createDocumentFragment();
    for(const file of n.images)pictures.append(attachmentImage(n,file));
    return pictures;
  }
  function snapshot(n){
    const raw=el("details",null,"syncRaw");
    raw.append(el("summary","查看原文与属性"));
    raw.ontoggle=()=>{
      if(raw.open&&!raw.querySelector("pre")){
        if(n.image)raw.append(picture(n));
        raw.append(el("pre",rawText(n)));
      }
    };
    return raw;
  }
  function panel(label,n,other){
    const box=el("div",null,"syncVersion");
    box.append(el("b",label));
    if(!n){box.append(el("p","此位置未找到这条摘录。"));return box;}
    function pair(name,value,against){
      if(value===against)return;
      const part=el("div",null,"syncText");
      if(against===undefined)part.textContent=value.slice(0,480)+(value.length>480?"…":"");
      else{
        const [before,change,after]=difference(value,against);
        part.append(before,el("mark",change),after);
      }
      box.append(el("small",name),part);
    }
    if(other){
      for(const [name,value] of fields)pair(name,value(n),value(other));
    }else pair("正文",n.body);
    if(n.images.join(",")!==(other?.images.join(",")||""))box.append(n.image?picture(n):el("p","没有附图"));
    if((n.audio||[]).join(",")!==(other?.audio||[]).join(",")){
      if(n.audio?.length)box.append(...recordingPlayers(n));
      else box.append(el("p","没有录音"));
    }
    if(box.childElementCount===1)pair("文件属性与格式",rawText(n),rawText(other));
    box.append(snapshot(n));
    return box;
  }

  // 缺失必须由两边完整读取并由后端再次确认。失联和读取不完整绝不是删除指令。
  const compare=el("dialog",null,"syncCompare");
  compare.setAttribute("aria-labelledby","syncTitle");
  compare.onclose=()=>{if(!compare.open)compare.replaceChildren();};
  document.body.append(compare);
  function conflict(path){
    const target=context();
    const find=prefix=>notes().find(n=>n.name===prefix+":"+path&&!n.trash);
    const local=find("local"),nas=find("nas"),both=local&&nas;
    const name=local?.title||nas?.title||path;
    const title=el("h2",both?"两边都修改了这条摘录":"两边的摘录不一致");
    title.id="syncTitle";
    const message=el("p"),bar=el("footer"),cancel=action("稍后处理",()=>compare.close());
    cancel.autofocus=true;
    let saving=false;
    const blocked=()=>!service.canResolve(target,path,local,nas)||
      find("local")?.version!==local?.version||find("nas")?.version!==nas?.version;
    compare.oncancel=e=>{if(saving)e.preventDefault();};
    compare.replaceChildren(title,el("b",name),el("small",path));
    function unavailable(){
      message.textContent="两边的最新状态尚未确认。请重新读取，连接正常后再核对。";
      bar.replaceChildren(cancel,action("重新读取",()=>{compare.close();refresh();},"primary"));
    }
    async function apply(winner){
      if(saving)return;
      if(blocked())return unavailable();
      saving=true;
      for(const b of bar.children)b.disabled=true;
      message.textContent="正在核对两边的版本并保存…";
      try{
        const copy=await storage.resolve({...target,path,winner,localVersion:local?.version??null,nasVersion:nas?.version??null});
        compare.close();
        await load();
        if(current(target))notify(copy?"已保留两份，副本为 "+copy:"已处理这条摘录");
      }catch(error){
        if(compare.open){
          unavailable();
          message.textContent=String(error)+" 请重新读取后再核对。";
          cancel.disabled=false;
        }
      }finally{saving=false;}
    }
    function confirm(winner){
      const dest=winner==="local"?"NAS":"本地",source=winner==="local"?"本地":"NAS";
      message.textContent=both?"将用"+source+"版本覆盖"+dest+"版本。旧内容会保存在历史版本中。"
        :"将把"+dest+"仅剩的版本移到回收站，两个位置都会移除这条摘录。";
      bar.replaceChildren(action("返回比较",()=>{choices();cancel.focus();}),action(both?"确认覆盖"+dest+"版本":"移到回收站",()=>apply(winner),"dangerFill primary"));
      bar.firstChild.focus();
    }
    function choices(){
      if(blocked())return unavailable();
      if(both){
        message.textContent="保留两份会让原文件沿用 NAS 版本，本地版本另存为「本地副本」，两边都能看到。";
        bar.replaceChildren(cancel,action("仅保留本地…",()=>confirm("local")),action("仅保留 NAS…",()=>confirm("nas")),action("保留两份",()=>apply("both"),"primary"));
      }else{
        const dest=local?"NAS":"本地",source=local?"本地":"NAS";
        message.textContent=dest+"未找到此文件。可以从"+source+"恢复，也可以将剩余版本移到回收站。";
        bar.replaceChildren(cancel,action("移到回收站…",()=>confirm(local?"nas":"local"),"danger"),action("恢复到"+dest,()=>apply(local?"local":"nas"),"primary"));
      }
    }
    if(!blocked()){
      const pair=el("div",null,"syncPair");
      pair.append(panel("本地",local,nas),panel("NAS",nas,local));compare.append(pair);
    }
    message.setAttribute("role","status");
    compare.append(message,bar);choices();compare.showModal();
  }

  async function history(n){
    const target=context();
    try{
      const versions=await storage.history({...target,name:n.name});
      if(!current(target)||document.querySelector("dialog[open]"))return;
      if(!versions.length)return notify("这条摘录还没有历史版本。");
      const select=el("select"),preview=el("div",null,"syncPreview");
      select.setAttribute("aria-label","选择历史版本");
      for(const version of versions)select.append(new Option(new Date(version.time).toLocaleString(),version.id));
      select.onchange=()=>{
        const old=parse({name:n.name,raw:versions[select.selectedIndex].raw});
        preview.replaceChildren(panel("历史版本",old,n));
      };
      select.onchange();
      command("历史版本","高亮显示与当前版本不同的内容。请核对后恢复。",[select,preview],"恢复此版本",async()=>{
        if(!current(target)||frozen())throw Error("存储状态已变化，请重新读取。");
        await storage.restore({...target,item:{name:n.name,version:n.version},id:select.value});
        await load();notify("已恢复历史版本");
      });
    }catch(error){notify(String(error));}
  }
  return {reset,history,update,failure,dual,get unavailable(){return incomplete();},get readOnly(){return frozen();}};
}
