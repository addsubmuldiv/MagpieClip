import assert from "node:assert/strict";
import {test} from "node:test";
import {anchors,analyze} from "../src/semantic/relations.js";

const topics=[
  {id:"agents",title:"多智能体协作",question:"智能体的分工有哪些限制？",terms:["Agent"]},
  {id:"train",title:"分布式训练",terms:["集群"]},
  {id:"shop",title:"会员留存",question:"折扣如何影响复购率？",terms:["会员复购"]}
];
const doc=(id,body,...topicIds)=>({id,name:"local:"+id+".md",title:id,version:"v"+id,body,topicIds,tags:[]});
const neighbor=(note,score=0.7)=>({note,score});
const agent=doc("a","多智能体协作过程中，所有任务最终都要等待最慢的 Agent。","agents");
const train=doc("b","分布式训练中，慢节点会拖累整个集群的训练吞吐。","train");
const gift=doc("c","设立折扣后会员的复购率提高。");
const shop=doc("d","通过设置会员折扣促进用户重复购买。","shop");
const empty={links:[],hints:[]};

test("低相似度时按相同机制补充跨课题线索，直接引用两端正文",()=>{
  const a={...agent,body:"问题背景。\n"+agent.body};
  const b={...train,body:"无".repeat(410)+"。\n"+train.body};
  assert.deepEqual(anchors(a),["拖尾效应"]);
  assert.deepEqual(anchors(b),anchors(a));
  const {links:[link]}=analyze(a,[neighbor(b,0.27)],topics);
  assert.equal(link.sourceQuote,agent.body);
  assert.equal(link.quote,train.body);
  assert.equal(link.version,b.version);
  assert.equal(link.cross,true);
  assert.equal(link.kind,"相似机制");
  assert.match(link.reason,/等待最慢.*慢节点.*拖尾/);
  assert.match(link.prompt,/是否.*固定总工作量/);
});

test("独立查询中的尾部延迟可召回拖尾效应，普通延迟不触发",()=>{
  assert.deepEqual(anchors({body:"尾部延迟"}),anchors(agent));
  assert.deepEqual(anchors({body:"tail latency"}),anchors(train));
  assert.deepEqual(anchors({body:"慢节点"}),anchors(train));
  assert.deepEqual(anchors({body:"普通延迟"}),[]);
});

test("互补线索明确指出待核实的迁移条件",()=>{
  const a=doc("a","多智能体的任务分配不均，导致部分人空闲。","agents");
  const b=doc("b","MoE 路由通过限制每位专家的容量缓解热点。","train");
  const [link]=analyze(a,[neighbor(b,0.24)],topics).links;
  assert.equal(link.kind,"互补线索");
  assert.match(link.reason,/适用性待验证/);
  assert.match(link.prompt,/能否互换.*质量/);
});

test("同指标反向变化只提示可能冲突，区分条件和疑问句",()=>{
  const a=doc("a","在低负载时，批量处理使吞吐量提高。","train");
  const compare=text=>analyze(a,[neighbor(doc("b",text,"agents"))],topics).links[0];
  assert.equal(compare("在高负载时，批量处理使吞吐下降。").kind,"可能冲突");
  assert.equal(compare("在高负载时，批量处理使吞吐提高。").kind,"条件对照");
  assert.notEqual(compare("批量处理使吞吐量下降吗？").kind,"可能冲突");
  assert.notEqual(compare("批量处理没有导致吞吐量下降。").kind,"可能冲突");
  assert.notEqual(compare("批量处理后的延迟降低。").kind,"可能冲突");
});

test("相似句式、泛词、摘要和标题不构成跨课题证据",()=>{
  const a={...doc("a","增加会议数量能否提升团队效率"),summary:"专家路由",title:"拖尾效应",tags:["效率","团队"]};
  const b={...agent,body:"增加智能体数量能否提升团队效率",summary:"专家路由",title:"拖尾效应"};
  assert.deepEqual(analyze(a,[neighbor(b,0.88)],topics),empty);
  assert.deepEqual(analyze({...a,topicIds:["train"]},[neighbor(b,0.88)],topics),empty);
  assert.deepEqual(analyze(gift,[neighbor(shop,0.26)],topics),empty);
  assert.deepEqual(analyze(gift,[{...neighbor(shop),sourceQuote:"模型臆造的一句引言"}],topics),empty);
  assert.deepEqual(anchors({...a,body:"![专家路由](x.png)\n~~~txt\n等待最慢\n~~~\n## 慢节点"}),[]);
});

test("排除配图、同步副本、重复文档、回收站、跨库、忽略和禁止跨课题的材料",()=>{
  for(const patch of [{sourceId:"x"},{magpieDocument:true},{replica:agent.name},{body:" "},
    {trash:true},{id:agent.id},{version:agent.version},{body:agent.body},{dismissed:[agent.id]},
    {name:"nas:b.md"}]){
    const b={...train,...patch};
    assert.deepEqual(analyze(agent,[neighbor(b)],topics),empty);
    assert.deepEqual(analyze(b,[neighbor(agent)],topics),empty);
  }
  const restricted=[{...topics[0],cross:false},...topics.slice(1)];
  assert.deepEqual(analyze(agent,[neighbor(train)],restricted),empty);
  assert.deepEqual(analyze(train,[neighbor(agent)],restricted),empty);
  assert.deepEqual(analyze({...agent,topicIds:[]},[neighbor(agent)],restricted),empty);
});

test("同课题和跨课题各保留一条，优先保留高分，输入顺序不影响结果",()=>{
  const same=doc("s","多个智能体都得等最慢的任务，影响协作。","agents");
  const weak=doc("w","有时整个系统会受到慢节点影响。","train");
  const rows=[neighbor(weak,0.32),neighbor(same,0.7),neighbor(train,0.5),neighbor({...weak,topicIds:["agents"]},0.41)];
  const result=analyze(agent,rows,topics);
  assert.deepEqual(result.links.map(l=>[l.name,l.cross]),[[same.name,false],[train.name,true]]);
  assert.deepEqual(analyze(agent,rows.reverse(),topics),result);
});

test("旧资料只得到可撤销的课题建议，尊重人工选择、排除与禁用规则",()=>{
  const suggest=(patch={},topic={})=>analyze({...gift,...patch},[neighbor(shop,0.69)],[{...topics[2],...topic}]).hints;
  const [hint]=suggest();
  assert.equal(hint.id,"shop");
  assert.match(hint.reason,/折扣|复购率|会员/);
  assert.match(hint.reason,/课题资料「d」/);
  assert.deepEqual(gift.topicIds,[]);
  for(const patch of [{manual:true},{reviewed:true},{rejected:["shop"]},{topicIds:["shop"]},{hints:[{id:"shop"}]}])
    assert.deepEqual(suggest(patch),[]);
  for(const rule of [{cross:false},{auto:false},{skipIds:[gift.id]},{exclude:["会员"]}])
    assert.deepEqual(suggest({},rule),[]);
  assert.deepEqual(suggest({summary:"仅仅是黑色  星期五案例"},{exclude:["黑色 星期五"]}),[]);
});
