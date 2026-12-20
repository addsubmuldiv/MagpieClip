import { invoke } from "@tauri-apps/api/core";

type Policy = { overrides: Task[]; index: boolean; backgroundIndex: boolean };
export type Models = { device: boolean; online: boolean; policy?: Policy };
export type Task = import("./insights").CaptureTask | "answer" | "plan";

// 保存记录不会探测外部服务。这里只查询手机钥匙串里是否有完整配置，不发请求。
export async function models(enabled: boolean): Promise<Models> {
  const [device, policy] = await Promise.all([
    invoke<boolean>("model_available").catch(() => false),
    enabled && invoke<Policy | null>("online_policy").catch(() => null),
  ]);
  return policy ? { device, online: true, policy } : { device, online: false };
}

export function route(task: Task, available: Models) {
  const online = available.online && (task !== "index" || available.policy?.index);
  if (online && (!available.device || task === "image" || task === "answer" || task === "plan" ||
      available.policy?.overrides.includes(task))) return "online";
  if (task === "image" || (!available.device && ["brief", "tasks", "translate"].includes(task))) return "unavailable";
  return available.device ? "device" : "local";
}

// 只重试本机模型。取消预览不会触发另一次生成，图片也不会自动交给其他服务。
export async function generate<T>(
  task: Task, available: Models, prompt: string, parse: (value: string) => T,
) {
  const first = route(task, available);
  if (first === "online") {
    try {
      const value = parse(await invoke<string>("online_generate", { prompt }));
      return { value, online: true, method: "在线 AI" };
    } catch {
      if (task === "image") throw Error("图片分析失败");
    }
  }
  if (available.device && task !== "image") {
    try {
      const value = parse(await invoke<string>("generate_answer", { prompt }));
      return { value, online: false, method: first === "online" ? "在线 AI 不可用，已用设备端 AI" : "设备端 AI" };
    } catch { /* 交回原文或本机提取。 */ }
  }
  return null;
}
