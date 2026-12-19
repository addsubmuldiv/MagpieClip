import {test} from "node:test";
import assert from "node:assert/strict";
import {digestDiff,digestModel,priorWork,verificationPlans} from "../src/library/research-digest.js";
import {reportStatus,reportMarkdown} from "../src/library/research-report.js";
import {validateRules} from "../src/library/research-store.js";
import {wikiPages} from "../src/library/research-engine.js";

const now=Date.parse("2026-12-19"),day=86400000;
function fixture(){
  const topics=["协作","训练","其他"].map((title,i)=>({id:"t"+i,title,terms:[],exclude:[],question:title+"效率"}));
  const docs=["所有人都在等最慢的参与者。","慢节点可能导致队列堆积。","等待调度占用了大量时间。"].map((body,i)=>({
    id:"d"+i,name:"local:d"+i+".md",title:topics[i].title,version:"v"+i,body,tags:[],topicIds:["t"+i],date:new Date(now-(i?10:40)*day)
  }));
  const [a,b,c]=docs;
  const links=[b,c].map(note=>({cross:true,mechanism:"拖尾效应",note,sourceQuote:a.body,quote:note.body,prompt:"比较两类任务的等待时间。"}));
  const insights=new Map([[a.name,{links}]]);
  const h={id:"h",topics:["t0"],text:"等待能否减少？",status:"已记录结果",result:"只在条件 A 下成立",updated:now-day,
    sources:[{id:a.id,quote:a.body,version:a.version}],experiments:[{id:"x",at:now-day,title:"实验 A",comparable:false,reason:"基线改变"}]};
  const data={docs,rules:{format:1,topics,assign:{},claims:[]}};
  const build=(days=30)=>digestModel(data,topics[0],[h],[],insights,days,"claim1",now);
  return {data,a,b,c,h,links,topics,insights,build};
}
test("只用本课题已保存的公开来源，按链接去重，保留最近一次检索片段",()=>{
  const row={url:"https://doi.org/10.1234/demo",title:"论文"};
  const online=[{topic:"t0",time:1,rows:[row,{title:"越界",url:"file:///secret"}]},
    {topic:"t1",time:2,rows:[{...row,title:"其他库"}]},
    {topic:"t0",time:3,rows:[{...row,excerpt:"新摘要"}]}];
  const work=priorWork(online,["t0"]);
  assert.equal(work.length,1);assert.equal(work[0].excerpt,"新摘要");
  assert.deepEqual(priorWork(null,["t0"]),[]);
});
test("相同机制可比较多个课题，排除已忽略、过期、其他位置和禁止联想的资料",()=>{
  const {data,a,b,c,topics,insights,build}=fixture();
  const read=()=>verificationPlans(data,topics[0],insights);
  assert.deepEqual([...read()[0].destinations],["训练","其他"]);
  assert.equal(build(7).plans.length,0);
  topics[2].cross=false;
  assert.equal(read()[0].links.length,1);
  data.rules.dismissed={[a.id]:[b.id]};assert.deepEqual(read(),[]);
  data.rules.dismissed={};b.body="已经改写";assert.deepEqual(read(),[]);
  topics[2].cross=true;c.name="nas:c.md";assert.deepEqual(read(),[]);
});
test("进展报告保留结论与不可比实验，追加 Wiki 后可追踪来源变更，旧版不被覆盖",()=>{
  const {data,a,h,build}=fixture();
  const {claim,allRuns,members}=build(7);
  assert.equal(members.length,0);
  assert.match(claim.text,/只在条件 A 下成立/);assert.match(claim.text,/不可比较/);
  assert.deepEqual(reportStatus(claim,data.docs,allRuns),[]);
  data.rules.claims.push(claim);validateRules(data.rules);
  assert.match(wikiPages(data.docs,data.rules.topics,[claim])["topics/t0.md"],/研究进展/);
  assert.equal(digestDiff(claim,build(7).claim).changed,false);
  h.result="复测没有差异";
  const next=build(7);
  assert.equal(next.last,claim);assert.equal(build(30).last,undefined);
  assert.equal(digestDiff(claim,next.claim).added.length,1);
  assert.match(reportMarkdown(claim),/只在条件 A 下成立/);
  a.version="new";
  assert.equal(build(7).claim,null);assert.equal(build(7).issues.length,1);
  assert.match(reportStatus(claim,data.docs,allRuns)[0],/已变化/);
});
test("报告按证据版本比较，单纯引文编号调换不产生差异",()=>{
  const {claim}=fixture().build();
  const other=structuredClone(claim);
  other.sources.reverse();
  other.text=other.text.replace(/\[(\d+)\]/g,(_,i)=>"["+(other.sources.length+1-i)+"]");
  assert.equal(digestDiff(claim,other).changed,false);
  other.sources[0].version="changed";
  assert.equal(digestDiff(claim,other).changed,true);
});
