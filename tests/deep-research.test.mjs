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

test("语义候选之外继续查找全部相关记录，不因重复来源或候选条数漏掉证据",async()=>{
  const docs=Array.from({length:81},(_,i)=>({...other,name:"local:s"+i,version:"v"+(i+2),magpieId:"i"+i,
    app:"论文",source:"同一批实验",body:"缓存实验 "+i+" 表明智能体降低延迟。"}));
  const engine={status:()=>({phase:"ready"}),citations:async()=>[{...docs[0],score:1,weight:1,quote:docs[0].body}]};
  const refs=await related(note,docs,engine);
  assert.equal(refs.length,81);
  assert.ok(refs.some(r=>r.text===docs[80].body));
});

import {phoneProjects,phoneScope} from "../src/core/phone-projects.js";
import {scheduler} from "../src/core/schedule.js";
test("未绑定的手机可创建项目、关联记录、跨重启保留定时计划并只执行一次",async()=>{
  const {db,host,sent}=setup();
  const notes=[{...note,tags:[],id:"one"},{...other,tags:[],id:"two"},{...other,id:"three",body:"无关资料",tags:[]}];
  let now=Date.parse("2026-12-20T23:59:00Z");
  const make=()=>{
    const run=phoneProjects(db,async()=>notes,host.digest,async()=>{});
    return scheduler({...host,scope:async()=>phoneScope,exchange:(_,data)=>run(data,now),
      fetch:async()=>({hits:[],message:{items:[]},items:[]})},db);
  };
  const first=make(),create=title=>first.request(phoneScope,"createProject",{title,question:"",terms:"缓存"});
  const {id}=await create("性能优化"),otherProject=await create("工程实践");
  const {docs}=await first.request(phoneScope,"project",{topic:id});
  assert.equal(docs.length,2);
  await first.request(phoneScope,"save",{topic:id,days:[1,4],time:"08:00",zone:"Asia/Shanghai",revision:0,paused:false});
  await first.setEnabled(phoneScope,true);await first.tick();
  assert.equal(sent.length,0);
  now+=60000;
  const next=make();
  await Promise.all([next.tick(),next.tick(),next.tick()]);
  assert.equal(sent.length,1);
  assert.equal(sent[0][1].title,"[1] 项目资料");
  const result=await next.request(phoneScope,"list",{historyTopic:id});
  assert.equal(result.total,1);
  assert.equal((await next.request(phoneScope,"list",{historyTopic:otherProject.id})).total,0);
  assert.deepEqual(result.plans[0].days,[1,4]);
  assert.equal((await next.request(phoneScope,"read",{id:result.history[0].id})).report.refs.length,2);
  const params={topic:id,title:"性能优化"};
  const {snapshot}=await next.request(phoneScope,"reviewProject",params);
  await next.request(phoneScope,"deleteProject",{...params,snapshot});
  const removed=await next.request(phoneScope,"list");
  assert.equal(removed.total,0);
  assert.deepEqual(removed.plans,[]);
  await assert.rejects(next.request(phoneScope,"read",{id:result.history[0].id}));
});

import {projectFiles} from "../src/core/project-files.js";
import {formatMobileNote} from "../src/core/clip-format.js";
import {parse,patchNote} from "../src/library/notes.js";
import {loadResearch} from "../src/library/research-store.js";
import {assignTopics} from "../src/core/topics.js";

test("个人库只有普通文件同步时，手机可先建项目再选归属，手动选择优先，电脑可恢复自动归类",async()=>{
  let file=null;
  const exchange=async data=>{
    if(data.action==="readProjects")return file;
    assert.equal(data.version,file?.version);
    file={raw:data.raw,version:crypto.randomUUID()};
  };
  const notes=[];
  const request=(op,args)=>projectFiles(exchange,async()=>notes,op,args);
  assert.deepEqual((await request("list")).topics,[]);
  const first=await request("createProject",{title:"摄影"});
  const second=await request("createProject",{title:"旅行"});
  await assert.rejects(request("createProject",{title:"摄影"}),/已存在/);
  for(const magpieProjects of [[first.id],[],undefined]){
    const id=crypto.randomUUID();
    const raw=formatMobileNote({capture:{count:0,body:"旅行手记",title:"",note:"",source:"",created:new Date().toISOString(),id,magpieProjects},files:[]});
    const n=parse({raw,name:id+".md",version:id});
    notes.push(parse({...n,raw:patchNote(n,{favorite:true})}));
    assert.deepEqual(notes.at(-1).magpieProjects,magpieProjects);
  }
  const matches=async t=>(await request("project",{topic:t.id})).docs.map(n=>n.magpieId);
  assert.deepEqual(await matches(first),[notes[0].magpieId]);
  assert.deepEqual(await matches(second),[notes[2].magpieId]);
  const data=await loadResearch(notes,{read:async name=>name==="schema.md"?file.raw:null,
    write:async(_,before,raw)=>{assert.equal(before,file.raw);file={raw,version:"edited"};}});
  assignTopics(data.rules,notes[0].magpieId,null,true);
  await data.saveRules(data.rules);
  assert.deepEqual(await matches(first),[]);
  assert.equal((await matches(second)).length,2);
  file.raw="broken";
  await assert.rejects(request("createProject",{title:"新建"}));
  assert.equal(file.raw,"broken");
});

test("移动到另一项目保留其他归属，未归类不会再被关键词匹配，确认删除只处理剩余记录",async()=>{
  const {db,host}=setup();
  let notes=["a","b","c"].map(id=>({...note,id,name:"local:"+id+".md",title:"海岛摄影",tags:[],version:id}));
  const make=()=>phoneProjects(db,async()=>notes,host.digest,async records=>{
    notes=notes.filter(n=>!records.some(r=>n.name===r.name&&r.version===n.version));
  });
  const run=(op,args)=>make()({op,session:"test",...args});
  const create=async title=>({title,topic:(await run("createProject",{title,terms:"海岛"})).id});
  const a=await create("海岛"),b=await create("相册"),c=await create("旅行");
  const members=async t=>(await run("project",t)).docs.map(n=>n.name);
  const move=(n,to)=>run("moveRecord",{...a,name:n.name,version:n.version,to});
  const before=await run("reviewProject",a);
  assert.equal(before.records.length,3);
  assert.ok(before.records.every(n=>n.shared));
  await assert.rejects(move(notes[0],"missing"));
  await move(notes[0],b.topic);
  await move(notes[1],"");
  assert.deepEqual(await members(a),[notes[2].name]);
  assert.deepEqual(await members(c),[notes[0].name,notes[2].name]);
  await assert.rejects(run("deleteProject",{...a,snapshot:before.snapshot}));
  const review=await run("reviewProject",a);
  assert.equal(review.records.length,1);
  await run("deleteProject",{...a,snapshot:review.snapshot});
  assert.deepEqual(notes.map(n=>n.id),["a","b"]);
  assert.deepEqual(await members(b),["local:a.md"]);
  assert.deepEqual((await run("list")).topics.map(t=>t.id),[b.topic,c.topic]);
});

test("普通文件同步移动原文后删除，过期的确认和更名不会误删",async()=>{
  let file=null,notes=[],written=0;
  const exchange=async data=>{
    if(data.action==="readProjects")return file;
    assert.equal(data.version,file?.version);
    if(data.action==="deleteRecords"){
      assert.equal(data.manifest,"test");
      assert.deepEqual(data.records,[{name:"nas:2.md",version:"v2"}]);
      written++;
    }
    file={raw:data.raw,version:crypto.randomUUID()};
  };
  const run=(op,args)=>projectFiles(exchange,async()=>({rows:notes,manifest:"test"}),op,args);
  const a=await run("createProject",{title:"海岛"}),b=await run("createProject",{title:"旅行"});
  for(const i of [1,2])notes.push(parse({name:"nas:"+i+".md",version:"v"+i,raw:"海岛日记 "+i}));
  const from={topic:a.id,title:"海岛"};
  await run("moveRecord",{...from,to:b.id,name:"nas:1.md",version:"v1"});
  assert.equal((await run("project",{topic:b.id})).docs.length,1);
  const review=await run("reviewProject",from);
  const args={...from,snapshot:review.snapshot};
  notes[1].version="v3";
  await assert.rejects(run("deleteProject",args));
  notes[1].version="v2";
  await assert.rejects(run("deleteProject",{...args,title:"changed"}));
  assert.equal(written,0);
  await run("deleteProject",args);
  assert.equal(written,1);
  assert.deepEqual((await run("list")).topics.map(t=>t.id),[b.id]);
});

test("深度研究只在摘录保存后通知其他窗口，后台加载后只运行一次",async()=>{
  const {db,job,host,read,sent}=setup();
  db.removeItem(prefix+job.id);
  const runner=createRunner(host,db);
  let committed=false,release,started;
  const waiting=new Promise(resolve=>{release=resolve;});
  const saving=new Promise(resolve=>{started=resolve;});
  host.docs=async()=>committed?[note,other]:[];
  const client=createCapture({storage:()=>db,policy:()=>({}),save:async()=>{
    started();await waiting;committed=true;
  }});
  const pending=client.saveCapture({id:job.id,deep:job,values:{...note,tags:"",source:"",app:"",note:""}});
  await saving;
  await runner.run();
  assert.equal(db.getItem(prefix+job.id),undefined);
  release();await pending;
  await Promise.all([runner.run(),runner.run()]);
  assert.equal(read().state,"done");
  assert.equal(sent.length,1);
});
