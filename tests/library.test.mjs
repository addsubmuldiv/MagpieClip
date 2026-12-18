import test from "node:test";
import assert from "node:assert/strict";
import {parse, patchNote, groupReplicas} from "../src/library/notes.js";

for (const nl of ["\n", "\r\n"]) {
  test("editing an excerpt preserves other fields, indentation and " + (nl.length === 2 ? "CRLF" : "LF"), () => {
    const raw = '\uFEFF---\ntitle: "旧标题"\ncustom: 1\ntags: ["AI"]\n---\n\n## 我的想法\n\n笔记\n\n## 摘录\n\n    code\n\n'.replaceAll("\n", nl);
    const note = parse({name: "nas:论文/精读/a.md", raw});
    assert.equal(note.folder, "nas:论文/精读");
    assert.equal(note.thought, "笔记");
    assert.equal(patchNote(note, {title:"新标题"}), raw.replace("旧标题", "新标题"));
    assert.equal(patchNote(note, {thought:"想法"}), raw.replace("笔记", "想法"));
    const edited = parse({...note, raw:patchNote(note, {favorite:true, pinned:true, tags:["论文"], summary:"摘要"})});
    assert.equal(edited.body, note.body);
    assert.equal(edited.favorite && edited.pinned, true);
    assert.deepEqual(edited.tags, ["论文"]);
    assert.ok(edited.search.includes("摘要"));
  });
}

test("a trashed note shows the original location", () => {
  const note = parse({name:"local:.magpieclip-trash/123.md", raw:"旧内容", trash:{original:"local:a.md"}});
  assert.equal(note.folder, "local:");
  assert.equal(note.body, "旧内容");
});

test("ambiguous front matter cannot be overwritten", () => {
  for (const header of ["tags:\n - x\n---", "tags: []\ntags: []\n---", "tags: []"]) {
    const note = parse({name:"local:a.md",raw:"---\n"+header+"\nbody"});
    assert.throws(() => patchNote(note,{tags:["new"]}));
  }
});

test("pinning a plain Markdown file preserves its entire body", () => {
  const note = parse({name:"local:plain.md",raw:"    code\n\nparagraph\n"});
  assert.equal(parse({...note,raw:patchNote(note,{pinned:true})}).body, note.body);
});

test("the same path on two devices collapses only when contents match",()=>{
  const local={name:"local:folder/a.md",version:"v1"};
  const nas={name:"nas:folder/a.md",version:"v1"};
  assert.deepEqual(groupReplicas([local,nas]),[{...local,replica:nas.name}]);
  assert.equal(groupReplicas([local,{...nas,version:"v2"}]).length,2);
  assert.equal(groupReplicas([local,{...nas,trash:{}}]).length,2);
  assert.equal(local.replica,undefined);
});

test("image and OCR survive marking a note for later and as read",()=>{
  const name="local:image.md";
  const raw='---\nimage: "data:image/png;base64,AAAA"\n---\n## 摘录\n\nOCR';
  const n=parse({name,raw:patchNote(parse({name,raw}),{later:true,read:true})});
  assert.ok(n.read&&n.later&&n.image&&n.search.includes("ocr"));
  assert.equal(parse({name,raw:raw.replace("image/png","image/svg+xml")}).image,"");
});
