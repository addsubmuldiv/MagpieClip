import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {init,md,research} from "../server/store.mjs";
import {schedules} from "../server/schedules.mjs";
import {nasRunner,startNasResearch} from "../server/runner.mjs";

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"mc-nas-"));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const store=init(dir);
  const topic="memory";
  fs.mkdirSync(store.target(research.slice(0,-1)));
  fs.writeFileSync(store.target(research+"schema.md"),md("课题规则",{format:1,topics:[{id:topic,title:"FlashInfer",
    question:"怎样改进推理服务的延迟对照实验？",terms:["FlashInfer"],exclude:[]}],assign:{}}));
  fs.writeFileSync(store.target("a.md"),"FlashInfer 试验设计。固定显卡和模型，比较不同批量下首个词的延迟与吞吐。");
  fs.writeFileSync(store.target("b.md"),"FlashInfer 记录。长短请求混跑时要记录尾延迟，分开统计预热和稳定期。");
  fs.writeFileSync(store.target("c.md"),"无关项目的记录");
  const api=(role,op,args={})=>schedules(store,role,{role,op,session:role,topic,...args});
  const daily={revision:0,zone:"Asia/Shanghai",days:[0,1,2,3,4,5,6],time:"08:00",paused:false};
  const due=()=>{const s=store.read("schedules.json");s.plans[0].next=Date.now()-1;store.save("schedules.json",s);};
  return {store,api,daily,due};
}

test("手机创建、电脑改时、手机暂停和恢复，NAS 独占本期并归档供两端读取",async t=>{
  const {store,api,daily,due}=fixture(t);
  assert.equal(startNasResearch(store,{}),undefined);
  assert.throws(()=>api("nas","beat",{ready:true,model:"fake"}),{status:400});
  let count=0,external=0,body;
  const runner=nasRunner(store,{model:"demo",key:()=>"fixture",log:()=>{},request:async(url,opt)=>{
    assert.equal(opt.redirect,"error");
    if(new URL(url).host!=="api.openai.com"){
      assert.equal(opt.headers.Authorization,undefined);
      external++;
      if(url.includes("api.crossref.org")&&external===1)return new Response(null,{status:429,headers:{"Retry-After":"1"}});
      return Response.json({hits:[],items:[],message:{items:[]}});
    }
    assert.equal(opt.headers.Authorization,"Bearer fixture");
    if(!opt.body)return Response.json({id:"demo"});
    count++;body=JSON.parse(opt.body);
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:"结论 [1][2]"}]}]});
  }});
  await runner.tick();
  assert.ok(api("phone","save",daily).nasManaged);
  api("desktop","save",{...daily,revision:1,time:"09:30"});
  assert.equal(api("phone","list").plans[0].time,"09:30");
  assert.throws(()=>api("phone","save",daily),{status:409});
  api("phone","save",{...daily,revision:2,paused:true});
  due();await runner.tick();assert.equal(count,0);
  api("phone","save",{...daily,revision:3,time:"10:15",days:[1,3]});due();
  for(const role of ["phone","desktop"]){
    assert.equal(api(role,"beat",{ready:true,model:"demo"}).due,null);
    assert.equal(api(role,"claim").claimed,false);
  }
  await Promise.all(Array.from({length:10},()=>runner.tick()));await runner.tick();
  assert.equal(count,1);assert.equal(external,4);
  assert.equal(body.store,false);assert.match(body.input,/尾延迟/);assert.doesNotMatch(body.input,/无关项目/);
  const list=api("desktop","list");assert.equal(list.total,1);assert.deepEqual(list.plans[0].days,[1,3]);
  const row=api("phone","read",{id:list.latest});
  assert.equal(row.role,"nas");assert.deepEqual(row.report.refs.map(r=>r.cited),[true,true]);
  await runner.stop();
});

test("NAS 预检失败时可交接，请求已经发出而结果未知时不得再领",async t=>{
  for(const sent of [false,true]){
    const {store,api,daily,due}=fixture(t);
    let calls=0;
    const runner=nasRunner(store,{model:"demo",key:()=>"fixture",log:()=>{},request:async(url,opt)=>{
      if(opt.body)calls++;
      if(!sent||opt.body)throw Error("offline");
      return Response.json({id:"demo",hits:[],items:[],message:{items:[]}});
    }});
    api("phone","save",daily);due();await runner.tick();await runner.tick();
    const s=store.read("schedules.json");s.plans[0].retry=0;store.save("schedules.json",s);
    if(sent)await runner.stop();
    api("desktop","beat",{ready:true,model:"demo"});
    assert.equal(api("desktop","claim").claimed,!sent);
    assert.equal(calls,Number(sent));
  }
});
