import { splitTags } from "./format";

// 普通按钮展开一组操作，保留原生 Tab、Enter 与表单提交行为。Esc 仅关闭当前展开项。
export function bindActions(form: HTMLFormElement) {
  let current: HTMLButtonElement | undefined;
  function close(restore = false) {
    if (!current) return;
    const trigger = current;
    current = undefined;
    trigger.setAttribute("aria-expanded", "false");
    document.getElementById(trigger.getAttribute("aria-controls")!)!.hidden = true;
    if (restore) trigger.focus();
  }
  for (const trigger of form.querySelectorAll<HTMLButtonElement>(".disclose")) {
    const panel = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    trigger.onclick = () => {
      const open = panel.hidden;
      close();
      if (!open) return;
      current = trigger;
      trigger.setAttribute("aria-expanded", "true");
      panel.hidden = false;
      panel.querySelector<HTMLButtonElement>("button:enabled")?.focus();
    };
    panel.addEventListener("click", () => close(true), true);
  }
  function dismiss(event: Event) {
    if (current && !current.parentElement!.contains(event.target as Node)) close();
  }
  document.addEventListener("pointerdown", dismiss);
  document.addEventListener("focusin", dismiss);
  form.addEventListener("keydown", event => {
    if (current && event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  });
  form.addEventListener("submit", () => close());
}

// 草稿和保存都读取完整值，未敲回车的最后一个标签也不能丢。手动删除走同一条 input 链路，
// 使自动暂存、去重检查和阻止迟到的 AI 结果覆盖手填内容的逻辑照常生效。
export function tagEditor(input: HTMLInputElement, list: HTMLElement) {
  let tags: string[] = [];
  function render() {
    list.replaceChildren();
    for (const tag of tags) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = tag + " ×";
      remove.title = "移除标签「" + tag + "」";
      remove.setAttribute("aria-label", remove.title);
      remove.onclick = () => {
        tags = tags.filter(item => item !== tag);
        render();
        input.focus();
        input.dispatchEvent(new Event("input", {bubbles:true}));
      };
      list.append(remove);
    }
    input.placeholder = tags.length ? "添加标签" : "输入标签，回车或逗号分隔";
  }
  function value() {
    return splitTags([...tags, input.value].join("，")).join("，");
  }
  function set(raw: string) {
    tags = splitTags(raw);
    input.value = "";
    render();
  }
  function acceptSeparator() {
    if (/[,，、]$/.test(input.value)) set(value());
  }
  input.addEventListener("input", event => {
    if (!(event as InputEvent).isComposing) acceptSeparator();
  });
  input.addEventListener("compositionend", acceptSeparator);
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.metaKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      set(value());
    }
  });
  return {value, set};
}
