import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { richEditor } from "../../src/shared/richEditor";
import { richText } from "../../src/shared/richText.js";
import { picture, type Entry } from "./inbox";
import { Modal } from "../../src/shared/Modal";
import { feedback } from "./haptics";

// 撤销可能重新用到已经删去的图片，等这一轮编辑结束再释放地址。
function photoCache(scope?:string) {
  const local = new Map<string, File>();
  const remote = new Map<string, Promise<string>>();
  let closed = false;
  function register(file: string | File) {
    if (typeof file === "string") return file;
    const key = URL.createObjectURL(file);
    local.set(key, file);
    return key;
  }
  function image(key: string, alt = "正文图片") {
    const img = new Image();
    img.alt = alt || "正文图片";
    if (local.has(key) || key.startsWith("data:")) img.src = key;
    else {
      if (!remote.has(key)) remote.set(key, picture(key, scope));
      remote.get(key)!.then(url => {
        if (!closed) img.src = url;
      }).catch(() => { img.alt = "图片暂时无法载入"; });
    }
    return img;
  }
  function resolve(key:string, originals:string[]) {
    // 粘贴网页中的内嵌图也要成为随记录同步的附件。
    if (key.startsWith("data:") && !originals.includes(key) && !local.has(key)) {
      const [header, data] = key.split(",");
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      local.set(key, new File([bytes], "image", {type:header.slice(5,-7)}));
    }
    return local.get(key) ?? key;
  }
  function dispose() {
    closed = true;
    for (const key of local.keys()) if (key.startsWith("blob:")) URL.revokeObjectURL(key);
    for (const url of remote.values()) void url.then(src => URL.revokeObjectURL(src)).catch(() => {});
  }
  return { register, image, resolve, dispose };
}

export type BodyHandle = {
  input: HTMLElement;
  insert: (files: File[]) => void;
  focus: (end?: boolean) => void;
};
type Props = {
  value: string;
  photos: (string | File)[];
  label: string;
  placeholder: string;
  disabled: boolean;
  onChange: (body: string) => void;
  onPhotos: (photos: (string | File)[]) => void;
  error: (message: string) => void;
};

export const RichBody = forwardRef<BodyHandle, Props>(function RichBody(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const instance = useRef<{
    editor: ReturnType<typeof richEditor>;
    source: HTMLTextAreaElement;
    insert: BodyHandle["insert"];
  } | null>(null);

  // 输入法组词期间不能用 React 重建 DOM 或重放选区。只有语音、OCR、整理等外部修改才回填。
  useLayoutEffect(() => {
    const cache = photoCache();
    const source = document.createElement("textarea");
    source.value = props.value;
    const files = props.photos.map(cache.register);
    const originals = [...files];
    function insert(batch: File[]) {
      if (!batch.length) return;
      if (files.length + batch.length > 8) return latest.current.error("每条最多 8 张图片。");
      if (batch.some(file => !file.size || file.size > 40 * 1024 * 1024))
        return latest.current.error("请选择不超过 40 MB 的图片。");
      editor.insert(batch.map(cache.register), true);
    }
    const editor = richEditor(host.current!, source, {
      label: props.label, touch: true, files, image: cache.image, attach: insert,
      error: message => latest.current.error(message),
    });
    let previous = [...files];
    source.oninput = () => {
      const current = latest.current;
      current.onChange(source.value);
      if (files.length !== previous.length || files.some((file,i) => previous[i] !== file)) {
        previous = [...files];
        current.onPhotos(files.map(key => cache.resolve(key, originals)));
      }
    };
    // 从相册返回或在图片下继续输入时，键盘可能晚于光标出现。只在正文变矮时
    // 滚动编辑区本身，保留当前选区，也不打断用户主动向上翻看。
    const field = editor.dom;
    let height = field.clientHeight;
    const resizing = new ResizeObserver(() => {
      const previousHeight = height;
      height = field.clientHeight;
      if (height >= previousHeight || document.activeElement !== field) return;
      const selection = window.getSelection();
      if (!selection?.isCollapsed || !selection.rangeCount || !field.contains(selection.focusNode)) return;
      const caret = selection.getRangeAt(0).getBoundingClientRect();
      if (!caret.height) return;
      const bounds = field.getBoundingClientRect();
      if (caret.bottom > bounds.bottom - 8) field.scrollTop += caret.bottom - bounds.bottom + 8;
    });
    resizing.observe(field);
    instance.current = { editor, source, insert };
    return () => {
      resizing.disconnect();
      instance.current = null;
      editor.destroy();
      cache.dispose();
    };
  }, []);
  useImperativeHandle(ref, () => {
    const { editor, insert } = instance.current!;
    return { input: editor.dom, focus: editor.focus, insert };
  }, []);
  useLayoutEffect(() => {
    const { editor, source } = instance.current!;
    host.current!.inert = props.disabled;
    host.current!.style.setProperty("--prompt", JSON.stringify(props.placeholder));
    if (source.value !== props.value) {
      source.value = props.value;
      editor.sync();
    }
  }, [props.value, props.disabled, props.placeholder]);
  return <div className="mobile-rich">
    <div ref={host} className="rich-editor" />
    <div className="image-tools" onMouseDown={e => e.preventDefault()}>
      <button type="button" disabled={props.disabled} onClick={() => instance.current?.editor.adjustPicture(-1)}>上移</button>
      <button type="button" disabled={props.disabled} onClick={() => instance.current?.editor.adjustPicture(1)}>下移</button>
      <button type="button" disabled={props.disabled} onClick={() => instance.current?.editor.adjustPicture(0)}>移除图片</button>
    </div>
  </div>;
});

const noImages:string[]=[];
export function RichArticle({ note, quote="", onlyLink=false, scope }: {
  note: Pick<Entry,"body"> & Partial<Pick<Entry,"images">>; quote?: string; onlyLink?: boolean; scope?:string;
}) {
  const [large,view]=useState<string>(),[zoom,scale]=useState(false);
  const host = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = host.current!;
    const cache = photoCache(scope);
    const used = new Set<number>();
    function photo(key:string,alt?:string){
      const image=cache.image(key,alt);
      image.tabIndex=0;
      image.setAttribute("role","button");
      image.onclick=e=>{
        e.preventDefault();e.stopPropagation();
        if(!image.naturalWidth)return;
        void feedback();
        scale(false);view(image.src);
      };
      image.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();image.click();}};
      return image;
    }
    richText(root, onlyLink ? "" : note.body, {
      files: note.images??noImages, used, photo,
      open: url => void invoke("source_action", {url, action:"open"}).catch(() => {}),
    });
    note.images?.forEach((file,i) => { if (!used.has(i)) root.append(photo(file)); });
    if (quote) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const chunks:Text[] = [];
      while (walker.nextNode()) chunks.push(walker.currentNode as Text);
      let offset = root.textContent?.indexOf(quote) ?? -1;
      if (offset >= 0) {
        for (const text of chunks) {
          const start = Math.max(0, offset), end = Math.min(text.length, offset + quote.length);
          offset -= text.length;
          if (start >= end) continue;
          const range = new Range();
          range.setStart(text,start);
          range.setEnd(text,end);
          const mark = document.createElement("mark");
          mark.className = "citation";
          range.surroundContents(mark);
        }
        root.querySelector(".citation")?.scrollIntoView({block:"center"});
      }
    }
    return () => { root.replaceChildren(); cache.dispose(); };
  }, [note.body, note.images, onlyLink, quote, scope]);
  return <><article ref={host} />
    {large&&<Modal className="deep-panel reader-photo" title="查看图片" onClose={()=>view(undefined)}>
      <button className={zoom?"enlarged":""} aria-label={zoom?"缩小图片":"放大图片"}
        onClick={()=>{void feedback("selection");scale(!zoom);}}><img alt="原图" src={large}/></button>
    </Modal>}
  </>;
}
