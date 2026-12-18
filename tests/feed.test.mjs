import test from "node:test";
import assert from "node:assert/strict";
import {decodeFeed,encodeFeed,feedStore,eventsFor,actionState,candidateRows,jobKey,loadJobs,nextJob} from "../src/library/feed-store.js";
import {inspectLibrary,repairRules,recordDecision,rediscover} from "../src/library/study-log.js";

const n=(id,body)=>({id,version:id+"1",name:"local:"+id+".md",topicIds:[id],tags:[],title:id,body,summary:""});
const a=n("a","Agent 有任务依赖，需要等待。"),b=n("b","流水线会产生空闲时间。");
const fixture=()=>({docs:[a,b],rules:{topics:[{id:"a",title:"协作",terms:[]},{id:"b",title:"并行",terms:[]}]}});

test("研究动态只保留一条双向联想，静音可撤销、到期重新提醒且排除拒绝共享的课题",()=>{
  const data=decodeFeed(null),root=fixture();
  const rows=eventsFor(root,data);
  assert.equal(rows.length,1);
  const event=rows[0];
  assert.equal(event.kind,"跨课题启发");
  assert.equal(actionState(event,data),"new");
  data.actions[event.key]={state:"snoozed",until:23};
  assert.equal(actionState(event,data,22),"snoozed");
  assert.equal(actionState(event,data,23),"new");
  data.muted.push("b");
  assert.equal(actionState(event,data),"muted");
  assert.equal(candidateRows(a,root,false).length,0);
  assert.equal(candidateRows(a,root,true).length,1);
  root.rules.topics[1].cross=false;
  assert.equal(candidateRows(a,root,true).length,0);
  assert.equal(eventsFor(root,data).length,0);
});

test("过期 AI 引文不能冒充当前结论，来源移除后还能复核假设",()=>{
  const data=decodeFeed(null),root=fixture();
  const sources=root.docs.map(({id,version,body})=>({id,version,quote:body}));
  data.hypotheses.push({id:"one",doc:a.id,text:"等待是原因吗",topics:[a.id],status:"待验证",sources});
  data.analyses.push({id:a.id,version:a.version,created:10,items:[
    {kind:"借鉴",hypothesis:"假设",reason:"依据",limit:"限制",experiment:"实验",sources}
  ]});
  assert.deepEqual(decodeFeed(encodeFeed(data)),data);
  assert.ok(eventsFor(root,data).some(e=>e.kind==="AI 推断"));
  root.docs.pop();
  assert.ok(eventsFor(root,data).every(e=>e.kind==="证据待复核"));
  assert.throws(()=>decodeFeed(encodeFeed({...data,hypotheses:[{}]})));
});

test("研究动态保存按顺序写，不能覆盖另一台设备的变更",async()=>{
  let raw=null;
  const io={read:()=>raw,write:async(name,before,after)=>{
    assert.equal(name,"feed.md");
    if(raw!==before)throw Error("conflict");
    raw=after;
  }};
  const first=await feedStore(io),second=await feedStore(io);
  await Promise.all([first.change(d=>d.muted.push("a")),first.change(d=>d.muted.push("b"))]);
  await assert.rejects(second.change(d=>d.muted.push("c")),/conflict/);
  assert.deepEqual(second.data.muted,[]);
  assert.deepEqual(decodeFeed(raw).muted,["a","b"]);
});

test("任务按知识库隔离，恢复时复查授权，服务模式不重复分析",()=>{
  const jobs=[{identity:"me",id:"x",organize:true,research:true},{identity:"other",id:"y"}];
  const storage={length:jobs.length,key:i=>jobKey+jobs[i].id,getItem:key=>JSON.stringify(jobs.find(j=>key===jobKey+j.id))};
  const own=loadJobs(storage,"me");
  assert.deepEqual(own,[jobs[0]]);
  assert.equal(nextJob(own[0],{},false),"");
  assert.equal(nextJob(own[0],{research:true},false),"research");
  assert.equal(nextJob(own[0],{research:true},true),"");
  assert.equal(nextJob(own[0],{organize:true,research:true},true),"organize");
});

test("搁置条件只针对之后的同课题新材料，保留判断历史与实际实验",()=>{
  const h={id:"idea",doc:"a",text:"等待减少吗",topics:["a"],status:"待验证",sources:[{id:"a",version:"a1",quote:a.body}],
    experiments:[{id:"run",title:"测试一",at:1,comparable:false,reason:"基线变化"}]};
  const paused=recordDecision(h,{...h,status:"已搁置",result:"缺少实现",restart:"源码，复现"},12);
  assert.equal(paused.history[0].previous.status,"待验证");
  const root=fixture(),other={...n("c","有源码可用"),topicIds:["a"],date:new Date(14)};
  assert.equal(rediscover(paused,[{...other,date:new Date(10)}]),undefined);
  assert.equal(rediscover(paused,[{...other,topicIds:["b"]}]),undefined);
  assert.equal(rediscover({...paused,silenced:true},[other]),undefined);
  const data=decodeFeed(null);
  data.hypotheses.push(paused);
  root.docs.push(other);
  assert.equal(eventsFor(root,decodeFeed(encodeFeed(data))).find(e=>e.kind==="重访旧想法").n,other);
  assert.equal(decodeFeed(encodeFeed(data)).hypotheses[0].experiments[0].reason,"基线变化");
});

test("体检预览不改原规则，仅匹配当前原文的旧版本可更新",()=>{
  const root=fixture(),data=decodeFeed(null);
  root.rules.claims=[{id:"old",text:"原判断",kind:"支持",sources:[{id:a.id,version:"prev",quote:"等待"}]}];
  const issues=inspectLibrary(root,data);
  const preview=repairRules(root,issues[0].repair);
  assert.equal(preview.claims[0].sources[0].version,a.version);
  assert.equal(root.rules.claims[0].sources[0].version,"prev");
  root.docs[0]={...a,body:"无关测试"};
  assert.throws(()=>repairRules(root,issues[0].repair),/引文已变化/);
  assert.equal(inspectLibrary(root,data)[0].repair,null);
});
