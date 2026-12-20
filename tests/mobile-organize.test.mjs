import { test } from "node:test";
import { appendInsight, insightRows, readInsight } from "../mobile/src/insights.ts";
import assert from "node:assert/strict";
import { applySuggestion, extractLocal, readSuggestion, requestRows, usableText } from "../mobile/src/captureAI.ts";
import { formatMobileNote } from "../src/core/clip-format.js";
import { parse, patchNote } from "../src/library/notes.js";
import { editChanges, editFields } from "../mobile/src/edits.ts";

const fields = { title: "原题", tags: "Ferry，航线", body: "嗯，轮渡 9 点出发。", summary: "" };
const audio = "b".repeat(64) + ".m4a";
const jpg = "c".repeat(64) + ".jpg";
function saved(values) {
  const capture = { id:"a".repeat(32), created:"2026-12-21T12:00:00Z", source:"", note:"", count:1, audio:[audio], ...values };
  return parse({name:"local:example.md", raw:formatMobileNote({capture, files:[jpg]})});
}

test("沿用桌面的标题、标签约束，合并时保留手工标签", () => {
  const [policy, material] = requestRows(fields.body, "index");
  assert.match(policy.text, /提取最有检索价值/);
  assert.equal(material.text, fields.body);
  const output = JSON.stringify({title:"轮渡\n时刻",tags:["AI","ferry","Ｆｅｒｒｙ","#出发","港口","旅行"]});
  const result = readSuggestion(output, fields.body, "index");
  assert.equal(result.title,"轮渡 时刻");
  const note = saved(applySuggestion(fields, result));
  assert.deepEqual(note.tags,["Ferry","航线","出发","港口"]);
  assert.equal(note.body.trim(),fields.body);
  assert.equal(note.magpieOriginal,"");
  assert.throws(() => readSuggestion("{}","test","index"));
  assert.equal(usableText("https://example.com"),false);
  assert.throws(() => requestRows("","voice"));
});

test("仅修改原文中精确匹配的转写，不改变数字或被截断的尾部，保存后可对照原文", () => {
  const body = fields.body + "票价 20 元。" + "后续内容".repeat(1300);
  const output = JSON.stringify({title:"轮渡时刻", tags:["轮渡"],revisions:[
    [fields.body,"轮渡 9 点出发。"],["票价 20 元。","票价 30 元。"],["没有这句话。","捏造一句话。"]
  ]});
  const next = applySuggestion({...fields, body},readSuggestion(output,body,"voice"));
  assert.equal(next.body,body.slice(2));
  const note = saved(next);
  assert.equal(note.magpieOriginal,body);
  assert.deepEqual(note.audio,[audio]);
  assert.deepEqual(note.images,[jpg]);
  const prev = saved(fields);
  const edit = {...editFields(prev), ...applySuggestion(editFields(prev),readSuggestion(output,fields.body,"voice"))};
  const updated = parse({name:prev.name,raw:patchNote(prev,editChanges(prev,edit))});
  assert.equal(updated.magpieOriginal,fields.body);
  assert.equal(updated.body.trim(),"轮渡 9 点出发。");
  assert.deepEqual(updated.audio,[audio]);
});

test("图片理解只取指定图片，说明写入摘要，原文、原图和既有摘要不变", () => {
  const image = "data:image/jpeg;base64,/9j/";
  const rows = requestRows("不要上传这段话","image",image);
  assert.equal(rows[1].image,image);
  assert.ok(!JSON.stringify(rows).includes("不要上传这段话"));
  assert.throws(() => requestRows("说明","index",image));
  assert.throws(() => requestRows("","image","https://example.org/pic.jpg"));
  const output = JSON.stringify({title:"港口",tags:["轮渡"],summary:"一艘船停在码头。"});
  const next = applySuggestion({...fields,summary:"原摘要"},readSuggestion(output,fields.body,"image"));
  const note = saved(next);
  assert.match(note.summary,/原摘要[\s\S]*图片说明（AI）：一艘船/);
  assert.equal(note.body.trim(),fields.body);
  assert.deepEqual(note.images,[jpg]);
  assert.deepEqual(note.audio,[audio]);
});

test("未启用设备端模型时可在本机提取关键词并清理转写", () => {
  const local = extractLocal("嗯，轮渡 9 点出发。轮渡抵达港口。",true);
  assert.equal(local.title,"轮渡 9 点出发");
  assert.ok(local.tags.includes("轮渡"));
  assert.equal(local.body,"轮渡 9 点出发。轮渡抵达港口。");
});

test("重复整理沿用首次转写，图片说明去重，删除建议标签不会清空原有标签", () => {
  const first = applySuggestion(fields, {title: "轮渡", tags: [], body: "轮渡 9 点出发。"});
  const second = applySuggestion(first, {title: first.title, tags: [], body: "轮渡 9 点出发！"});
  const caption = {title: second.title, tags: [], summary: "早班船。"};
  const final = applySuggestion(applySuggestion(second, caption), caption);
  assert.equal(final.magpieOriginal, fields.body);
  assert.equal(final.tags, fields.tags);
  assert.equal(final.summary, "图片说明（AI）：早班船。");
  assert.equal(final.body, "轮渡 9 点出发！");
});

test("看图需要在线模型，取消手动预览不会应用建议或再次调用模型", async t => {
  const { organize } = await import("../mobile/src/organize.ts");
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : delete globalThis.window);
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push({cmd, rows: JSON.parse(args.prompt)});
    return null;
  };
  Object.defineProperty(globalThis, "window", {configurable: true, value: {__TAURI_INTERNALS__: {invoke}}});
  const image = "data:image/jpeg;base64,/9j/";
  await assert.rejects(organize(fields.body, "image", {device:true, online:false}, image));
  assert.equal(await organize(fields.body, "image", {device:true, online:true}, image, true), null);
  assert.deepEqual(calls, [{cmd: "online_preview", rows: requestRows("", "image", image)}]);
});

test("自动整理默认关闭，只补空白字段，不联网，等待期间出现编辑草稿就跳过", async t => {
  const { scheduleIndex } = await import("../mobile/src/organize.ts");
  let enabled = false, editing = false, available = true, online = true, authorized = false;
  const calls = [], results = [];
  const mock = (name, value) => {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {configurable:true, value});
    t.after(() => old ? Object.defineProperty(globalThis,name,old) : delete globalThis[name]);
  };
  mock("document", { querySelector:()=>null });
  mock("localStorage", {getItem: key => key.endsWith("preferences.v1") ? JSON.stringify({autoIndex:enabled, online}) : editing ? "{}" : null});
  mock("window", { __TAURI_INTERNALS__:{invoke:async (cmd) => {
    calls.push(cmd);
    if(cmd==="model_available") return available;
    if(cmd==="online_policy") return {overrides:[], index:true, backgroundIndex:authorized};
    return JSON.stringify({title:"轮渡时刻",tags:["航线","出发"]});
  }}});
  const add = async changes => { results.push(changes); };
  const capture = {...fields, id:"e".repeat(32), tags:"",source:"",note:"",count:0};
  await scheduleIndex(capture,add);
  assert.equal(calls.length,0);
  enabled = true;
  await scheduleIndex(capture,add);
  await scheduleIndex({...capture,title:"",tags:"私人"},add);
  assert.deepEqual(results,[{tags:["航线","出发"]},{title:"轮渡时刻"}]);
  const pending = scheduleIndex(capture,add);
  editing = true;
  await pending;
  assert.equal(results.length,2);
  editing = false;
  available = false;
  await scheduleIndex({...capture,title:""},add);
  assert.equal(results.length,3);
  assert.ok(results[2].tags.includes("轮渡"));
  assert.deepEqual(calls,["model_available","online_policy","generate_answer","model_available","online_policy","generate_answer","model_available","online_policy"]);
  authorized = true;
  calls.length = 0;
  await scheduleIndex(capture,add);
  assert.deepEqual(calls,["model_available","online_policy","online_generate"]);
  calls.length = 0;
  online = false;
  await scheduleIndex(capture,add);
  assert.deepEqual(calls,["model_available"]);
});

test("日常整理先用本机，可指定在线模型，设备不可用时使用备用模型，在线失败只回退本机", async t => {
  const { models, generate, route } = await import("../mobile/src/modelRoute.ts");
  const { organize } = await import("../mobile/src/organize.ts");
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : delete globalThis.window);
  let configured = true, device = true, failure = false;
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push(cmd);
    if (cmd === "model_available") return device;
    if (cmd === "online_policy") return configured ? {overrides:["voice"], index:true, backgroundIndex:false} : null;
    if (cmd === "online_generate" && failure) throw Error("离线");
    if (args.prompt === "问答") return "结果";
    return JSON.stringify({title:"港口", tags:["轮渡"], summary:"图片", revisions:[]});
  };
  Object.defineProperty(globalThis, "window", {configurable:true, value:{__TAURI_INTERNALS__:{invoke}}});
  const both = await models(true);
  assert.deepEqual(both, {device:true, online:true, policy:{overrides:["voice"], index:true, backgroundIndex:false}});
  for (const work of ["index", "brief", "translate", "tasks"]) {
    assert.equal(route(work, both), "device");
    assert.equal(route(work, {...both,device:false}), "online");
    assert.equal(route(work, {...both,online:false}), "device");
    assert.equal(route(work, {...both,policy:{...both.policy,overrides:[work]}}), "online");
  }
  assert.equal(route("voice", {...both,policy:{...both.policy,overrides:[]}}), "device");
  calls.length = 0;
  const image = "data:image/jpeg;base64,/9j/";
  assert.equal((await organize(fields.body, "index", both)).method, "设备端 AI");
  assert.equal((await organize(fields.body, "voice", both)).method, "在线 AI");
  assert.equal((await organize(fields.body, "image", both, image)).value.summary, "图片");
  for (const task of ["answer", "plan"]) {
    assert.equal((await generate(task, both, "问答", String)).method, "在线 AI");
  }
  assert.deepEqual(calls, ["generate_answer", ...Array(4).fill("online_generate")]);
  calls.length = 0;
  failure = true;
  assert.match((await organize(fields.body, "voice", both)).method, /设备端 AI/);
  await assert.rejects(organize(fields.body, "image", both, image));
  assert.equal((await generate("answer", both, "问答", String)).online, false);
  assert.deepEqual(calls, ["online_generate", "generate_answer", "online_generate", "online_generate", "generate_answer"]);
  calls.length = 0;
  assert.deepEqual(await models(false), {device:true, online:false});
  assert.deepEqual(calls, ["model_available"]);
  configured = false;
  assert.equal(route("voice", await models(true)), "device");
  device = false;
  const neither = await models(true);
  assert.equal(route("image", neither), "unavailable");
  assert.equal((await organize(fields.body, "voice", neither)).value.body, "轮渡 9 点出发。");
  assert.equal(await generate("answer", neither, "问答", String), null);
  assert.equal(route("index", { device: false, online: true }), "local");
});


test("摘要保留可核对的原句，拒绝引文捏造或越过截断边界", () => {
  const body = "原定周四，改到周五 16:00，预算 3200 元，尚未批准。";
  const output = {summary: "周五 16:00，预算 3200 元待批。", quotes:[body,body]};
  const result = readInsight(JSON.stringify(output), body, "brief");
  assert.deepEqual(result.evidence, [body]);
  assert.throws(() => readInsight(JSON.stringify({...output,quotes:["已经批准"]}),body,"brief"));
  assert.throws(() => readInsight(JSON.stringify(output),"前".repeat(4500)+body,"brief"));
  assert.throws(() => readInsight(JSON.stringify({...output,quotes:[]}),body,"brief"));
  assert.throws(() => insightRows("https://example.com", "brief"));
});

test("待办只收完整原句，允许无结果，拒绝从否定句中截取任务", () => {
  const body = "不必明天催款。\n小安周五前核对名单。\n退款已完成。";
  const result = quotes => readInsight(JSON.stringify({quotes}), body, "tasks");
  assert.equal(result(["小安周五前核对名单。"]).annotation, "• 小安周五前核对名单。");
  assert.equal(result([]).noTasks, true);
  assert.throws(() => result(["明天催款。"]));
  assert.throws(() => result(["小安周四前核对名单。"]));
  assert.throws(() => result(["退款"]));
});

test("轮渡通知和待办分开，保留原句、昵称和期限，提示词示例不进入正文", () => {
  const body = "港口轮渡改为周五 9 点出发。小林周四前提交乘客名单。无需重新购票。";
  const todo = "小林周四前提交乘客名单。";
  for (const task of ["tasks", "translate"]) {
    const [system, source] = insightRows(body, task);
    assert.equal(source.text, body);
    assert.ok(!system.text.includes(body));
    assert.match(system.text, task === "tasks" ? /日程.*通知/ : /昵称.*逐字/);
  }
  assert.equal(readInsight(JSON.stringify({quotes:[todo]}), body, "tasks").annotation, "• " + todo);
  assert.throws(() => readInsight(JSON.stringify({quotes:["请提前发议程。"]}), body, "tasks"));
  const translation = "The ferry now leaves at 9 on Friday. 小林 must submit the passenger list before Thursday. No new tickets are needed.";
  assert.equal(readInsight(JSON.stringify({translation}), body, "translate").annotation, translation);
});

test("三种结果追加到摘要，手填资料、附件和转写原文往返不丢失", () => {
  const body = "Send the Nori report in 48 hours.";
  const fieldsWithSummary = {...fields,body,summary:"原有摘要",magpieOriginal:"原始转写"};
  const translation = readInsight('{"translation":"48 小时内发送 Nori 报告。"}',body,"translate");
  assert.throws(() => readInsight(JSON.stringify({translation:body}),body,"translate"));
  let next = appendInsight(fieldsWithSummary,"translate",translation.annotation);
  next = appendInsight(next,"translate",translation.annotation);
  next = appendInsight(next,"tasks","• "+body);
  next = appendInsight(next,"brief","发送报告");
  const note = saved(next);
  assert.equal(note.summary.split("Nori").length,3);
  assert.ok(note.summary.startsWith("原有摘要"));
  assert.equal(note.body.trim(),body);
  assert.equal(note.magpieOriginal,fieldsWithSummary.magpieOriginal);
  assert.deepEqual(note.images,[jpg]);
  const old = saved(fieldsWithSummary);
  const edited = appendInsight(editFields(old),"translate",translation.annotation);
  const updated = parse({name:old.name,raw:patchNote(old,editChanges(old,edited))});
  assert.equal(updated.body,old.body);
  assert.equal(updated.summary,edited.summary);
  assert.equal(updated.title,old.title);
  assert.deepEqual(updated.tags,old.tags);
});

test("摘要、待办和翻译只带正文，在线失败后回退本机，不把原文提取冒充译文", async t => {
  const { organize } = await import("../mobile/src/organize.ts");
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => old ? Object.defineProperty(globalThis,"window",old) : delete globalThis.window);
  const calls = [];
  const invoke = async (cmd, args) => {
    calls.push(cmd);
    const rows = JSON.parse(args.prompt);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].text,fields.body);
    assert.equal(rows[1].image,undefined);
    if(cmd==="online_generate") throw Error("离线");
    return JSON.stringify({translation:"The ferry leaves at 9.",summary:"轮渡 9 点出发。",quotes:[fields.body]});
  };
  Object.defineProperty(globalThis,"window",{configurable:true,value:{__TAURI_INTERNALS__:{invoke}}});
  for (const work of ["brief","tasks","translate"]) {
    const result = await organize(fields.body,work,{online:true,device:true,policy:{overrides:[work]}});
    assert.ok(result.value.annotation);
    await assert.rejects(organize(fields.body,work,{online:false,device:false}));
  }
  assert.deepEqual(calls, Array(3).fill(["online_generate","generate_answer"]).flat());
});

test("翻译允许数字调序，拒绝丢失小数；摘要数字必须能在引文中找到", () => {
  const body = "Do not ship the Nori sensor unless the temperature stays below 12.5 °C for 48 hours.";
  const translate = translation => readInsight(JSON.stringify({translation}), body, "translate");
  const correct = "除非温度连续 48 小时低于 12.5 °C，否则不要发运 Nori 传感器。";
  assert.equal(translate(correct).annotation, correct);
  assert.throws(() => translate(correct.replace("12.5","12")));
  assert.throws(() => translate(correct.replace("48","")));
  const brief = summary => readInsight(JSON.stringify({summary,quotes:[body]}),body,"brief");
  assert.throws(() => brief("温度低于 13 °C 才能发运。"));
  assert.match(brief("温度需连续 48 小时低于 12.5 °C。").annotation,/12.5/);
});
