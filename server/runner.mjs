// 只执行库主在手机或电脑保存的计划。与客户端共用领取、提词、检索、引用和归档流程。
// 模型地址、身份和密钥不来自同步内容。服务仅记录阶段和状态码，禁止记录请求及错误正文。
import fs from "node:fs";
import {setTimeout as wait} from "node:timers/promises";
import {scheduler,grantKey} from "../src/core/schedule.js";
import {digest} from "./store.mjs";
import {nasExchange} from "./schedules.mjs";

const endpoint="https://api.openai.com/v1/";
const scope="nas-owner";
const secret="/run/secrets/magpieclip/openai.key";
function readKey(){
  const stat=fs.lstatSync(secret);
  if(!stat.isFile()||(stat.mode&0o077)||stat.uid!==process.getuid())throw Error("key");
  const key=fs.readFileSync(secret,"utf8").trim();
  if(!key||/\s/.test(key))throw Error("key");
  return key;
}
function searchURL(source,query,page){
  const from=Math.floor(Date.now()/1000)-30*86400;
  const date=new Date(from*1000).toISOString().slice(0,10);
  const [base,args]={
    paper:["https://api.crossref.org/works",{"query.bibliographic":query,filter:"from-pub-date:"+date,
      select:"DOI,title,author,published,abstract,type,relation",rows:50,offset:page*50}],
    code:["https://api.github.com/search/repositories",{q:query+" pushed:>="+date,per_page:50,page:page+1}],
    web:["https://hn.algolia.com/api/v1/search",{query,tags:"story",numericFilters:"created_at_i>="+from,hitsPerPage:50,page}]
  }[source];
  return base+"?"+new URLSearchParams(args);
}

export function nasRunner(store,{model,key=readKey,request=fetch,log=console.log}){
  const recipient=digest(endpoint+model);
  const exchange=nasExchange(store);
  // 断电恢复只补交原回执。授权由部署开关决定，密钥永不写入状态或报告。
  const state="nas-runner.json";
  const db={
    getItem:k=>k===grantKey?JSON.stringify({scope,model,recipient}):store.read(state,{})[k]??null,
    setItem(k,v){store.save(state,{...store.read(state,{}),[k]:v});},
    removeItem(k){const s=store.read(state,{});delete s[k];store.save(state,s);}
  };
  let retry=0,stopped=false;
  async function openAI(path,body){
    const headers={Authorization:"Bearer "+key(),"Content-Type":"application/json"};
    const reply=await request(endpoint+path,{headers,redirect:"error",signal:AbortSignal.timeout(body?240000:15000),
      ...(body?{method:"POST",body:JSON.stringify(body)}:{})});
    if(!reply.ok){
      await reply.body?.cancel();
      throw Object.assign(Error("OpenAI"),{status:reply.status});
    }
    return reply.json();
  }
  const runner=scheduler({
    scope:async()=>scope,exchange,digest,
    model:async()=>{
      if(stopped||retry>Date.now())return null;
      key();
      return {model,recipient,network:true};
    },
    // 仅到期时检查代理、密钥和模型访问权。失败发生在领取付费回执之前，可安全交接。
    async beginRun(){
      try{
        await import("gpt-tokenizer/encoding/o200k_base");
        const check=await openAI("models/"+encodeURIComponent(model));
        if(check.id!==model)throw Error("model");
      }catch(e){retry=Date.now()+300000;throw e;}
    },
    async fetch(source,query,page){
      // 只重试公开只读检索。服务要求等待过久时交由 recent 标明部分结果。
      const url=searchURL(source,query,page);
      for(let attempt=0;!stopped;attempt++){
        const r=await request(url,{redirect:"error",
          headers:{"User-Agent":"MagpieClip/1.0"},signal:AbortSignal.timeout(25000)});
        if(r.ok)return r.json();
        await r.body?.cancel();
        if(r.status!==429||attempt>=2)break;
        const header=r.headers.get("retry-after");
        const delay=header&&(/^\d+$/.test(header)?Number(header)*1000:Date.parse(header)-Date.now());
        if(delay>30000)break;
        await wait(Math.max(1000*2**attempt,delay||0));
      }
      throw Error("source");
    },
    async send(rows){
      if(!rows[0].text.startsWith(recipient+"\n"))throw Error("recipient");
      const result=await openAI("responses",{model,store:false,max_output_tokens:16384,
        instructions:rows[0].text.slice(recipient.length+1),input:JSON.stringify(rows.slice(1))});
      if(result.status!=="completed"||!Array.isArray(result.output))throw Error("incomplete");
      return result.output.filter(v=>v.type==="message").flatMap(v=>v.content)
        .filter(v=>v.type==="output_text").map(v=>v.text).join("\n");
    },
    failed(e,sent){log("NAS research",sent?"check delivery":"preparation failed",Number(e?.status)||"");},
    done:async()=>log("NAS research archived",model)
  },db);
  return {tick:runner.tick,stop:()=>{stopped=true;return runner.leave();}};
}

export function startNasResearch(store,env=process.env){
  if(env.MAGPIE_NAS_RESEARCH!=="1")return;
  const model=env.MAGPIE_RESEARCH_MODEL||"gpt-6.3-astra";
  const [major,minor]=process.versions.node.split(".").map(Number);
  if(!/^[a-zA-Z0-9._-]+$/.test(model)||env.HTTPS_PROXY&&(
    env.NODE_USE_ENV_PROXY!=="1"||major<22||major===22&&minor<21||major===23||major===24&&minor<5)){
    console.warn("NAS research disabled: check model and proxy runtime");return;
  }
  const runner=nasRunner(store,{model});
  const timer=setInterval(runner.tick,15000);
  void runner.tick();
  console.log("NAS research enabled",model,env.HTTPS_PROXY?"proxy":"direct");
  return ()=>{clearInterval(timer);return runner.stop();};
}
