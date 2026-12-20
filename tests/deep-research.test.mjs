import test from "node:test";
import assert from "node:assert/strict";
import {prefix,createRunner,material,related,recent,normalContext,largeContext,answerReserve} from "../src/core/deep.js";
import {createCapture} from "../src/core/capture.js";
const note={name:"local:one.md",version:"v1",magpieId:"one",title:"新样本",body:"智能体缓存命中能降低延迟吗？"};
const other={name:"local:two.md",version:"v2",magpieId:"two",title:"研究线索",body:"智能体缓存命中降低延迟，但可能产生过期结果。"};
const model={recipient:"recipient",network:true,model:"demo"};
function setup(){
  const map=new Map(),db={get length(){return map.size;},key:i=>[...map.keys()][i],getItem:k=>map.get(k),
    setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const job={id:"one",identity:"test",created:123,state:"pending",hash:"original",query:"",...model};
  const sent=[],alerts=[];
  const host={identity:()=>"test",engine:()=>null,model:async()=>model,docs:async()=>[note,other],changed(){},
    digest:async body=>body===note.body?"original":"changed",send:async rows=>{sent.push(rows);return "证据 [2]，缺失 [13]";},
    done:async id=>alerts.push(id)};
  const save=()=>db.setItem(prefix+"one",JSON.stringify(job));
  save();
  return {host,db,job,save,sent,alerts,read:()=>JSON.parse(db.getItem(prefix+"one"))};
}

test("新记录、完整命中段落和公开摘要同窗，超过旧的 24 KB 时尾部也保留",async()=>{
  const long=note.body.repeat(8000)+"最后一个新发现";
  const source={...other,body:other.body+"后续实验。".repeat(1000)+"尾部条件\n无关段落"};
  const local=await related(note,[note,source,{...other,trash:true},{...other,name:"nas:copy.md"}]);
  assert.equal(local.length,1);
  assert.ok(local[0].text.endsWith("尾部条件"));
  const {input,tokens}=await material({...note,body:long},local,[{date:"2026-12-20",title:"论文",text:"摘要".repeat(1800)}],"recipient");
  assert.equal(input[1].text,long);
  assert.equal(input[2].text,local[0].text);
  assert.equal(input[3].text.length,3600);
  assert.ok(tokens>24000&&tokens<normalContext-answerReserve);
  assert.ok(!JSON.stringify(input).includes("local:"));
});

test("512K 和 1M 使用总 token 预算，超过上限不自动截断新记录",async()=>{
  const long={...note,body:" apple".repeat(530000)};
  await assert.rejects(material(long,[],[],"x"),/context/);
  const r=await material(long,[],[],"x",largeContext);
  assert.equal(r.input[1].text,long.body.trim());
  assert.ok(r.tokens>normalContext&&r.tokens+answerReserve<=largeContext);
  const skipped=await material(note,[{title:"long",text:long.body}],[],"x");
  assert.equal(skipped.omitted,1);
  assert.equal(skipped.input.length,2);
});

test("近 30 天仅发送确认的检索词，过滤旧资料、无日期、重复来源和失败来源",async()=>{
  const queries=[];
  const run=await recent("agent cache",async(source,query)=>{
    queries.push(query);
    if(source==="web")throw Error("network");
    if(source==="paper")return {message:{items:[{title:["完整论文"],DOI:"10.1234/test",abstract:"摘要".repeat(1300),published:{"date-parts":[[2026,12,3]]}}]}};
    return {items:["2026-12-18","2026-11-01","","2026-12-18"].map(date=>({
      full_name:"test/demo",html_url:"https://github.com/test/r"+date,updated_at:date
    }))};
  },Date.parse("2026-12-21T06:00:00Z"));
  assert.deepEqual(queries,Array(3).fill("agent cache"));
  assert.equal(run.rows.length,2);
  assert.equal(run.rows[0].text.length,2600);
  assert.equal(run.warnings.length,1);
});

test("重复唤醒仅发送一次，完成后通知，引用只绑定实有来源",async()=>{
  const {host,db,read,sent,alerts}=setup();
  const runner=createRunner(host,db);
  await Promise.all([runner.run(),runner.run(),runner.run()]);
  assert.equal(sent.length,1);
  assert.deepEqual(alerts,["one"]);
  assert.equal(read().state,"done");
  assert.equal(read().report.text,"证据 [2]，缺失 [来源待核实]");
  assert.equal(read().report.refs.length,2);
  assert.equal(read().report.refs[0].text,"");
});

test("中断、授权变化、原文变化、取消均不能静默发出模型请求",async()=>{
  for(const reason of ["interrupted","recipient","original","cancel","network"]){
    const {host,db,job,save,sent,alerts}=setup();
    if(reason==="interrupted")job.state="sending";
    if(reason==="recipient")job.recipient="changed";
    if(reason==="original")job.hash="wrong";
    if(reason==="cancel")host.engine=()=>{db.removeItem(prefix+"one");return null;};
    if(reason==="network"){job.query="approved";host.model=async()=>({...model,network:false});}
    save();
    await createRunner(host,db).run();
    assert.equal(sent.length,0);assert.equal(alerts.length,0);
  }
});

test("桌面保存失败撤销任务，选择深度研究时不重复启动旧的自动研究",async()=>{
  const {db,job}=setup();db.removeItem(prefix+"one");
  const values={body:"一份文字",title:"",source:"",tags:"",app:"",note:""};
  let reject=true;
  const client=createCapture({storage:()=>db,textDigest:async()=>"digest",policy:()=>({research:true}),
    save:async args=>{assert.ok(args.background);assert.equal(args.allowResearch,false);if(reject)throw Error("failed");}});
  const submit=()=>client.saveCapture({values,scope:{identity:"test"},id:"one",deep:job});
  await assert.rejects(submit(),/failed/);assert.equal(db.length,0);
  reject=false;await submit();assert.equal(db.length,1);assert.ok(db.getItem(prefix+"one"));
});

test("自动提词能提取机制与英文专名，敏感记录不自动发起公开搜索",async()=>{
  const {queryFor}=await import("../src/core/research-terms.js");
  assert.equal(queryFor("如何优化多智能体的缓存与延迟？",true),"multi-agent cache latency");
  assert.match(queryFor("AI Agent 的长期记忆如何评测"),/long term memory/);
  assert.match(queryFor("固态电池电解质的新进展"),/solid state battery/);
  assert.equal(queryFor("未公开实验代号 Alpha，缓存延迟 3ms",true),"");
  assert.doesNotMatch(queryFor("缓存命中 https://example.org/path user@example.org"),/example|user|path/);
});

test("正文合并编号与中文编号均能定位，未引用和不可靠来源分别标明",async()=>{
  const {bindReport}=await import("../src/core/deep.js");
  const refs=[{text:"甲"},{text:"乙"},{text:"丙"},{text:"丁"}];
  const report=bindReport("证据 [1, 2]，反例【4】，不存在的来源 [9]",refs);
  assert.equal(report.text,"证据 [1][2]，反例[4]，不存在的来源 [来源待核实]");
  assert.deepEqual(report.refs.map(r=>r.cited),[true,true,false,true]);
  assert.equal(report.warnings.length,1);
  assert.match(bindReport("无编号",refs).warnings[0],/未标注有效引用/);
});
