import type { Settings } from "../shared/types";

// 即时控件只提交自己负责的字段。Anki 的地址和默认卡片类型仍由手动保存控制。
export type InstantField =
  | "actionOrder" | "customActions" | "capsuleShowCount" | "actions" | "smartExtract"
  | "compatApps" | "appBlacklist" | "dict" | "tts" | "vision" | "resultWindowSize"
  | "autoUpdateCheck" | "showDockIcon" | `anki.${keyof Settings["anki"]}`;

export function instantSettings(base: Settings, draft: Settings, fields: InstantField[]): Settings {
  const next = { ...base };
  for (const field of fields) {
    if (field.startsWith("anki.")) {
      const key = field.slice(5) as keyof Settings["anki"];
      next.anki = { ...next.anki, [key]: draft.anki[key] };
    } else {
      Object.assign(next, { [field]: draft[field as keyof Settings] });
    }
  }
  return next;
}

// 独立命令的回执可在一次全量保存期间到达。只合并这段时间实际变化的字段。
export function reconcileSettings(before: Settings, sent: Settings, current: Settings): Settings {
  if (before === current) return sent;
  const next = { ...sent };
  for (const key of ["appearance", "uiLocale", "launchAtLogin"] as const) {
    if (current[key] !== before[key]) Object.assign(next, { [key]: current[key] });
  }
  const added = current.appBlacklist.filter(k => !before.appBlacklist.includes(k) && !sent.appBlacklist.includes(k));
  if (added.length) next.appBlacklist = [...sent.appBlacklist, ...added];
  return next;
}
