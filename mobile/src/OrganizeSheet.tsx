import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { models, route, type Models } from "./modelRoute";
import { Check, Sparkles } from "lucide-react";
import { picture } from "./inbox";
import { Photo } from "./Photo";
import { loadPreferences } from "./Settings";
import { organize } from "./organize";
import { applySuggestion, purposes, usableText, type DraftText } from "./captureAI";
import { appendInsight, insightLabels, isInsight, type CaptureTask, type InsightResult } from "./insights";
import "./organize.css";

const labels = { ...purposes, ...insightLabels };
const hints = {
  index: "根据正文拟一个标题，提取最多三个关键词。已有标签会保留。",
  voice: "清理口头禅和重复，保留原始录音和整理前文字。",
  brief: "概括主要结论，列出支持摘要的原句供核对。",
  tasks: "找出还需要执行的待办原句。不会创建系统提醒。",
  translate: "英文译成简体中文，中文译成英文。译文与原文分开保存。",
};

// 重新绘制单张图，去除 EXIF 和位置数据。预览与发送复用同一份缩小后的 JPEG。
async function thumbnail(file: string | File) {
  const src = typeof file === "string" ? await picture(file) : URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error();
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.82, 0.65, 0.46]) {
      const jpeg = canvas.toDataURL("image/jpeg", q);
      if (jpeg.startsWith("data:image/jpeg;base64,") && jpeg.length <= 2_000_000) return jpeg;
    }
    throw Error();
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(src);
  }
}

type Props = {
  fields: DraftText;
  photos: (string | File)[];
  audio: boolean;
  disabled?: boolean;
  apply: (next: DraftText) => void;
};

export function OrganizeButton(props: Props) {
  const [open, setOpen] = useState(false);
  const enabled = usableText(props.fields.body) || props.photos.length > 0;
  return <>
    <button type="button" className="organize-button" aria-label="AI 整理" disabled={!enabled || props.disabled}
      onClick={() => { (document.activeElement as HTMLElement)?.blur(); setOpen(true); }}>
      <Sparkles size={19} /><span>AI 整理</span>
    </button>
    {open && createPortal(<Sheet {...props} close={() => setOpen(false)} />, document.body)}
  </>;
}

function Sheet({ fields, photos, audio, apply, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [available, setAvailable] = useState<Models>();
  const [online] = useState(() => loadPreferences().online);
  const [work, setWork] = useState<CaptureTask>(!usableText(fields.body) ? "image" : audio ? "voice" : "index");
  const [photo, select] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<InsightResult>();
  const [method, setMethod] = useState("");
  const [useTitle, setTitle] = useState(!fields.title.trim());
  const [useBody, setBody] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const image = work === "image";
  const extra = isInsight(work);
  const target = available && route(work, available);
  const alive = useRef(true);
  const origin = useRef({ fields, photos });
  const changed = fields.body !== origin.current.fields.body || photos.length !== origin.current.photos.length ||
    photos.some((file, i) => file !== origin.current.photos[i]);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    alive.current = true;
    void models(online).then(setAvailable);
    return () => { alive.current = false; };
  }, []);
  function choose(action: CaptureTask) {
    setWork(action);
    setError("");
    setResult(undefined);
  }
  async function run(preview = false) {
    if (busy || changed || !available) return;
    setBusy(true);
    setError("");
    try {
      const jpeg = image ? await thumbnail(photos[photo]) : undefined;
      if (!alive.current) return;
      const generated = await organize(fields.body, work, available, jpeg, preview);
      if (!generated || !alive.current) return;
      setMethod(generated.method);
      setResult(generated.value);
      setSelected(generated.value.tags);
      setTitle(!fields.title.trim());
      setBody(true);
      dialog.current?.scrollTo(0, 0);
    } catch {
      setError(extra ? "未取得可核对的结果，请重试或检查模型设置。原文已保留。" : image ? "图片未能分析，请换一张图片或检查模型是否支持看图。" : "未能生成可用的建议，请稍后重试。原文已保留。");
    } finally {
      setBusy(false);
    }
  }
  const revised = !!result?.body && result.body !== fields.body;
  const applicable = result && (extra ? result.annotation?.trim() : (useTitle && result.title.trim()) || selected.length ||
    (useBody && revised) || result.summary?.trim());
  function accept() {
    if (!result || busy || changed || !applicable) return;
    if (extra) apply(appendInsight(fields, work, result.annotation ?? ""));
    else apply(applySuggestion(fields, { ...result, title: useTitle ? result.title : fields.title,
      tags: selected, body: useBody && revised ? result.body : undefined }));
    close();
  }
  return <dialog className="capture-ai" ref={dialog} aria-label="整理记录" onCancel={close}>
    <header>
      <button onClick={close}>取消</button>
      <b>AI 整理</b>
      <button onClick={accept} disabled={busy || !applicable || changed}>应用</button>
    </header>
    <div className="ai-tasks">
      {(["index", "voice", "image", "brief", "tasks", "translate"] as const).filter(k => k === "image" ? photos.length : usableText(fields.body)).map(k =>
        <button key={k} aria-pressed={work === k} disabled={busy} onClick={() => choose(k)}>{labels[k]}</button>)}
    </div>
    {image && <>
      <div className="ai-photos">{photos.map((file, i) =>
        <button key={i} disabled={busy} aria-label={"第 " + (i + 1) + " 张"} aria-pressed={i === photo}
          onClick={() => { select(i); choose("image"); }}><Photo file={file} /></button>)}</div>
      <p>只发送选中的一张缩略图。说明会标注为 AI 生成，保存在摘要中。</p>
    </>}
    {!image && !result && <>
      <p>{hints[work]}</p>
      <div className="ai-source">{fields.body.slice(0, 240)}{fields.body.length > 240 && "…"}</div>
      {fields.body.length > 4500 && <small>模型最多处理开头 4500 个字，其余原文保留。</small>}
    </>}
    {result && <div className="ai-review">
      <small>{method} · 核对后点「应用」，保存记录时生效。</small>
      {extra && (result.noTasks
        ? <p role="status">没有找到明确、尚未完成的待办。</p>
        : <>
          <label className="ai-caption">{labels[work]}结果
            <textarea aria-label="整理结果" value={result.annotation ?? ""}
              onChange={e => setResult({ ...result, annotation: e.target.value })} />
          </label>
          <small>应用后追加到摘要，保留原文和已有摘要。</small>
          {!!result.evidence?.length && <details open>
            <summary>核对原句</summary>
            {result.evidence.map(q => <div className="ai-source" key={q}>{q}</div>)}
          </details>}
        </>)}
      {!extra && <>
      <label><input type="checkbox" checked={useTitle} onChange={e => setTitle(e.target.checked)} />
        {fields.title ? "替换已有标题" : "使用标题"}</label>
      {fields.title && <small>原标题：{fields.title}</small>}
      <input aria-label="建议标题" type="text" maxLength={200} value={result.title}
        onChange={e => { setResult({ ...result, title: e.target.value }); setTitle(true); }} />
      <b>建议标签</b>
      <div className="ai-tags">{result.tags.map(tag =>
        <button key={tag} aria-pressed={selected.includes(tag)}
          onClick={() => setSelected(selected.includes(tag) ? selected.filter(t => t !== tag) : [...selected, tag])}>
          {selected.includes(tag) && <Check size={14} />}{tag}</button>)}
        {!result.tags.length && <small>没有合适的标签</small>}</div>
      {work === "voice" && (revised ? <>
        <label><input type="checkbox" checked={useBody} onChange={e => setBody(e.target.checked)} />使用整理后的转写</label>
        <div className="ai-source">{result.body}</div>
        <details><summary>对照原文</summary><div className="ai-source">{fields.body}</div></details>
      </> : <small>未找到可安全修改的句子，保留原转写。</small>)}
      {image && <label className="ai-caption">图片说明
        <textarea aria-label="图片说明" value={result.summary} onChange={e => setResult({ ...result, summary: e.target.value })} /></label>}
      </>}
    </div>}
    {changed ? <p role="alert">草稿有变化，请退出后重新整理。</p> : error && <p role="alert">{error}</p>}
    {busy ? <p role="status">正在整理…</p> : !changed && <div className="ai-options">
      {target === "online" && <small>{(extra || work === "index") ? "将正文直接发送给已配置的在线 AI。" : image
        ? "将选中的缩略图直接发送给已配置的在线 AI。"
        : "仅将转写文字发送给已配置的在线 AI，原始录音留在本机。"}</small>}
      {target && target !== "unavailable" && <button className="ai-primary" onClick={() => void run()}>
        {work === "index" && target === "online" ? "用在线 AI 生成标题和标签" : extra ? (target === "online" ? "用在线 AI " : "用设备端 AI ") + labels[work]
          : target === "online" ? (image ? "用在线 AI 看图" : "用在线 AI 整理转写")
          : target === "device" ? "用设备端 AI 整理" : "在本机提取"}</button>}
      {target === "local" && <small>设备端 AI 不可用。本机可截取标题、提取关键词和清理部分口头禅。</small>}
      {target === "unavailable" && <p>{online
        ? image ? "尚未配置在线 AI。可在下方临时填写，或在「AI 设置」中保存支持看图的模型。"
          : "本机模型不可用。可在下方临时填写在线服务，或在「AI 设置」中保存模型。"
        : "请先在设置中打开「使用在线 AI」。"}</p>}
      {online && available && (work !== "index" || available.policy?.index) &&
        <button className={target === "unavailable" ? "ai-primary" : ""} onClick={() => void run(true)}>
          {image ? "预览并让 AI 看图" : "预览并用在线 AI 整理"}</button>}
    </div>}
  </dialog>;
}
