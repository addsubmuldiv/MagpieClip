import test from "node:test";
import assert from "node:assert/strict";
import {formatNote} from "../src/clip/format.ts";
import {parse,patchNote} from "../src/library/notes.js";
import {resolveDocument} from "../src/shared/documentLinks.ts";

const target = {name:"nas:阅读/论文.md",title:"团队扩展",created:"2026-10-02T01:02:03Z"};
const image = "data:image/png;base64,AA==";
const raw = formatNote({image,magpieDocument:target,title:"",body:"",source:"",tags:"",note:"",app:""});

test("an image alone is valid and removing its link preserves the image and body",()=>{
  const note=parse({name:"local:figure.md",raw});
  assert.equal(note.title,"图片摘录");
  assert.equal(note.body.trim(),"");
  assert.deepEqual(note.magpieDocument,target);
  const edited=parse({...note,raw:patchNote(note,{title:"图 1"})});
  assert.deepEqual(edited.magpieDocument,target);
  const detached=parse({...edited,raw:patchNote(edited,{magpieDocument:null})});
  assert.equal(detached.magpieDocument,null);
  assert.equal(detached.body,note.body);
  assert.equal(detached.image,image);
});

test("links survive title changes, folder moves and grouped replicas",()=>{
  const renamed={...target,title:"新标题"};
  assert.equal(resolveDocument(target,[renamed]),renamed);
  const moved={...renamed,name:"local:已读/论文.md"};
  assert.equal(resolveDocument(target,[moved]),moved);
  const replica={...moved,replica:target.name};
  assert.equal(resolveDocument(target,[replica,{...moved,name:"nas:其他/论文.md"}]),replica);
});

test("avoid guessing when a link is stale, ambiguous or trashed",()=>{
  const moved={...target,name:"local:论文.md"};
  assert.equal(resolveDocument(target,[moved,{...target,name:"nas:B/论文.md"}]),undefined);
  assert.equal(resolveDocument(target,[{...target,created:"2024-01-01"}]),undefined);
  assert.equal(resolveDocument(target,[{...target,trash:{}}]),undefined);
  assert.equal(resolveDocument({...target,created:""},[{...moved,created:""}]),undefined);
});
