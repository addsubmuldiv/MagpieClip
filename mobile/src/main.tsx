import { feedback, tap } from "./haptics";
import { useCallback, useLayoutEffect, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Camera, Mic, ScanText, ImagePlus, Link2, LockKeyhole, X } from "lucide-react";
import { Recordings, stopPlayback } from "./Recordings";
import { Photo } from "./Photo";
import { Library } from "./Library";
import { invoke } from "@tauri-apps/api/core";
import { quickKey, storeDraft, readDraft, readPhotos, writePhotos, type QuickDraft } from "./LocalDraft";
import { type FailedCapture, identifier, quickEntry, refresh, save, type Entry } from "./inbox";
import "./style.css";
import "./library.css";

function App() {
  const [records, setRecords] = useState<Entry[]>([]);
  const [ready, setReady] = useState(false);
  const [failures, setFailures] = useState<FailedCapture[]>([]);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const full = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [editing, setEditing] = useState(false);
  const [typing, setTyping] = useState(false);
  const [body, setBody] = useState("");
  const [source, setSource] = useState("");
  const [audio, setAudio] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [discard, setDiscard] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const draft = useRef({ id: "", created: "" });
  const [resumeDraft, setResumeDraft] = useState(false);
  const [hydrating, setHydrating] = useState(() => !!readDraft(quickKey));
  const [safeText, setSafeText] = useState(true);
  const [photoState, setPhotoState] = useState<"ready" | "saving" | "failed">("ready");
  const photoGeneration = useRef(0);
  const quickRequested = useRef(0);
  const [processing, setProcessing] = useState("");
  const locked = saving || !!processing;
  useEffect(() => {
    const old = readDraft<QuickDraft>(quickKey);
    if (!old) return;
    async function restore(saved: QuickDraft) {
      try {
        // 如果结束进程恰好发生在原生端提交后，不再把已收件记录当成草稿。
        if (await invoke<boolean>("submitted", { id: saved.id })) {
          for (const name of saved.audio ?? []) void invoke("drop_audio", { name }).catch(() => {});
          storeDraft(quickKey);
          void writePhotos("", []).catch(() => {});
          return;
        }
        draft.current = { id: saved.id, created: saved.created };
        setAudio(saved.audio ?? []);
        setBody(saved.body);
        setSource(saved.source);
        setResumeDraft(true);
        if (saved.count) {
          const restored = await readPhotos(saved.id).catch(() => []);
          setFiles(restored);
          if (restored.length !== saved.count) setProblem("草稿图片未能完整恢复，请重新选图。");
        }
      } catch {
        draft.current = { id: saved.id, created: saved.created };
        setAudio(saved.audio ?? []);
        setBody(saved.body);
        setSource(saved.source);
        setResumeDraft(true);
        setFiles(await readPhotos(saved.id).catch(() => []));
        setProblem("暂时不能核对收件状态，请先检查记录和图片。");
      } finally {
        setHydrating(false);
      }
    }
    void restore(old);
  }, []);
  useLayoutEffect(() => {
    if (!editing || hydrating) return;
    const next =
      body || source || audio.length || files.length
        ? { ...draft.current, body, source, audio, count: files.length }
        : undefined;
    setSafeText(storeDraft(quickKey, next));
    setResumeDraft(!!next);
  }, [body, source, audio, files, editing, hydrating]);

  function replacePhotos(next: File[]) {
    setFiles(next);
    const token = ++photoGeneration.current;
    setPhotoState("saving");
    void writePhotos(draft.current.id, next)
      .then(() => {
        if (token === photoGeneration.current) setPhotoState("ready");
      })
      .catch(() => {
        if (token === photoGeneration.current) setPhotoState("failed");
      });
  }

  const reload = useCallback(async (all = full.current) => {
    if (all) full.current = true;
    try {
      const { entries, failed } = await refresh(all);
      setRecords((prev) =>
        prev.length === entries.length && prev.every((n, i) => n.version === entries[i].version)
          ? prev
          : entries,
      );
      if (all) setExpanded(true);
      setFailures(failed);
      setIssue(failed.length ? "有 " + failed.length + " 条记录未导入" : "");
      return entries;
    } catch {
      setIssue("暂时无法打开收件箱");
    } finally {
      setReady(true);
    }
  }, []);
  const begin = useCallback(
    (focus = true) => {
      if (hydrating) {
        quickRequested.current = 1;
        return;
      }
      if (!draft.current.id) draft.current = { id: identifier(), created: new Date().toISOString() };
      // iOS 只允许在手势回调中直接唤出键盘。
      setTyping(focus);
      if (!focus) return setEditing(true);
      flushSync(() => setEditing(true));
      input.current?.focus();
    },
    [hydrating],
  );
  const voice = useCallback(async () => {
    if (busy.current) return;
    if (hydrating) {
      quickRequested.current = 2;
      return;
    }
    begin(false);
    input.current?.blur();
    if (audio.length >= 8) return setProblem("每条记录最多保留 8 段录音，请先保存。");
    busy.current = true;
    setProcessing("转写中…");
    setProblem("");
    try {
      await stopPlayback();
      const result = await invoke<{ text: string; file: string } | null>("voice_capture", { file: false });
      if (!result) {
        if (!editing) setEditing(false);
        return;
      }
      if (audio.includes(result.file)) return setProblem("这段录音已在草稿中。");
      setAudio((old) => [...old, result.file]);
      const text = result.text;
      if (text.trim()) setBody((old) => [old, text.trim()].filter(Boolean).join("\n"));
    } catch {
      setProblem("未能加入录音，请检查可用空间后重试。");
    } finally {
      busy.current = false;
      setProcessing("");
    }
  }, [begin, hydrating, audio, editing]);

  async function recognize() {
    if (busy.current) return;
    busy.current = true;
    input.current?.blur();
    setProblem("");
    let missed = 0;
    try {
      for (const [i, file] of files.entries()) {
        setProcessing("识别 " + (i + 1) + "/" + files.length);
        try {
          const text = (await invoke<string>("recognize_text", await file.arrayBuffer())).trim();
          if (text) setBody((old) => [old, text].filter(Boolean).join("\n"));
          else missed++;
        } catch {
          missed++;
        }
      }
      if (missed) setProblem(missed + " 张图片未能提取文字，仍可保存图片。");
    } finally {
      busy.current = false;
      setProcessing("");
    }
  }
  useEffect(() => {
    if (!hydrating && quickRequested.current) {
      const kind = quickRequested.current;
      quickRequested.current = 0;
      if (kind === 2) void voice();
      else begin();
    }
  }, [hydrating, begin, voice]);
  useEffect(() => {
    function resume() {
      if (document.hidden) return;
      quickEntry()
        .then((open) => {
          if (open === 2) void voice();
          else if (open) begin();
        })
        .catch(() => {});
      void reload();
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("magpie-quick", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("magpie-quick", resume);
    };
  }, [reload, begin, voice]);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    // WKWebView 聚焦靠下的输入框时还会平移可见区域，单独跟随高度会把返回键移出屏幕。
    const resize = () => {
      const style = document.documentElement.style;
      document.documentElement.classList.toggle(
        "keyboard",
        viewport.height < 590 || window.innerHeight - viewport.height > 120,
      );
      style.setProperty("--viewport", viewport.height + "px");
      style.setProperty("--viewport-top", Math.max(0, viewport.offsetTop) + "px");
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(""), 2200);
    return () => clearTimeout(timeout);
  }, [notice]);

  function clear() {
    ++photoGeneration.current;
    storeDraft(quickKey);
    if (files.length) void writePhotos("", []).catch(() => {});
    setResumeDraft(false);
    setSafeText(true);
    setPhotoState("ready");
    draft.current = { id: "", created: "" };
    for (const name of audio) void invoke("drop_audio", { name }).catch(() => {});
    setAudio([]);
    setFiles([]);
    setBody("");
    setSource("");
    setProblem("");
    setDiscard(false);
    setEditing(false);
  }
  async function pickImages(fromFiles = false) {
    if (busy.current || hydrating) return;
    if (files.length >= 8) {
      begin(false);
      setProblem("已有 8 张图片，请先移除一张。");
      return;
    }
    busy.current = true;
    input.current?.blur();
    setProcessing("正在选图…");
    try {
      const types = await invoke<string[]>("pick_images", { fromFiles, limit: 8 - files.length });
      const photos: File[] = [];
      for (const type of types) {
        const data = await invoke<ArrayBuffer>("picked_image", { index: photos.length });
        photos.push(new File([data], "image-" + photos.length, { type }));
      }
      add(photos);
    } catch {
      begin(false);
      setProblem("未能载入图片，请确认每张不超过 40 MB，合计不超过 8 张。");
    } finally {
      await invoke("clear_picked").catch(() => {});
      setProcessing("");
      busy.current = false;
    }
  }
  function add(list: FileList | File[] | null) {
    const next = Array.from(list || []);
    if (!next.length) return;
    begin(false);
    if (files.length + next.length > 8) return setProblem("一次最多选 8 张图片");
    if (next.some((f) => !f.size || f.size > 40 * 1024 * 1024)) return setProblem("请选择不超过 40 MB 的图片");
    setProblem("");
    replacePhotos([...files, ...next]);
  }
  const valid = !!(body.trim() || source.trim() || files.length || audio.length);
  async function submit() {
    if (!valid || busy.current) return;
    busy.current = true;
    setSaving(true);
    setProblem("");
    const link = source.trim() || (/^https?:\/\/\S+$/i.test(body.trim()) ? body.trim() : "");
    try {
      const done = await save(
        { ...draft.current, body, source: link, audio, count: files.length, note: "", title: "" },
        files,
      );
      if (done) void feedback("success");
      clear();
      setGeneration((i) => i + 1);
      setNotice(done ? "已存本机" : "已收进本机，等待导入");
      await reload();
    } catch {
      setProblem("保存未确认，请检查录音、图片和本机空间后重试");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <input
        hidden
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => {
          add(e.target.files);
          e.target.value = "";
        }}
      />
      {editing && (
        <main
          className="editor"
          data-typing={typing}
          onFocus={(event) => setTyping(event.target.matches("textarea,input"))}
          onBlur={() => setTyping(false)}
          onClickCapture={(event) => {
            if (!(event.target as HTMLElement).matches("textarea,input")) setTyping(false);
          }}
        >
          <header>
            <button disabled={locked} onClick={() => (valid ? setDiscard(true) : clear())}>
              取消
            </button>
            <b>
              快速记录{" "}
              <small>
                <LockKeyhole size={13} />
                {processing ||
                  (photoState === "saving"
                    ? "正在暂存图片…"
                    : valid && safeText && photoState === "ready"
                      ? "草稿仅存本机"
                      : "仅存本机")}
              </small>
            </b>
            <button className="done" disabled={!valid || locked} onClick={submit}>
              {saving ? "保存中" : "保存"}
            </button>
          </header>
          <Recordings
            files={audio}
            disabled={locked}
            remove={(name) => {
              setAudio((old) => old.filter((file) => file !== name));
              void invoke("drop_audio", { name }).catch(() => setProblem("未能清除本机暂存的录音。"));
            }}
          />
          <textarea
            ref={input}
            disabled={locked}
            placeholder={audio.length ? "校对转写或补充文字…" : "记下此刻的想法…"}
            aria-label="记录内容"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          {files.length > 0 && (
            <div className="photos">
              <div className="previews">
                {files.map((file, i) => (
                  <div key={i}>
                    <Photo file={file} />
                    <button
                      aria-label="移除图片"
                      disabled={locked}
                      onClick={() => {
                        draft.current.id = identifier();
                        replacePhotos(files.filter((_, j) => j !== i));
                      }}
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))}
              </div>
              <button className="ocr-action" disabled={locked} onClick={tap(recognize)}>
                <ScanText size={18} />
                提取图片文字
              </button>
            </div>
          )}
          <div className="source">
            <Link2 size={17} />
            <input
              type="url"
              value={source}
              disabled={locked}
              placeholder="添加来源链接"
              onChange={(e) => setSource(e.target.value)}
            />
            <button disabled={locked} onClick={tap(() => pickImages(true))}>
              从文件选图
            </button>
          </div>
          {!safeText && <p role="alert">未能暂存草稿，请保存后再离开。</p>}
          {photoState === "failed" && <p role="alert">未能暂存图片，请保存后再离开。</p>}
          {problem && <p role="alert">{problem}</p>}
          <footer>
            <button aria-label="语音记录" disabled={locked} onClick={tap(voice)}>
              <Mic size={20} />
              <span>语音</span>
            </button>
            <button aria-label="拍照" disabled={locked} onClick={tap(() => camera.current?.click())}>
              <Camera size={20} />
              <span>拍照</span>
            </button>
            <button aria-label="选图" disabled={locked} onClick={tap(() => pickImages())}>
              <ImagePlus size={20} />
              <span>相册</span>
            </button>
          </footer>
          {discard && (
            <div className="backdrop">
              <section className="leave-menu" role="alertdialog" aria-modal="true" aria-label="放弃记录">
                <h3>要保留这条草稿吗？</h3>
                <button
                  disabled={!safeText || photoState !== "ready"}
                  onClick={() => {
                    setDiscard(false);
                    setEditing(false);
                  }}
                >
                  保留草稿
                </button>
                <button onClick={() => setDiscard(false)}>继续记录</button>
                <button className="danger" onClick={clear}>
                  放弃
                </button>
              </section>
            </div>
          )}
        </main>
      )}
      <div hidden={editing}>
        <Library
          key={generation}
          records={records}
          ready={ready}
          issue={issue}
          failures={failures}
          hasDraft={resumeDraft}
          hydrating={hydrating}
          notice={notice}
          expanded={expanded}
          reload={reload}
          onUpdate={(note) => setRecords((prev) => prev.map((n) => (n.id === note.id ? note : n)))}
          record={tap(() => begin())}
          voice={voice}
          camera={() => camera.current?.click()}
          album={() => void pickImages()}
        />
      </div>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
