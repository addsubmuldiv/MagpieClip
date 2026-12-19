import assert from "node:assert/strict";
import {test} from "node:test";
import {relationDraft,saveDecision} from "../src/library/feed-hypotheses.js";
import {eventsFor,feedStore,decodeFeed,actionState} from "../src/library/feed-store.js";
import {recordDecision} from "../src/library/study-log.js";
import {prepareInsights} from "../src/library/research-insights.js";
import {analyze} from "../src/semantic/relations.js";

const doc=(id,title,body)=>({id,name:"local:"+id+".md",title,body,version:"v"+id,topicIds:[id],tags:[]});
const a=doc("a","多智能体","所有任务最终都要等待最慢的 Agent。");
const b=doc("b","训练效率","集群的慢节点会拖累整体训练效率。");
const topics=[a,b].map(({id,title})=>({id,title,terms:[]}));
const root={docs:[a,b],rules:{topics}};
const docs=new Map([[a.id,a],[b.id,b]]);
const insights=prepareInsights(root,name=>name===a.name?analyze(a,[{note:b,score:0.2}],topics):null);
const sources=[a,b].map(({id,version,body})=>({id,version,quote:body}));
const [event]=eventsFor(root,decodeFeed(null),insights);
const draft={id:"h",status:"待验证",...relationDraft(a,event.row,sources)};

test("离线生成可验证的问题和标准，保留两边课题、原文及最小实验",()=>{
  assert.match(draft.text,/异步.*？$/);
  assert.match(draft.criteria,/总耗时.*质量/);
  assert.equal(draft.experiment,event.row.prompt);
  assert.deepEqual(draft.topics,["a","b"]);
  assert.deepEqual(draft.sources,sources);
  const conflict=relationDraft(a,{...event.row,kind:"可能冲突"},sources);
  assert.match(conflict.text,/相反/);
  const fallback={docs:[a,{...b,body:"流水线存在空闲时间。"}],rules:root.rules};
  const [link]=eventsFor(fallback,decodeFeed(null));
  assert.match(relationDraft(a,link.row,sources).criteria,/空闲时间/);
});

test("假设和已读状态同一笔提交，写失败不丢提醒，连续提交只保存一次",async()=>{
  let raw=null,fail=true;
  const feed=await feedStore({read:()=>raw,write:(_,before,text)=>{
    assert.equal(before,raw);
    if(fail)throw Error("写入失败");
    raw=text;
  }});
  const commit=id=>feed.change(data=>saveDecision(data,undefined,{...draft,id},{docs,event}));
  await assert.rejects(commit("first"),/失败/);
  assert.equal(feed.data.hypotheses.length,0);
  assert.equal(actionState(event,feed.data),"new");
  fail=false;
  const saved=commit("saved"),duplicate=commit("duplicate");
  await saved;
  await assert.rejects(duplicate,/已建立假设/);
  const data=decodeFeed(raw);
  assert.deepEqual(data.actions[event.key],{state:"read"});
  assert.equal(data.hypotheses.length,1);
  const [processed]=eventsFor(root,data,insights);
  assert.equal(processed.saved.id,"saved");
  assert.equal(actionState(processed,data),"read");
});

test("旧假设从另一端查看仍指向已有记录，来源更新可复核，旧记录不被覆盖",()=>{
  const data=decodeFeed(null);
  data.hypotheses.push({...draft,text:b.title,doc:b.id,topics:[b.id],kind:"待验证",sources:[...sources].reverse()});
  const before=structuredClone(data);
  assert.equal(eventsFor(root,data,insights)[0].saved.id,"h");
  assert.deepEqual(data,before);
  const changed={...root,docs:[a,{...b,version:"new"}]};
  const rows=eventsFor(changed,data);
  assert.ok(rows.some(r=>r.kind==="证据待复核"));
});

test("同一组引文下的不同 AI 推断分别处理，改写问题后不重复采纳",()=>{
  const data=decodeFeed(null);
  const items=["能否节约时间？","成本是否下降？"].map(hypothesis=>({
    kind:"借鉴",hypothesis,sources,reason:"共享约束",experiment:"对照",limit:"固定总量"}));
  data.analyses=[{id:a.id,version:a.version,created:1,items}];
  const current=()=>eventsFor(root,data).find(e=>e.items);
  const accept=(item,id)=>saveDecision(data,undefined,recordDecision({text:item.hypothesis},
    {...draft,kind:item.kind,id,text:"用户改写 "+id}),{docs,event:current(),item});
  accept(items[0],"first");
  assert.equal(current().savedItems[0].id,"first");
  assert.equal(actionState(current(),data),"new");
  assert.throws(()=>accept(items[0],"duplicate"),/已建立假设/);
  accept(items[1],"second");
  assert.equal(actionState(current(),data),"read");
  assert.equal(data.actions[current().key].state,"read");
});
