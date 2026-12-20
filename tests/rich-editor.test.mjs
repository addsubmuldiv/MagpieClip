import test from "node:test";
import assert from "node:assert/strict";
import {EditorState, NodeSelection} from "prosemirror-state";
import {history, undo, redo} from "prosemirror-history";
import {documentPhotos, readDocument, writeDocument} from "../src/shared/richDocument.ts";
import {formatMobileNote} from "../src/core/clip-format.js";
import {parse,patchNote} from "../src/library/notes.js";

const files=["a".repeat(64)+".png","b".repeat(64)+".jpg"];
const audio="c".repeat(64)+".wav";
const raw=[
  "## 渡轮","**周六** 比 *周五* 多等了 ==22 分钟==。\n~~改乘公交~~",
  "![图片2]","> 下周记录实际时间。","![图片1]",
  "- [x] 查时刻表\n- [ ] 提早出发","3. 订票\n4. 确认回程",
  "|日期|备注|\n|:---|---:|\n|周五|12 分钟<br>无风|\n|周六|34 分钟 \\| 雨|",
  "[班次](https://example.org/ferry)","~~~js\nconst example = '![图片1]';\n~~~"
].join("\n\n");

test("编辑器与 Markdown 往返保留段落格式、表格、清单、图号和代码",()=>{
  const doc=readDocument(raw,files,true);
  doc.check();
  assert.deepEqual(documentPhotos(doc),[files[1],files[0]]);
  const md=writeDocument(doc,files);
  assert.ok(readDocument(md,files).eq(doc));
  assert.match(md,/!\[图片2\][\s\S]+!\[图片1\]/);
  assert.match(md,/\[x\] 查时刻表/);
  assert.doesNotMatch(md,/attachments|base64|magpie-photo/);
});

test("旧记录没有位置的附件出现在末尾，代码和外部链接不会冒充本条附件",()=>{
  const doc=readDocument("正文\n\n~~~\n![图片1]\n~~~\n\n![图片2](https://example.org/image)",files,true);
  assert.deepEqual(documentPhotos(doc),files);
  const md=writeDocument(doc,files);
  assert.ok(md.endsWith("![图片1]\n\n![图片2]"));
  assert.match(md,/https:\/\/example.org\/image/);
  const data="data:image/png;base64,iVBORw0KGgo=";
  assert.equal(writeDocument(readDocument("",[data],true),[data]),"![图片1]");
});

test("删除一张图后重排图号，撤销、重做和跨端重新打开仍引用正确文件",()=>{
  let state=EditorState.create({doc:readDocument(raw,files),plugins:[history()]});
  const dispatch=tr=>{state=state.apply(tr);};
  let at;
  state.doc.descendants((node,pos)=>{if(node.attrs.file===files[0])at=pos;});
  dispatch(state.tr.setSelection(NodeSelection.create(state.doc,at)).deleteSelection());
  assert.deepEqual(documentPhotos(state.doc),[files[1]]);
  assert.ok(undo(state,dispatch));
  assert.ok(state.doc.eq(readDocument(raw,files)));
  assert.ok(redo(state,dispatch));
  const capture={count:2,body:raw,title:"周末",source:"",note:"",audio:[audio],id:"e".repeat(32),created:new Date().toISOString()};
  const row={name:"local:note.md",raw:formatMobileNote({capture,files}).replace(/\n/g,"\r\n")};
  const original=parse(row);
  const body=writeDocument(state.doc,[files[1]]);
  const saved=patchNote(original,{body,retainedImages:[1]});
  assert.doesNotMatch(saved,/(?<!\r)\n/);
  const reopened=parse({...row,raw:saved});
  assert.deepEqual(reopened.images,[files[1]]);
  assert.deepEqual(reopened.audio,[audio]);
  assert.deepEqual(documentPhotos(readDocument(reopened.body,reopened.images)),[files[1]]);
  assert.equal(patchNote(original,{retainedImages:[0,1]}),row.raw);
});
