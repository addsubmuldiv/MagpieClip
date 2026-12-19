import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createEngine} from "../src/semantic/engine.js";
import {createClient} from "../src/semantic/client.js";
import {loadEncoder} from "../src/semantic/vectors.js";
import {scopeDocuments,citationRows,defaultCitations,questionRows,validReferences,questionSuggestions} from "../src/library/research-query.js";
import {graphRows} from "../src/library/research-report.js";

const encode=loadEncoder(readFileSync(new URL("../src/semantic/potion-zh-en.bin",import.meta.url)));
const topics=[{id:"a",title:"团队协作"},{id:"b",title:"集群通信"},{id:"p",title:"个人日记",cross:false}].map(t=>({terms:[],...t}));
const note=(id,body,...topicIds)=>({name:"local:"+id+".md",version:id+"v",id,title:id,body,topicIds,tags:[]});
const a=note("a","所有任务最终都要等待最慢的 Agent。","a");
const b=note("b","分布式训练中，慢节点会拖累整个集群的训练吞吐。","b");
const c=note("c","这段材料没有课题。");
const p=note("p","晚上吃得太多了。","p");
const mixed=note("mixed","两个课题共用的资料。","p","a");
const data={rules:{topics},docs:[a,b,c,p,mixed,{...b,name:"nas:other.md",version:"nas"},
  {...note("image","配图文字。","b"),sourceId:"b"},{...note("removed","回收站。","b"),trash:true}]};

test("全库问答与多选限定同一位置，关闭跨课题的资料只在所属课题可选",()=>{
  const docs=scope=>scopeDocuments("local",data,scope).map(n=>n.id);
  assert.deepEqual(docs({mode:"all"}),["a","b","c"]);
  assert.deepEqual(docs({mode:"selected",ids:["a","p"]}),["a"]);
  assert.deepEqual(docs({mode:"selected",ids:["a","b"]}),["a","b"]);
  assert.deepEqual(docs({mode:"current",topic:"p"}),["p","mixed"]);
  assert.deepEqual(docs({mode:"selected",ids:[]}),[]);
});

async function service(docs){
  const client=createClient((receive,fail)=>{
    const send=createEngine(encode,receive);
    return {postMessage:msg=>send(structuredClone(msg)).catch(fail),terminate(){}};
  });
  await new Promise(resolve=>{
    client.subscribe(({phase})=>{if(phase==="ready")resolve();});
    client.replace("test",docs);
  });
  return client;
}
test("问答按正文语义命中拖尾案例，排除另一位置、标题、摘要、围栏及版本不符结果",async()=>{
  const other=note("other","天气很好。\n## 尾部延迟\n~~~js\n慢节点与尾部延迟。\n~~~\n![尾部延迟](file.png)");
  other.summary=other.title="尾部延迟";
  const client=await service([a,b,other]);
  const matches=async docs=>[...defaultCitations(citationRows(docs,"尾部延迟",await client.citations("尾部延迟",docs)))];
  assert.deepEqual((await matches([a,b,other])).map(r=>r.quote).sort(),[a.body,b.body].sort());
  assert.deepEqual(await matches([{...a,version:"changed"},other]),[]);
  assert.deepEqual(await matches([a]).then(rows=>rows.map(r=>r.note)),[a]);
  assert.deepEqual(citationRows([a],"尾部延迟",[{name:a.name,version:a.version,quote:"不存在"}]),[]);
});

test("长文中部可用向量检索，全文回退能取末尾原文，同文限制和结果分开列出",async()=>{
  const finding="长期睡眠不足会增加心血管疾病的风险。";
  const n=note("long","这些内容仅为前言。\n".repeat(2700)+finding+"其他内容。\n".repeat(1800)+"批量处理能提高吞吐量。但高负载条件下批量处理存在限制。");
  const client=await service([n]);
  const hits=await client.citations("health risks of insomnia",[n]);
  assert.equal(hits[0].quote,finding);
  assert.equal(hits[0].why,"语义相近");
  const rows=citationRows([n],"批量处理");
  assert.deepEqual(rows.map(r=>r.kind).sort(),["观察结果","反例或限制"].sort());
  assert.equal(defaultCitations(rows).size,2);
  const earlier=client.citations("前言",[n]),later=client.citations("批量处理",[n]);
  await earlier;
  assert.match((await later)[0].quote,/批量处理/);
});

test("连续追问只发送最近两轮和勾选原文，改版或资料移出后确认失效",()=>{
  const refs=[{id:a.id,version:a.version,quote:a.body}],rows=citationRows([a,b],"新问题");
  const chosen=[...defaultCitations(rows,refs)];
  assert.deepEqual(chosen.map(v=>v.note.id),["a"]);
  const payload=questionRows("追问",chosen,[{title:"最早",text:"旧问题"},{title:"第二轮",text:"结论 [2]"},{title:"第三轮",text:"判断"}]);
  assert.deepEqual(payload.map(r=>r.text),["追问","第二轮","结论 ","第三轮","判断",a.body]);
  assert.equal(validReferences([a,b],refs),true);
  assert.equal(validReferences([b],refs),false);
  assert.equal(validReferences([{...a,version:"next"}],refs),false);
});

test("建议问题绑定可查范围内的实际原文，禁止借此带入范围外的关联资料",()=>{
  const refs=questionSuggestions(null,[a,b],new Map([[a.name,{links:[{
    kind:"可能冲突",name:p.name,version:p.version,sourceQuote:a.body,quote:p.body
  },{kind:"相似机制",name:b.name,version:b.version,sourceQuote:a.body,quote:b.body}]}]]));
  assert.equal(refs.length,3);
  assert.ok(refs.every(row=>row.refs.length===2&&validReferences([a,b],row.refs)));
  assert.ok(!JSON.stringify(refs).includes(p.body));
});

test("关系图显示历史资料的两端引文，过滤旧版本和禁止跨课题的资料",()=>{
  const docs=[...Array.from({length:180},(_,i)=>note(String(i),"无关正文。","a")),a,b];
  const link={kind:"相似机制",name:b.name,version:b.version,cross:true,sourceQuote:a.body,quote:b.body,reason:"等待",prompt:"核对条件"};
  const rows=(patch={},list=topics)=>graphRows(topics[0],docs,[],[],list,
    new Map([[a.name,{links:[{...link,...patch}]}]])).filter(r=>r.kind===link.kind);
  assert.deepEqual(rows()[0].refs.map(r=>r.quote),[a.body,b.body]);
  assert.deepEqual(rows({version:"revoked"}),[]);
  assert.deepEqual(rows({quote:"想象原文"}),[]);
  assert.deepEqual(rows({},[topics[0],{...topics[1],cross:false}]),[]);
});
