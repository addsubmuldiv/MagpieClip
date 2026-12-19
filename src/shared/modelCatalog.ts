// 目录不保证标注用途。只过滤明确的非文本系列，保留未知的新模型和手动输入。
const otherTasks = /(?:^|[-_.:/])(?:embeddings?|rerank(?:er)?|whisper|tts|stt|audio|speech|transcribe|realtime|moderation|image(?:gen)?|imagen|dall-e|sora|video|veo|music|vocoder|asr)(?:$|[-_.:/\d])/i;
export function textModels(ids: string[]) {
  return [...new Set(ids.filter(id => typeof id === "string" && id.trim() && !otherTasks.test(id)))];
}

export const day = 86400000;
export function readCatalog(raw: string | null, scope: string, now = Date.now()) {
  try {
    const data = JSON.parse(raw || "null");
    if (data?.scope !== scope || !Array.isArray(data.ids) || !Number.isFinite(data.at) || data.at > now) return;
    const ids = textModels(data.ids);
    if (ids.length) return { ids, remaining: Math.max(0, data.at + day - now) };
  } catch { /* 本地记录损坏时重新获取 */ }
}
