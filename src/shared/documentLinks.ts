export interface DocumentLink { name: string; title: string; created: string }
export function validLink(value: unknown): value is DocumentLink {
  if (!value || typeof value !== "object") return false;
  const doc = value as DocumentLink;
  return typeof doc.name === "string" && /^(local|nas):.+\.md$/i.test(doc.name) &&
    typeof doc.created === "string" && typeof doc.title === "string";
}

const filename = (name: string) => name.slice(Math.max(name.lastIndexOf("/"), name.indexOf(":")) + 1);

// 优先按原位置和创建时间匹配。跨库移动或重命名父目录后，只接受唯一的同名同时间候选。
export function resolveDocument<T extends DocumentLink & {trash?: unknown; replica?: string}>(
  link: DocumentLink | undefined, rows: T[],
): T | undefined {
  if (!validLink(link)) return;
  const matches = rows.filter(row => !row.trash && row.created === link.created &&
    filename(row.name) === filename(link.name));
  const direct = matches.find(row => row.name === link.name || row.replica === link.name);
  if (direct) return direct;
  if (link.created && matches.length === 1) return matches[0];
}

export function chooseDocument(load: () => Promise<{docs: DocumentLink[]; partial: boolean}>, apply: (doc: DocumentLink) => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "document-picker";
  dialog.setAttribute("aria-label", "关联已有文档");
  const heading = document.createElement("strong");
  heading.textContent = "关联已有文档";
  const input = document.createElement("input");
  input.type = "search";
  input.placeholder = "搜索标题、文件名或文件夹";
  input.setAttribute("aria-label", input.placeholder);
  const status = document.createElement("small");
  status.textContent = "正在读取文档…";
  const list = document.createElement("div");
  const cancel = document.createElement("button");
  cancel.textContent = "取消";
  cancel.onclick = () => dialog.close();
  dialog.append(heading, input, status, list, cancel);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  input.focus();
  load().then(({docs, partial}) => {
    if (!dialog.open) return;
    docs.sort((a,b) => b.created.localeCompare(a.created) || a.title.localeCompare(b.title, "zh-CN"));
    function render() {
      const query = input.value.trim().toLowerCase();
      const matches = docs.filter(doc => (doc.title + " " + doc.name).toLowerCase().includes(query));
      status.textContent = (partial ? "部分文档暂时不可用。 " : "") +
        (matches.length ? "选择文档后可双向查看，原文内容不变。" : "没有匹配的文档");
      list.replaceChildren();
      function more(start: number) {
        for (const doc of matches.slice(start, start + 50)) {
          const button = document.createElement("button");
          const path = document.createElement("small");
          path.textContent = doc.name.replace(/^local:/, "本地 / ").replace(/^nas:/, "NAS / ");
          button.textContent = doc.title;
          button.append(path);
          button.onclick = () => {
            dialog.close();
            apply({name:doc.name, title:doc.title, created:doc.created});
          };
          list.append(button);
        }
        if (matches.length > start + 50) {
          const next = document.createElement("button");
          next.textContent = "显示更多";
          next.onclick = () => { next.remove(); more(start + 50); };
          list.append(next);
        }
      }
      more(0);
    }
    input.oninput = render;
    render();
  }).catch(error => { status.textContent = String(error); });
}
