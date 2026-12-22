// 知识库外壳静态界面文案双语化：只更新按钮前导文本节点，保留 <small> 计数徽标与动态状态。
import { initLocale, onLocaleChange, t } from "../shared/i18n";

const byId = (id) => document.getElementById(id);

export function applyLibraryI18n() {
  document.title = t("lib.docTitle");
  for (const label of document.querySelectorAll("nav [data-i18n]")) {
    label.textContent = t(label.dataset.i18n);
  }
  const reload = byId("reload");
  if (reload) reload.title = t("lib.reloadTitle");
  const addTopic = byId("addTopic");
  if (addTopic) {
    addTopic.title = t("lib.nav.newProject");
    addTopic.setAttribute("aria-label", t("lib.nav.newProject"));
  }
  const addFolder = byId("addFolder");
  if (addFolder) {
    addFolder.title = t("lib.nav.newFolder");
    addFolder.setAttribute("aria-label", t("lib.nav.newFolder"));
  }
  const manage = byId("manage");
  if (manage) {
    manage.title = t("lib.nav.manageTags");
    manage.setAttribute("aria-label", t("lib.nav.manageTags"));
  }
  const tagQuery = byId("tagQuery");
  if (tagQuery) {
    tagQuery.placeholder = t("lib.nav.findTag");
    tagQuery.setAttribute("aria-label", t("lib.nav.findTag"));
  }
  const syncBtn = byId("sync");
  if (syncBtn && !syncBtn.disabled) syncBtn.textContent = t("lib.nav.sync");
  const nasSpan = document.querySelector("#nasAccount span");
  if (nasSpan) nasSpan.textContent = t(nasSpan.dataset.key || "lib.nav.nasLogin");
  const query = byId("query");
  if (query) query.placeholder = t("lib.searchPh");
  const layout = byId("layout");
  if (layout) {
    for (const opt of layout.options) {
      if (["list", "cards", "table"].includes(opt.value)) opt.textContent = t(`lib.layout.${opt.value}`);
    }
  }
}

export function initLibraryI18n(onChange) {
  applyLibraryI18n();
  onLocaleChange(() => {
    applyLibraryI18n();
    onChange?.();
  });
  void initLocale();
}
