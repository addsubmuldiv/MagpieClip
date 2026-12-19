import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createEngine} from "../src/semantic/engine.js";
import {loadEncoder} from "../src/semantic/vectors.js";
import {parse} from "../src/library/notes.js";
import {citationRows,experimentRecords,graphRows,makeReport,parseReport,reportMarkdown,reportStatus} from "../src/library/research-report.js";
import {classify,eligibleTopics,evidence,mergeTopics,related,suggestTopics,topicMatcher,wikiPages} from "../src/library/research-engine.js";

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

test("local research benchmark: spoken ideas, mixed languages, multiple topics and negative controls",async t=>{
  const defs=[
    topic("a","多智能体协作研究",["任务可拆分性","团队扩展系数","智能体团队"],
      "增加智能体数量能否稳定提升任务效率？任务可拆分性和协作成本如何影响团队的扩展能力？",["打折"]),
    topic("b","流水线气泡研究",["流水并行"],"流水线的空闲时间如何影响利用率？"),
    topic("c","显存不足",["KV 卸载"],"显存溢出怎么办？"),
    topic("d","缓存复用",["前缀命中率"],"如何避免重复计算？")
  ];
  const cases=[
    ["a","几个 Agent 都等最慢那个"],["a","多派几个 Agent 一起干，光是互相等消息就能把省下的时间吃掉吧？"],
    ["a","把活拆成几份，让几个 Agent 各跑一份，最后等最慢的那个，会不会反而更慢？"],
    ["a","智能体团队的分工"],["a","任务可拆分性与协作成本"],["a","多智能体自发协商"],
    ["a","MULTI-AGENT coordination"],["a","两组 agents 之间如何分工"],["a","团队扩展系数怎么算"],
    ["b","流水线气泡占比"],["b","流水并行会让设备闲着吗"],["b","pipeline idle time"],
    ["c","显存不够咋办"],["c","为什么 GPU memory 又 OOM 了"],["c","VRAM 放不下"],
    ["c","KV 卸载后怎么办"],["d","前缀命中率降了"],["d","cache reuse"],
    ["d","已经有缓存了，怎么还在重复算"],["ab","多智能体分工和流水并行"],["cd","前缀命中率低还导致显存不足"],
    ["","增加会议数量能否提升团队效率？"],["","今天买什么菜"],["","普通团队协作可以提高效率"],
    ["","浏览器的 user agent 怎么看"],["","代理广告打折，智能体团队"],["","空闲时要不要多去运动"],
    ["","教室不够大"],["","等待晚餐"],["","溢出的牛奶"],["","缓存是什么"],
    ["","一条跟 AI 研究有关的新想法"],["","流水线"],["","GPU"],["","程序员能否提高工作效率"],["",""]
  ];
  const classifyOne=topicMatcher(defs);
  let correct=0,wrong=0,missed=0,pending=0;
  const start=performance.now();
  for(const [expected,body] of cases){
    const {topicIds,hints}=classifyOne(note("n",body));
    if(hints.length)pending++;
    if(topicIds.length){
      if(topicIds.join("")===expected)correct++;
      else wrong++;
    }else if(expected)missed++;
    if(!expected)assert.deepEqual(topicIds,[],body);
  }
  t.diagnostic(JSON.stringify({cases:cases.length,correct,wrong,missed,pending,requests:0,ms:performance.now()-start}));
  assert.ok(correct>=19&&correct/(correct+wrong)>=0.9);
  assert.deepEqual(classifyOne(note("n",cases[0][1])).topicIds,["a"]);
  const uncertain=classifyOne(note("n","一条 AGENT 相关的线索"));
  assert.equal(uncertain.hints[0].id,"a");
  const n={...note("n","打折，前缀命中率"),rejected:["c"],hints:uncertain.hints};
  assert.deepEqual(eligibleTopics(n,defs).map(t=>t.id),["b","d"]);

  // 复用同一批样例，考察离线向量补充后是否给无关资料引入了错误的建议。
  const documents=cases.map(([,body],i)=>{
    const item=note(String(i),body);
    return {...item,version:"v"+i,...classifyOne(item)};
  });
  const encode=loadEncoder(readFileSync(new URL("../src/semantic/potion-zh-en.bin",import.meta.url)));
  let response;
  const run=createEngine(encode,data=>response=data);
  const begin=performance.now();
  await run({type:"replace",revision:1,documents});
  await run({type:"research",revision:1,sequence:1,roots:[{key:"local",topics:defs,docs:documents}]});
  assert.equal(response.type,"insights");
  const results=response.results;
  for(const entry of results){
    const expected=cases[documents.findIndex(d=>d.name===entry.name)][0];
    for(const hint of entry.hints)assert.ok(expected.includes(hint.id),entry.name);
  }
  t.diagnostic(JSON.stringify({semanticMs:performance.now()-begin,linked:results.filter(r=>r.links.length).length,
    extraHints:results.filter(r=>r.hints.length).length,requests:0}));
  for(const [query,target] of [["计算卡内存耗尽","c"],["反复做相同的运算","d"],["协作时的拖尾效应","a"],["pipeline bubbles","b"]]){
    await run({type:"search",revision:1,id:query,query});
    assert.ok(documents.find(n=>n.name===response.hits[0]?.name)?.topicIds.includes(target),query);
  }
  await run({type:"search",revision:1,id:"absent",query:"游泳比赛技巧"});
  assert.deepEqual(response.hits,[]);
});

test("shared summaries, discarded links and duplicate copies cannot become cross-topic evidence",()=>{
  const a=note("a","几个 Agent 都等最慢那个",[],["a"]);
  const b=note("b","流水线导致设备空闲。",[],["b"]);
  const text=note("c","任务分工。",[],["a"]);
  const rows=related(a,[b,text,{...text,id:"copy",name:"nas:copy.md"},note("x",a.body,[],["a"])],topics);
  assert.deepEqual(rows.map(r=>r.cross),[false,true]);
  assert.equal(rows[1].quote,b.body);
  assert.deepEqual(related({...a,dismissed:["b"]},[b],topics),[]);
  assert.deepEqual(related(a,[{...b,summary:b.body,body:"一条无关信息"}],topics),[]);
});

test("report numbers bind to exact versions, hypothesis records and failed experiments",()=>{
  const a={...note("aa","省略部分。流水线存在空闲。",[],["b"]),version:"v1"};
  const b={...note("bb","调度产生开销。",[],["a","b"]),version:"v2"};
  const defs=[{id:"h",text:"任务依赖会阻塞吗？",topics:["b"],sources:[{id:b.id,quote:b.body,version:b.version}],
    experiments:[{id:"e",title:"测试",reason:"机器不同",metrics:"延迟",result:"超时",comparable:false}]}];
  const refs=citationRows([a,b],"流水线");
  assert.equal(refs[0].quote,"流水线存在空闲。");
  const snapshots=experimentRecords(defs,"b");
  const rows=parseReport(JSON.stringify([{heading:"局限与未知",text:"待验证",refs:[2,1]}]),refs.length);
  assert.throws(()=>parseReport(JSON.stringify([{...rows[0],refs:[3]}]),refs.length));
  assert.throws(()=>parseReport(JSON.stringify([{...rows[0],refs:[]}]),refs.length));
  const report=makeReport(topics[1],"实验假设",rows,refs,snapshots,"report");
  assert.deepEqual(report.sources.map(s=>s.id),["bb","aa"]);
  assert.deepEqual(reportStatus(report,[a,b],snapshots),[]);
  const stale=reportStatus(report,[a,{...b,version:"v3"}],[]);
  assert.equal(stale.length,2);
  const graph=graphRows(topics[1],[a,b],[report],defs);
  for(const kind of ["共同引用","报告","实验","假设"])assert.ok(graph.some(row=>row.kind===kind));
  const pages=wikiPages([a,b],topics,[report]);
  assert.match(pages["topics/b.md"],/机器不同/);
  assert.doesNotMatch(pages["topics/a.md"],/实验假设/);
  assert.match(reportMarkdown(report,stale),/待复核/);
  assert.match(reportMarkdown(report),/不可直接比较/);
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
