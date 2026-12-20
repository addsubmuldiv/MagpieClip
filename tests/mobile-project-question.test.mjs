import assert from "node:assert/strict";
import test from "node:test";
import { questionNotes } from "../mobile/src/projectQuestion.js";
import { promptFor, research } from "../mobile/src/discovery.js";

const entry = (id, body) => ({
  id, magpieId: id, name: "local:" + id + ".md", version: "v" + id,
  title: "项目资料", body, source: "", tags: [],
});
const lead = entry("a", "极光计划的负责人是林青。");
const budget = entry("b", "林青的报销上限是两万元。");
const other = entry("c", "林青在另一家公司的报销上限是九十万元。");
const notes = [other, lead, budget];
const remote = ({ magpieId, version }) => ({ name: "nas:" + magpieId + ".md", magpieId, version });

test("本机项目只取同名同版本的成员，保留项目顺序并合并重复记录", () => {
  assert.deepEqual(questionNotes(notes, [budget, lead, budget], true), [budget, lead]);
  assert.deepEqual(questionNotes(notes, [
    { ...lead, name: other.name },
    { ...budget, version: "old" },
    { ...other, version: "" },
  ], true), []);
});

test("个人库项目按版本核对本机副本，编号不符、尚未下载或过期时跳过", () => {
  const members = [
    remote(lead),
    { ...remote(other), magpieId: lead.magpieId },
    { ...remote(budget), version: "old" },
    remote(entry("d", "尚未下载")),
    remote(lead),
  ];
  assert.deepEqual(questionNotes(notes, members, false), [lead]);
});

test("旧摘录没有编号时只使用唯一匹配的内容指纹", () => {
  const legacy = { ...lead, magpieId: "" };
  const members = [{ name: "nas:旧摘录.md", version: legacy.version }];
  assert.deepEqual(questionNotes([legacy, other], members, false), [legacy]);
  const copy = { ...legacy, id: "copy", name: "local:copy.md" };
  assert.deepEqual(questionNotes([legacy, other, copy], members, false), []);
});

test("空项目和缺失副本不能恢复全库或上次提问的引用", async () => {
  for (const local of [true, false]) {
    assert.deepEqual(questionNotes([], [lead], local), []);
    const scoped = questionNotes(notes, [], local);
    assert.deepEqual(scoped, []);
    const refs = [{ note: lead, quote: lead.body }];
    const answer = await research(scoped, "极光计划", null, "ask", refs, { memories: refs });
    assert.deepEqual(answer.refs, []);
  }
});

test("项目内沿负责人线索补查，其他项目的同名人物不进入引用和模型输入", async () => {
  const scoped = questionNotes(notes, [remote(lead), remote(budget)], false);
  const stale = [{ note: other, quote: other.body }];
  const answer = await research(scoped, "极光计划", null, "ask", stale, { memories: stale });
  assert.deepEqual(answer.refs.map(r => r.quote), [lead.body, budget.body]);
  const follow = await research(scoped, "极光计划", null, "ask", [], {
    extension: {
      raw: JSON.stringify([{ tool: "search", query: "林青" }]),
      refs: answer.refs, round: answer.round, steps: answer.steps,
    },
  });
  assert.equal(follow.round, 1);
  assert.deepEqual(follow.refs.map(r => r.quote), [lead.body, budget.body]);
  const prompt = promptFor("极光计划", follow.refs, []);
  assert.match(prompt, /两万元/);
  assert.doesNotMatch(prompt, /九十万元/);
});
