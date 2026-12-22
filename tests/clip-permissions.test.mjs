import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {permissions,permissionsKey,prepareJob,savePermissions} from "../src/clip/permissions.js";
import {formatNote} from "../src/clip/format.ts";
import {parse} from "../src/library/notes.js";

const scope=Promise.resolve({identity:"test-library"});
const values={title:"",tags:"",source:"",app:"",note:"个人想法",body:"一段原始文字\r\n第二段文字"};
function mockStorage(t){
  const data=new Map();
  const previous=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{
    getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)
  }});
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,"localStorage",previous);
    else delete globalThis.localStorage;
  });
  return data;
}

test("legacy selection consent never expands to background analysis, cross-topic or search",async t=>{
  const storage=mockStorage(t);
  storage.set("clip.auto","yes");
  assert.deepEqual(permissions(),{selection:true,organize:false,research:false,cross:false,network:false});
  assert.equal(await prepareJob("legacy",scope,values,false),"");
  savePermissions({organize:true,cross:true});
  assert.equal(permissions().selection,false);
  assert.equal(permissions().cross,false);
  savePermissions({organize:true,research:true,cross:true,localOnly:true});
  assert.equal(await prepareJob("offline",scope,values,false),"");
  storage.set(permissionsKey,"{");
  assert.equal(permissions().selection,false);
});

test("job binds to saved content without storing private text or overwriting user metadata",async t=>{
  const storage=mockStorage(t);
  savePermissions({organize:true,research:true,cross:true});
  const previous=globalThis.window;
  globalThis.window={__TAURI_INTERNALS__:{invoke:async(cmd,{task})=>{
    assert.equal(cmd,"library_model");
    return {id:task,model:"model",destination:"service-fingerprint"};
  }}};
  t.after(()=>{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;});
  const fields={...values,tags:"关键术语",summary:"手动摘要"};
  const key=await prepareJob("example",scope,fields,false);
  const job=JSON.parse(storage.get(key));
  const note=parse({name:"local:test.md",raw:formatNote(fields)});
  const digest=s=>createHash("sha256").update(s.trim()).digest("hex");
  assert.equal(job.recipients.organize,digest(JSON.stringify(["organize","service-fingerprint","model"])));
  assert.equal(job.recipients.research,digest(JSON.stringify(["research","service-fingerprint","model"])));
  assert.equal(job.bodyHash,digest(note.body));
  assert.equal(job.titleHash,digest(note.title));
  assert.deepEqual([job.title,job.tags,job.summary,job.cross],[true,false,false,true]);
  assert.doesNotMatch(storage.get(key),/原始文字|手动摘要|关键术语|个人想法/);
  assert.equal(await prepareJob("photo",scope,{...values,body:""},false),"");
  savePermissions({organize:true});
  assert.equal(await prepareJob("duplicate",scope,values,true),"");
});
