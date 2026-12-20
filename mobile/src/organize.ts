import { invoke } from "@tauri-apps/api/core";
import { extractLocal, preferencesKey, readSuggestion, requestRows, usableText } from "./captureAI.ts";
import { generate, models, type Models } from "./modelRoute.ts";
import { insightRows, isInsight, readInsight, type CaptureTask, type InsightResult } from "./insights.ts";
import type { Capture } from "./inbox";

export async function organize(text: string, work: CaptureTask, available: Models, image?: string, preview = false, background = false) {
  const rows = isInsight(work) ? insightRows(text, work) : requestRows(text, work, image);
  if (background && work === "index") rows[1].title = "自动生成标题和标签";
  const prompt = JSON.stringify(rows);
  const parse = (output: string): InsightResult => isInsight(work)
    ? readInsight(output, text, work) : readSuggestion(output, text, work);
  if (preview && !background) {
    const output = await invoke<string | null>("online_preview", { prompt });
    return output === null ? null : { value: parse(output), method: "在线 AI" };
  }
  const result = await generate(work, available, prompt, parse);
  if (result) return result;
  if (isInsight(work)) throw Error("未能取得可核对的结果");
  if (work === "image") throw Error("请配置支持看图的在线模型。");
  return {
    value: extractLocal(text, work === "voice"),
    method: work === "voice" && available.online ? "在线 AI 不可用，已在本机提取" : "本机提取",
  };
}

function preferences() {
  try {
    return JSON.parse(localStorage.getItem(preferencesKey) || "{}") ?? {};
  } catch {
    return {};
  }
}

// 先存原件，再逐条整理。模型运行期间不占收件队列或数据库锁，写入仍须匹配保存时的版本。
let queue = Promise.resolve();
export function scheduleIndex(
  capture: Capture,
  write: (changes: { title?: string; tags?: string[] }) => Promise<void>,
) {
  if (preferences().autoIndex !== true || !usableText(capture.body) || (capture.title.trim() && capture.tags?.trim())) return;
  const { id, body, title, tags } = capture;
  const current = () => preferences().autoIndex === true && !localStorage.getItem("magpie.mobile.edit.v1." + id) &&
    !document.querySelector('[data-edit-id="' + id + '"]');
  queue = queue.then(async () => {
    if (!current()) return;
    let result;
    try {
      const available = await models(preferences().online !== false);
      if (!current()) return;
      available.online = !!available.policy?.backgroundIndex && preferences().online !== false;
      result = (await organize(body, "index", available, undefined, false, true))?.value;
    } catch { /* 保留原文，改用本机提取。 */ }
    result ??= extractLocal(body);
    const changes = {
      ...(!title.trim() && result.title ? { title: result.title } : {}),
      ...(!tags?.trim() && result.tags.length ? { tags: result.tags } : {}),
    };
    if (current() && Object.keys(changes).length) await write(changes);
  }).catch(() => { /* 原件已落盘。版本冲突时保留后来的编辑。 */ });
  return queue;
}
