import {test} from "node:test";
import assert from "node:assert/strict";
import {parseAiJson,aiFailure} from "../src/shared/aiResult.js";
import {taskProvider,changedRecipients} from "../src/shared/aiTasks.js";
import {parseAnalysis,collect} from "../src/shared/researchAnalysis.js";
import {parseMetadata} from "../src/shared/clipMetadata.ts";
import {parseReport} from "../src/library/research-report.js";
import {pauseDelivery,permissionsKey,savePermissions,readPermissions} from "../src/clip/permissions.js";
import {autoKey} from "../src/shared/organizeOptions.js";

test("手动深入分析定位长文中的双向引文，拒绝跨库或过期片段",()=>{
  const sourceQuote="等待最慢节点完成。",quote="多个智能体需要等最慢的成员。";
  const note={name:"local:x",title:"分布式",body:"背景。".repeat(2300)+sourceQuote};
  const other={name:"local:y",title:"协作",body:quote};
  const refs=collect(note,[
    {note:{...other,name:"nas:z"},sourceQuote,quote},
    {note:other,sourceQuote:"过期原文",quote},
    {note:other,sourceQuote,quote,cross:true}
  ]);
  assert.equal(refs.length,2);
  assert.ok(refs[0].text.includes(sourceQuote)&&note.body.includes(refs[0].text));
  assert.equal(refs[1].note,other);
  assert.equal(refs[1].cross,true);
});

test("开场白和围栏允许嵌套数组、引号和括号，仍严格验证文档编号和标题",()=>{
  const body='他写了“有 [1] 的 "} 结果”，并给了一个 \\ 路径。';
  const reply=value=>"好的，结果如下。\n"+"\x60\x60\x60json\n"+JSON.stringify(value)+"\n\x60\x60\x60\n请核对。";
  const item={heading:"证据与判断",text:body,refs:[1,2]};
  assert.deepEqual(parseReport(reply([item]),2),[item]);
  assert.throws(()=>parseReport(reply([item]),1));
  const meta=reply({title:body,tags:["任务分配"]});
  assert.equal(parseMetadata(meta,body,{title:true,tags:true,density:"medium"}).title,body);
  assert.throws(()=>parseMetadata(reply({tags:["主题"]}),body,{title:true,density:"medium"}));
  const idea={kind:"支持",sources:[1,2],reason:body,limit:"条件",hypothesis:"假设",experiment:"验证"};
  assert.deepEqual(parseAnalysis(reply([idea]),2),[idea]);
  assert.throws(()=>parseAnalysis(reply([{...idea,sources:[2]}]),2));
  assert.throws(()=>parseAnalysis(reply([{...idea,sources:[1,2,2]}]),2));
});
test("拒绝多份结果、半截 JSON、外层类型不符和过深嵌套",()=>{
  for(const raw of ['{"a":1}{"b":2}','[{"a":1}]','{"a": [{"valid":true}]','{"a":3,}','{}[]',"",'{'.repeat(80)]){
    assert.throws(()=>parseAiJson(raw,"object"));
  }
  assert.throws(()=>parseAiJson('{"items":[1]}'));
});
test("模型错误保留操作方向，不把模型或网络传回的私密文本写入提示",()=>{
  for(const [text,code,action] of [
    ["HTTP 401：密钥无效","auth","settings"],["HTTP 403","auth","settings"],
    ["HTTP 429：请求过于频繁或额度不足","rate","retry"],["已停止","cancelled","none"],
    ["HTTP 503：模型服务暂时不可用","network","retry"],["模型响应中断","network","retry"],
    ["等待超时","timeout","retry"],["资料版本冲突","stale","refresh"],
    ["写入失败","write","refresh"],["模型结果格式或引用无效","format","review"],
    ["所选模型服务已删除","settings","settings"]
  ]){
    const fail=aiFailure(Error(text+" https://secret.invalid/key?data=保密 sk-test"));
    assert.equal(fail.code,code);assert.equal(fail.action,action);
    assert.doesNotMatch(JSON.stringify(fail),/secret|保密|sk-test/);
  }
});
test("模型分配兼容旧设置，已删除的服务不可静默转发，自动授权只受接收方变化影响",()=>{
  const original={defaultProviderId:"a",providers:[{id:"a",baseUrl:"https://a/"},{id:"b",baseUrl:"https://b"}]};
  const next={...original,aiTaskProviders:{research:"b",polish:"gone"}};
  assert.equal(taskProvider(original,"research").id,"a");
  assert.equal(taskProvider(next,"research").id,"b");
  assert.equal(taskProvider(next,"polish"),undefined);
  assert.deepEqual(changedRecipients(original,next),["research"]);
  assert.deepEqual(changedRecipients(next,{...next,defaultProviderId:"b"}),["organize"]);
  assert.deepEqual(changedRecipients(next,{...next,providers:[{id:"a",baseUrl:"https://a"},original.providers[1]]}),[]);
  assert.deepEqual(changedRecipients(next,{...next,providers:[{id:"a",baseUrl:"https://new"},original.providers[1]]}),["organize"]);
});
test("更换目的服务后保留待处理任务并阻止自动外发，不影响其他任务",t=>{
  const values=new Map();
  const storage={get length(){return values.size;},key:i=>[...values.keys()][i],getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
  const old=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:storage});
  t.after(()=>{if(old)Object.defineProperty(globalThis,"localStorage",old);else delete globalThis.localStorage;});
  savePermissions({organize:true,research:true,cross:true,network:true});
  storage.setItem(autoKey,"yes");
  storage.setItem("magpieclip.job.a",JSON.stringify({id:"a",research:true,identity:"lib"}));
  storage.setItem("magpieclip.job.b",JSON.stringify({id:"b",organize:true}));
  assert.equal(pauseDelivery(["research"]),true);
  assert.equal(readPermissions().cross,false);
  assert.equal(readPermissions().organize,true);
  assert.equal(readPermissions().network,true);
  assert.equal(storage.getItem(autoKey),"yes");
  assert.equal(JSON.parse(storage.getItem("magpieclip.job.a")).requiresApproval,true);
  assert.equal(JSON.parse(storage.getItem("magpieclip.job.b")).requiresApproval,undefined);
  assert.equal(pauseDelivery(["organize"]),true);
  assert.equal(storage.getItem(autoKey),"no");
  assert.equal(JSON.parse(storage.getItem(permissionsKey)).organize,false);
});

test("同一服务变更模型或请求形式也要暂停，单独更新密钥不改变接收方",()=>{
  const provider={id:"p",baseUrl:"https://example.invalid",model:"m",form:"chat"};
  const config=p=>({providers:[p],defaultProviderId:"p"});
  const changes=patch=>changedRecipients(config(provider),config({...provider,...patch}));
  assert.deepEqual(changes({model:"new"}),["organize","research"]);
  assert.deepEqual(changes({form:"responses"}),["organize","research"]);
  assert.deepEqual(changes({apiKey:"new"}),[]);
});
