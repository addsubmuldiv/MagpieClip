import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {createDuplicateHints,createPermissions,createCapture,createDraftWriter,createAttachmentCache,createOnline,
  createLibrary,searchNotes,createSync,createResearchStorage,createResearchSession,createSessionBook} from "../src/core/index.js";
import {desktopLibrary} from "../src/library/desktop-library.js";

import {createPreferences,restoredTemplate,createLibraryPreferences,createDraftLibrary,resolveEdit,
  updateTopic,removeTopic,assignTopics,addClaim,createClassification,unassigned,recommend,applyClassification,
  recordExperiment,addEvidence,reviseEvidence,acceptSignal,createOrganizer,runBatch} from "../src/core/index.js";

const row={name:"local:a.md",version:"v1",date:"2026-12-01",
  raw:'---\ntitle: "协作成本"\ntags: ["实验"]\n---\n\n## 摘录\n\n等待慢节点会增加成本。'};
function result(identity="A",mode="local"){
  return {dir:"dir-"+identity,rows:[row],folders:["local:"],errors:[],status:{mode,identity,completeRoots:["local"]}};
}
test("无窗口和 NAS 的宿主可读写、按标签和正文检索，并生成研究快照",async()=>{
  const calls=[],files=new Map();
  const library=createLibrary({load:async()=>result(),tags:async args=>calls.push(args)});
  const {snapshot,result:data}=await library.load();
  assert.equal(snapshot.counts.get("实验").total,1);
  const {visible}=searchNotes(snapshot,"慢节点",{tags:["实验"]});
  assert.equal(visible[0].title,"协作成本");
  assert.equal(searchNotes(snapshot,"",{tags:["无"]}).visible.length,0);
  const edits=[{name:row.name,version:row.version,tags:["已读"]}];
  await library.manage("tags",edits);
  assert.deepEqual(calls,[{dir:"dir-A",identity:"A",changes:edits}]);
  const repo=createResearchStorage(({check,nas})=>{
    assert.equal(nas,false);
    return {read:async path=>files.get(path)??null,snapshot:async()=>{},
      write:async(path,before,content)=>{check();assert.equal(files.get(path)??null,before);files.set(path,content);}};
  });
  const root=repo.replace(data,snapshot.notes).get("local");
  await repo.ready();
  assert.equal(root.error,"");
  assert(files.has("index.md"));
  const old=files.size;
  data.status.completeRoots=[];
  const partial=repo.replace(data,snapshot.notes).get("local");
  await repo.ready();
  assert.match(partial.error,/未读完整/);
  await assert.rejects(repo.save(root,()=>{}));
  await assert.rejects(repo.save(partial,()=>{}));
  assert.equal(files.size,old);
});

test("旧读取、暂缓的后台刷新和跨库返回的编辑结果不能替换当前库",async()=>{
  let input=Promise.withResolvers(),write=Promise.withResolvers();
  const library=createLibrary({load:()=>input.promise,manage:()=>write.promise});
  const first=library.load(),old=input;
  input=Promise.withResolvers();input.resolve(result("B"));
  await library.load();old.resolve(result());assert.equal(await first,undefined);
  const edit=library.manage("edit",[row]);
  input=Promise.withResolvers();input.resolve(result("C"));
  assert.equal(await library.load(()=>false),undefined);
  assert.equal(library.current.identity,"B");
  await library.load();
  write.resolve([row.name]);assert.equal(await edit,undefined);
  assert.equal(library.current.identity,"C");
  input=Promise.withResolvers();input.reject(Error("离线"));
  await assert.rejects(library.load(()=>true));assert.equal(library.current.identity,"C");
  await assert.rejects(library.manage("edit",[row]));
  library.reset();assert.equal(library.current,null);
});

test("同步状态按库隔离，断开 NAS 时允许写本地库，禁止以缺失推断删除",async()=>{
  const pending=Promise.withResolvers(),seen=[];
  const sync=createSync({storage:{sync:()=>pending.promise},changed(){},refresh:()=>seen.push("load"),
    requestRefresh:()=>seen.push("refresh"),completed:()=>seen.push("done")});
  const data=result("A","localFirst"),report={Ok:{conflicts:["a.md"],skipped:[]}};
  Object.assign(data.status,{nas:"online",report});
  sync.update(data);
  const target=sync.context();
  assert(sync.canResolve(target,"a.md",row,null));
  const run=sync.sync(target);
  sync.onProgress({...target,done:1,total:2});
  assert(!sync.canResolve(target,"a.md",row,null));
  sync.update(result("B"));
  pending.resolve(report.Ok);await run;
  sync.onFinished({...target,automatic:true,refresh:true,result:report});
  assert.deepEqual(seen,[]);
  data.status.nas="offline";sync.update(data);
  assert(!sync.frozen());assert(!sync.canResolve(target,"a.md",row,null));
  sync.onFinished({...target,automatic:true,result:report});
  assert.deepEqual(seen,["refresh"]);
  data.status.mode="nas";sync.update(data);assert(sync.frozen());
});

test("桌面适配器保持批量写入参数，部分失败仅返回成功项目，离线副本拒绝写入",async()=>{
  const data=result(),actions=[];
  const storage=desktopLibrary(async(name,args)=>{
    if(name==="load_library")return data;
    actions.push([name,args]);return [{name:"a",result:{Ok:"a"}},{name:"b",result:{Err:"冲突"}}];
  });
  const library=createLibrary(storage);
  await library.load();
  const items=[{name:"a"},{name:"b"}];
  const outcome=await library.manage("move",items,"local:folder");
  assert.equal(outcome.done.length,1);
  assert.deepEqual(actions,[["library_batch",{dir:"dir-A",identity:"A",items,target:"local:folder",action:"move"}]]);
  data.status.readonly=true;await library.load();
  await assert.rejects(library.manage("trash",items));assert.equal(actions.length,1);
});

test("会话保留独立引用与两轮历史，清空时撤销请求并忽略迟到的回复",async()=>{
  const pending=Promise.withResolvers(),book=createSessionBook();
  const task=createResearchSession({question:"为什么",valid:()=>true}),signal=task.begin();
  const refs=[{id:"a",version:"v1",quote:"原文"}];
  book.remember(task,{refs,prior:[1,2,3]});
  refs[0].quote="修改";
  assert.deepEqual(book.context(task).prior,[2,3]);
  assert.equal(book.context(task).refs[0].quote,"原文");
  let delivered=false;
  const run=task.execute(signal,{input:[],instructions:"问题",plan:true},args=>{
    assert.equal(args.timeout,180000);return pending.promise;
  },null,()=>{delivered=true;});
  book.reset();pending.resolve("迟到的回答");await run;
  assert(signal.aborted);assert(!delivered);assert.equal(book.context(task),undefined);
  assert.deepEqual(book.list(),[]);assert.equal(task.state.phase,"removed");
});

test("核心入口及间接依赖不引入桌面接口、浏览器窗口或样式",()=>{
  const seen=new Set();
  function visit(url){
    if(seen.has(url.href))return;
    seen.add(url.href);
    const source=readFileSync(url,"utf8");
    const {importedFiles}=ts.preProcessFile(source,true,true);
    for(const {fileName} of importedFiles){
      assert.match(fileName,/^\.{1,2}\/.*\.js$/,url.pathname+" 引入了 "+fileName);
      visit(new URL(fileName,url));
    }
    assert.doesNotMatch(source,/\b(?:window|localStorage|navigator|document)\s*\./,url.pathname);
  }
  visit(new URL("../src/core/index.js",import.meta.url));
});

function deviceStore(){
  const data=new Map();
  return {get length(){return data.size;},key:i=>[...data.keys()][i],
    getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
}

test("摘录在生成摘要指纹期间撤权仍可保存，纯图片和模板不会误触发后台处理",async()=>{
  const db=deviceStore(),storage=()=>db,requests=[],pending=Promise.withResolvers();
  const {permissions,savePermissions}=createPermissions({storage,autoKey:"auto"});
  const {saveCapture}=createCapture({storage,policy:permissions,textDigest:()=>pending.promise,
    save:async args=>requests.push(args)});
  const values={title:"",body:"新正文",tags:"",note:"",source:"",app:""};
  const input={id:"clip",values,scope:Promise.resolve({identity:"A"}),original:"原始正文"};
  savePermissions({research:true,cross:true});
  const task=saveCapture(input);
  await Promise.resolve();
  savePermissions({localOnly:true});
  pending.resolve("hash");
  await task;
  assert.match(requests[0].content,/magpieOriginal: "原始正文"/);
  savePermissions({research:true,cross:true,organize:true});
  await saveCapture({...input,values:{...values,body:"",image:"data:image/png;base64,YQ=="}});
  await saveCapture({...input,skipAI:true,values:{...values,body:"模板文字"}});
  assert.ok(requests.every(r=>!r.background&&!r.allowResearch&&!r.allowCross));
  assert.equal(db.getItem("magpieclip.job.clip"),null);
  await saveCapture(input);
  assert.equal(requests[3].background,true);
  assert.equal(requests[3].allowResearch,false);
  await saveCapture({...input,id:"second",alreadyOrganized:true});
  assert.equal(requests[4].allowCross,true);
});

test("摘录保存失败只撤回本窗口意图，任务存储失败不阻止本地保存",async()=>{
  const db=deviceStore(),input={id:"clip",scope:{identity:"A"},research:true,
    values:{title:"",body:"正文",tags:"",note:"",source:"",app:""}};
  const host={storage:()=>db,policy:()=>({research:true}),textDigest:async()=>"hash"};
  const client=createCapture({...host,save:async()=>{
    assert.ok(db.getItem("magpieclip.job.clip"));
    db.setItem("research.focus","second");
    throw Error("保存失败");
  }});
  await assert.rejects(client.saveCapture(input),/保存失败/);
  assert.equal(db.getItem("research.focus"),"second");
  assert.equal(db.getItem("magpieclip.job.clip"),null);
  let saved;
  const local=createCapture({...host,storage:()=>{throw Error("空间不足");},save:args=>{saved=args;}});
  assert.equal((await local.saveCapture(input)).queueFailed,true);
  assert.equal(saved.background,false);
  assert.equal(saved.allowResearch,false);
});

test("多个草稿写入串行，正式保存等待在途写入并清除迟到的自动保存",async()=>{
  const calls=[],started=Promise.withResolvers(),pending=Promise.withResolvers();
  let body="一";
  const writer=createDraftWriter({id:"draft",scope:async()=>({identity:"A",enabled:true}),
    data:()=>({body}),notify:()=>{},store:async record=>{
      calls.push(record.values.body);started.resolve();await pending.promise;
    },remove:async key=>calls.push(key)});
  writer.changed();
  const first=writer.flush();
  await started.promise;
  body="二";writer.changed();
  const second=writer.flush(),clearing=writer.clear();
  assert.deepEqual(calls,["一"]);
  pending.resolve();await Promise.all([first,second,clearing]);
  assert.deepEqual(calls,["一",{id:"draft",identity:"A"}]);
  assert.equal(writer.dirty,false);
});

test("附件合并同一位置的并发读取，切库后旧结果不得复用或覆盖新图",async()=>{
  let reads=0,decodes=0;
  const old=Promise.withResolvers();
  const cache=createAttachmentCache({read:async()=>++reads===1?old.promise:"图"+reads,
    thumbnail:async value=>{decodes++;return "小"+value;}});
  const before=cache.get("local:a.md","photo",true);
  cache.clear();
  const a=cache.get("local:a.md","photo",true),b=cache.get("local:b.md","photo",true);
  old.resolve("旧图");
  assert.deepEqual(await Promise.all([before,a,b]),[undefined,"小图2","小图2"]);
  assert.equal(decodes,1);
  assert.equal(await cache.get("nas:a.md","photo"),"图3");
  assert.equal(await cache.get("local:c.md","photo"),"图2");
  assert.equal(await cache.get("local:c.md","data:old"),"data:old");
  assert.equal(reads,3);
});

test("订阅按本机授权和库隔离，暂停或切库后不接收迟到的结果",async()=>{
  const db=deviceStore(),cancelled=[],requests=[];
  const root={feedIdentity:"A",key:"local",data:{rules:{topics:[{id:"topic"}]}}};
  const app={identity:"A",roots:()=>[root]};
  let enabled=false,time=100;
  const client=createOnline({storage:()=>db,context:()=>app,online:()=>enabled,
    uid:()=>"request",now:()=>time,cancel:id=>cancelled.push(id),
    fetchResults:()=>{const run=Promise.withResolvers();requests.push(run);return run.promise;}});
  const run={sources:["code"],query:"demo",rows:[]};
  const options={topic:"topic",hours:24,left:4,alert:true};
  assert.throws(()=>client.subscribe(root,run,options),/联网权限/);
  enabled=true;
  const id=client.subscribe(root,run,options);
  assert.throws(()=>client.subscribe(root,run,options),/已订阅/);
  await client.tick();
  assert.equal(requests.length,0);
  time+=86400000;
  enabled=false;
  const result={items:[{full_name:"demo/one",html_url:"https://github.com/demo/one"}]};
  await client.tick();
  assert.equal(requests.length,0);
  enabled=true;
  const first=client.tick();
  await client.tick();
  assert.equal(requests.length,1);
  client.update(root,id,{paused:true});
  requests[0].resolve(result);
  await first;
  assert.deepEqual(cancelled,["request"]);
  const read=()=>client.subscriptions(root)[0];
  assert.equal(read().left,3);
  assert.ok(read().paused&&!read().latest);
  time+=86400000;
  client.update(root,id,{paused:false});
  const second=client.tick();
  app.identity="B";
  requests[1].resolve(result);await second;
  assert.equal(read().latest,undefined);
  time+=86400000;
  app.identity="A";
  const third=client.tick();
  requests[2].resolve(result);
  assert.equal((await third).alert,true);
  assert.equal(read().latest.rows[0].title,"demo/one");
  assert.equal(read().left,1);
});

test("重新建立查重索引时忽略迟到的旧结果，设备存储不可用时不阻止摘录",async()=>{
  const db=deviceStore(),old=Promise.withResolvers();
  const host={storage:()=>db,digest:async value=>value==="旧正文"?old.promise:value?"new":"",
    imageHash:async()=>""};
  const hints=createDuplicateHints(host);
  const stale=hints.cacheIdentities([{body:"旧正文",source:""}]);
  await hints.cacheIdentities([{body:"新正文",source:""}]);
  old.resolve("old");await stale;
  assert.equal(await hints.checkIdentity({body:"旧正文",source:""}),"");
  assert.match(await hints.checkIdentity({body:"新正文",source:""}),/相同正文/);
  const guest=createDuplicateHints({...host,storage:()=>{throw Error("不可用");}});
  assert.equal(await guest.checkIdentity({body:"新正文",source:""},true),"");
});

test("设置沿用旧键，模板跨窗更新核对快照，恢复旧草稿不修改当前模板",()=>{
  const db=deviceStore(),prefs=createPreferences(()=>db),library=createLibraryPreferences(()=>db);
  db.setItem("clip.auto","yes");
  assert.equal(prefs.automatic(),true);
  const template={name:"论文",domain:"EXAMPLE.org",pattern:"{{正文}}",tags:"原文"};
  const initial=prefs.updateTemplate([],"",template);
  assert.equal(initial[0].domain,"example.org");
  prefs.updateTemplate(initial,"论文",{...template,tags:"新标签"});
  assert.throws(()=>prefs.updateTemplate(initial,"论文"),/其他窗口/);
  assert.equal(restoredTemplate(prefs.templates(),JSON.stringify(initial[0])).tags,"原文");
  assert.equal(prefs.templates()[0].tags,"新标签");
  assert.throws(()=>prefs.updateTemplate([],"",{...template,name:"另一篇"}),/已使用/);
  library.saveBookmark("A","old",{ratio:0.5});
  library.moveBookmark("A","old","new");
  assert.equal(library.bookmark("A","new").ratio,0.5);
  assert.deepEqual(library.bookmark("B","new"),{});
  db.setItem("magpieclip.collections.v1",'[{"name":"旧查询","query":"论文"}]');
  assert.equal(library.searches()[0].id,"legacy:旧查询");
  library.saveOrder("topics",{order:["b","a"],pins:["a"]});
  assert.equal(library.orderNav([{id:"b"},{id:"a"}],"topics")[0].id,"a");
});

test("草稿切库丢弃过期列表和预览，保留版本冲突供核对，导出需验证当前库",async()=>{
  const old=Promise.withResolvers(),key={identity:"A",id:"one"};
  const entry={...key,name:"a.md",version:"1",values:{body:"段落",tags:"一，二"}};
  let content;
  const drafts=createDraftLibrary({list:summary=>summary?old.promise:{identity:"A",rows:[{updated:1},{updated:2}]},
    resume:async()=>entry,exportText:text=>{content=text;},remove:()=>assert.fail()});
  const early=drafts.refresh(true);
  assert.equal((await drafts.refresh()).rows[0].updated,2);
  old.resolve({identity:"B"});assert.equal(await early,undefined);
  const preview=await drafts.preview(key);await preview.exportCopy();
  assert.match(content,/tags: \["一","二"\]/);
  const note={name:"a.md",version:"2"};
  assert.equal(resolveEdit(entry,{identity:"A",notes:[note]}).conflict,true);
  assert.throws(()=>resolveEdit(entry,{identity:"A",notes:[note],readOnly:true}),/连接/);
  const pending=drafts.resume(key);drafts.reset();
  await assert.rejects(pending,/切换/);
  assert.throws(()=>preview.exportCopy(),/切换/);
  await assert.rejects(drafts.remove(key),/切换/);
});

test("课题编辑、手动清空、自动匹配和 AI 核对共用规则，预览与发送内容一致",async()=>{
  const rules={topics:[],assign:{}},doc={id:"d",title:"论文",tags:[],body:"延迟",topicIds:[],
    date:new Date(),directIds:["t"],classificationKey:"v1"};
  const docs=[doc],topic={id:"t",title:"延迟",terms:"调度，调度"};
  updateTopic(rules,docs,{...topic,history:false});
  assert.deepEqual(rules.topics[0].skipIds,["d"]);
  assert.throws(()=>updateTopic(rules,docs,{...topic,id:"b"}),/已存在/);
  updateTopic(rules,docs,{...topic,auto:false});
  assert.deepEqual(rules.topics[0].includeIds,["d"]);
  removeTopic(rules,"t");
  updateTopic(rules,docs,topic);
  assignTopics(rules,"d",[]);
  assert.deepEqual(unassigned(docs,rules),[]);
  assignTopics(rules,"d",null);
  const plan=createClassification(unassigned(docs,rules),rules.topics);
  assert.deepEqual(plan.filter({scope:"?",fresh:true}),docs);
  const preview=plan.preview(doc);
  const rec=await recommend(async({messages})=>{
    assert.equal(JSON.parse(messages[1].content).note.body,preview.note.body);
    return '{"numbers":[1],"reason":"正文涉及延迟"}';
  },{},preview);
  assert.deepEqual(rec.matches.map(t=>t.id),["t"]);
  await assert.rejects(recommend(async()=>'{"numbers":[2],"reason":"越界"}',{},preview),/编号/);
  applyClassification(rules,[],docs);
  assert.equal(rules.classified.d,"v1");
  assert.equal(rules.assign.d,undefined);
  applyClassification(rules,[{id:"d",topicIds:["t"]}],docs);
  removeTopic(rules,"t");assert.equal(rules.assign.d,undefined);
});

test("研究证据必须来自对应原文，反证已读、判断变化和实验写入同一份历史",()=>{
  const note={id:"n",body:"延迟增加",title:"实测",version:"v2"},hypothesis={id:"h",doc:"d",status:"待验证",text:"延迟降低"};
  const data={hypotheses:[hypothesis],actions:{},claims:[]};
  assert.throws(()=>addClaim(data,{id:"c",text:"观点",refs:[{note,quote:"编造"}]}),/逐字/);
  addClaim(data,{id:"c",text:"观点",refs:[{note,quote:"延迟增加"}]});
  assert.equal(data.claims[0].sources[0].version,"v2");
  const signal={hypothesis,note,quote:"延迟增加",kind:"反对",id:"e",key:"feed",docs:[{id:"d",version:"v1"}]};
  acceptSignal(data,signal);
  assert.equal(data.actions["假设出现反证:d:v1:h:e"].state,"read");
  assert.throws(()=>acceptSignal(data,signal),/已变化/);
  reviseEvidence(data,"h","e","待判断");
  assert.equal(hypothesis.evidence[0].kind,"待判断");
  const work={url:"https://example.org",title:"已有工作"};
  addEvidence(data,"h",{work,id:"w",kind:"支持"});
  assert.throws(()=>addEvidence(data,"h",{work,id:"w2",kind:"支持"}),/已收录/);
  const experiment={id:"x",fields:{title:"实验"},comparable:false};
  assert.throws(()=>recordExperiment(data,"h",experiment),/不可比较/);
  experiment.fields.reason="环境不同";recordExperiment(data,"h",experiment);
  assert.equal(hypothesis.experiments.length,1);
  assert.equal(hypothesis.history.length,4);
});

test("批量整理逐项隔离错误，取消后不应用迟到响应，整理只追加新标签",async()=>{
  const organizer=createOrganizer({metadataPrompt:()=>"整理",send:async args=>{
    assert.equal(args.task,"organize");assert.equal(Array.from(args.messages[1].content).length,16000);
    return "示例";
  },parseMetadata:()=>({tags:["AI","延迟"],summary:"摘要"})});
  const {signal}=new AbortController();
  const changes=await organizer.generate({body:"段".repeat(17000),tags:["ai"]},{tags:true,summary:true,position:"top"},null,signal);
  assert.deepEqual(changes,{tags:["ai","延迟"],summary:"摘要",summaryPosition:"top"});
  const controller=new AbortController(),calls=[],rows=[];
  for await(const row of runBatch([1,2,3,4],{signal:controller.signal,run:async n=>{
    calls.push(n);if(n===1)throw Error("单项错误");if(n===3)controller.abort();return n;
  }}))rows.push(row);
  assert.deepEqual(calls,[1,2,3]);assert.equal(rows.length,2);
  assert.match(rows[0].error.message,/单项/);assert.equal(rows[1].value,2);
});
