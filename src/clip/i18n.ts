// 快捷摘录窗口的静态界面文案双语化（仅更新 DOM 文案，不动用户输入与草稿）。
import { initLocale, onLocaleChange, t } from "../shared/i18n";

const text = (id: string, key: string) => {
  const el = document.getElementById(id);
  if (el) el.textContent = t(key);
};
const setAttr = (id: string, attr: string, key: string) => {
  const el = document.getElementById(id);
  if (el) el.setAttribute(attr, t(key));
};
export function applyClipI18n() {
  document.title = t("clip.docTitle");
  for (const el of document.querySelectorAll<HTMLElement>("label > [data-i18n]")) {
    el.textContent = t(el.dataset.i18n!);
  }
  const compact = document.querySelector("form")?.classList.contains("compact");
  text("heading", compact ? "clip.headingNew" : "clip.headingClip");
  text("more", compact ? "clip.more" : "clip.less");
  const opts = document.querySelector('[aria-controls="clipTools"]');
  if (opts) {
    opts.setAttribute("aria-label", t("clip.optionsAria"));
    opts.setAttribute("title", t("clip.optionsAria"));
  }
  text("customize", "clip.editTemplate");
  text("settings", "clip.aiSettings");
  text("localTitles", "clip.localTitles");
  text("automatic", "clip.autoSettings");
  text("suggest", "clip.suggest");
  setAttr("suggest", "title", "clip.suggestTitle");
  text("stopAI", "clip.stopAI");
  const aiMore = document.querySelector('[aria-controls="aiTools"]');
  if (aiMore) {
    aiMore.setAttribute("aria-label", t("clip.moreOrganize"));
    aiMore.setAttribute("title", t("clip.moreOrganize"));
  }
  text("polish", "clip.polishPreview");
  text("organizeOptions", "clip.organizeOptions");
  text("mediaTools", "clip.mediaTools");
  setAttr("mediaTools", "title", "clip.mediaToolsTitle");
  text("selectionStatus", "clip.selectionStatus");
  setAttr("title", "placeholder", "clip.titlePh");
  setAttr("summary", "placeholder", "clip.summaryPh");
  text("bodyLabel", "clip.bodyLabel");
  text("choose", "clip.addImage");
  text("camera", "clip.camera");
  text("record", "clip.record");
  text("describePhoto", "clip.describePhoto");
  text("recognize", "clip.recognize");
  text("associate", "clip.associate");
  text("removeImage", "clip.removeImage");
  text("unlink", "clip.unlink");
  text("revertMarks", "clip.revertMarks");
  const tagsLabel = document.querySelector('label[for="tags"]');
  if (tagsLabel) tagsLabel.textContent = t("clip.tagsLabel");
  setAttr("tags", "placeholder", "clip.tagsPh");
  const sourceLabel = document.querySelector('label[for="source"]');
  if (sourceLabel) sourceLabel.textContent = t("clip.sourceLabel");
  setAttr("source", "placeholder", "clip.sourcePh");
  const note = document.getElementById("note") as HTMLTextAreaElement | null;
  const thoughtSummary = document.querySelector("#thought summary");
  if (thoughtSummary) thoughtSummary.textContent = t(note?.value.trim() ? "clip.thoughtFilled" : "clip.thought");
  if (note) note.placeholder = t("clip.thoughtPh");
  text("cancel", "clip.close");
  const submit = document.querySelector<HTMLButtonElement>("#saveClip");
  if (submit) {
    submit.textContent = t(submit.dataset.saved === "1" ? "clip.saved"
      : /Mac/.test(navigator.platform) ? "clip.saveMac" : "clip.saveWin");
  }
  const saveMore = document.querySelector('[aria-controls="saveTools"]');
  if (saveMore) {
    saveMore.setAttribute("aria-label", t("clip.moreSave"));
    saveMore.setAttribute("title", t("clip.moreSave"));
  }
  text("saveResearch", "clip.saveResearch");
  const polishTitle = document.querySelector("#polishPreview strong");
  if (polishTitle) polishTitle.textContent = t("clip.polishTitle");
  const keepBtn = document.querySelector('#polishPreview button[value="cancel"]');
  if (keepBtn) keepBtn.textContent = t("clip.keepOriginal");
  const applyBtn = document.querySelector('#polishPreview button[value="apply"]');
  if (applyBtn) applyBtn.textContent = t("clip.applyPolish");
  const tplTitle = document.querySelector("#editor strong");
  if (tplTitle) tplTitle.textContent = t("clip.tplTitle");
  text("deleteTemplate", "clip.tplDelete");
  const tplCancel = document.querySelector('#editor button[value="cancel"]');
  if (tplCancel) tplCancel.textContent = t("clip.tplCancel");
  const tplSave = document.querySelector('#editor button[value="save"]');
  if (tplSave) tplSave.textContent = t("clip.tplSave");
}

export function initClipI18n() {
  applyClipI18n();
  onLocaleChange(applyClipI18n);
  void initLocale();
}
