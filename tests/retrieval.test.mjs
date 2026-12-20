import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createClient} from "../src/semantic/client.js";
import {loadEncoder} from "../src/semantic/vectors.js";
import assert from "node:assert/strict";
import {retrieve,createEvidenceMemory} from "../src/core/index.js";
import {gather,promptFor} from "../mobile/src/discovery.js";
import {createEngine} from "../src/semantic/engine.js";
import {citationRows} from "../src/library/research-query.js";

const doc=(id,body,title="资料"+id)=>({id:String(id),name:"local:"+id+".md",version:"v"+id,body,title,tags:[],source:""});
const ref=note=>({note,quote:note.body});
const local={status:()=>({phase:"idle"})};
const coast=doc(1,"沿公路去海边。  记得带相机。","出游计划");
const garden=doc(2,"植物园晚上开放。","夜间拍摄");
const store=()=>{
  const data=new Map();
  return {data,getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
};

test("相邻句各含一个线索时取连续原文，单个线索和分段之间不拼接",async()=>{
  const query="海边要带什么相机";
  assert.equal((await gather([coast],query,local))[0].quote,coast.body);
  assert.equal((await gather([coast],"相机",local))[0].quote,"记得带相机。");
  const split=doc(3,"沿公路去海边。\n~~~\n私密样例。\n~~~\n记得带相机。");
  const {selected}=await retrieve([split],query,local);
  assert.equal(selected.size,1);
  assert.ok(![...selected][0].quote.includes("\n"));
});

test("追问再查上一轮主题，切换主题、版本变化和中断后不用旧引用",async()=>{
  const requests=[];
  const client={status:()=>({phase:"ready"}),citations:async q=>{requests.push(q);return [];}};
  const previous=[ref(coast)],opts={previous,previousTitle:"海边出行"};
  const question="那还有什么限制？";
  const result=await retrieve([coast,garden],question,client,opts);
  assert.deepEqual(requests,[question,"海边出行 "+question]);
  assert.ok([...result.selected].some(row=>row.note===coast));
  requests.length=0;
  const next=await retrieve([coast,garden],"植物园",client,opts);
  assert.deepEqual([...next.selected].map(r=>r.note.id),[garden.id]);
  assert.equal((await retrieve([{...coast,version:"new"}],question,client,opts)).selected.size,0);
  assert.equal((await retrieve([coast],question,client,{...opts,active:()=>false})).rows.length,0);
  assert.deepEqual(requests,["植物园",question]);
});

test("默认选材随命中数量调整，去重，优先已记住的相关原文，手动确认优先",async()=>{
  const docs=Array.from({length:24},(_,i)=>doc(i,"旅行材料第 "+i+" 条。"));
  const last=docs.at(-1),memories=[ref(last),ref(garden)];
  const result=await retrieve([...docs,doc(25,docs[0].body)],"旅行材料",local,{memories});
  const refs=[...result.selected];
  assert.ok(refs.length>6&&refs.length<=10);
  assert.equal(refs[0].note,last);
  assert.equal(new Set(refs.map(r=>r.quote)).size,refs.length);
  assert.equal((await retrieve([garden],"旅行材料",local,{memories})).selected.size,0);
  const picked=await retrieve(docs,"旅行材料",local,{memories,restored:[ref(docs[4])]});
  assert.deepEqual([...picked.selected].map(r=>r.note),[docs[4]]);
  assert.equal((await retrieve([coast],"海边",local,{restored:[]})).selected.size,0);
});

test("概览、对照和待办覆盖末尾材料，手机与桌面使用同一批代表句",async()=>{
  const docs=Array.from({length:34},(_,i)=>doc(i,"明天准备第 "+i+" 项试验。"));
  const desk=await retrieve(docs,"总结全部资料",local);
  const mobile=await gather(docs,"提炼要点",local,"overview");
  assert.deepEqual([...desk.selected],mobile);
  for(const mode of ["overview","compare","todo"]){
    const rows=await gather(docs,"查找",local,mode);
    assert.equal(rows.length,10);
    assert.equal(rows.at(-1).note,docs.at(-1));
    assert.equal(rows[0].note,docs[0]);
  }
});

test("记忆只存位置，按设备、库和范围还原，不能伪造围栏、改版或回收站原句",()=>{
  const storage=store(),memory=createEvidenceMemory(storage,"A.local");
  assert.ok(memory.set(ref(coast),true));
  assert.ok(memory.set(ref(coast),true));
  const raw=[...storage.data.values()][0];
  assert.deepEqual(JSON.parse(raw),[{id:"1",version:"v1",start:0,length:coast.body.length}]);
  assert.deepEqual(createEvidenceMemory(storage,"A.local").list([coast]),[ref(coast)]);
  assert.deepEqual(createEvidenceMemory(storage,"A.nas").list([coast]),[]);
  assert.deepEqual(memory.list([garden]),[]);
  assert.deepEqual(memory.list([{...coast,version:"v2"}]),[]);
  assert.deepEqual(memory.list([{...coast,trash:true}]),[]);
  assert.ok(memory.set(ref(coast),false));
  assert.deepEqual(memory.list([coast]),[]);
  assert.ok(memory.set(ref(garden),true));
  const [key]=storage.data.keys();
  const fenced=doc(2,"~~~\n隐藏的原文。\n~~~");
  storage.setItem(key,JSON.stringify([{id:"2",version:"v2",start:4,length:6}]));
  assert.deepEqual(memory.list([fenced]),[]);
  assert.ok(memory.clear());
  assert.equal(storage.data.size,0);
});

test("长文的抽样外向量同库复用，换版本失效，在线预览仍只有本轮原文和最近两轮",async()=>{
  let calls=0;
  const receive=createEngine(()=>{calls++;return new Float32Array(256);},()=>{});
  const article=doc(5,Array.from({length:140},(_,i)=>"段落编号 "+i+"。").join("\n"));
  const replace=revision=>receive({type:"replace",revision,documents:[{...article,version:"v"+revision}]});
  const ask=(id,revision)=>receive({type:"citations",revision,query:"段落",id,docs:[{name:article.name,version:"v"+revision}]});
  await replace(1);await ask(1,1);
  const before=calls;
  await ask(2,1);
  assert.ok(calls<=before+1);
  await replace(2);
  const changed=calls;
  await ask(3,2);
  assert.ok(calls>changed+50);
  const turns=["更早","第二轮","第三轮"].map(title=>({title,text:"回答 [8]",refs:[ref(coast)]}));
  const prompt=promptFor("海边",citationRows([coast],"海边"),turns);
  assert.doesNotMatch(prompt,/更早|\[8\]|相机/);
  assert.match(prompt,/第二轮/);
  assert.doesNotMatch(promptFor("植物园",[ref(garden)],turns),/第二轮|第三轮|回答/);
});

test("追问限制时只自动引用同主题原文，其他行业的限制可手选",async()=>{
  const a=doc(1,"批量处理提高了吞吐量。");
  const b=doc(2,"但批量处理在低负载时存在限制。");
  const c=doc(3,"夜间拍摄有场地限制。");
  const encode=loadEncoder(readFileSync(new URL("../src/semantic/potion-zh-en.bin",import.meta.url)));
  const semantic=createClient((emit,fail)=>{
    const engine=createEngine(encode,emit);
    return {postMessage:msg=>engine(msg).catch(fail),terminate(){}};
  });
  await new Promise(resolve=>{
    semantic.subscribe(({phase})=>{if(phase==="ready")resolve();});
    semantic.replace("test",[a,b,c]);
  });
  for(const service of [local,semantic]){
    const opts={previous:[ref(a)],previousTitle:"批量处理"};
    const {rows,selected}=await retrieve([a,b,c],"那有什么限制？",service,opts);
    assert.equal(rows.find(r=>r.note===c).why,"仅匹配追问");
    assert.deepEqual([...selected].map(r=>r.note),[a,b]);
  }
});

test("双端决策问答保留分母与排除项，同名片段、转载和纯链接不作依据",async()=>{
  const {runHarness}=await import("../src/core/index.js");
  const {parse}=await import("../src/library/notes.js");
  const {formatMobileNote}=await import("../src/core/clip-format.js");
  const notes=JSON.parse(readFileSync(new URL("./fixtures/decision-notes.json",import.meta.url))).map(capture=>
    parse({id:capture.id,name:"local:"+capture.id+".md",version:capture.id,raw:formatMobileNote({capture,files:[]})}));
  const encode=loadEncoder(readFileSync(new URL("../src/semantic/potion-zh-en.bin",import.meta.url)));
  const semantic=createClient((emit,fail)=>{
    const engine=createEngine(encode,emit);
    return {postMessage:msg=>engine(msg).catch(fail),terminate(){}};
  });
  await new Promise(resolve=>{
    semantic.subscribe(({phase})=>{if(phase==="ready")resolve();});
    semantic.replace("pilot",notes);
  });
  for(const docs of [notes,[...notes].reverse()])for(const service of [local,semantic]){
    const q="一键记录值得向所有人推广吗？";
    const refs=[...(await runHarness(docs,q,service)).selected];
    const prompt=promptFor(q,refs,[]);
    assert.match(prompt,/12 人/);
    assert.match(prompt,/另有 8 人中途放弃/);
    assert.match(prompt,/旧版 30 秒统计的是全部参与者/);
    assert.doesNotMatch(prompt,/支付|老用户|定价/);
    assert.equal(refs.filter(r=>r.quote.includes("下周向所有人开放")).length,1);
    assert.equal((await runHarness(docs,"一键记录每月多少钱？",service)).selected.size,0);
    const priced=doc("priced","一键记录每月 15 元。");
    assert.equal((await runHarness([...docs,priced],"一键记录每月多少钱？")).selected.size,1);
  }
});

test("个人想法逐次授权，单独标为背景，不变更原文编号或交给补查工具",async()=>{
  const {questionRows}=await import("../src/library/research-query.js");
  const {toolRequest}=await import("../src/core/knowledge-harness.js");
  const n={...doc(1,"试点成功保存 12 人。"),thought:"我的推测是只有老用户参与。"};
  const plain=ref(n), opted={...plain,includeThought:true};
  assert.doesNotMatch(promptFor("试点",[plain],[]),/老用户/);
  const request=questionRows("试点",[opted,opted],[]);
  assert.equal(request.filter(r=>r.text===n.thought).length,1);
  assert.match(request[1].title,/不作为证据/);
  assert.ok(request[2].title.startsWith("[1]"));
  assert.doesNotMatch(JSON.stringify(toolRequest("试点",[opted])),/老用户/);
  assert.match(promptFor("试点",[opted],[]),/老用户/);
});
