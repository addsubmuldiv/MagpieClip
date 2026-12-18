import test from "node:test";
import assert from "node:assert/strict";
import {parse} from "../src/library/notes.js";
import {classify,evidence,mergeTopics,related,suggestTopics,wikiPages} from "../src/library/research-engine.js";

const topic=(id,title,terms=[],question="",exclude=[])=>({id,title,terms,question,exclude});
const topics=[
  topic("a","多智能体",["Agent"],"评价任务依赖和调度成本",["广告"]),
  topic("b","分布式训练",["流水线"]),
  topic("c","需求预测",[],"How does seasonality change sales?")
];
const note=(id,body,tags=[],topicIds=[])=>({
  ...parse({name:"local:论文/"+id+".md",raw:body}),id,title:"笔记 "+id,tags,topicIds
});

test("suggestions require independent evidence, show recency and can be dismissed",()=>{
  const a={...note("1","RAM 容量和吞吐",["学习","ＲＡＭ","AI"]),date:new Date()};
  const b={...note("2","RAM 大小不同",["ram","分析","缓存"]),date:new Date(0)};
  const notes=[a,b,{...note("3","RAM 测试",["ram"]),trash:{}}];
  const result=suggestTopics(notes);
  assert.deepEqual(result,suggestTopics(notes.reverse()));
  assert.equal(result.length,1);
  const [s]=result;
  assert.equal(s.recent,1);
  assert.deepEqual(s.notes,[a,b]);
  assert.ok(s.question&&s.terms.length&&!s.id&&!s.terms.includes(s.title));
  assert.deepEqual(suggestTopics(notes,{ignored:[s.key]}),[]);
  assert.deepEqual(suggestTopics([a,{...b,body:a.body}]),[]);
  assert.deepEqual(suggestTopics([a,{...b,body:"program"}]),[]);
  assert.deepEqual(suggestTopics([note("1","",Array.from({length:32},(_,i)=>"术语"+i))]),[]);
  const both=[a,b].map(n=>({...n,tags:["显存容量","吞吐量"],body:n.body+"，显存容量和吞吐量。"}));
  assert.deepEqual(suggestTopics(both).map(s=>s.title),["显存容量与吞吐量的关系"]);
});

test("merge preserves assignments and other topics, including manual opt-outs",()=>{
  const rules={topics,assign:{manual:["a","b","c"],other:["b"],none:[]}};
  const old=note("old","只在之前匹配过",[],["b"]);
  const merged=mergeTopics(rules,["a","b"],{title:"并行调度"},[old]);
  assert.deepEqual(rules.assign,{manual:["a","c"],other:["a"],none:[]});
  assert.deepEqual(rules.topics,[merged,topics[2]]);
  assert.deepEqual(classify(old,rules.topics),["a"]);
  assert.deepEqual(classify(note("new","流水线"),rules.topics),["a"]);
  assert.deepEqual(classify(note("new","广告：流水线"),rules.topics),[]);
  assert.throws(()=>mergeTopics(rules,["a","c"],{title:""}));
  assert.throws(()=>mergeTopics(rules,["a","missing"],{title:"新方向"}));
});

test("history, future matches and cross-topic links can be disabled independently",()=>{
  const a=note("a","Agent 之间互相等待。",[],["a"]),b=note("b","流水线导致空闲。",[],["b"]);
  const t={...topics[0],skipIds:["a"],cross:false};
  assert.deepEqual(classify(a,[t]),[]);
  assert.deepEqual(classify({...a,id:"future"},[t]),["a"]);
  assert.deepEqual(related(a,[a,b],[t,topics[1]]),[]);
  assert.deepEqual(related(b,[a,b],[t,topics[1]]),[]);
  const fixed={...topics[0],auto:false,includeIds:["a"]};
  assert.deepEqual(classify(a,[fixed]),["a"]);
  assert.deepEqual(classify({...a,id:"future"},[fixed]),[]);
});

test("classification accepts several topics, respects exclusions and token boundaries",()=>{
  const n=note("n","agent 协作",["流水线"]);
  assert.deepEqual(classify(n,topics),["a","b"]);
  assert.deepEqual(classify({...n,summary:"广告"},topics),["b"]);
  assert.deepEqual(classify(note("e","Seasonality affects sales growth"),topics),["c"]);
  assert.deepEqual(classify(note("n","Program design"),[topic("ram","RAM")]),[]);
  assert.deepEqual(classify({...n,trash:{}},topics),[]);
});

test("evidence is a verbatim excerpt, not a summary or personal thought",()=>{
  const n=note("n","~~~\n结果下降 3%。\n~~~\n实验介绍。结果表明吞吐提高 25%。");
  assert.equal(evidence(n),"结果表明吞吐提高 25%。");
  assert.equal(evidence({...n,body:"",summary:"模型摘要",thought:"个人观点"}),"");
  assert.equal(evidence(note("n","![图](data:image/png;base64,AAAA)")),"");
});

test("related separates shared topics and transfer candidates and excludes unrelated notes",()=>{
  const a=note("a","Agent 之间互相等待。",[],["a"]),b=note("b","流水线气泡导致设备空闲。",[],["b"]);
  const rows=related(a,[a,note("a2","任务拆解。",[],["a"]),b,note("c","季节影响销量。",[],["c"])],topics);
  assert.equal(rows.length,2);
  assert.equal(rows[0].cross,false);
  assert.equal(rows[1].cross,true);
  assert.equal(rows[1].quote,b.body);
  assert.match(rows[1].reason,/等待.*流水线/);
  assert.match(rows[1].prompt,/对比/);
});

test("wiki pages link to encoded relative paths, update deterministically and omit private fields",()=>{
  const a={...note("a","原句。",["拟合","调度"],["a","b"]),name:"nas:课题/1 (#).md",title:"[图](https://invalid)",thought:"私人想法",source:"https://user:password@invalid"};
  const b=note("b","交叉材料",["拟合"],["b"]),c=note("c","其他");
  const pages=wikiPages([a,b,c,{...note("x","应当移除",[],["a"]),trash:{}}],topics);
  assert.deepEqual(pages,wikiPages([c,b,a],topics.slice().reverse()));
  assert.match(pages["index.md"],/\.\.\/%E8%AE%BA%E6%96%87\/c\.md/);
  assert.match(pages["topics/a.md"],/\.\.\/\.\.\/%E8%AF%BE%E9%A2%98\/1%20%28%23%29\.md/);
  assert.match(pages["topics/a.md"],/topics\/b\.md/);
  const concepts=Object.keys(pages).filter(s=>/^concepts\/[a-z0-9]+\.md$/.test(s));
  assert.equal(concepts.length,2);
  assert.ok(concepts.some(s=>pages[s].includes("原句。")&&pages[s].includes("交叉材料")));
  assert.doesNotMatch(Object.values(pages).join("\n"),/私人想法|password|应当移除|\[图\]\(/);
  assert.doesNotMatch(wikiPages([b],topics)["topics/a.md"],/原句/);
  assert.deepEqual(Object.keys(wikiPages([],[])),["index.md"]);
});
