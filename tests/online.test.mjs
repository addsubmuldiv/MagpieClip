import test from "node:test";
import assert from "node:assert/strict";
import {suggestQuery,allowedUrl,results,groupRows,fields,comparison,reserve,applyResults} from "../src/library/online-engine.js";

test("short bilingual suggestions omit direct links, credentials and email addresses",()=>{
  const hints=suggestQuery("多智能体调度，请参考 https://private.example/path a@example.org sk-sensitive");
  assert.match(hints.en,/multi-agent/);
  assert.match(hints.zh,/调度/);
  assert.doesNotMatch(JSON.stringify(hints),/example|private|sensitive/);
  for(const u of ["javascript:alert(1)","https://user:pass@example.org","file:///archive"])assert.equal(allowedUrl(u),"");
});

test("separate citations for preprint, journal article and explicitly linked code",()=>{
  const papers=results("paper",{message:{items:[
    {DOI:"10.1234/pre",type:"posted-content",title:["Preprint"],relation:{"is-preprint-of":[{id:"10.1234/pub"}]}},
    {DOI:"10.1234/pub",title:["Paper"],abstract:"<p>https://github.com/example/repo</p>",published:{"date-parts":[[2025,2,10]]}}
  ]}});
  const code=results("code",{items:[{html_url:"https://github.com/example/repo",full_name:"example/repo"}]});
  assert.equal(papers[0].excerpt,"");
  assert.equal(papers[1].date,"2025-2-10");
  assert.equal(groupRows([...papers,...code,...papers])[0].length,3);
  assert.deepEqual(results("web",{hits:[]}),[]);
  assert.throws(()=>results("paper",{}));
});

test("comparison requires one bounded, structured answer per selected source",()=>{
  const row=Object.fromEntries(fields.map(k=>[k,"信息不足"]));
  row.关系="相反证据";
  assert.equal(comparison(JSON.stringify([row]),1)[0].关系,"相反证据");
  assert.throws(()=>comparison(JSON.stringify([row]),2));
  assert.throws(()=>comparison('[{"关系":"直接解决"}]',1));
});

test("subscription precharges each selected source, retains partial failures and does not renotify",()=>{
  const sub={next:1,hours:24,left:4,seen:[],highlights:[],alert:true,sources:["code","paper"]};
  const run={time:100,rows:[{url:"https://github.com/sample/repo",kind:"代码"}],errors:["论文暂不可用"]};
  const first=applyResults(reserve(sub,100),run);
  assert.equal(first.unread,true);assert.equal(first.left,2);
  assert.equal(reserve(first,101),null);
  const second=applyResults(reserve({...first,unread:false},first.next),run);
  assert.equal(second.unread,false);assert.equal(second.paused,true);
  assert.equal(second.highlights.length,1);
  assert.match(second.error,/论文暂不可用/);
  assert.match(second.error,/预算/);
  assert.equal(reserve(second,second.next),null);
});
