// 模型服务页：服务卡（名称/地址/密钥/模型/接口形态）+ 预设 chips 添加 + 默认项/删除。
import { useState } from "react";
import {
  formEntryOf,
  presetConfig,
  PRESET_PROVIDERS,
  presetByBaseUrl,
  type ProviderPreset,
} from "../../shared/providerPresets";
import { Confirm } from "../../shared/Modal";
import { toast } from "../../shared/toast";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import type { Provider } from "../../shared/types";
import type { PageProps } from "./types";
import { t, useLocale } from "../../shared/i18n";

const NEW_PROVIDER = (): Provider => ({
  id: `p${Date.now()}`,
  name: t("model.newProviderName"),
  baseUrl: "",
  apiKey: "",
  model: "",
  form: "chat",
});

export default function ModelPage({ settings, patch, save, saved }: PageProps) {
  useLocale(); // 界面语言变化时重渲染（文案经 t() 取词）
  const [providerOpen, setProviderOpen] = useState<string | null>(null);
  // 「添加服务」预设 chips 面板（与翻译页同款内联交互）
  const [manual, setManual] = useState<Set<string>>(new Set());
  const first = settings.providers[0];
  // 初次设置时沿用出厂空卡的 ID，已有账号和用户自定义内容均保留。
  const placeholder = settings.providers.length === 1 && first.id === "p1" &&
    first.name === "DeepSeek" && first.baseUrl === "https://api.deepseek.com" &&
    first.model === "deepseek-chat" && !first.apiKey && !first.thinking && first.form === "chat";
  const [provPickerOpen, setProvPickerOpen] = useState(placeholder || !first);
  /** 待删除条目的确认框（模型服务）：确认走 Modal
   *  （confirm() 在 WKWebView 里恒为 false，用它等于删不掉） */
  const [confirmDelProvider, setConfirmDelProvider] = useState<string | null>(null);

  const patchProvider = (id: string, p: Partial<Provider>) => {
    patch((s) => ({ providers: s.providers.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
  };
  // 添加模型服务：预设（预填名称/地址/形态/候选模型，只差密钥）或自定义（手填全项）。
  // 不置灰已添加预设——同一家开两个号是合理需求
  const addProvider = (preset?: ProviderPreset) => {
    const p = NEW_PROVIDER();
    if (preset) Object.assign(p, presetConfig(preset), { name: t(preset.label) });
    if (placeholder) {
      p.id = first.id;
      setManual(new Set());
    }
    const current = settings.providers.find(x => x.id === settings.defaultProviderId);
    patch({
      providers: placeholder ? [p] : [...settings.providers, p],
      defaultProviderId: current && !placeholder ? current.id : p.id,
    });
    setProviderOpen(p.id);
    setProvPickerOpen(false);
  };
  const removeProvider = (id: string) => {
    if (!settings) return;
    const rest = settings.providers.filter((x) => x.id !== id);
    patch({
      providers: rest,
      defaultProviderId:
        settings.defaultProviderId === id ? rest[0].id : settings.defaultProviderId,
    });
    setConfirmDelProvider(null);
  };

  return (
          <>
            {/* 无页级标题：左栏导航已标明页面，说明行直接开场 */}
            <p className="page-hint">
              {t("model.hint")}
            </p>

            <div className="prov-add">
              {!placeholder && first && <button className="btn" onClick={() => setProvPickerOpen((v) => !v)}>
                <Plus size={13} strokeWidth={2} />{" "}
                {provPickerOpen ? t("common.collapse") : t("common.addService")}
              </button>}
              {/* 内联 chips 面板（与翻译页同款交互）：选预设即预填地址/形态/候选模型，
                  点自定义保留手填全项；不置灰已添加项——同一家开两个号是合理需求 */}
              {(placeholder || !first || provPickerOpen) && (
                <div className="svc-chips">
                  {PRESET_PROVIDERS.map((ps) => (
                    <button key={ps.id} className="svc-chip" onClick={() => addProvider(ps)}>
                      {t(ps.label)}
                    </button>
                  ))}
                  <button className="svc-chip" onClick={() => addProvider()}>
                    {t("common.custom")}
                  </button>
                </div>
              )}
            </div>

            {!placeholder && settings.providers.map((p) => {
              const open = providerOpen === p.id;
              // 按地址反查预设（含所在形态项）：命中则给占位指引并决定形态切换是否露出；
              // 改过地址即不再命中
              const hit = presetByBaseUrl(p.baseUrl);
              const preset = hit?.preset;
              const suggested = !manual.has(p.id) && preset?.models.includes(p.model);
              return (
                <div className="card" key={p.id}>
                  {/* 折叠卡头：名称 + 模型 + 默认标记，点击展开编辑（与 Prompt 页同形态） */}
                  <div className="prompt-head" onClick={() => setProviderOpen(open ? null : p.id)}>
                    <div className="row-title">
                      {p.name || t("model.unnamedSvc")}
                      <span className="action-desc">{p.model || t("model.noModel")}</span>
                      {settings.defaultProviderId === p.id && (
                        <span className="tag ai">{t("common.default")}</span>
                      )}
                    </div>
                    {/* 不持 onClick：点把手冒泡到卡片头统一切换（与 Prompt 页同约定） */}
                    <button
                      className={`svc-chev ${open ? "open" : ""}`}
                      title={open ? t("common.collapse") : t("common.expandEdit")}
                    >
                      <ChevronDown size={13} strokeWidth={2} />
                    </button>
                  </div>
                  <div className={`svc-body ${open ? "open" : ""}`}>
                    <div>
                      <div className="grid">
                        <div className="field">
                          <span>{t("model.fModel")}</span>
                          {preset && (
                            <select className="model-choice" aria-label={t("model.fModel")}
                              value={suggested ? p.model : ""}
                              onChange={(e) => {
                                const model = e.target.value;
                                setManual(prev => {
                                  const next = new Set(prev);
                                  if (model) next.delete(p.id);
                                  else next.add(p.id);
                                  return next;
                                });
                                patchProvider(p.id, { model });
                              }}>
                              {preset.models.map(model => <option key={model}>{model}</option>)}
                              <option value="">{t("model.manual")}</option>
                            </select>
                          )}
                          {!suggested && (
                            <input aria-label={t("model.manual")} value={p.model}
                              placeholder={preset ? t(preset.hint) : ""}
                              onChange={(e) => patchProvider(p.id, { model: e.target.value })} />
                          )}
                        </div>
                        <label className="field">
                          <span>{t("model.fApiKey")}</span>
                          <input
                            type="password"
                            value={p.apiKey}
                            autoComplete="off" spellCheck={false}
                            onChange={(e) => patchProvider(p.id, { apiKey: e.target.value })}
                          />
                        </label>
                      </div>
                      <details className="model-advanced" open={preset ? undefined : true}>
                        <summary>{t("model.advanced")}</summary>
                        <div className="grid">
                          <label className="field">
                            <span>{t("model.fName")}</span>
                            <input value={p.name} onChange={(e) => patchProvider(p.id, { name: e.target.value })} />
                          </label>
                          <div className="field">
                            <span>{t("model.fForm")}</span>
                            <div style={{ display: "flex", gap: 14, marginTop: 6 }}>
                              {(["chat", "responses"] as const).map((f) => (
                                <label key={f} className="radio sm">
                                  <input
                                    type="radio"
                                    name={`form-${p.id}`}
                                    checked={(p.form ?? "chat") === f}
                                    onChange={() => {
                                      const next = preset ? formEntryOf(preset, f) : undefined;
                                      patchProvider(
                                        p.id,
                                        next ? { form: f, baseUrl: next.baseUrl } : { form: f },
                                      );
                                    }}
                                  />
                                  {f === "chat" ? t("model.formChat") : "Responses"}
                                </label>
                              ))}
                            </div>
                          </div>
                          <label className="field wide">
                            <span>{t("model.fBaseUrl")}</span>
                            <input value={p.baseUrl} onChange={(e) => patchProvider(p.id, { baseUrl: e.target.value })} />
                          </label>
                        </div>
                        <div className="row-between" style={{ marginTop: 10 }}>
                          <div>
                            <div className="row-title">{t("model.thinking")}</div>
                            <div className="row-sub">{t("model.thinkingSub")}</div>
                          </div>
                          <label className="switch">
                            <input
                              type="checkbox"
                              checked={!!p.thinking}
                              onChange={(e) => patchProvider(p.id, { thinking: e.target.checked })}
                            />
                            <span className="knob" />
                          </label>
                        </div>
                      </details>
                      <div className="card-foot">
                        <label className="radio">
                          <input
                            type="radio"
                            name="defaultProvider"
                            checked={settings.defaultProviderId === p.id}
                            onChange={() => patch({ defaultProviderId: p.id })}
                          />
                          {t("model.setAsDefault")}
                        </label>
                        <button
                          className="row-del"
                          title={t("model.delSvcTitle")}
                          aria-label={t("model.delSvcTitle")}
                          onClick={() => {
                            if (settings.providers.length <= 1) {
                              toast(t("model.keepOne"), "err");
                              return;
                            }
                            setConfirmDelProvider(p.id);
                          }}
                        >
                          <Trash2 size={13} strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            {!placeholder && first && <div className="save-bar">
              <button className="btn primary" onClick={save}>
                {saved ? t("common.saved") : t("common.saveChanges")}
              </button>
            </div>}

            {confirmDelProvider &&
              (() => {
                const p = settings.providers.find((x) => x.id === confirmDelProvider);
                if (!p) return null;
                return (
                  <Confirm
                    title={t("model.delConfirmTitle")}
                    text={t("model.delSvcText", {
                      name: p.name || t("model.unnamedSvc"),
                    })}
                    onCancel={() => setConfirmDelProvider(null)}
                    onConfirm={() => removeProvider(confirmDelProvider)}
                  />
                );
              })()}
    </>
  );
}
