import test from "node:test";
import assert from "node:assert/strict";
import {analyze} from "../src/semantic/relations.js";
import {combineRelations,dismissLink,prepareInsights} from "../src/library/research-insights.js";
import {candidateRows,decodeFeed,eventsFor,actionState} from "../src/library/feed-store.js";
import {visibleFeed} from "../src/library/research-replicas.js";

const topic=id=>({id,title:id,terms:[],exclude:[]});
const doc=(id,body,topicIds,date=0)=>({id,title:id,body,topicIds,date,name:"local:"+id+".md",
  version:"v"+id,tags:[],hints:[],dismissed:[],rejected:[]});
function fixture(){
  const a=doc("a","并行任务要等待最慢的计算节点。",["A"],1);
  const b=doc("b","多智能体的任务完成时间取决于慢任务。",["B"],2);
  const root={docs:[a,b],rules:{topics:[topic("A"),topic("B")],assign:{}}};
  const lookup=(name,version)=>{
    const n=name===a.name?a:b;
    if(n.name!==name||n.version!==version)return;
    return analyze(n,[{note:n===a?b:a,score:0.91}],root.rules.topics);
  };
  return {a,b,root,lookup};
}

test("旧资料也能进入研究动态，双向联系合并为一条，保留双方原文和静音选择",()=>{
  const {a,b,root,lookup}=fixture(),data=decodeFeed(null);
  for(let i=0;i<170;i++)root.docs.push(doc("z"+i,"无关材料"+i,["A"],i+10));
  assert.equal(eventsFor(root,data).length,0);
  const before=structuredClone(root);
  const insights=prepareInsights(root,lookup);
  const events=eventsFor(root,data,insights);
  assert.equal(events.length,1);
  const [event]=events;
  assert.equal(event.n,b);
  assert.equal(event.kind,"跨课题启发");
  assert.equal(event.row.kind,"相似机制");
  assert.equal(event.row.note,a);
  assert.equal(event.row.sourceQuote,b.body);
  assert.equal(event.row.quote,a.body);
  assert.ok(event.row.prompt&&event.row.reason);
  data.muted.push("A");
  assert.equal(actionState(event,data),"muted");
  assert.deepEqual(root,before);
  assert.deepEqual(data.hypotheses,[]);
});

test("旧版本、错误引文、移出、附件、禁用跨课题和忽略联系都不能混入当前证据",()=>{
  for(const invalidate of [
    ({b})=>{b.version="改版";},
    ({a})=>{a.body="新内容";},
    ({b})=>{b.body="新内容";},
    ({b})=>{b.sourceId="a";},
    ({b})=>{b.trash=true;},
    ({root})=>{root.docs.pop();},
    ({root})=>{root.rules.topics[0].cross=false;},
    ({b})=>{b.dismissed.push("a");}
  ]){
    const f=fixture(),result=f.lookup(f.a.name,f.a.version);
    assert.equal(result.links.length,1);
    invalidate(f);
    assert.equal(prepareInsights(f.root,name=>name===f.a.name?result:null).size,0);
  }
  const {a,b,root,lookup}=fixture();
  dismissLink(root.rules,a,b);
  dismissLink(root.rules,b,a);
  assert.deepEqual(root.rules.dismissed,{a:["b"],b:["a"]});
  for(const n of root.docs)n.dismissed=root.rules.dismissed[n.id];
  assert.equal(eventsFor(root,decodeFeed(null),prepareInsights(root,lookup)).length,0);
});

test("未归类的旧资料合并规则建议与语义建议，拒绝或手动归类后不再推荐，不扩大 AI 候选",()=>{
  const {a,b,root,lookup}=fixture();
  a.topicIds=[];
  a.hints.push({id:"A",reason:"来自规则"});
  const result=lookup(a.name,a.version);
  assert.equal(result.hints[0].id,"B");
  const read=()=>prepareInsights(root,name=>name===a.name?result:null);
  const events=()=>eventsFor(root,decodeFeed(null),read());
  assert.deepEqual(events()[0].topics,["A","B"]);
  assert.deepEqual(a.hints,[{id:"A",reason:"来自规则"}]);
  assert.equal(read().get(a.name).links[0].note,b);
  assert.deepEqual(candidateRows(a,root,true),[]);
  a.rejected.push("B");
  assert.deepEqual(events()[0].topics,["A"]);
  a.rejected=[];
  root.rules.topics[1].exclude=["计算节点"];
  assert.deepEqual(events()[0].topics,["A"]);
  root.rules.topics[1].exclude=[];
  root.rules.assign.a=[];
  a.hints=[];
  assert.equal(events().length,0);
});

test("同课题冲突进动态，普通参考只在单条展示，规则与语义命中同一证据不重复",()=>{
  const {a,b,root,lookup}=fixture();
  b.topicIds=["A"];
  const read=()=>prepareInsights(root,lookup);
  assert.equal(eventsFor(root,decodeFeed(null),read()).length,0);
  a.body="并行任务耗时增加。";
  b.body="拆分任务后耗时降低。";
  const insights=read(),links=insights.get(a.name).links;
  assert.equal(eventsFor(root,decodeFeed(null),insights)[0].kind,"可能冲突");
  const fallback=candidateRows(a,root,false);
  assert.equal(fallback.length,1);
  assert.deepEqual(combineRelations(links,fallback),links);
  assert.deepEqual(combineRelations(undefined,fallback),fallback);
});

test("本地与 NAS 同步副本使用不同文档 ID 和读取顺序时，冲突提示只显示一次",()=>{
  const roots=["local","nas"].map(key=>{
    const {a,b,root,lookup}=fixture(),feed=decodeFeed(null);
    a.body="并行任务耗时增加。";
    b.body="拆分任务后耗时降低。";
    b.topicIds=["A"];
    b.date=a.date;
    if(key==="nas"){
      root.docs.reverse();
      for(const n of root.docs){n.id="remote"+n.id;n.name=n.name.replace("local:","nas:");}
    }
    return {key,shared:true,data:root,feed,activeHypotheses:[],events:eventsFor(root,feed,prepareInsights(root,lookup))};
  });
  assert.equal(visibleFeed(roots).events.length,1);
  const [first,second]=roots.map(r=>r.events[0]);
  assert.equal(first.key.replace(":a:",":remotea:"),second.key);
});

test("规则兜底也不重复推荐同一网址、附件或已被另一方忽略的联系",()=>{
  const {a,b,root}=fixture();
  b.body="流水线存在空闲时间。";
  const events=()=>eventsFor(root,decodeFeed(null));
  assert.equal(events().length,1);
  a.source=b.source="https://example.org/1";
  assert.deepEqual(events(),[]);
  b.source="";
  b.sourceId=a.id;
  assert.deepEqual(events(),[]);
  delete b.sourceId;
  b.dismissed.push(a.id);
  assert.deepEqual(events(),[]);
});
