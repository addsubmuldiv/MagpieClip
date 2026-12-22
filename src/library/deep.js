import {computerRelay} from "./report-relay.js";
import {invoke} from "@tauri-apps/api/core";
import {reportCenter} from "../shared/DeepResearch";
import {researchModel} from "../desktop/deep";
import {textDigest} from "../clip/permissions.js";
import {desktop} from "../desktop/library.js";
import {requestAI} from "./ai-request.js";
import {jobs} from "../core/deep.js";
import {deviceSchedules} from "../core/device-schedules.js";

export function desktopReports({library,semantic,research,open,reload}){
  const identity=()=>library.current?.identity||"";
  const receiver=computerRelay(library,reload);
  const button=document.getElementById("deepReports");
  const page=research.page(button,"深度研究");
  page.target=document.createElement("div");
  page.content.append(page.target);
  function currentRoots(id){
    if(identity()!==id)throw Error("个人库已切换");
    const roots=research.list().filter(r=>r.data&&!r.error);
    if(!roots.length)throw Error("正在读取项目");
    return roots;
  }
  const exchange=deviceSchedules(localStorage,{
    role:"desktop",hash:textDigest,
    send:(identity,data)=>invoke("report_mailbox",{identity,data}),
    projects:id=>currentRoots(id).flatMap(r=>r.data.rules.topics),
    documents:(id,topic)=>{
      const roots=currentRoots(id).filter(r=>r.data.rules.topics.some(t=>t.id===topic));
      if(roots.length!==1)throw Error("请核对项目");
      const {rules,docs}=roots[0].data;
      const {terms,question}=rules.topics.find(t=>t.id===topic);
      return {terms,question,docs:docs.filter(n=>n.topicIds.includes(topic)&&!n.trash)};
    },
  });
  const reports=reportCenter({
    schedule:{scope:async()=>identity(),model:researchModel,
      exchange},
    relay:receiver.relay,allowed:receiver.allowed,
    identity,model:researchModel,digest:textDigest,
    docs:async()=>library.current?.notes||[],
    engine:()=>semantic,
    async start(){
      // 研究规则异步加载。未取得时不扩大范围，仍可分析本篇。
      for(let i=0;i<50&&research.list().some(r=>!r.data&&!r.error);i++)await new Promise(r=>setTimeout(r,100));
    },
    scope(note){
      const root=research.list().find(r=>r.key===note.name.split(":")[0]);
      if(!root?.data||root.error)return [];
      const {docs,rules}=root.data;
      const current=docs.find(n=>n.name===note.name);
      if(!current)return [];
      const restricted=new Set(rules.topics.filter(t=>t.cross===false).map(t=>t.id));
      return docs.filter(n=>!n.dismissed?.includes(current.id)&&!current.dismissed?.includes(n.id)&&
        (n.topicIds.some(id=>current.topicIds.includes(id))||
          ![...n.topicIds,...current.topicIds].some(id=>restricted.has(id))));
    },
    fetch:(source,query,page)=>desktop.fetchResults({source,query,page,recent:true,
      request:Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("")}),
    send:([first,...rows],model)=>requestAI({task:"deepResearch",model,timeout:210000,messages:[
      {role:"system",content:first.text.slice(first.text.indexOf("\n")+1)},
      {role:"user",content:JSON.stringify(rows)}
    ]}),
    async notify(id){
      localStorage.setItem("magpie.latestReport",id);
      await invoke("notify",{message:"深度研究已完成\n点击查看研究报告",kind:"report"});
    },
    async open(ref){
      if(ref.url?.startsWith("https://")){await desktop.openUrl(ref.url);return true;}
      const n=library.current?.notes.find(n=>!n.trash&&(n.name===ref.name||n.replica===ref.name||ref.magpieId&&n.magpieId===ref.magpieId));
      if(!n||n.version!==ref.version&&!n.body.includes(ref.text))return false;
      open(n);return true;
    }
  },page);
  page.onHide=reports.changed;
  receiver.start(reports.run);
  setInterval(()=>void reports.plans.tick(),30000);
  window.addEventListener("pagehide",()=>void reports.plans.leave());
  const list=()=>jobs(localStorage,identity());
  function refresh(){
    const n=list().filter(j=>j.state!=="done").length;
    button.querySelector("small").textContent=n?String(n):"";
  }
  button.onclick=reports.reopen;
  window.addEventListener("magpie-reports",refresh);
  window.addEventListener("storage",event=>{
    if(!event.key?.startsWith("magpie.deep.job."))return;
    refresh();
    // 保存通知和 storage 到达顺序不固定。列表尚未刷新时由加载完成后的 resume 接手。
    const id=event.key.slice("magpie.deep.job.".length);
    if(event.newValue&&library.current?.notes.some(n=>!n.trash&&n.magpieId===id))void reports.run();
  });
  const resume=()=>{
    reports.resetLibrary();
    refresh();
    const click=Number(localStorage.getItem("magpie.openReport"));
    if(click&&Date.now()-click<30000){
      localStorage.removeItem("magpie.openReport");
      reports.show(localStorage.getItem("magpie.latestReport")||"");
    }
    void reports.run();
    void receiver.poll();
    void reports.plans.tick();
  };
  return {...reports,resume};
}
