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
import {decode,digest,md,research} from "../server/store.mjs";

const root=fileURLToPath(new URL("../",import.meta.url));
const admin=(dir,...args)=>execFileSync(process.execPath,["server/admin.mjs",...args],{cwd:root,env:{...process.env,MAGPIE_DATA:dir},encoding:"utf8"}).trim();
function init(dir){
  execFileSync("sh",["server/init.sh",dir,"127.0.0.1"],{cwd:root});
}
async function pair(dir,address,flags=[]){
  const ticket=admin(dir,"pair","test",...flags);
  const {ca,code}=JSON.parse(Buffer.from(ticket.slice(4),"base64url"));
  const pair=()=>connect({ca,address}).request("POST","/v1/pair",JSON.stringify({code}));
  const device=JSON.parse((await pair()).data);
  await assert.rejects(pair(),/403/);
  return {...connect({ca,address,...device}),device};
}
const create={"If-None-Match":"*"};
const start=async dir=>{
  const svc=createService(dir);
  svc.server.listen(0,"127.0.0.1");await once(svc.server,"listening");
  return {...svc,address:"https://127.0.0.1:"+svc.server.address().port+"/library/"};
};
async function stop(server){
  const closed=once(server,"close");server.close();server.closeAllConnections();await closed;
}
test("NAS HTTPS pairing, versions, attachments, permissions, service restart and backup",async t=>{
  if(process.platform==="win32")return t.skip("使用 NAS 或 Linux 上的 OpenSSL 生成临时证书");
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"magpie-service-")),dir=path.join(tmp,"active");
  init(dir);
  let svc=await start(dir);
  t.after(async()=>{if(svc.server.listening)await stop(svc.server);fs.rmSync(tmp,{recursive:true,force:true});});
  const {address,store,jobs}=svc;
  const c=await pair(dir,address);
  const r=await pair(dir,address,["--readonly"]);
  const a=await pair(dir,address,["--append"]);
  const file="example.md",op="test-operation-00000001";
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR6UAAAAASUVORK5CYII=","base64");
  const image="attachments/"+digest(png)+".png";
  const raw="---\nmagpieId: \"ab123456789012345678901234567890\"\n---\n\n任务可拆分性影响协作。\n\n![MagpieClip]("+image+")\n";
  await c.request("MKCOL","attachments/","",create);
  await c.request("PUT",image,png,create);
  assert.deepEqual((await c.request("GET",image)).data,png);
  const schema=research+"schema.md";
  const version=(await c.request("GET",schema)).tag;
  const rules={format:1,topics:[{id:"team",title:"协作研究",question:"如何分工？",terms:["任务可拆分性"],exclude:[]}],assign:{}};
  await c.request("PUT",schema,md("课题规则",rules),{"If-Match":version});
  await c.request("PUT",file,raw,{...create,"X-Magpie-Operation":op});
  await c.request("PUT",file,raw,{...create,"X-Magpie-Operation":op});
  assert.equal(JSON.parse((await c.request("GET","/v1/operations/"+op)).data).version,digest(raw));
  await assert.rejects(c.request("PUT",file,raw+"!",{...create,"X-Magpie-Operation":op}),/409/);
  await assert.rejects(c.request("PUT",file,"new",{"If-Match":'"old"'}),/412/);
  await assert.rejects(r.request("PUT","new.md","test",create),/403/);
  await assert.rejects(a.request("PUT",file,"replace",{"If-Match":'"'+digest(raw)+'"'}),/403/);
  await a.request("PUT","extra.md","other",create);
  await assert.rejects(c.request("PUT",research+"state.md","fake",create),/422/);
  fs.symlinkSync(store.priv,path.join(store.root,"linked"));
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
  jobs.control("pause");
  store.save("model.json",{enabled:true,dailyRequests:0});
  const req=JSON.stringify({path:file,version:digest(raw)});
  await c.request("POST","/v1/analyze",req);
  await c.request("POST","/v1/analyze",req);
  assert.equal(jobs.report().jobs.length,1);
  await stop(svc.server);
  svc=await start(dir);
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
