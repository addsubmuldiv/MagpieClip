// 授权页（仅 macOS）：辅助功能/输入监控/屏幕录制三项状态展示与授权入口 + 取词健康自检。
// 挂载开始轮询 capture_status，三项权限和取词检查全就绪即停。
// 曾并入通用页底部，2026-11-17 恢复为独立子菜单（无页级标题，卡片直接开场）
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, useLocale } from "../../shared/i18n";

export default function PermsPage() {
  useLocale(); // 界面语言变化时重渲染（文案经 t() 取词）
  const [granted, setGranted] = useState<boolean | null>(null);
  const [listenAccess, setListenAccess] = useState<boolean | null>(null);
  const [axServiceOk, setAxServiceOk] = useState<boolean | null>(null);
  const [screenAccess, setScreenAccess] = useState<boolean | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    const poll = () => {
      invoke<{
        granted: boolean;
        axServiceOk: boolean;
        listenEventAccess: boolean;
        screenCaptureAccess: boolean;
      }>("capture_status")
        .then((s) => {
          if (stop) return;
          setGranted(s.granted);
          setAxServiceOk(s.axServiceOk);
          setListenAccess(s.listenEventAccess);
          setScreenAccess(s.screenCaptureAccess);
          if (s.granted && s.axServiceOk && s.listenEventAccess && s.screenCaptureAccess) return;
          timer = window.setTimeout(poll, 2000);
        })
        .catch(() => undefined);
    };
    poll();
    return () => {
      stop = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  // 未授权时后端跳过检查，不能把兼容字段 axServiceOk=false 当成服务异常。
  const check = granted === false
    ? { label: t("perms.pending"), hint: t("perms.selfCheckPending"), tone: "" }
    : granted === null || axServiceOk === null
      ? { label: t("perms.checking"), hint: t("perms.selfCheckSub"), tone: "" }
      : axServiceOk
        ? { label: t("perms.ok"), hint: t("perms.selfCheckSub"), tone: "ok" }
        : { label: t("perms.bad"), hint: t("perms.selfCheckFailed"), tone: "bad" };

  return (
          <>
            <div className="card">
              <div className="row-between">
                <div>
                  <div className="row-title">{t("perms.accessibility")}</div>
                  <div className="row-sub">
                    {granted === false
                      ? t("perms.accessibilityMissing")
                      : t("perms.accessibilityDesc")}
                  </div>
                </div>
                <span className={`pill ${granted ? "ok" : granted === false ? "bad" : ""}`}>
                  {granted === null ? t("perms.checking") : granted ? t("perms.granted") : t("perms.notGranted")}
                </span>
              </div>
              {granted === false && (
                <div className="card-foot">
                  <button
                    className="btn primary"
                    onClick={() =>
                      invoke<boolean>("prompt_accessibility")
                        .then((grantedNow) => {
                          if (!grantedNow)
                            invoke("open_accessibility_settings").catch(() => undefined);
                        })
                        .catch(() =>
                          invoke("open_accessibility_settings").catch(() => undefined),
                        )
                    }
                  >
                    {t("perms.grantCapture")}
                  </button>
                </div>
              )}
              <div className="row-between sep">
                <div>
                  <div className="row-title">{t("perms.inputMonitoring")}</div>
                  <div className="row-sub">
                    {listenAccess === false
                      ? t("perms.inputMissing")
                      : t("perms.inputDesc")}
                  </div>
                </div>
                <span className={`pill ${listenAccess ? "ok" : listenAccess === false ? "bad" : ""}`}>
                  {listenAccess === null ? t("perms.checking") : listenAccess ? t("perms.granted") : t("perms.notGranted")}
                </span>
              </div>
              {listenAccess === false && (
                <div className="card-foot">
                  <button
                    className="btn primary"
                    onClick={() => invoke<boolean>("request_listen_access").catch(() => undefined)}
                  >
                    {t("perms.grantInput")}
                  </button>
                </div>
              )}
              <div className="row-between sep">
                <div>
                  <div className="row-title">{t("perms.screen")}</div>
                  <div className="row-sub">
                    {screenAccess === false
                      ? t("perms.screenMissing")
                      : t("perms.screenDesc")}
                  </div>
                </div>
                <span className={`pill ${screenAccess ? "ok" : screenAccess === false ? "bad" : ""}`}>
                  {screenAccess === null ? t("perms.checking") : screenAccess ? t("perms.granted") : t("perms.notGranted")}
                </span>
              </div>
              {screenAccess === false && (
                <div className="card-foot">
                  <button
                    className="btn primary"
                    onClick={() =>
                      invoke<boolean>("request_screen_capture_access").catch(() => undefined)
                    }
                  >
                    {t("perms.grantScreen")}
                  </button>
                </div>
              )}
              <div className="row-between sep">
                <div>
                  <div className="row-title">{t("perms.selfCheck")}</div>
                  <div className="row-sub">{check.hint}</div>
                </div>
                <span className={`pill ${check.tone}`}>{check.label}</span>
              </div>
            </div>
    </>
  );
}
