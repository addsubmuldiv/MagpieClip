import test from "node:test";
import assert from "node:assert/strict";
import { createResearchMemory, runHarness, parseCalls, toolRequest } from "../src/core/index.js";
import { research } from "../mobile/src/discovery.js";
const doc = (id, body) => ({
  id,
  name: "local:" + id + ".md",
  version: "v" + id,
  body,
  title: id,
  tags: [],
  source: "",
});
const ref = (note, quote = note.body) => ({ note, quote });
const quotes = (result) => [...result.selected].map((r) => r.quote);
const lead = doc("背景", "极光计划的负责人是林青。");
const budget = doc("报销", "林青的报销上限是两万元。");
const ship = doc("运输", "轮船周五启航。但是暴雨时停运。\n不可见的旁注。");
const route = ref(ship, "轮船周五启航。");
const docs = [lead, budget, ship];
const extension = (calls, refs = [route], round = 0, steps = []) => ({
  raw: JSON.stringify(calls),
  refs,
  round,
  steps,
});
function memory() {
  const data = new Map();
  const storage = {
    getItem: (k) => data.get(k),
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  };
  return { data, storage, store: createResearchMemory(storage, "library") };
}

test("两端离线从负责人线索再查第二份资料，拆分比较并核对限制", async () => {
  const q = "极光计划";
  const desktop = await runHarness(docs, q);
  const phone = await research(docs, q);
  assert.deepEqual(phone.refs, [...desktop.selected]);
  assert.deepEqual(phone.steps, desktop.steps);
  assert.deepEqual(quotes(desktop), [lead.body, budget.body]);
  assert.equal(desktop.steps.at(-1).detail, "林青");
  const compared = await runHarness(docs, "比较极光计划和轮船");
  assert.deepEqual(
    compared.steps.filter((s) => s.label === "拆分问题").map((s) => s.detail),
    ["极光计划", "轮船"],
  );
  const limit = await runHarness(docs, "轮船有哪些限制");
  assert.ok(quotes(limit).includes("但是暴雨时停运。"));
  assert.ok(limit.steps.some((step) => step.label === "查找反例"));
});

test("研究记忆跨启动、按库隔离、整组复核，不保存正文，支持改名和忘记", async () => {
  const { store, data, storage } = memory();
  assert.equal(store.save("北极考察", [ref(lead), route]), true);
  assert.doesNotMatch([...data.values()].join(""), /极光计划|林青|轮船|旁注/);
  assert.equal(createResearchMemory(storage, "other").list(docs).length, 0);
  const reboot = createResearchMemory(storage, "library");
  const threads = reboot.list(docs);
  assert.equal(threads.length, 1);
  for (const snapshot of [[ship], [lead, { ...ship, trash: true }], [lead, { ...ship, version: "new" }]]) {
    assert.equal(reboot.list(snapshot).length, 0);
    assert.equal((await runHarness(snapshot, "北极考察", null, { threads })).selected.size, 0);
  }
  const hit = await runHarness(docs, "北极考察的行程", null, { threads });
  assert.ok(quotes(hit).includes(route.quote));
  assert.ok(!quotes(await runHarness(docs, "种花有哪些限制", null, { threads })).includes(route.quote));
  assert.ok(reboot.rename(threads[0].id, "旅行"));
  assert.equal(reboot.list(docs)[0].label, "旅行");
  assert.ok(reboot.forget(threads[0].id));
  assert.deepEqual(store.list(docs), []);
  assert.ok(store.save("备忘", [route]));
  assert.ok(store.clear());
  assert.equal(data.size, 0);
});

test("模型计划只在本机调用四种工具，预览不泄露记忆名称、路径或已取消的线索", async () => {
  const { store } = memory();
  store.save("北极考察", [ref(budget)]);
  const request = toolRequest(
    "出发",
    [route],
    [{ id: "path", label: "沿线索查找", detail: "已取消", count: 1 }],
  );
  assert.doesNotMatch(JSON.stringify(request), /北极考察|local:|已取消|旁注|暴雨|报销/);
  const calls = [
    { tool: "context", source: 1 },
    { tool: "recall", query: "北极考察" },
    { tool: "counter", query: "轮船" },
    { tool: "search", query: "极光" },
  ];
  const plan = extension(calls);
  const result = await runHarness(docs, "出发", null, { threads: store.list(docs), extension: plan });
  assert.deepEqual(quotes(result), [route.quote, "但是暴雨时停运。", budget.body, lead.body]);
  assert.equal(result.steps.length, 4);
  const second = await runHarness(docs, "出发", null, {
    extension: extension(calls, [...result.selected], 1, result.steps),
  });
  assert.equal(second.stopped, true);
  assert.equal(second.steps.length, 4);
  await assert.rejects(runHarness(docs, "出发", null, { extension: extension([], [], 2) }), /上限/);
  assert.deepEqual(parseCalls("[]", 0), []);
});

test("无效计划整批拒绝，不能越界读取、写入、访问网络或引用围栏", async () => {
  const bad = [
    null,
    {},
    { tool: "context", source: 2 },
    { tool: "context", source: 0 },
    { tool: "context", source: 1.1 },
    { tool: "search", query: " " },
    { tool: "search", query: "x".repeat(101) },
    { tool: "search", query: "https://example.com" },
    { tool: "search", query: "极光", scope: "all" },
    { tool: "toString", query: "x" },
    { tool: "write", query: "x" },
  ];
  for (const call of bad)
    assert.throws(() => parseCalls(JSON.stringify([{ tool: "search", query: "正常" }, call]), 1));
  for (const raw of ["不是数组", "{}", JSON.stringify(Array(5).fill({ tool: "context", source: 1 }))])
    assert.throws(() => parseCalls(raw, 1));
  const hidden = doc("隐私", "~~~\n隐藏资料。\n~~~\n公开资料。");
  const forged = ref(hidden, "隐藏资料。");
  assert.equal(memory().store.save("示例", [forged]), false);
  for (const [materials, source] of [
    [[hidden], forged],
    [[lead], route],
    [[{ ...ship, version: "new" }], route],
  ]) {
    await assert.rejects(
      runHarness(materials, "轮船", null, {
        extension: extension([{ tool: "context", source: 1 }], [source]),
      }),
      /变化/,
    );
  }
});

test("保留桌面手选和排除项，手机满额时仍可查到新原文", async () => {
  const many = Array.from({ length: 10 }, (_, i) => doc("d" + i, "海岸的第" + i + "张照片。"));
  const plan = extension(
    [{ tool: "search", query: "林青" }],
    many.map((n) => ref(n)),
  );
  const materials = [...many, lead, budget];
  const desktop = await runHarness(materials, "海边", null, { extension: plan, preserveSelection: true });
  assert.deepEqual(
    quotes(desktop),
    many.map((n) => n.body),
  );
  assert.ok(desktop.rows.some((r) => r.note === lead));
  const mobile = await research(materials, "海边", null, "ask", [], { extension: plan });
  assert.equal(mobile.refs.length, 10);
  assert.ok(mobile.refs.some((r) => r.note === lead));
  const excluded = await runHarness(docs, "轮船", null, {
    extension: extension([{ tool: "search", query: "林青" }]),
    preserveSelection: true,
    excluded: [ref(lead)],
  });
  assert.ok(!quotes(excluded).includes(lead.body));
});

test("异步范围变化立即丢弃工具输出，重复的模型操作只检索一次", async () => {
  const controller = new AbortController();
  const calls = [];
  const client = {
    status: () => ({ phase: "ready" }),
    citations: async (q) => {
      calls.push(q);
      return [];
    },
  };
  const call = { tool: "search", query: "林青" };
  await runHarness(docs, "补查", client, { extension: extension([call, call]) });
  assert.deepEqual(calls, ["林青"]);
  client.citations = async () => {
    controller.abort();
    return [];
  };
  const result = await runHarness(docs, "补查", client, {
    extension: extension([call]),
    signal: controller.signal,
  });
  assert.ok(result.cancelled);
  assert.equal(result.selected.size, 0);
});

test("概览后可继续调用工具，改版的上一轮不再提供反例检索主题", async () => {
  const start = await research([ship], "提炼要点", null, "overview");
  const follow = await research(docs, "提炼要点", null, "ask", [], {
    extension: extension([{ tool: "search", query: "极光" }], start.refs, 0, start.steps),
  });
  assert.equal(follow.stopped, false);
  assert.ok(follow.refs.some((r) => r.quote === lead.body));
  const next = await runHarness([ship], "那有什么限制", null, {
    previous: [ref(lead)],
    previousTitle: "极光",
  });
  assert.doesNotMatch(JSON.stringify(next.steps), /极光/);
});

test("研究记忆写入失败可重试，已有内容不能被不完整的存储覆盖", () => {
  const { store, storage, data } = memory();
  assert.equal(store.save("旅行", [route]), true);
  const original = [...data.values()][0];
  const unavailable = createResearchMemory(
    {
      ...storage,
      setItem() {
        throw Error("quota");
      },
    },
    "library",
  );
  assert.equal(unavailable.save("报销", [ref(budget)]), false);
  assert.equal([...data.values()][0], original);
  const [key] = data.keys();
  data.set(key, "[");
  assert.deepEqual(store.list(docs), []);
  assert.equal(store.save("报销", [ref(budget)]), false);
  assert.equal(data.get(key), "[");
  data.set(key, original);
  assert.equal(store.save("报销", [ref(budget)]), true);
  assert.equal(store.list(docs).length, 2);
});

test("两轮补查逐步使用新证据，首次无命中时也可由模型给出别名", async () => {
  const first = await research(docs, "晨曦研究");
  assert.equal(first.refs.length, 0);
  const middle = await research(docs, "晨曦研究", null, "ask", [], {
    extension: extension([{ tool: "search", query: "极光" }], first.refs, 0, first.steps),
  });
  assert.deepEqual(
    middle.refs.map((r) => r.quote),
    [lead.body],
  );
  const secondPlan = toolRequest("晨曦研究", middle.refs, middle.steps);
  assert.match(JSON.stringify(secondPlan.rows), /林青/);
  assert.doesNotMatch(JSON.stringify(secondPlan.rows), /两万元/);
  const final = await research(docs, "晨曦研究", null, "ask", [], {
    extension: extension([{ tool: "search", query: "林青" }], middle.refs, middle.round, middle.steps),
  });
  assert.deepEqual(
    final.refs.map((r) => r.quote),
    [lead.body, budget.body],
  );
  assert.equal(final.round, 2);
});

test("阅读标记不改变原句和研究记忆，原文、身份或可见范围改变依然失效", async () => {
  const { createEvidenceMemory, upgradePointers } = await import("../src/core/evidence-memory.js");
  const { storage, store } = memory();
  const single = createEvidenceMemory(storage, "library");
  const old = { ...lead, version: "legacy-starred" };
  assert.ok(store.save("负责人", [ref(old), ref(budget)]));
  assert.ok(single.set(ref(old), true));
  const before = { ...old, memoryVersion: "content-1" };
  upgradePointers(storage, "library", before);
  const after = { ...before, version: "new-status" };
  assert.equal(single.list([after])[0].note.version, "new-status");
  assert.equal(store.list([after, budget]).length, 1);
  assert.equal(store.list([after]).length, 0);
  for (const change of [{ trash: true }, { id: "other" }, { memoryVersion: "content-2" }]) {
    const current = { ...after, ...change };
    assert.equal(single.list([current]).length, 0);
    assert.equal(store.list([current, budget]).length, 0);
  }
  assert.ok(single.set(ref(after), false));
  assert.equal(single.list([after]).length, 0);
  assert.ok(single.set(ref(after), true));
  assert.equal(single.list([{ ...after, version: "read" }]).length, 1);
});
