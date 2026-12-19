import {test} from "node:test";
import assert from "node:assert/strict";
import {researchGateway} from "../src/library/research-gateway.js";
import {resultScopes,scopeDocuments,canResume} from "../src/library/research-query.js";
import {prepareQuestion,locateCitation} from "../src/library/research-conversation.js";

function fixture(){
  const docs=["a","b","private","outside"].map(id=>({
    name:"local:"+id+".md",title:id,body:"前文\n**"+id+"**\n后文",id,version:id+"1",topicIds:[id]
  }));
  const rules={topics:docs.map(n=>({id:n.id,cross:n.id!=="private"}))};
  const groups=resultScopes([...docs.slice(0,3),{name:"nas:a.md",version:"a1"},{...docs[3],trash:{}}]);
  const selection={mode:"results",results:groups.get("local")};
  return {root:{key:"local",data:{docs,rules}},docs,selection,groups};
}

test("提问限定本次结果、存储位置和版本，空结果及受限资料不扩大范围",()=>{
  const {root,selection,groups,docs}=fixture();
  assert.deepEqual(groups.get("nas"),[{name:"nas:a.md",version:"a1"}]);
  const pick=()=>scopeDocuments(root.key,root.data,selection).map(n=>n.id);
  assert.deepEqual(pick(),["a","b"]);
  docs[0].version="changed";
  assert.deepEqual(pick(),["b"]);
  selection.results=[];
  assert.deepEqual(pick(),[]);
});

test("切页后可继续追问，原文定位保留 Markdown，旧轮次被撤权后不再发送",()=>{
  const {root,selection,docs}=fixture();
  const rows=docs.slice(0,2).map(note=>({note,quote:"**"+note.id+"**"}));
  const task=prepareQuestion({title:"相同吗？",mode:false,selection,rows,prior:[],experiments:[],id:"r1"});
  const loaded=structuredClone(root);
  assert(task.valid(loaded));
  assert(!JSON.stringify(task.request).includes("后文"));
  const {claim}=task.result('[{"heading":"证据与判断","text":"需复核","refs":[2]}]');
  assert.equal(claim.sources[0].id,"b");
  const hit=locateCitation(loaded,selection,claim.sources[0]);
  assert.equal(hit.body.slice(hit.start,hit.end),"**b**");
  const history={mode:"history",topic:"a"};
  assert.equal(locateCitation(loaded,history,claim.sources[0]).title,"b");
  loaded.data.rules.topics[1].cross=false;
  assert.equal(locateCitation(loaded,history,claim.sources[0]),null);
  loaded.data.rules.topics[1].cross=true;
  const next=task.follow(claim,"有哪些反例？");
  assert.equal(next.turns[0].text,claim.text);
  loaded.data.rules.topics[0].cross=false;
  assert(!task.valid(loaded));
  assert(!canResume(loaded,selection,claim.sources,next.turns));
  loaded.data.docs[1].version="changed";
  assert.equal(locateCitation(loaded,selection,claim.sources[0]),null);
  assert.throws(()=>prepareQuestion({rows:[{note:docs[0],quote:"伪造"}]}),/与原文不符/);
});

test("本地存储适配器保留并发写入前提，失败释放忙状态，切库阻断旧调用",async()=>{
  const calls=[];
  let busy=0,changed=false;
  const store=researchGateway(async(cmd,args)=>{
    calls.push([cmd,args]);if(cmd==="research_write")throw Error("冲突");
  })({identity:"local-demo",nas:false,saving:d=>busy+=d,check(){if(changed)throw Error("已切库");}});
  await assert.rejects(store.write("a.md","v1","v2"),/冲突/);
  assert.equal(busy,0);
  assert.deepEqual(calls[0],["research_write",{identity:"local-demo",nas:false,file:"a.md",before:"v1",content:"v2"}]);
  changed=true;
  assert.throws(()=>store.read("a.md"),/切库/);
  assert.equal(calls.length,1);
});
