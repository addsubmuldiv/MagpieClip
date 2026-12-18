import test from "node:test";
import assert from "node:assert/strict";
import {parse,patchNote} from "../src/library/notes.js";
import {buildIndex,queryIndex,savedQuery} from "../src/library/search.js";

const a="a".repeat(64)+".png",b="b".repeat(64)+".jpg";
const line=file=>"![MagpieClip](../attachments/"+file+")";
const name="nas:论文/a.md";

test("attachment metadata survives body and tag edits, preserving BOM, original CRLF and order",()=>{
  const suffix=line(a)+"\r\n"+line(b)+"\r\n";
  const raw="\ufeff---\r\ntitle: \"论文\"\r\n---\r\n\r\n## 摘录\r\n\r\n"+suffix;
  const note=parse({name,raw});
  assert.deepEqual(note.images,[a,b]);
  assert.equal(note.body,"");
  assert.equal(patchNote(note,{}),raw);
  const modified=patchNote(note,{body:"正文",tags:["甲"]});
  assert.ok(modified.startsWith("\ufeff---\r\n"));
  assert.ok(modified.endsWith("正文\r\n\r\n"+suffix));
  const next=parse({name,raw:modified});
  assert.equal(next.body.trim(),"正文");
  assert.deepEqual(next.images,[a,b]);
  assert.equal(next.search.includes(a),false);
});

test("only canonical managed attachment lines at the end are lifted from Markdown",()=>{
  for(const raw of [line("../"+a),line(a+".exe"),line(a)+"\n正文","![MagpieClip](https://example.com/attachments/"+a+")"]){
    const n=parse({name,raw});
    assert.deepEqual(n.images,[]);
    assert.equal(n.body,raw);
  }
});

test("gallery search and duplicates include secondary images but not repeated references within one note",()=>{
  const album=parse({name,raw:line(a)+"\n"+line(b)});
  const linked=parse({name:"local:b.md",raw:line(b).replace("../","")});
  const text=parse({name:"local:c.md",raw:"正文"});
  const index=buildIndex([album,linked,text]);
  for(const q of [savedQuery("",{scope:"pictures"}),"is:duplicate"]){
    assert.deepEqual(index.notes.filter(queryIndex(index,q).matches),[album,linked]);
  }
  assert.equal(buildIndex([parse({name,raw:line(a)+"\n"+line(a)})]).repeated.size,0);
});
