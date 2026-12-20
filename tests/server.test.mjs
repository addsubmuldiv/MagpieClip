import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {createService} from "../server/http.mjs";
import {connect,mcp} from "../server/client.mjs";
import {decode,digest,md,research,history} from "../server/store.mjs";
import {loadResearch} from "../src/library/research-store.js";
import {parse,patchNote} from "../src/library/notes.js";
import {formatMobileNote} from "../src/core/clip-format.js";

const root=fileURLToPath(new URL("../",import.meta.url));
const admin=(dir,...args)=>execFileSync(process.execPath,["server/admin.mjs",...args],{cwd:root,env:{...process.env,MAGPIE_DATA:dir},encoding:"utf8",stdio:"pipe"}).trim();
const win=process.platform==="win32";
const sh=win?path.join(process.env.ProgramFiles,"Git","bin","sh.exe"):"sh";
const skip=win&&!fs.existsSync(sh)?"需要 Git for Windows 自带的 sh 和 OpenSSL":false;
function init(dir){
  execFileSync(sh,["server/init.sh",dir.replaceAll("\\","/"),"127.0.0.1"],
    {cwd:root,env:{...process.env,MSYS2_ARG_CONV_EXCL:"/CN="}});
}
async function pair(dir,address,flags=[]){
  const ticket=admin(dir,"pair","test",...flags);
  const {ca,code}=JSON.parse(Buffer.from(ticket.slice(4),"base64url"));
  const pair=()=>connect({ca,address}).request("POST","/v1/pair",JSON.stringify({code}));
  const device=JSON.parse((await pair()).data);
  await assert.rejects(pair(),/403/);
  return {...connect({ca,address,...device}),device,ca};
}
const create={"If-None-Match":"*"};
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR6UAAAAASUVORK5CYII=","base64");
const revision=async client=>JSON.parse((await client.request("GET","/v1/sync-revision")).data).revision;
const libraries=async client=>JSON.parse((await client.request("GET","/v1/libraries")).data);
const scoped=(client,id)=>({
  request:(method,p,body="",headers={})=>client.request(method,p,body,{...headers,"X-Magpie-Library":id})
});
function invitation(dir,address,user,...flags){
  return redeem(admin(dir,"pair","test","--user",user,...flags),address,user);
}
function redeem(ticket,address,user){
  assert.ok(ticket.startsWith(user==="owner"?"mc1.":"mc2."));
  const {ca,code,user:target}=JSON.parse(Buffer.from(ticket.slice(4),"base64url"));
  assert.equal(target.id,user);
  return async (version=2)=>{
    const payload=version===null?{code}:{code,version};
    const reply=await connect({ca,address}).request("POST","/v1/pair",JSON.stringify(payload));
    const device=JSON.parse(reply.data);
    assert.equal(device.user.id,user);
    const forLibrary=libraryId=>connect({ca,address,...device,libraryId});
    return {...connect({ca,address,...device}),device,forLibrary};
  };
}
const start=async (dir,storageOnly)=>{
  const svc=createService(dir,{storageOnly});
  svc.server.listen(0,"127.0.0.1");await once(svc.server,"listening");
  return {...svc,address:"https://127.0.0.1:"+svc.server.address().port+"/library/"};
};
async function stop(server){
  const closed=once(server,"close");server.close();server.closeAllConnections();await closed;
}
test("NAS HTTPS pairing, versions, attachments, permissions, service restart and backup",{skip},async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-service-")),dir=path.join(tmp,"active");
  init(dir);
  let svc=await start(dir,false);
  t.after(async()=>{if(svc.server.listening)await stop(svc.server);fs.rmSync(tmp,{recursive:true,force:true});});
  const {address,store,jobs}=svc;
  const c=await pair(dir,address);
  assert.equal(JSON.parse((await c.request("GET","/v1/tasks")).data).storageOnly,false);
  assert.equal((await c.request("PROPFIND","","",{Depth:"0"})).storageOnly,false);
  const r=await pair(dir,address,["--readonly"]);
  const a=await pair(dir,address,["--append"]);
  const file="example.md",op="test-operation-00000001";
  const image="attachments/"+digest(png)+".png";
  const raw="---\nmagpieId: \"ab123456789012345678901234567890\"\n---\n\n任务可拆分性影响协作。\n\n![MagpieClip]("+image+")\n";
  await c.request("MKCOL","attachments/","",create);
  const empty=await revision(r);
  assert.match(empty,/^[\w-]{32}$/);
  await c.request("PUT",image,png,create);
  assert.notEqual(await revision(r),empty);
  assert.deepEqual((await c.request("GET",image)).data,png);
  const schema=research+"schema.md";
  const version=(await c.request("GET",schema)).tag;
  const rules={format:1,topics:[{id:"team",title:"协作研究",question:"如何分工？",terms:["任务可拆分性"],exclude:[]}],assign:{}};
  await c.request("PUT",schema,md("课题规则",rules),{"If-Match":version});
  await c.request("PUT",file,raw,{...create,"X-Magpie-Operation":op});
  const added=await revision(r);
  await c.request("PUT",file,raw,{...create,"X-Magpie-Operation":op});
  assert.equal(JSON.parse((await c.request("GET","/v1/operations/"+op)).data).version,digest(raw));
  await assert.rejects(c.request("PUT",file,raw+"!",{...create,"X-Magpie-Operation":op}),/409/);
  await assert.rejects(c.request("PUT",file,"new",{"If-Match":'"old"'}),/412/);
  await assert.rejects(r.request("PUT","new.md","test",create),/403/);
  await assert.rejects(a.request("PUT",file,"replace",{"If-Match":'"'+digest(raw)+'"'}),/403/);
  assert.equal(await revision(c),added);
  await a.request("PUT","extra.md","other",create);
  await assert.rejects(c.request("PUT",research+"state.md","fake",create),/422/);
  fs.symlinkSync(store.priv,path.join(store.root,"linked"),"junction");
  await assert.rejects(c.request("GET","linked/info.md"),/403/);
  fs.unlinkSync(path.join(store.root,"linked"));
  await jobs.tick(true);
  assert.equal(jobs.report().index,"ready");
  assert.deepEqual(decode(await store.io.read("state.md")).records.find(n=>n.name==="nas:"+file).topicIds,["team"]);
  assert.equal((await r.search("可拆分性")).length,1);
  const reply=await mcp(r,{method:"tools/call",id:42,params:{name:"read_note",arguments:{path:file}}});
  assert.equal(JSON.parse(reply.result.content[0].text).raw,raw);
  assert.ok((await mcp(r,{method:"tools/call",id:2,params:{name:"write_note"}})).error);
  assert.ok((await mcp(r,{method:"tools/call",id:3,params:{name:"read_note",arguments:{path:"../outside.md"}}})).result.isError);
  admin(dir,"revoke",r.device.id);
  await assert.rejects(r.read(file),/401/);
  await assert.rejects(revision(r),/401/);
  jobs.control("pause");
  store.save("model.json",{enabled:true,dailyRequests:0});
  const req=JSON.stringify({path:file,version:digest(raw)});
  await c.request("POST","/v1/analyze",req);
  await c.request("POST","/v1/analyze",req);
  assert.equal(jobs.report().jobs.length,1);
  const prior=await revision(c);
  await stop(svc.server);
  const before=fs.readFileSync(store.file("queue.json"));
  svc=await start(dir,true);
  assert.equal(svc.jobs.report().jobs.length,0);
  assert.equal(svc.jobs.changes(-1).changes[file],digest(raw));
  assert.deepEqual(fs.readFileSync(store.file("queue.json")),before);
  await stop(svc.server);
  svc=await start(dir,false);
  const restarted=await pair(dir,svc.address);
  const current=await revision(restarted);
  assert.notEqual(current,prior);
  assert.ok(svc.jobs.report().paused);
  svc.jobs.control("resume");await svc.jobs.tick();
  const job=svc.jobs.report().jobs[0];
  assert.equal(job.status,"budget");
  svc.jobs.control("cancel",job.id);svc.jobs.control("retry",job.id);
  svc.store.save("model.json",{enabled:true,model:"test",endpoint:"https://mock.invalid/",dailyRequests:2});
  t.mock.method(globalThis,"fetch",async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
    reason:"依据",limit:"边界",hypothesis:"推断",experiment:"实验",quotes:[{index:0,quote:"任务可拆分性"}]
  })}}]})}));
  await svc.jobs.tick();
  assert.equal(svc.jobs.report().jobs[0].status,"done");
  assert.notEqual(await revision(restarted),current);
  assert.equal(decode(await store.io.read("feed.md")).analyses[0].version,digest(raw));
  fs.writeFileSync(store.target(file),raw+"外部变化");
  await svc.jobs.tick(true);
  assert.equal(svc.jobs.changes(-1).changes[file],digest(raw+"外部变化"));
  await stop(svc.server);
  const backup=path.join(tmp,"backup"),restore=path.join(tmp,"restored");
  const preview=JSON.parse(admin(dir,"export",backup));
  assert.equal(preview.attachments.length,1);assert.ok(!fs.existsSync(backup));
  admin(dir,"export",backup,"--apply");init(restore);
  admin(restore,"import",backup,"--apply");
  const restored=JSON.parse(admin(restore,"export",backup+"2"));
  assert.equal(preview.hash,restored.hash);
  assert.ok(JSON.parse(admin(restore,"import",backup)).occupied);
});

test("Storage-only NAS keeps desktop-generated research and history without running the legacy queue",{skip},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-storage-"));
  init(dir);
  // 即使旧模型设置或任务文件损坏，存储服务也必须可以独立启动。
  const legacy=["queue.json","model.json"].map(f=>path.join(dir,"private",f));
  for(const file of legacy)fs.writeFileSync(file,"unreadable");
  const svc=await start(dir,true);
  t.after(async()=>{if(svc.server.listening)await stop(svc.server);fs.rmSync(dir,{recursive:true,force:true});});
  const {store,address}=svc,c=await pair(dir,address),r=await pair(dir,address,["--readonly"]);
  const idle=await revision(r);
  const scan=t.mock.method(store,"manifest");
  assert.equal(await revision(c),idle);
  assert.equal(scan.mock.callCount(),0);
  scan.mock.restore();
  const tasks=JSON.parse((await r.request("GET","/v1/tasks")).data);
  assert.ok(tasks.storageOnly&&!tasks.model&&!tasks.jobs.length);
  assert.ok((await r.request("PROPFIND","","",{Depth:"1"})).storageOnly);
  await assert.rejects(c.request("POST","/v1/tasks",JSON.stringify({action:"resume"})),/403/);
  const file="example.md",raw="任务可拆分性影响协作。",version=digest(raw);
  await c.request("PUT",file,raw,{...create,"X-Magpie-Research":"yes"});
  const added=await revision(r);
  assert.notEqual(added,idle);
  await c.request("PUT",file,raw,{"If-Match":'"'+version+'"'});
  assert.equal(await revision(r),added);
  assert.equal((await c.request("POST","/v1/analyze",JSON.stringify({path:file,version}))).status,204);
  assert.equal((await r.search("可拆分性")).length,1);
  const manifest=async after=>JSON.parse((await r.request("GET","/v1/changes?after="+after)).data);
  const first=await manifest(-1);
  assert.deepEqual(first.changes,{[file]:version});
  for(const dir of [research,...["topics","concepts","originals"].map(p=>research+p+"/"),history,history+digest(file)+"/"])
    await c.request("MKCOL",dir,"",create);
  await assert.rejects(c.request("MKCOL",research+"custom/","",create),/403/);
  assert.equal(await revision(r),added);
  const schema=research+"schema.md",rules=md("课题规则",{format:1,topics:[
    {id:"team",title:"协作研究",question:"如何分工？",terms:["任务可拆分性"],exclude:[]}],assign:{}});
  await c.request("PUT",schema,rules,create);
  const rulesChanged=await revision(r);
  assert.notEqual(rulesChanged,added);
  await c.request("PUT",research+"feed.md",md("研究动态",{format:1,actions:{},muted:[],hypotheses:[],analyses:[]}),create);
  const feedChanged=await revision(r);
  assert.notEqual(feedChanged,rulesChanged);
  await assert.rejects(r.request("PUT",research+"index.md","read only",create),/403/);
  await assert.rejects(c.request("PUT",research+"state.md","invalid",create),/422/);
  await assert.rejects(c.request("PUT",research+"custom.md","invalid",create),/422/);
  const desktop=await loadResearch([parse({name:"nas:"+file,version,raw})],{
    read:store.io.read,
    write:(p,before,data)=>c.request("PUT",research+p,data,before===null?create:{"If-Match":'"'+digest(before)+'"'}),
    snapshot:record=>c.request("PUT",research+"originals/"+record.id+".md",raw,create)
  });
  await desktop.publish();
  assert.deepEqual(decode(await store.io.read("state.md")).records[0].topicIds,["team"]);
  const page=research+"index.md",tag=(await r.request("GET",page)).tag;
  await c.request("PUT",page,"new",{"If-Match":tag});
  await assert.rejects(c.request("PUT",page,"stale",{"If-Match":tag}),/412/);
  const archive=history+digest(file)+"/"+Date.now()+"-"+"a".repeat(32)+"-"+version+".md";
  await assert.rejects(c.request("PUT",archive,"invalid",create),/422/);
  await c.request("PUT",archive,raw,create);
  for(const path of [archive,research+"originals/"+desktop.docs[0].id+".md"]){
    const snapshot=await r.request("GET",path);
    assert.equal(snapshot.data.toString(),raw);
    await assert.rejects(c.request("PUT",path,raw,{"If-Match":snapshot.tag}),/403/);
    await assert.rejects(c.request("DELETE",path,"",{"If-Match":snapshot.tag}),/403/);
  }
  const delta=await manifest(first.revision);
  assert.ok(!delta.reset&&delta.changes.some(change=>change.files[page]===digest("new")));
  assert.equal(await revision(r),feedChanged);
  await c.request("MKCOL","inbox/","",create);
  await c.request("PUT","inbox/one.md","first",create);
  const beforeEdit=await revision(r);
  await c.request("PUT","inbox/one.md","second",{"If-Match":'"'+digest("first")+'"'});
  const edited=await revision(r);
  assert.notEqual(edited,beforeEdit);
  await c.request("MOVE","inbox/","",{Destination:address+"done/",Overwrite:"F"});
  const moved=await revision(r);
  assert.notEqual(moved,edited);
  await c.request("DELETE","done/one.md","",{"If-Match":'"'+digest("second")+'"'});
  assert.notEqual(await revision(r),moved);
  for(const file of legacy)assert.equal(fs.readFileSync(file,"utf8"),"unreadable");
});

test("Legacy owner, private libraries and pairing tickets stay separate on the same NAS",{skip},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-private-"));
  init(dir);
  const {address,server,store,jobs}=await start(dir,false);
  t.after(async()=>{if(server.listening)await stop(server);fs.rmSync(dir,{recursive:true,force:true});});
  const owner=await pair(dir,address);
  // 复现升级前的设备记录和已有资料，旧设备无需重新配对或迁移文件。
  const id=owner.device.id,{hash,created}=store.read("devices.json")[id];
  store.save("devices.json",{[id]:{hash,created,label:"legacy"}});
  const file="same.md",raw="机主已有资料";
  fs.writeFileSync(store.target(file),raw);
  jobs.control("pause");
  store.save("model.json",{enabled:true,dailyRequests:0});
  await owner.request("POST","/v1/analyze",JSON.stringify({path:file,version:digest(raw)}));
  const legacy=await libraries(owner);
  assert.equal(legacy.user.id,"owner");
  assert.equal(legacy.canAdmin,false);
  assert.equal((await account(owner)).canSetPassword,false);
  await assert.rejects(owner.request("GET","/v1/admin"),/403/);
  assert.equal((await owner.read(file)).raw,raw);

  admin(dir,"add-user","alice","小明");
  admin(dir,"add-user","bob","小红");
  const replaced=invitation(dir,address,"alice");
  const aliceCode=invitation(dir,address,"alice"),bobCode=invitation(dir,address,"bob");
  await assert.rejects(replaced(),/403/);
  await assert.rejects(aliceCode(null),/403/);
  const alice=await aliceCode(),bob=await bobCode();
  await assert.rejects(aliceCode(),/403/);
  const a=await libraries(alice),b=await libraries(bob);
  assert.deepEqual(a.user,{id:"alice",name:"小明"});
  assert.deepEqual(b.user,{id:"bob",name:"小红"});
  for(const account of [a,b])assert.deepEqual(account.libraries.map(l=>[l.id,l.kind]),[["personal","private"]]);
  for(const client of [alice,bob]){
    await assert.rejects(client.read(file),/404/);
    assert.deepEqual(await client.search("机主"),[]);
    const tasks=JSON.parse((await client.request("GET","/v1/tasks")).data);
    assert.ok(tasks.storageOnly&&!tasks.model&&!tasks.jobs.length);
    await assert.rejects(client.request("POST","/v1/tasks",JSON.stringify({action:"resume"})),/403/);
  }
  assert.ok(jobs.report().paused);
  assert.equal(jobs.report().jobs.length,1);
  const before=await revision(bob);
  await alice.request("PUT",file,"小明私有",create);
  assert.equal(await revision(bob),before);
  await bob.request("PUT",file,"小红私有",create);
  assert.equal((await scoped(alice,"personal").request("GET",file)).data.toString(),"小明私有");
  assert.equal((await bob.read(file)).raw,"小红私有");
  assert.equal((await owner.read(file)).raw,raw);
  for(const other of ["owner","alice","missing"])await assert.rejects(scoped(bob,other).request("GET",file),/403/);
  const alice2=await invitation(dir,address,"alice")();
  assert.equal((await alice2.read(file)).raw,"小明私有");
  const pending=invitation(dir,address,"alice");
  admin(dir,"revoke-user","alice");
  for(const client of [alice,alice2])await assert.rejects(libraries(client),/401/);
  await assert.rejects(pending(),/403/);
  assert.equal((await bob.read(file)).raw,"小红私有");
  const rejoined=await invitation(dir,address,"alice")();
  assert.equal((await rejoined.read(file)).raw,"小明私有");
});

test("Only named members see shared documents, attachments, research, history and sync state",{skip},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-shared-"));
  init(dir);
  const {address,server}=await start(dir,true);
  t.after(async()=>{if(server.listening)await stop(server);fs.rmSync(dir,{recursive:true,force:true});});
  const owner=await pair(dir,address);
  admin(dir,"add-user","alice","小明");
  admin(dir,"add-user","bob","小红");
  const alice=await invitation(dir,address,"alice")(),bob=await invitation(dir,address,"bob")();
  const readOnly=await invitation(dir,address,"bob","--readonly")();
  const team=admin(dir,"add-library","课题协作");
  assert.match(team,/^s_[a-zA-Z0-9_-]+$/);
  admin(dir,"grant",team,"alice");
  const write=scoped(alice,team),peer=scoped(bob,team),viewer=scoped(readOnly,team);
  assert.deepEqual((await libraries(alice)).libraries.find(l=>l.id===team),{id:team,name:"课题协作",kind:"shared",readonly:false});
  for(const client of [owner,bob]){
    assert.ok(!(await libraries(client)).libraries.some(l=>l.id===team));
    await assert.rejects(revision(scoped(client,team)),/403/);
  }
  const file="report.md",raw="共享实验资料",op="same-operation-0000000001",headers={...create,"X-Magpie-Operation":op};
  const receipt="/v1/operations/"+op;
  const image="attachments/"+digest(png)+".png";
  const archive=history+digest(file)+"/"+Date.now()+"-"+"b".repeat(32)+"-"+digest(raw)+".md";
  const schema=research+"schema.md",rules=md("课题规则",{format:1,topics:[],assign:{}});
  const privateMark=await revision(alice),sharedMark=await revision(write);
  await write.request("PUT",file,raw,headers);
  for(const folder of ["attachments/",history,history+digest(file)+"/",research])await write.request("MKCOL",folder,"",create);
  await write.request("PUT",image,png,create);
  await write.request("PUT",archive,raw,create);
  await write.request("PUT",schema,rules,create);
  assert.equal(await revision(alice),privateMark);
  assert.notEqual(await revision(write),sharedMark);
  for(const p of [file,image,archive,schema,receipt])await assert.rejects(alice.request("GET",p),/404/);
  assert.deepEqual(await alice.search("共享实验"),[]);
  assert.deepEqual(JSON.parse((await alice.request("GET","/v1/changes?after=-1")).data).changes,{});
  await alice.request("PUT",file,"小明私有",headers);
  assert.equal(JSON.parse((await alice.request("GET",receipt)).data).version,digest("小明私有"));
  const search=JSON.stringify({term:"共享实验"});
  const forbidden=async()=>{
    for(const p of [file,image,archive,schema,receipt,"/v1/sync-revision","/v1/changes?after=-1","/v1/tasks"])
      await assert.rejects(peer.request("GET",p),/403/);
    await assert.rejects(peer.request("POST","/v1/search",search),/403/);
    await assert.rejects(peer.request("PROPFIND","","",{Depth:"1"}),/403/);
    await assert.rejects(peer.request("PUT","peer.md","test",create),/403/);
  };
  await forbidden();
  admin(dir,"grant",team,"bob","--readonly");
  assert.equal((await libraries(bob)).libraries.find(l=>l.id===team).readonly,true);
  assert.equal((await peer.request("GET",file)).data.toString(),raw);
  await assert.rejects(peer.request("PUT","peer.md","test",create),/403/);
  admin(dir,"grant",team,"bob");
  assert.equal((await libraries(bob)).libraries.find(l=>l.id===team).readonly,false);
  assert.equal((await libraries(readOnly)).libraries.find(l=>l.id===team).readonly,true);
  // 桌面同时在登录名和请求头中指定共享库。缺失或不一致时不可退回个人库。
  const auth={Authorization:"Basic "+Buffer.from(bob.device.id+"~"+team+":"+bob.device.token).toString("base64")};
  await assert.rejects(bob.request("GET",file,"",auth),/403/);
  await assert.rejects(scoped(bob,"personal").request("GET",file,"",auth),/403/);
  assert.equal((await peer.request("GET",file,"",auth)).data.toString(),raw);
  const desktop=bob.forLibrary(team);
  assert.equal((await desktop.read(file)).raw,raw);
  assert.equal(await revision(write),await revision(peer));
  assert.equal((await peer.request("GET",file)).data.toString(),raw);
  assert.equal((await peer.request("GET",archive)).data.toString(),raw);
  assert.equal((await peer.request("GET",schema)).data.toString(),rules);
  assert.deepEqual((await viewer.request("GET",image)).data,png);
  assert.equal(JSON.parse((await peer.request("GET",receipt)).data).version,digest(raw));
  assert.equal(JSON.parse((await peer.request("POST","/v1/search",search)).data)[0].path,file);
  assert.equal(JSON.parse((await peer.request("GET","/v1/changes?after=-1")).data).changes[file],digest(raw));
  await assert.rejects(viewer.request("PUT","peer.md","test",create),/403/);
  await peer.request("PUT","peer.md","协作补充",create);
  assert.equal((await write.request("GET","peer.md")).data.toString(),"协作补充");
  admin(dir,"remove",team,"bob");
  await forbidden();
  await assert.rejects(desktop.read(file),/403/);
  await assert.rejects(viewer.request("GET",file),/403/);
  assert.ok(!(await libraries(bob)).libraries.some(l=>l.id===team));
  assert.equal((await write.request("GET",file)).data.toString(),raw);
  await assert.rejects(bob.read(file),/404/);
});

const fields=(row,...names)=>assert.deepEqual(Object.keys(row).sort(),names.sort());
const deviceFields=row=>fields(row,"id","label","user","mode","admin","current");
// 管理页只应收到展示字段。检查所有成功响应，配对码仅在刚生成时出现一次。
async function manage(client,action){
  const {data}=await client.request(action?"POST":"GET","/v1/admin",JSON.stringify(action));
  const result=JSON.parse(data);
  fields(result,"registrationUntil","users","libraries","devices",...(action?.action==="pair"?["ticket"]:[]));
  for(const row of result.users)fields(row,"id","name");
  result.devices.forEach(deviceFields);
  for(const row of result.libraries){
    fields(row,"id","name","members");
    for(const member of row.members)fields(member,"user","role");
  }
  return result;
}
async function adminServer(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-admin-"));
  init(dir);
  const {address,server}=await start(dir,true);
  t.after(async()=>{if(server.listening)await stop(server);fs.rmSync(dir,{recursive:true,force:true});});
  const owner=await pair(dir,address);
  admin(dir,"grant-admin",owner.device.id);
  const run=action=>manage(owner,action);
  const invite=async(user,mode,label)=>{
    const {ticket}=await run({action:"pair",user,mode,label});
    await run(); // 配对码尚未使用，刷新管理页也不能再次读取。
    return redeem(ticket,address,user)();
  };
  return {dir,owner,run,invite,endpoint:{address,ca:owner.ca}};
}

// 只验证文件兼容性和服务协议，手机格式由测试客户端代为上传。
test("手机图文经 NAS 回读后可由桌面补记，旧副本不能覆盖新版本",{skip},async t=>{
  const {owner:desktop,invite}=await adminServer(t);
  const upload=await invite("owner","write","采集测试");
  const capture={id:"c".repeat(32),created:"2026-12-01T04:05:06.000Z",title:"渡轮",
    body:"首班船七点出发",note:"核对天气",source:"https://example.org/ferry",count:1};
  const name=digest(png)+".png",file=capture.id+".md";
  const raw=formatMobileNote({capture,files:[name]});
  const before=await revision(desktop);
  await upload.request("MKCOL","attachments/","",create);
  await upload.request("PUT","attachments/"+name,png,create);
  await upload.request("PUT",file,raw,create);
  assert.notEqual(await revision(desktop),before);
  const first=parse({name:"nas:"+file,...await desktop.read(file)});
  assert.equal(first.thought,capture.note);
  assert.deepEqual(first.images,[name]);
  assert.deepEqual((await desktop.request("GET","attachments/"+first.images[0])).data,png);
  const edited=patchNote(first,{thought:"已核对天气",later:true});
  const condition={"If-Match":'"'+first.version+'"'};
  await desktop.request("PUT",file,edited,condition);
  await assert.rejects(upload.request("PUT",file,raw,condition),/412/);
  const next=parse({name:"local:"+file,...await upload.read(file)});
  assert.equal(next.thought,"已核对天气");
  assert.equal(next.later,true);
  assert.deepEqual(next.images,first.images);
  for(const key of ["magpieId","source","body","created","app"])assert.equal(next[key],first[key]);
});

test("Admin access belongs only to explicitly approved full-access owner devices",{skip},async t=>{
  const {dir,owner,run,invite}=await adminServer(t);
  const add={action:"add-user",user:"alice",name:"小明"};
  const denied=async client=>{
    await assert.rejects(manage(client),/403/);
    await assert.rejects(manage(client,{...add,user:"bob"}),/403/);
  };
  assert.equal((await libraries(owner)).canAdmin,true);
  const initial=await run();
  assert.deepEqual(initial.devices,[{id:owner.device.id,user:"owner",label:"test",mode:"write",admin:true,current:true}]);
  await denied(scoped(owner,"personal"));
  assert.deepEqual((await run(add)).users.find(u=>u.id==="alice"),{id:"alice",name:"小明"});
  await assert.rejects(run(add),/409/);
  await assert.rejects(run({action:"grant-admin",device:owner.device.id}),/400/);
  await assert.rejects(run({action:"pair",user:"alice",mode:"write",label:"Mac",admin:true}),/400/);
  await assert.rejects(run({action:"pair",user:"alice",mode:"admin",label:"Mac"}),/400/);
  await assert.rejects(run({action:"pair",user:"missing",mode:"write",label:"Mac"}),/400/);
  const otherOwner=await invite("owner","write","Mac");
  const reader=await invite("owner","read","阅读");
  const append=await invite("owner","append","采集");
  const member=await invite("alice","write","小明的电脑");
  for(const client of [reader,append,member]){
    assert.throws(()=>admin(dir,"grant-admin",client.device.id));
    assert.equal((await libraries(client)).canAdmin,false);
    await denied(client);
  }
  await denied(otherOwner);
  assert.equal((await libraries(otherOwner)).canAdmin,false);
  const state=await run();
  assert.equal(state.users.length,2);
  assert.deepEqual(state.devices.filter(d=>d.current||d.admin),initial.devices);
  assert.deepEqual(state.devices.find(d=>d.id===append.device.id),
    {id:append.device.id,user:"owner",label:"采集",mode:"append",admin:false,current:false});
  admin(dir,"grant-admin",otherOwner.device.id);
  for(const client of [owner,otherOwner])await assert.rejects(run({action:"revoke",device:client.device.id}),/409/);
  assert.equal((await manage(otherOwner)).devices.find(d=>d.current).id,otherOwner.device.id);
  admin(dir,"remove-admin",otherOwner.device.id);
  await denied(otherOwner);
  assert.equal((await libraries(otherOwner)).canAdmin,false);
  assert.equal((await libraries(owner)).canAdmin,true);
});

test("Admin changes to shared roles and paired devices take effect independently",{skip},async t=>{
  const {owner,run,invite}=await adminServer(t);
  await run({action:"add-user",user:"alice",name:"小明"});
  const createTeam={action:"add-library",name:"研究组"};
  const {id:library}=(await run(createTeam)).libraries[0];
  await assert.rejects(run(createTeam),/409/);
  const role=(role,user="alice")=>run({action:"set-role",library,user,role});
  await assert.rejects(role("admin"),/400/);
  await assert.rejects(role("read","missing"),/400/);
  const alice=await invite("alice","write","Windows"),mac=await invite("alice","write","Mac");
  const reader=await invite("alice","read","阅读"),append=await invite("alice","append","采集");
  const team=alice.forLibrary(library);
  await assert.rejects(team.read("team.md"),/403/);
  await role("write");
  const renamed=await run({action:"rename-library",library,name:"共享课题"});
  assert.deepEqual(renamed.libraries,[{id:library,name:"共享课题",members:[{user:"alice",role:"write"}]}]);
  const info=async client=>(await libraries(client)).libraries.find(l=>l.id===library);
  assert.equal((await info(alice)).name,"共享课题");
  assert.equal((await info(reader)).readonly,true);
  assert.equal((await info(append)).readonly,false);
  await role("write","owner");
  await assert.rejects(manage(scoped(owner,library)),/403/);
  await assert.rejects(manage(scoped(owner,library),createTeam),/403/);
  const file="team.md",content="协作资料",edit={"If-Match":'"'+digest(content)+'"'};
  await append.forLibrary(library).request("PUT",file,content,create);
  await assert.rejects(append.forLibrary(library).request("PUT",file,"修改",edit),/403/);
  await assert.rejects(reader.forLibrary(library).request("PUT","new.md","新增",create),/403/);
  await role("read");
  assert.equal((await info(alice)).readonly,true);
  assert.equal((await team.read(file)).raw,content);
  await assert.rejects(team.request("PUT",file,"修改",edit),/403/);
  await assert.rejects(team.request("DELETE",file,"",edit),/403/);
  await assert.rejects(append.forLibrary(library).request("PUT","new.md","新增",create),/403/);
  await alice.request("PUT",file,"个人资料",create);
  assert.equal((await mac.read(file)).raw,"个人资料");
  await role("write");
  await team.request("PUT",file,"修改",edit);
  const revoked=await run({action:"revoke",device:mac.device.id});
  assert.ok(!revoked.devices.some(d=>d.id===mac.device.id));
  await assert.rejects(mac.read(file),/401/);
  await assert.rejects(mac.forLibrary(library).read(file),/401/);
  assert.equal((await team.read(file)).raw,"修改");
  await role("none");
  assert.equal(await info(alice),undefined);
  await assert.rejects(team.read(file),/403/);
  assert.equal((await alice.read(file)).raw,"个人资料");
  assert.equal((await scoped(owner,library).request("GET",file)).data.toString(),"修改");
});

async function login(endpoint,user,password,label="Mac",headers={}){
  // 只信任测试服务的证书，不带已配对设备的凭据。
  const body=JSON.stringify({user,password,label});
  const {status,data}=await connect(endpoint).request("POST","/v1/login",body,headers);
  assert.equal(status,201);
  const device=JSON.parse(data);
  fields(device,"id","token","user","library");
  assert.equal(device.user.id,user);
  return {...connect({...endpoint,...device}),device};
}
async function account(client,action){
  const {status,data}=await client.request(action?"POST":"GET","/v1/account",JSON.stringify(action));
  assert.equal(status,200);
  const result=JSON.parse(data);
  fields(result,"user","hasPassword","canSetPassword","devices");
  fields(result.user,"id","name");
  assert.deepEqual(result.user,client.device.user);
  for(const row of result.devices){
    deviceFields(row);
    assert.equal(row.user,result.user.id);
  }
  assert.deepEqual(result.devices.filter(d=>d.current).map(d=>d.id),[client.device.id]);
  return result;
}
const password=(client,password,currentPassword="")=>account(client,{action:"password",currentPassword,password});
const revoke=(client,target)=>account(client,{action:"revoke",device:target.device.id});
async function logout(client){
  const reply=await client.request("POST","/v1/logout","{}");
  assert.equal(reply.status,204);
  await assert.rejects(libraries(client),/401/);
}

test("Owner password setup requires an admin, password login never grants admin",{skip},async t=>{
  const {owner,endpoint,invite,run}=await adminServer(t);
  const first="Test-12345",next="B".repeat(128);
  const other=await invite("owner","write","旧设备");
  const initial=await account(owner);
  assert.equal(initial.hasPassword,false);
  assert.equal(initial.canSetPassword,true);
  assert.equal((await account(other)).canSetPassword,false);
  await assert.rejects(password(other,first),/403/);
  await assert.rejects(login(endpoint,"owner",first),/401/);
  await assert.rejects(login(endpoint,"nobody",first),/401/);
  await assert.rejects(password(owner,first.slice(1)),/400/);
  await assert.rejects(password(owner,next+"B"),/400/);
  assert.equal((await password(owner,first)).hasPassword,true);
  await assert.rejects(login(endpoint,"owner",first,"Mac",{"X-Magpie-Library":"personal"}),/403/);
  const elevated={user:"owner",password:first,label:"Mac",admin:true};
  await assert.rejects(connect(endpoint).request("POST","/v1/login",JSON.stringify(elevated)),/400/);
  const mac=await login(endpoint,"owner",first);
  assert.equal((await libraries(mac)).canAdmin,false);
  await assert.rejects(manage(mac),/403/);
  await assert.rejects(logout(owner),/409/);
  await assert.rejects(revoke(mac,owner),/409/);
  await assert.rejects(revoke(mac,mac),/409/);
  assert.equal((await account(mac)).canSetPassword,true);
  await assert.rejects(password(mac,next,"wrong-password"),/401/);
  await password(mac,next,first);
  await assert.rejects(login(endpoint,"owner",first),/401/);
  const renewed=await login(endpoint,"owner",next);
  await logout(mac);
  assert.ok(!(await run()).devices.some(d=>d.id===mac.device.id));
  assert.equal((await account(renewed)).devices.length,3);
  assert.equal((await account(other)).hasPassword,true);
});

test("Password login preserves personal data, shared roles and device isolation",{skip},async t=>{
  const {owner,endpoint,invite,run}=await adminServer(t);
  const secret="Test-个人资料-123",file="private.md";
  await run({action:"add-user",user:"alice",name:"小明"});
  const {id:library}=(await run({action:"add-library",name:"课题"})).libraries[0];
  await run({action:"set-role",user:"alice",library,role:"read"});
  const alice=await invite("alice","write","Windows");
  const read=await invite("alice","read","阅读"),append=await invite("alice","append","采集");
  for(const client of [read,append]){
    assert.equal((await account(client)).canSetPassword,false);
    await assert.rejects(password(client,secret),/403/);
    await assert.rejects(revoke(client,alice),/403/);
  }
  const shared=alice.forLibrary(library);
  await assert.rejects(account(shared),/403/);
  await assert.rejects(password(shared,secret),/403/);
  await assert.rejects(logout(shared),/403/);
  await alice.request("PUT",file,"个人资料",create);
  assert.equal((await password(alice,secret)).hasPassword,true);
  assert.equal((await account(owner)).hasPassword,false);
  const mac=await login(endpoint,"alice",secret);
  const current=(await account(mac)).devices.find(d=>d.current);
  assert.deepEqual(current,{id:mac.device.id,label:"Mac",user:"alice",mode:"write",admin:false,current:true});
  assert.equal((await mac.read(file)).raw,"个人资料");
  await mac.request("PUT","mac.md","新资料",create);
  assert.equal((await alice.read("mac.md")).raw,"新资料");
  assert.equal((await libraries(mac)).libraries.find(l=>l.id===library).readonly,true);
  await assert.rejects(scoped(mac,library).request("PUT",file,"test",create),/403/);
  await assert.rejects(revoke(owner,mac),/403/);
  await assert.rejects(revoke(mac,owner),/403/);
  const remaining=await revoke(mac,alice);
  assert.ok(!remaining.devices.some(d=>d.id===alice.device.id));
  await assert.rejects(account(alice),/401/);
  await logout(read);
  await logout(append);
  assert.equal((await account(mac)).devices.length,1);
  await logout(mac);
  const rejoined=await login(endpoint,"alice",secret);
  assert.equal((await rejoined.read(file)).raw,"个人资料");
});

test("Login and password changes share a failure limit without blocking paired access",{skip},async t=>{
  const {owner,endpoint}=await adminServer(t);
  const secret="Test-密码-123",wrong="wrong-password";
  await password(owner,secret);
  await assert.rejects(password(owner,"Test-新密码-456",wrong),/401/);
  for(let n=1;n<8;n++)await assert.rejects(login(endpoint,"owner",wrong),/401/);
  await assert.rejects(login(endpoint,"owner",secret),/429/);
  await assert.rejects(password(owner,"Test-新密码-456",secret),/429/);
  assert.equal((await account(owner)).devices.length,1);
  assert.equal((await libraries(owner)).canAdmin,true);
});

test("原始录音随校对保留，独立限制大小、摘要、权限、版本和备份",{skip},async t=>{
  const {dir,owner:pc,invite}=await adminServer(t);
  const mobile=await invite("owner","write","录音上传");
  const bytes=Buffer.alloc(9*1024*1024,82);
  const name=digest(bytes)+".m4a",pathName="attachments/"+name;
  const file="clip-"+"6".repeat(32)+".md";
  const raw=formatMobileNote({capture:{id:"6".repeat(32),title:"",created:"2026-12-01T00:00:00Z",
    body:"清晨出发",count:0,audio:[name],source:"",note:""},files:[]});
  await mobile.request("MKCOL","attachments/","",create);
  await assert.rejects(mobile.request("PUT",pathName,"tampered",create),/422/);
  await assert.rejects(mobile.request("PUT",pathName+".exe","bad",create),/403/);
  await assert.rejects(mobile.request("PUT","attachments/"+digest(bytes)+".png",bytes.subarray(0,3500000),create),/422/);
  const before=await revision(pc);
  await mobile.request("PUT",pathName,bytes,create);
  assert.notEqual(before,await revision(pc));
  assert.equal((await pc.request("HEAD",pathName)).tag,'"'+digest(bytes)+'"');
  await assert.rejects(mobile.request("PUT",pathName,bytes,create),/412/);
  await mobile.request("PUT",file,raw,create);
  const n=parse({name:"nas:"+file,...await pc.read(file)});
  assert.deepEqual(n.audio,[name]);
  assert.equal(digest((await pc.request("GET",pathName)).data),digest(bytes));
  await pc.request("PUT",file,patchNote(n,{body:"清晨七点出发"}),{"If-Match":'"'+n.version+'"'});
  const edited=parse({name:"nas:"+file,...await mobile.read(file)});
  assert.deepEqual(edited.audio,[name]);
  assert.equal(edited.body.trim(),"清晨七点出发");
  await assert.rejects(mobile.request("DELETE",pathName,"",{"If-Match":'"'+digest(bytes)+'"'}),/403/);
  const backup=dir+"-audio-backup";
  t.after(()=>fs.rmSync(backup,{recursive:true,force:true}));
  const check=JSON.parse(admin(dir,"export",backup,"--apply"));
  assert.ok(check.attachments.includes(pathName));
  assert.deepEqual(check.conflicts,[]);
  assert.equal(digest(fs.readFileSync(path.join(backup,pathName))),digest(bytes));
  fs.unlinkSync(path.join(backup,pathName));
  assert.deepEqual(JSON.parse(admin(dir,"import",backup)).missing,[pathName]);
});

test("个人库研究转交限定接收电脑、账号、原文与模型，重复投递保留已交付报告",{skip},async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-report-")),dir=path.join(tmp,"active");
  init(dir);
  const {server,address}=await start(dir,true);
  t.after(async()=>{await stop(server);fs.rmSync(tmp,{recursive:true,force:true});});
  const phone=await pair(dir,address),mac=await pair(dir,address),other=await pair(dir,address);
  const api=async(c,action,fields={})=>JSON.parse((await c.request("POST","/v1/reports",JSON.stringify({action,...fields}))).data);
  const grant={recipient:digest("model"),model:"demo",network:true};
  const item={id:"a".repeat(32),hash:digest("text"),query:"memory",recipient:grant.recipient,budget:1050000};
  await assert.rejects(api(phone,"submit",item),/409/);
  await api(mac,"enable",grant);
  assert.equal((await api(phone,"info")).model,"demo");
  await assert.rejects(api(phone,"submit",{...item,recipient:digest("other")}),/409/);
  await api(phone,"submit",item);await api(phone,"submit",item);
  await assert.rejects(api(other,"poll"),/403/);
  assert.equal((await api(mac,"poll")).jobs.length,1);
  assert.equal((await api(mac,"poll")).jobs[0].budget,1050000);
  const report={text:"验证报告",refs:[],warnings:[]};
  await assert.rejects(api(other,"finish",{...item,report}),/403/);
  await api(mac,"finish",{...item,report});
  await api(phone,"submit",item);
  assert.equal((await api(mac,"poll")).jobs.length,0);
  assert.deepEqual((await api(phone,"result",item)).report,report);
  await assert.rejects(api(other,"result",item),/403/);
  await assert.rejects(api(phone,"result",{...item,hash:digest("new")}),/409/);
  await api(mac,"disable");
  assert.deepEqual(await api(phone,"info"),{});
});

import {schedules,nextTime} from "../server/schedules.mjs";
import {scheduler} from "../src/core/schedule.js";
import {init as emptyStore} from "../server/store.mjs";

const topicSchema=md("课题规则",{format:1,topics:[{id:"memory",title:"智能体缓存",question:"如何减少延迟？",terms:["缓存"],exclude:[]}],assign:{}});
const daily={topic:"memory",revision:0,zone:"Asia/Shanghai",days:[0,1,2,3,4,5,6],time:"08:00",paused:false};
test("共享计划按创建时区调度，跨夏令时和重复小时仍只有一期",()=>{
  const next=(p,s)=>new Date(nextTime(p,Date.parse(s))).toISOString();
  assert.equal(next({...daily,days:[1,4]},"2026-12-21T00:00Z"),"2026-12-24T00:00:00.000Z");
  const ny={...daily,zone:"America/New_York",time:"01:30"};
  assert.equal(next(ny,"2026-11-01T05:29Z"),"2026-11-01T05:30:00.000Z");
  assert.equal(next(ny,"2026-11-01T05:30Z"),"2026-11-02T06:30:00.000Z");
  assert.equal(next({...ny,time:"02:30"},"2026-03-08T06:30Z"),"2026-03-08T07:30:00.000Z");
});

test("90 秒失联接管，旧凭证失效，模型回执丢失后重启也不会重新发出",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-lease-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let store=emptyStore(dir),now=Date.parse("2026-12-20T23:59:59Z");
  fs.mkdirSync(store.target(research.slice(0,-1)));
  fs.writeFileSync(store.target(research+"schema.md"),topicSchema);
  fs.writeFileSync(store.target("a.md"),"智能体缓存实验");
  const api=(role,op,args={})=>schedules(store,role,{op,role,topic:"memory",session:role,...args},now);
  const beat=(r,ready=true)=>api(r,"beat",{model:"Demo",ready});
  api("phone","save",daily);
  assert.throws(()=>api("desktop","save",daily),{status:409});
  now+=1000;
  beat("desktop");beat("phone");
  const old=api("desktop","claim");
  assert.ok(old.claimed);
  now+=89999;
  assert.equal(beat("phone").due,null);
  assert.equal(api("phone","claim").claimed,false);
  now++;
  assert.equal(beat("phone").due,"memory");
  const handoff=api("phone","claim");
  assert.ok(handoff.claimed);
  assert.equal(api("phone","list").plans[0].owner,"phone");
  beat("desktop");
  assert.equal(api("desktop","claim").claimed,false);
  const {docs,version}=await api("phone","materials",handoff);
  const proof={version,sources:docs};
  assert.throws(()=>api("phone","dispatch",{...handoff,version,sources:[{...docs[0],version:"changed"}]}),{status:409});
  assert.throws(()=>api("desktop","dispatch",{...old,...proof}),{status:409});
  const won=api("phone","dispatch",{...handoff,...proof});
  assert.ok(won.id);
  assert.throws(()=>api("phone","dispatch",{...handoff,...proof}),{status:409});
  now+=86400000;
  store=emptyStore(dir);
  for(const r of ["desktop","phone"]){
    beat(r);
    assert.equal(api(r,"claim").claimed,false);
    assert.equal(api(r,"list").plans[0].status,"uncertain");
  }
  const answer={...handoff,...won,query:"cache",report:{text:"实验 [1]",refs:[{title:"记录",text:"实验"}],tokens:300,warnings:[]}};
  api("phone","complete",answer);api("phone","complete",answer);
  assert.equal(api("desktop","list").total,1);
  beat("desktop",false);
  assert.ok(api("phone","claim").claimed);
  api("phone","leave");
  beat("desktop");
  const newer=api("desktop","claim");assert.ok(newer.claimed);
  api("phone","save",{...daily,revision:1,paused:true});
  assert.throws(()=>api("desktop","dispatch",{...newer,...proof}),{status:409});
  assert.equal(api("desktop","list").plans[0].paused,true);
});

test("真实 HTTPS 双端争抢、恢复和回传失败，单期只调用一次模型、归档一份",{skip},async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-coordination-")),dir=path.join(tmp,"active");
  init(dir);
  const {store,server,address}=await start(dir,true);
  t.after(async()=>{await stop(server);fs.rmSync(tmp,{recursive:true,force:true});});
  const mac=await pair(dir,address),phone=await pair(dir,address),other=await pair(dir,address),append=await pair(dir,address,["--append"]);
  const api=async(c,role,data)=>JSON.parse((await c.request("POST","/v1/reports",JSON.stringify({action:"schedule",role,session:role,...data}))).data);
  await assert.rejects(api(append,"phone",{op:"list"}),/403/);
  await mac.request("MKCOL",research.slice(0,-1));
  await mac.request("PUT",research+"schema.md",topicSchema,create);
  await mac.request("PUT","topic.md","智能体缓存命中可以减少延迟。",create);
  await mac.request("PUT","unrelated.md","只属于其他课题的文字",create);
  for(let i=1;i<=37;i++)await mac.request("PUT","sample"+i+".md","智能体缓存实验 "+i+" 样本尾部",create);
  await api(phone,"phone",{op:"save",...daily});
  const due=()=>{
    const s=store.read("schedules.json");
    s.plans[0].next=Date.now()-1;
    store.save("schedules.json",s);
  };
  const endpoints=[[mac,"desktop"],[phone,"phone"],[other,"desktop"]];
  await Promise.all(endpoints.map(([c,r])=>api(c,r,{op:"beat",ready:true,model:"demo"})));
  due();
  const claims=await Promise.all(Array.from({length:30},(_,i)=>api(...endpoints[i%3],{op:"claim",topic:"memory"})));
  assert.equal(claims.filter(r=>r.claimed).length,1);
  assert.notEqual(claims.findIndex(r=>r.claimed)%3,1);
  for(const [c,r] of endpoints)await api(c,r,{op:"leave"});
  const sends=[],alerts=[];
  let drop=false;
  function device(client,role){
    const db=new Map();
    const runner=scheduler({
      scope:async()=>"test",model:async()=>({recipient:digest("demo"),model:"demo",network:true}),
      exchange:async(_,data)=>{
        if(drop&&data.op==="complete")throw Error("模拟断网");
        return api(client,role,data);
      },
      fetch:async(_s,_q,page)=>({hits:[],message:{items:[]},total_count:137,
        items:Array.from({length:Math.min(50,137-page*50)},(_,i)=>({html_url:"https://github.com/test/demo-"+(page*50+i),
          full_name:"demo",updated_at:new Date().toISOString(),description:"近期证据 "+(page*50+i)}))}),
      digest:async s=>digest(s),send:async input=>{sends.push({role,input});return "研究报告 [1][2]";},
      done:async id=>alerts.push(id)
    },{getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)});
    return runner;
  }
  const desktop=device(mac,"desktop"),mobile=device(phone,"phone");
  await desktop.setEnabled("test",true);await mobile.setEnabled("test",true);
  const race=()=>Promise.all(Array.from({length:12},()=>[desktop.tick(),mobile.tick()]).flat());
  await race();
  assert.deepEqual(sends.map(s=>s.role),["desktop"]);
  const prompt=JSON.stringify(sends[0].input);
  assert.match(prompt,/缓存命中/);assert.match(prompt,/近期证据/);assert.doesNotMatch(prompt,/其他课题的文字/);
  assert.ok(alerts.length);
  assert.equal(sends[0].input.length,1+38+137);
  assert.match(prompt,/近期证据 136/);
  assert.match(prompt,/37 样本尾部/);
  const info=await api(phone,"phone",{op:"list"});
  assert.equal(info.history.length,1);
  assert.equal((await api(phone,"phone",{op:"read",id:info.history[0].id})).report.refs.length,175);
  due();await desktop.leave();drop=true;
  await mobile.tick();
  await race();
  assert.deepEqual(sends.map(s=>s.role),["desktop","phone"]);
  assert.equal(sends[1].input.length,176);
  assert.match(JSON.stringify(sends[1].input),/往期已检索/);
  drop=false;
  await race();await race();
  assert.equal((await api(mac,"desktop",{op:"list"})).total,2);
  assert.equal(sends.length,2);
});

test("管理员限时开放注册，手机直接获得个人库，关闭后电脑仍能登录",{skip},async t=>{
  const {owner,endpoint,run,dir}=await adminServer(t);
  const visitor=connect(endpoint),user="alice",secret="Test-registration-123";
  const signup=(overrides={},headers={})=>visitor.request("POST","/v1/register",
    JSON.stringify({user,password:secret,label:"iPhone",...overrides}),headers);
  const state=async()=>JSON.parse((await visitor.request("GET","/v1/register")).data);
  const toggle=mode=>({action:"set-registration",mode});
  assert.deepEqual(await state(),{open:false});
  await assert.rejects(owner.request("POST","/v1/admin",JSON.stringify(toggle("open")),{"X-Forwarded-For":"127.0.0.1"}),/403/);
  await assert.rejects(signup(),/403/);
  await assert.rejects(run(toggle("unknown")),/400/);
  await run({action:"add-user",user:"reserved",name:"预留"});
  const until=(await run(toggle("30m"))).registrationUntil;
  assert.ok(until>Date.now()&&until<=Date.now()+1800000);
  assert.deepEqual(await state(),{open:true});
  await assert.rejects(signup({admin:true}),/400/);
  await assert.rejects(signup({password:"short"}),/400/);
  await assert.rejects(signup({user:"../a"}),/400/);
  await assert.rejects(signup({},{"X-Magpie-Library":"personal"}),/403/);
  for(const id of ["owner","reserved","constructor"])await assert.rejects(signup({user:id}),/409/);
  const both=await Promise.allSettled([signup(),signup()]);
  assert.deepEqual(both.map(x=>x.status).sort(),["fulfilled","rejected"]);
  assert.match(both.find(x=>x.status==="rejected").reason.message,/409/);
  const result=both.find(x=>x.status==="fulfilled").value;
  assert.equal(result.status,201);
  const device=JSON.parse(result.data);
  fields(device,"id","token","user","library");
  const phone={...connect({...endpoint,...device}),device};
  assert.equal((await account(phone)).hasPassword,true);
  const list=await libraries(phone);
  assert.equal(list.canAdmin,false);
  assert.deepEqual(list.libraries.map(x=>x.id),["personal"]);
  await assert.rejects(manage(phone,toggle("open")),/403/);
  await phone.request("PUT","mine.md","hello",create);
  await assert.rejects(owner.request("GET","mine.md"),/404/);
  const file=path.join(dir,"private","access.json");
  fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file)),registrationUntil:Date.now()-1}));
  assert.deepEqual(await state(),{open:false});
  await assert.rejects(signup({user:"bob"}),/403/);
  assert.equal((await run(toggle("open"))).registrationUntil,-1);
  await run(toggle("closed"));
  await assert.rejects(signup({user:"bob"}),/403/);
  const desktop=await login(endpoint,user,secret);
  assert.equal((await desktop.request("GET","mine.md")).data.toString(),"hello");
  assert.doesNotMatch(fs.readFileSync(file,"utf8"),/Test-registration/);
});

test("注册按真实来源限额，不影响登录与已配对设备",{skip},async t=>{
  const {owner,endpoint,run}=await adminServer(t);
  await run({action:"set-registration",mode:"open"});
  const visitor=connect(endpoint),password="Test-registration-123";
  const signup=i=>visitor.request("POST","/v1/register",
    JSON.stringify({user:"guest"+i,password,label:"Mac"}),{"X-Forwarded-For":"192.0.2."+i});
  for(let i=1;i<=5;i++)assert.equal((await signup(i)).status,201);
  await assert.rejects(signup(6),/429/);
  assert.equal((await libraries(owner)).canAdmin,true);
  assert.equal((await libraries(await login(endpoint,"guest1",password))).canAdmin,false);
});

test("手机创建项目复用桌面归类规则，项目列表、原文与其他项目的计划互相隔离",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-projects-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=emptyStore(dir),before=store.syncRevision();
  const call=(op,args={})=>schedules(store,"phone",{session:"iPhone",role:"phone",op,...args});
  const first=call("createProject",{title:"读书",question:"近期有哪些新观点？",terms:"读物,专著"});
  assert.notEqual(store.syncRevision(),before);
  const second=call("createProject",{title:"旅行",question:"",terms:"路线"});
  assert.throws(()=>call("createProject",{title:"读书",terms:"",question:""}),{status:409});
  fs.writeFileSync(store.target("book.md"),"专著与新证据");
  fs.writeFileSync(store.target("route.md"),"旅行路线");
  const rows=await call("project",{topic:first.id});
  assert.deepEqual(rows.docs.map(n=>n.body),["专著与新证据"]);
  call("save",{...daily,topic:first.id});
  assert.deepEqual(call("list").plans.map(p=>p.topic),[first.id]);
  const rules=decode(store.bytes(research+"schema.md").toString());
  assert.deepEqual(rules.topics.map(t=>t.id),[first.id,second.id]);
  assert.equal(rules.topics[0].question,"近期有哪些新观点？");
  assert.deepEqual((await call("project",{topic:second.id})).docs.map(n=>n.body),["旅行路线"]);
});

test("个人库 HTTPS 入口共用 NAS 计划，手机暂停使准备中的旧任务失效，恢复后两端可读报告",{skip},async t=>{
  const {nasRunner}=await import("../server/runner.mjs");
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"mc-nas-http-")),dir=path.join(tmp,"active");
  init(dir);
  const {store,server,address}=await start(dir,true);
  t.after(async()=>{await stop(server);fs.rmSync(tmp,{recursive:true,force:true});});
  const mac=await pair(dir,address),phone=await pair(dir,address);
  const api=async(c,op,data={})=>JSON.parse((await c.request("POST","/v1/reports",JSON.stringify({
    action:"schedule",role:c===phone?"phone":"desktop",session:c.device.id,op,...data}))).data);
  await mac.request("MKCOL",research.slice(0,-1));
  await mac.request("PUT",research+"schema.md",topicSchema,create);
  await mac.request("PUT","cache.md","智能体缓存的命中率和耗时。",create);
  let sends=0,paused=false;
  const nas=nasRunner(store,{model:"demo",key:()=>"test",log:()=>{},request:async(url,opts)=>{
    if(!paused){
      paused=true;
      await api(phone,"save",{...daily,revision:2,paused:true});
    }
    if(opts.body)sends++;
    return Response.json({id:"demo",items:[],hits:[],message:{items:[]},status:"completed",
      output:[{type:"message",content:[{type:"output_text",text:"缓存 [1]"}]}]});
  }});
  await nas.tick();
  await assert.rejects(api(phone,"beat",{role:"nas",model:"demo",ready:true}),/400/);
  assert.ok((await api(phone,"save",daily)).nasManaged);
  await api(mac,"save",{...daily,revision:1,time:"10:30"});
  assert.equal((await api(phone,"list")).plans[0].time,"10:30");
  const due=()=>{const state=store.read("schedules.json");state.plans[0].next=Date.now()-1;store.save("schedules.json",state);};
  due();await nas.tick();assert.equal(sends,0);assert.equal((await api(mac,"list")).plans[0].paused,true);
  await api(phone,"save",{...daily,revision:3});due();await nas.tick();
  assert.equal(sends,1);
  const {latest}=await api(mac,"list");
  assert.ok(latest);
  assert.equal((await api(phone,"read",{id:latest})).role,"nas");
  assert.equal((await api(mac,"read",{id:latest})).report.text,"缓存 [1]");
  await nas.stop();
});
