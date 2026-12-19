import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {loadEncoder} from "../src/semantic/vectors.js";
import {createEngine} from "../src/semantic/engine.js";
import {createClient} from "../src/semantic/client.js";
import {prepareInsights} from "../src/library/research-insights.js";

const bytes=readFileSync(new URL("../src/semantic/potion-zh-en.bin",import.meta.url));
const encode=loadEncoder(bytes);
const note=(id,body,props={})=>({name:"local:"+id+".md",version:"v"+id,id,body,title:"",tags:[],topicIds:[],...props});
const old=note("old","长期睡眠不足会增加心血管疾病的风险。");
const unrelated=note("other","幼儿需要补充足够的营养。");
const agent=note("a","多智能体协作过程中，所有任务最终都要等待最慢的 Agent。",{topicIds:["a"]});
const train=note("b","分布式训练中，慢节点会拖累整个集群的训练吞吐。",{topicIds:["b"]});
const topics=[{id:"a",title:"多智能体协作"},{id:"b",title:"分布式训练"},
  {id:"c",title:"会员留存",question:"折扣如何影响复购率？"}].map(t=>({terms:[],exclude:[],...t}));
const root=(docs,patch={})=>({key:"local",data:{docs,rules:{topics,...patch}}});
function local(encoder=encode){
  return createClient((deliver,fail)=>{
    const receive=createEngine(encoder,deliver);
    return {postMessage:msg=>receive(structuredClone(msg)).catch(fail),terminate(){}};
  });
}
function once(listen,valid=()=>true){
  return new Promise(resolve=>{
    const stop=listen(value=>{if(valid(value)){stop();resolve(value);}});
  });
}
async function load(client,docs){
  const ready=once(client.subscribe,state=>state.phase==="ready");
  client.replace("library",docs);
  await ready;
}
async function inspect(client,roots){
  const done=once(client.onInsights);
  client.research("library",roots);
  await done;
}
test("随包模型能跨措辞和语言搜索，取长文尾部原句，排除无关和回收站",async()=>{
  const client=local();
  const long={...old,body:"一些不相关的章节。\n".repeat(150)+old.body};
  await load(client,[long,unrelated,note("deleted",old.body,{trash:true}),note("image","",{image:"x"})]);
  assert.deepEqual(client.status(),{phase:"ready",done:3,total:3});
  for(const query of ["熬夜对心脏有什么危害","health risks of insomnia"]){
    const hits=await client.search(query);
    assert.deepEqual(hits.map(h=>[h.name,h.quote]),[[old.name,old.body]]);
    assert.ok(hits[0].score>0.44);
  }
  assert.deepEqual(await client.search("火星上有水吗"),[]);
  assert.deepEqual(await client.search("123!"),[]);
  assert.throws(()=>loadEncoder(bytes.subarray(0,bytes.length-1)),/不完整/);
});

test("历史库超过候选窗口后，旧资料仍可双向引用，按当前设置和存储位置隔离",async()=>{
  const client=local(),docs=[agent,...Array.from({length:310},(_,i)=>note(String(i),"午后可以去公园散步。")),train];
  const nas={...train,name:"nas:b.md"};
  await load(client,[...docs,nas]);
  const scope=root(docs);
  await inspect(client,[scope,{...root([nas]),key:"nas"}]);
  const lookup=n=>client.insights(n.name,n.version).links;
  const [link]=lookup(agent);
  assert.deepEqual([link.name,link.cross,link.sourceQuote,link.quote],[train.name,true,agent.body,train.body]);
  assert.equal(lookup(train)[0].name,agent.name);
  assert.deepEqual(lookup(nas),[]);
  const found=await client.search("尾部延迟");
  assert.ok(found.some(h=>h.name===agent.name)&&found.some(h=>h.name===train.name));
  await inspect(client,[root([agent,train],{topics:topics.map(t=>({...t,cross:false}))})]);
  assert.deepEqual(lookup(agent),[]);
  await inspect(client,[root([agent,{...train,dismissed:[agent.id]}])]);
  assert.deepEqual(lookup(agent),[]);
  await inspect(client,[root([agent,train].map(n=>({...n,source:"https://example.org/one"})))]);
  assert.deepEqual(lookup(agent),[]);
});

test("旧文档获得可核对的课题建议，拒绝或手动留空后重算仍尊重决定",async()=>{
  const client=local();
  const n=note("x","设立折扣后会员的复购率提高。"),example=note("e","通过设置会员折扣促进用户重复购买。",{topicIds:["c"],title:"优惠研究"});
  await load(client,[n,example]);
  const first=root([n,example]);
  await inspect(client,[first]);
  const result=prepareInsights(first.data,client.insights);
  assert.equal(result.get(n.name).hints[0].id,"c");
  assert.deepEqual(n.topicIds,[]);
  assert.equal(client.insights(n.name,"other").links.length,0);
  for(const scope of [root([n,example],{assign:{x:[]}}),root([{...n,rejected:["c"]},example])]){
    await inspect(client,[scope]);
    assert.deepEqual(client.insights(n.name,n.version).hints,[]);
  }
});

test("同库增量复用，资料更新和删除淘汰旧向量",async()=>{
  let calls=0;
  const client=local(text=>{calls++;return encode(text);});
  await load(client,[old,unrelated]);
  const count=calls;
  await load(client,[old,unrelated]);
  assert.equal(calls,count);
  await load(client,[{...old,version:"changed",body:unrelated.body}]);
  assert.ok(calls>count);
  assert.deepEqual(await client.search("睡不够的危害"),[]);
  assert.equal((await client.search(unrelated.body)).length,1);
});

test("只传必要字段，库切换、旧响应和加载失败均可安全回退",async()=>{
  const sent=[],transports=[];
  const client=createClient((receive,fail)=>{
    const t={receive,fail,postMessage:msg=>sent.push(msg),terminate(){this.stopped=true;}};
    transports.push(t);return t;
  });
  const doc={...old,image:"secret",source:"https://example.org/secret",raw:"secret",body:"data:image/png;base64,secret"};
  client.replace("secret",[doc]);
  client.research("secret",[root([doc])]);
  const t=transports[0];
  t.receive({type:"ready",revision:1});
  assert.equal(sent[1].type,"research");
  assert.doesNotMatch(JSON.stringify(sent),/secret/);
  const pending=client.search("hello");
  client.replace("next",[old]);
  assert.ok(t.stopped);
  assert.deepEqual(await pending,[]);
  t.receive({type:"insights",revision:1,sequence:1,results:[{...old,links:[1]}]});
  t.receive({type:"ready",revision:1});
  assert.equal(client.status().phase,"indexing");
  assert.deepEqual(client.insights(old.name,old.version).links,[]);
  transports[1].fail();
  assert.equal(client.status().phase,"error");
  assert.deepEqual(await client.search("hello"),[]);
  client.replace("",[]);
  assert.equal(client.status().phase,"idle");
});
