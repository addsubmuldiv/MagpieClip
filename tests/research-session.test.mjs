import test from "node:test";
import assert from "node:assert/strict";
import {createResearchSession} from "../src/library/research-session.js";
import {scopeDocuments,validReferences} from "../src/library/research-query.js";

const question="增加并行度后为什么更慢？";
const doc={id:"a",version:"1",topicIds:["training"],body:"需要等待最慢的节点。",name:"local:a.md"};
const selection={mode:"all"};
const refs=[{id:doc.id,version:doc.version,quote:doc.body}];
function fixture(){
  const root={docs:[{...doc}],rules:{topics:[{id:"training"}]}};
  const task=createResearchSession({question,valid:()=>validReferences(scopeDocuments("local",root,selection),refs)});
  return {task,root};
}

test("后台会话保留问题和回答，重新读取后用实时原文和跨课题权限复核",()=>{
  const {task,root}=fixture(),signal=task.begin();
  assert.equal(task.begin(),null);
  root.docs=[{...doc}];
  task.finish(signal,"可能有拖尾效应。");
  assert.deepEqual(task.state,{question,phase:"complete",answer:"可能有拖尾效应。"});
  assert.equal(task.current(),true);
  assert.equal(task.begin(),null);
  root.docs[0].version="2";
  assert.equal(task.current(),false);
  root.docs=[{...doc}];
  root.rules.topics[0].cross=false;
  assert.equal(task.current(),false);
});

test("失败时保留部分结果，禁止在原文移出后重发，迟到的旧请求不能覆盖重试",()=>{
  const {task,root}=fixture(),first=task.begin();
  task.finish(first,"部分结果","连接已中断");
  assert.deepEqual(task.state,{question,phase:"failed",partial:"部分结果",error:"连接已中断"});
  root.docs=[];
  assert.equal(task.begin(),null);
  root.docs=[{...doc}];
  const retry=task.begin();
  task.finish(first,"旧结果");
  assert.equal(task.state.phase,"running");
  task.finish(retry,"新结果");
  assert.equal(task.state.answer,"新结果");
});

test("移除或切库时取消正在执行的请求，清除已完成结果，且不接受迟到回调",()=>{
  const first=fixture().task,second=fixture().task;
  const signal=first.begin();
  second.finish(second.begin(),"其他会话的回答");
  first.dispose();
  assert.equal(signal.aborted,true);
  first.finish(signal,"迟到的结果");
  assert.deepEqual(first.state,{phase:"removed"});
  assert.equal(first.current(),false);
  assert.equal(second.state.answer,"其他会话的回答");
  second.dispose();
  assert.deepEqual(second.state,{phase:"removed"});
});
