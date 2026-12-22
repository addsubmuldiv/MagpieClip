import {test} from "node:test";
import assert from "node:assert/strict";
import {requestAI} from "../src/shared/aiRequest.js";
import {classificationPayload,researchRows,validResearchRows,bindCitations} from "../src/library/ai-batch.js";
import {createJobs} from "../src/core/jobs.js";
import {textDigest} from "../src/clip/permissions.js";
import {jobKey} from "../src/library/feed-store.js";

test("流式调用区分推理和正文，保留失败前的部分结果，提前停止等待注册完成后真正取消",async()=>{
  const phases=[];
  const model={id:"p",model:"model",destination:"destination"};
  const result=await requestAI({model,task:"classify",onProgress:p=>phases.push(p.phase)},{
    async start(args,receive){
      assert.equal(args.task,"classify");
      assert.equal(args.provider,"p");
      assert.equal(args.destination,"destination");
      receive({type:"thinking"});receive({type:"delta",content:"中文"});receive({type:"done"});
    }
  });
  assert.equal(result,"中文");
  assert.deepEqual(phases,["等待模型响应","正在推理","正在接收结果"]);
  const abort=new AbortController(),cancelled=[];
  let register;
  const interrupted=requestAI({requestId:"req",signal:abort.signal},{
    start(args,receive){receive({type:"delta",content:"半段"});return new Promise(resolve=>{register=resolve;});},
    async cancel(id){cancelled.push(id);}
  });
  abort.abort();
  await assert.rejects(interrupted,e=>e.partial==="半段"&&/停止/.test(e.message));
  assert.deepEqual(cancelled,[]);
  register();await Promise.resolve();
  assert.deepEqual(cancelled,["req"]);
});
test("超时通知宿主取消，忽略迟到的事件",async()=>{
  let cancelled,late;
  await assert.rejects(requestAI({timeout:5,requestId:"timeout"},{
    async start(args,receive){late=receive;},
    async cancel(id){cancelled=id;}
  }),/超时/);
  late({type:"done"});
  assert.equal(cancelled,"timeout");
});

test("归类发送标题、摘要、长文首中尾和主题命中段，控制预算且不切断 Emoji",()=>{
  const topic={title:"瓶颈",terms:["内存泄漏"],exclude:[]};
  const body="开头"+"🥢".repeat(5000)+"中间"+"。".repeat(5500)+"内存泄漏"+"结".repeat(4500)+"末尾";
  const doc={title:"标题",summary:"摘要",image:"秘密",thought:"秘密",body};
  const payload=classificationPayload(doc,[topic]);
  assert.ok([...payload.body].length<=2000);
  assert.match(payload.body,/^开头.*中间.*内存泄漏.*末尾$/s);
  assert.ok(payload.body.isWellFormed());
  assert.deepEqual(Object.keys(payload),["title","summary","body"]);
  assert.deepEqual(classificationPayload({...doc,body:"短文"},[]),{title:"标题",summary:"摘要",body:"短文"});
});

const note=(id,body)=>({id,magpieId:id,version:id+"1",name:"local:"+id+".md",topicIds:[id],tags:[],title:id,body,summary:""});
const sourceQuote="从业者往往需要长时间学习。",quote="人才培养成本很高。";
function fixture(){
  const a=note("a","说明".repeat(500)+sourceQuote),b=note("b",quote);
  const data={docs:[a,b],rules:{topics:[{id:"a",title:"学校",terms:[]},{id:"b",title:"企业",terms:[]}]}};
  const link={note:b,sourceQuote,quote,cross:true};
  const insights=new Map([[a.name,{links:[link]}]]);
  return {a,b,link,data,insights};
}
test("自动研究优先取同库语义双引文，不能越过权限、正文范围和版本",()=>{
  const {a,b,link,data,insights}=fixture();
  const rows=researchRows(a,data,insights,true);
  assert.equal(rows.length,2);
  assert.equal(bindCitations([{sources:[1,2]}],rows)[0].sources[0].quote,sourceQuote);
  assert.equal(researchRows(a,data,insights,false).length,1);
  assert.equal(validResearchRows(rows,data,false),false);
  data.rules.topics[1].cross=false;
  assert.equal(validResearchRows(rows,data,true),false);
  assert.equal(researchRows(a,data,insights,true).length,1);
  data.rules.topics[1].cross=true;
  b.topicIds=[];
  assert.equal(researchRows(a,data,insights,true).length,1);
  b.topicIds=["a"];link.cross=false;
  assert.equal(researchRows(a,data,insights,false).length,2);
  b.topicIds=["b"];link.cross=true;
  a.body="正文".repeat(3500)+sourceQuote;
  assert.equal(researchRows(a,data,insights,true).length,1);
  a.body=sourceQuote;
  link.note={...b,version:"old"};
  assert.equal(researchRows(a,data,insights,true).length,1);
  link.note=b;
  b.dismissed=["a"];
  assert.equal(researchRows(a,data,insights,true).length,1);
  b.dismissed=[];b.name="nas:b.md";
  assert.equal(researchRows(a,data,insights,true).length,1);
});
const output=JSON.stringify([{kind:"借鉴",reason:"关联原因",limit:"需确认",experiment:"实验",hypothesis:"假设",sources:[1,2]}]);
async function queue(send,modelFor=async()=>({id:'p',model:'m',ready:true})){
  const {a,b,data,insights}=fixture(),memory=new Map();
  const storage={
    get length(){return memory.size;},key:i=>[...memory.keys()][i],
    getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)
  };
  const entry={identity:"id",id:a.id,research:true,cross:true,bodyHash:await textDigest(a.body),titleHash:await textDigest(a.title)};
  storage.setItem(jobKey+a.id,JSON.stringify(entry));
  const feed={data:{analyses:[]},async change(fn){fn(this.data);}};
  const root={data,insights,feed};
  const prefs={research:true,cross:true};
  const jobs=createJobs({storage,roots:()=>[root],context:()=>({identity:"id"}),policy:()=>prefs,
    render(){},send,textDigest,modelFor});
  return {a,b,root,jobs,storage,prefs,feed};
}
test("后台生成完毕但写回失败，可重试保存且不再次请求模型，输出不落盘",async()=>{
  let requests=0;
  const {jobs,storage,feed}=await queue(async({messages})=>{
    requests++;
    assert.equal(JSON.parse(messages[1].content).length,2);
    return output;
  });
  const change=feed.change;
  feed.change=()=>{throw Error("只读");};
  await jobs.run();
  const [failed]=jobs.list();
  assert.equal(failed.result.output,output);
  assert.doesNotMatch(storage.getItem(jobKey+"a"),/关联原因|人才培养|从业者/);
  feed.change=change;
  await jobs.retry(failed,true);
  assert.equal(feed.data.analyses[0].items[0].sources[0].quote,sourceQuote);
  assert.equal(requests,1);
  assert.equal(jobs.list().length,0);
});
test("失败信息分类，过滤响应中的密钥，不在重载后自动重发",async()=>{
  let count=0;
  const {jobs,storage}=await queue(async()=>{count++;throw Error("HTTP 401 sk-secret");});
  await jobs.run();await jobs.run();
  assert.equal(count,1);
  assert.equal(jobs.list()[0].action,"settings");
  assert.doesNotMatch(storage.getItem(jobKey+"a"),/sk-secret/);
});
test("模型输出格式错误只在当前会话保留，切换时清除",async()=>{
  const {jobs,storage}=await queue(async()=>"错误回复");
  await jobs.run();
  assert.equal(jobs.list()[0].result.output,"错误回复");
  assert.doesNotMatch(storage.getItem(jobKey+"a"),/错误回复/);
  jobs.reset();
  assert.equal(jobs.list()[0].result,null);
});
test("旧版本、权限变化时已有结果不能直接写回",async()=>{
  let requests=0;
  const {jobs,prefs,feed}=await queue(async()=>{requests++;return output;});
  const change=feed.change;
  feed.change=()=>{throw Error("写入失败");};
  await jobs.run();
  feed.change=change;prefs.cross=false;
  await jobs.retry(jobs.list()[0],true);
  assert.equal(requests,1);
  assert.equal(feed.data.analyses.length,0);
  assert.match(jobs.list()[0].problem,/授权/);
});

test("模型变更后中止进行中的请求，保留重新授权标记，需手动确认才可再发",async()=>{
  let count=0,ready;
  const started=new Promise(resolve=>{ready=resolve;});
  const {jobs,storage,feed}=await queue(async({signal})=>{
    if(++count>1)return output;
    ready();
    return new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error("已停止"))));
  });
  const run=jobs.run();
  await started;
  const task=JSON.parse(storage.getItem(jobKey+"a"));
  storage.setItem(jobKey+"a",JSON.stringify({...task,requiresApproval:true,problem:"请重新授权"}));
  jobs.checkPermissions();
  await run;
  await jobs.run();
  assert.equal(count,1);
  assert.equal(jobs.list()[0].requiresApproval,true);
  await jobs.retry(jobs.list()[0]);
  assert.equal(count,2);
  assert.equal(feed.data.analyses.length,1);
});

test("等待索引期间多次收到刷新不会抢跑，索引就绪后只执行一次",async()=>{
  let count=0;
  const {jobs,root}=await queue(async()=>{count++;return output;});
  root.insightsPending=true;
  await Promise.all([jobs.run(),jobs.run()]);
  assert.equal(count,0);
  root.insightsPending=false;
  await Promise.all([jobs.run(),jobs.run()]);
  assert.equal(count,1);
});

test("队列接收方改变后禁止自动发送，只有用户确认后才重试",async()=>{
  let sends=0;
  const {jobs,storage}=await queue(async()=>{sends++;return output;});
  const key=jobKey+"a",job=JSON.parse(storage.getItem(key));
  job.recipients={research:await textDigest(JSON.stringify(["p","original-service","m"]))};
  storage.setItem(key,JSON.stringify(job));
  await jobs.run();
  await jobs.run();
  assert.equal(sends,0);
  const [blocked]=jobs.list();
  assert.equal(blocked.requiresApproval,true);
  await jobs.retry(blocked);
  assert.equal(sends,1);
});

test("确认后到真正发送前服务再次切换，仍需重新授权",async()=>{
  let sends=0,preview=0;
  const {jobs,storage}=await queue(async()=>{sends++;return output;},
    async()=>({id:"p",model:"m",ready:true,destination:String(++preview)}));
  const key=jobKey+"a",job=JSON.parse(storage.getItem(key));
  storage.setItem(key,JSON.stringify({...job,requiresApproval:true}));
  await jobs.retry(jobs.list()[0]);
  assert.equal(sends,0);
  assert.equal(jobs.list()[0].requiresApproval,true);
});
