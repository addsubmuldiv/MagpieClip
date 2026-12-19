import assert from "node:assert/strict";
import {test} from "node:test";
import {progressSignals,topicProgress,rankSignals,suggestionKey} from "../src/library/research-progress.js";
import {eventsFor,actionState} from "../src/library/feed-store.js";

function sample(){
  const old={id:"a",name:"local:a",title:"初始对照",body:"同步等待影响吞吐量。",tags:[],thought:"",topicIds:["t"],version:"a1",date:new Date("2025-01-01")};
  const n={...old,name:"local:b",id:"b",title:"新记录",version:"b1",body:"使用异步调度时，吞吐量下降。",date:new Date("2025-03-05")};
  const h={id:"h",doc:"a",status:"待验证",updated:+old.date+1000,text:"吞吐量提高",topics:["t"],
    sources:[{id:"a",version:"a1",quote:old.body}]};
  const link={note:old,sourceQuote:n.body,quote:old.body,mechanism:"拖尾效应",reason:"检查等待时间",kind:"相似机制"};
  const insights=new Map([[n.name,{links:[link]}],[old.name,{links:[{...link,note:n,sourceQuote:old.body,quote:n.body}]}]]);
  return {old,n,h,insights,docs:[n,old]};
}
test("只提示后来且尚未收录的独立原文，用方向和问句区分支持、反驳与不确定",()=>{
  const {docs,h,n,insights}=sample();
  const read=()=>progressSignals(docs,[h],insights);
  assert.deepEqual(read().map(e=>e.stance),["可能反驳"]);
  h.text="吞吐量降低";assert.equal(read()[0].stance,"可能支持");
  h.text="是否会降低吞吐量？";assert.equal(read()[0].stance,"补充线索");
  assert.equal(h.status,"待验证");
  h.evidence=[{source:{id:n.id}}];assert.deepEqual(read(),[]);
  h.evidence=[];h.updated=+n.date;
  assert(!read().some(e=>e.h));
  n.name="nas:b";assert.deepEqual(read(),[]);
});
test("历史联系双向去重，沿用静音、处理和创建假设的规则",()=>{
  const {old,n,insights,docs}=sample();
  const data={hypotheses:[],analyses:[],actions:{},muted:[]};
  const events=eventsFor({docs,rules:{topics:[{id:"t",title:"性能",terms:[],exclude:[],question:""}]}},data,insights);
  assert.equal(events.length,1);
  const [e]=events;
  assert.equal(e.kind,"重新发现");assert.equal(e.n,n);assert.equal(e.row.note,old);
  assert.equal(actionState(e,data),"new");
  data.muted=["t"];assert.equal(actionState(e,data),"muted");
  n.date=new Date("2025-01-12");assert.deepEqual(progressSignals(docs,[],insights),[]);
  n.date=new Date("2025-07-01");n.body="修改后的资料";
  assert.deepEqual(progressSignals(docs,[],insights),[]);
});
test("反馈在当前库中降权，但不能越过静音或覆盖证据变更",()=>{
  const row=(kind,time,state="new")=>({r:{key:"local"},event:{kind,time,n:{version:String(time)}},state});
  const a=row("跨课题启发",5),b=row("跨课题启发",4),c=row("重新发现",2),d=row("证据待复核",1);
  const all=[a,b,c,d,row("证据待复核",6,"muted")];
  assert.deepEqual(rankSignals(all,[]),[d,a,b]);
  assert.deepEqual(rankSignals(all,[{kind:a.event.kind,key:suggestionKey(a),vote:"less"}]),[d,c,b]);
  assert.deepEqual(rankSignals(all,[{kind:c.event.kind,key:"earlier",vote:"useful"}]),[d,c,a]);
});
test("课题概览按时间合并摘录、证据、实验与报告，过滤其他课题",()=>{
  const {docs,h,n}=sample();
  h.experiments=[{title:"验证",at:+n.date+3}];
  h.evidence=[{title:"观察",kind:"反对",updated:+n.date+2}];
  const claims=["t","other"].map(topic=>({report:{topic,at:"2025-04-01",title:topic}}));
  const result=topicProgress({data:{docs,rules:{claims}},activeHypotheses:[h]},{id:"t"});
  assert.equal(result.claims.length,1);
  assert.deepEqual(result.recent.map(x=>x.kind),["研究报告","实验记录","反对证据","新增资料","待验证"]);
});
