// 服务地址和调用方式随预设带入。首个模型用于新配置，已有配置不自动换模型。
export interface ProviderFormEntry {
  form: "chat" | "responses";
  baseUrl: string;
}

export interface ProviderPreset {
  id: string;
  models: readonly [string, ...string[]];
  /** 显示名（i18n 键，ppreset.<id>.label）；消费端经 t() 解析 */
  label: string;
  /** 支持的形态与对应端点前缀；首项 = 新建卡的默认形态。
   *  形态来源（2026-10 官方文档核实）：OpenAI/方舟/百炼/OpenRouter 同 base 拼
   *  路径后缀；智谱 Responses 独立基址 /api/v1；其余厂商暂只核实到 chat */
  forms: ProviderFormEntry[];
  /** 模型名输入框的占位指引（去哪获取；i18n 键 ppreset.<id>.hint） */
  hint: string;
}

const R = (baseUrl: string): ProviderFormEntry => ({ form: "responses", baseUrl });
const C = (baseUrl: string): ProviderFormEntry => ({ form: "chat", baseUrl });

export const PRESET_PROVIDERS: ProviderPreset[] = [
  {
    id: "openai",
    models: ["gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.4"],
    label: "ppreset.openai.label",
    forms: [R("https://api.openai.com/v1"), C("https://api.openai.com/v1")],
    hint: "ppreset.openai.hint",
  },
  {
    id: "claude",
    models: ["claude-sonnet-4-6", "claude-haiku-4-5"],
    label: "ppreset.claude.label",
    forms: [C("https://api.anthropic.com/v1")],
    hint: "ppreset.claude.hint",
  },
  {
    id: "gemini",
    models: ["gemini-3.8-flash", "gemini-3.5-flash-lite"],
    label: "ppreset.gemini.label",
    forms: [C("https://generativelanguage.googleapis.com/v1beta/openai")],
    hint: "ppreset.gemini.hint",
  },
  {
    id: "deepseek",
    models: ["deepseek-v4-flash", "deepseek-v4-pro"],
    label: "ppreset.deepseek.label",
    forms: [C("https://api.deepseek.com")],
    hint: "ppreset.deepseek.hint",
  },
  {
    id: "doubao",
    models: ["doubao-seed-2-0-lite-260215"],
    label: "ppreset.doubao.label",
    forms: [
      C("https://ark.cn-beijing.volces.com/api/v3"),
      R("https://ark.cn-beijing.volces.com/api/v3"),
    ],
    hint: "ppreset.doubao.hint",
  },
  {
    id: "zhipu",
    models: ["glm-4.7-flash", "glm-5.1"],
    label: "ppreset.zhipu.label",
    forms: [
      C("https://open.bigmodel.cn/api/paas/v4"),
      R("https://open.bigmodel.cn/api/v1"),
    ],
    hint: "ppreset.zhipu.hint",
  },
  {
    id: "kimi",
    models: ["kimi-k2.5"],
    label: "ppreset.kimi.label",
    forms: [C("https://api.moonshot.cn/v1")],
    hint: "ppreset.kimi.hint",
  },
  {
    id: "qwen",
    models: ["qwen-plus", "qwen-flash", "qwen-max"],
    label: "ppreset.qwen.label",
    forms: [
      C("https://dashscope.aliyuncs.com/compatible-mode/v1"),
      R("https://dashscope.aliyuncs.com/compatible-mode/v1"),
    ],
    hint: "ppreset.qwen.hint",
  },
  {
    id: "mimo",
    models: ["mimo-v2-flash"],
    label: "ppreset.mimo.label",
    forms: [C("https://api.xiaomimimo.com/v1")],
    hint: "ppreset.mimo.hint",
  },
  {
    id: "siliconflow",
    models: ["Qwen/Qwen3.5-397B-A17B"],
    label: "ppreset.siliconflow.label",
    forms: [C("https://api.siliconflow.cn/v1")],
    hint: "ppreset.siliconflow.hint",
  },
  {
    id: "xai",
    models: ["grok-4.7", "grok-4.6"],
    label: "ppreset.xai.label",
    forms: [C("https://api.x.ai/v1")],
    hint: "ppreset.xai.hint",
  },
  {
    id: "openrouter",
    models: ["openai/gpt-5.4-mini", "anthropic/claude-sonnet-4.6"],
    label: "ppreset.openrouter.label",
    forms: [
      C("https://openrouter.ai/api/v1"),
      R("https://openrouter.ai/api/v1"),
    ],
    hint: "ppreset.openrouter.hint",
  },
];

/** 按服务地址反查预设与所在形态项（切形态换地址后仍能命中同一预设） */
export function presetByBaseUrl(
  baseUrl: string,
): { preset: ProviderPreset; entry: ProviderFormEntry } | undefined {
  const url = baseUrl.trim().replace(/\/+$/, "");
  for (const preset of PRESET_PROVIDERS) {
    const entry = preset.forms.find((f) => f.baseUrl === url);
    if (entry) return { preset, entry };
  }
  return undefined;
}

/** 取预设某形态的端点项 */
export const formEntryOf = (
  preset: ProviderPreset,
  form: "chat" | "responses",
): ProviderFormEntry | undefined => preset.forms.find((f) => f.form === form);

/** 切换服务时始终新建空密钥，避免把旧密钥送到另一家服务。 */
export function presetConfig(preset: ProviderPreset) {
  return { ...preset.forms[0], model: preset.models[0], apiKey: "" };
}
