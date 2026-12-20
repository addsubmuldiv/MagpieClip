import test from "node:test";
import assert from "node:assert/strict";
import {deviceSchedules} from "../src/core/device-schedules.js";
import {scheduler} from "../src/core/schedule.js";
import {coordinate} from "../src/core/plan-state.js";
function fixture(role="phone"){
  const mem=new Map(),shared=new Map(),project={id:"topic",title:"KV cache"};
  const doc={name:"local:a.md",version:"v1",body:"模拟缓存延迟数据",title:"实验",magpieId:"sample"};
  const db={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
  const store={read:(k,f)=>structuredClone(shared.get(k)??f),save:(k,v)=>shared.set(k,structuredClone(v))};
  const settings={topic:"topic",revision:0,time:"00:00",days:[0,1,2,3,4,5,6],zone:"UTC",paused:false};
  const state={at:Date.parse("2026-12-20T23:59:59Z"),online:false,paid:0,alerts:0,settings,source:true};
  const id="book",now=()=>state.at;
  const send=async(_,data)=>{
    if(!state.online)throw Error("offline");
    const key=()=>crypto.randomUUID().replaceAll("-","");
    const answer=coordinate(store,role,{...data,role},now(),{topics:()=>[project],materials:()=>({docs:[doc],seen:[],terms:[],version:"v1",title:project.title}),
      validate:()=>true,digest:v=>v,fail:n=>{throw Error("("+n+")");},random:key,key});
    if(state.nas&&["list","save","beat"].includes(data.op))answer.nasManaged=true;
    return answer;
  };
  state.make=()=>{
    const exchange=deviceSchedules(db,{role,send,now,projects:async()=>[project],documents:async()=>({docs:state.source?[doc]:[]}),hash:async v=>v});
    const runner=scheduler({scope:async()=>id,model:async()=>({network:true,model:"demo",recipient:"test"}),exchange,
      digest:async v=>v,fetch:async()=>({items:[],hits:[],message:{items:[]}}),
      send:async()=>{state.paid++;if(state.interrupt)throw Error("模型结果未知");return "论据 [1]";},done:async()=>{state.alerts++;}},db);
    return {call:(op,args={})=>runner.request(id,op,args),enable:()=>runner.setEnabled(id,true),tick:runner.tick};
  };
  state.server=(op,data)=>send(id,{op,session:"remote",...data});
  return state;
}
for(const role of ["phone","desktop"])test(role+" 独立计划在到点时只执行一次，重启及恢复同步后保留报告",async()=>{
  const f=fixture(role);let app=f.make();
  assert.ok((await app.call("list")).filesOnly);
  await app.call("saveDraft",f.settings);await app.enable();await app.tick();
  assert.equal(f.paid,0);
  f.at+=1000;app=f.make();
  await Promise.all(Array.from({length:8},()=>app.tick()));
  const info=await app.call("list");
  assert.equal(f.paid,1);assert.equal(info.total,1);assert.equal(f.alerts,1);
  f.online=true;app=f.make();await app.tick();await app.tick();
  assert.equal(f.paid,1);assert.equal((await f.server("list")).plans.length,1);
  assert.equal((await app.call("list")).total,1);
  assert.equal((await app.call("read",{id:info.history[0].id})).report.refs[0].cited,true);
});
test("已同步的本机计划失去协调后能独立运行，重新连接不补发同一期",async()=>{
  const f=fixture();f.online=true;
  let app=f.make();await app.call("list");await app.call("save",f.settings);await app.enable();await app.tick();
  f.at+=1000;f.online=false;app=f.make();await app.tick();
  assert.equal(f.paid,1);f.online=true;await app.tick();await app.tick();
  assert.equal(f.paid,1);assert.ok((await f.server("list")).plans[0].next>f.at);
});
test("离线新建计划不会覆盖另一台设备已保存的不同设置",async()=>{
  const f=fixture();const app=f.make();
  await app.call("list");await app.call("saveDraft",f.settings);
  f.online=true;await f.server("save",{...f.settings,time:"09:00"});await app.tick();
  const info=await app.call("list");
  assert.equal(info.plans[0].time,"09:00");assert.equal(info.drafts[0].time,"00:00");
  await app.call("dropDraft",{topic:"topic"});assert.equal((await app.call("list")).drafts.length,0);
});
test("模型已发出但未获回执时，重启、重连都不会自动重新付费",async()=>{
  const f=fixture();let app=f.make();
  await app.call("list");await app.call("saveDraft",f.settings);await app.enable();await app.tick();
  f.interrupt=true;f.at+=1000;await app.tick();
  f.at+=86400000;app=f.make();await app.tick();f.online=true;await app.tick();
  assert.equal(f.paid,1);assert.equal((await app.call("list")).total,0);
});
test("同步到其他设备的新版本后，不再独立执行旧计划",async()=>{
  const f=fixture();f.online=true;
  const app=f.make();await app.call("list");await app.call("save",f.settings);await app.enable();await app.tick();
  await f.server("save",{...f.settings,revision:1,paused:true});await app.tick();
  f.online=false;f.at+=1000;await app.tick();
  assert.equal(f.paid,0);assert.equal((await app.call("list")).plans.length,0);
});
test("NAS 托管后断线不重发，手机离线改时间后再同步到同一份计划",async()=>{
  const f=fixture();f.online=f.nas=true;
  let app=f.make();await app.call("list");await app.call("save",f.settings);await app.enable();await app.tick();
  f.at+=1000;f.online=false;app=f.make();await app.tick();
  assert.equal(f.paid,0);
  assert.equal((await app.call("list")).nasManaged,true);
  await app.call("saveDraft",{...f.settings,revision:1,time:"12:30"});
  f.online=true;await app.tick();
  const {plans}=await f.server("list");
  assert.equal(plans.length,1);assert.equal(plans[0].time,"12:30");assert.equal(f.paid,0);
});
test("NAS 生成报告后，未开启本机自动执行的客户端只通知一次",async()=>{
  const mem=new Map(),alerts=[];
  const db={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
  const info={nasManaged:true};
  const app=scheduler({scope:async()=>"owner",exchange:async()=>info,done:async id=>alerts.push(id)},db);
  await app.tick();info.latest="abc";await app.tick();await app.tick();
  assert.deepEqual(alerts,["d-abc"]);
});
