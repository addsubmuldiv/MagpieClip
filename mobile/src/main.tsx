import { askResearch, reports, resumeResearch, collectReports } from "./research";
import { queueResearch } from "../../src/shared/DeepResearch";
import { OrganizeButton } from "./OrganizeSheet";
import { feedback, tap } from "./haptics";
import { useCallback, useLayoutEffect, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Camera, Mic, ScanText, ImagePlus, Link2, LockKeyhole } from "lucide-react";
import { Recordings, stopPlayback } from "./Recordings";
import { RichBody, type BodyHandle } from "./RichBody";
import { ProjectPicker } from "./ProjectPicker";
import { Library } from "./Library";
import { invoke } from "@tauri-apps/api/core";
import { quickKey, storeDraft, readDraft, readPhotos, writePhotos, type QuickDraft } from "./LocalDraft";
import { type FailedCapture, choosePhotos, identifier, onIndexed, quickEntry, refresh, save, type Entry } from "./inbox";
import "./style.css";
import "./library.css";
import "./richMobile.css";

function metadata(saved?: QuickDraft) {
  return { title: saved?.title ?? "", tags: saved?.tags ?? "", summary: saved?.summary ?? "",
    magpieProjects: saved?.magpieProjects, projectTitle: saved?.projectTitle, magpieOriginal: saved?.magpieOriginal ?? "" };
}

function App() {
  const [meta, setMeta] = useState(metadata());
  useEffect(() => {
    const check = () => { void resumeResearch(); };
    check();
    const timer = setInterval(() => { if (!document.hidden) void collectReports(); }, 20000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);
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
  const keyboardRequest = useRef(0);
  const [body, setBody] = useState("");
  const [source, setSource] = useState("");
  const [audio, setAudio] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [discard, setDiscard] = useState(false);
  const input = useRef<BodyHandle>(null);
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
        // 如果结束进程恰好发生在原生端提交后，不再把已入库的记录当成草稿。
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
        setMeta(metadata(saved));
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
        setMeta(metadata(saved));
        setResumeDraft(true);
        setFiles(await readPhotos(saved.id).catch(() => []));
        setProblem("暂时无法确认是否已保存，请先检查记录和图片。");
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
        ? { ...draft.current, ...meta, body, source, audio, count: files.length }
        : undefined;
    setSafeText(storeDraft(quickKey, next));
    setResumeDraft(!!next);
  }, [body, source, audio, files, editing, hydrating, meta]);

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
      setIssue("暂时无法打开知识库");
    } finally {
      setReady(true);
    }
  }, []);
  // 首次聚焦时只检查屏幕键盘是否已出现。
  useEffect(() => {
    const field = input.current?.input;
    if (!editing || !typing || !field || document.activeElement !== field) return;
    const request = ++keyboardRequest.current;
    const viewport = window.visualViewport;
    const visible = () => !!viewport && window.innerHeight - viewport.height > 120;
    const controller = new AbortController();
    const { signal } = controller;
    function cancel() {
      controller.abort();
      window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => {
      if (visible() || document.hidden || document.activeElement !== field) return cancel();
      void invoke("check_quick_keyboard", { request }).catch(cancel);
    }, 650);
    window.addEventListener(
      "magpie-keyboard",
      (event) => {
        const detail = (event as CustomEvent).detail;
        if (detail.request !== request || visible() || document.hidden || document.activeElement !== field)
          return;
        cancel();
        field.blur();
        field.focus({ preventScroll: true });
      },
      { signal },
    );
    // 不抢走用户的光标、打断中文组词或在关闭页面后重新弹出键盘。
    for (const name of ["keydown", "compositionstart", "beforeinput", "visibilitychange"]) {
      document.addEventListener(name, cancel, { capture: true, signal });
    }
    document.addEventListener("pointerdown", cancel, { capture: true, signal });
    viewport?.addEventListener(
      "resize",
      () => {
        if (visible()) cancel();
      },
      { signal },
    );
    return cancel;
  }, [editing, typing]);

  const begin = useCallback(
    (focus = true) => {
      if (hydrating) {
        quickRequested.current = 1;
        return;
      }
      if (!draft.current.id) draft.current = { id: identifier(), created: new Date().toISOString() };
      // iOS 只允许在手势回调中直接唤出键盘。
      if (!focus) {
        setTyping(false);
        return setEditing(true);
      }
      flushSync(() => setEditing(true));
      input.current?.focus(true);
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
    input.current?.input.blur();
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
    input.current?.input.blur();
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
          if (open === 3) window.dispatchEvent(new Event("magpie-projects"));
          else if (open === 2) void voice();
          else if (open) begin();
        })
        .catch(() => {});
      void reload();
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    const stopIndexingUpdates = onIndexed((note, previous) => {
      setRecords(rows => rows.map(row => row.id === note.id && row.version === previous ? note : row));
    });
    const refreshRecords=()=>void reload();
    window.addEventListener("magpie-records-changed",refreshRecords);
    window.addEventListener("magpie-quick", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
      stopIndexingUpdates();
      window.removeEventListener("magpie-records-changed",refreshRecords);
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
    setMeta(metadata());
    setProblem("");
    setDiscard(false);
    setEditing(false);
  }
  async function pickImages(source: "album" | "files" | "camera" = "album") {
    if (busy.current || hydrating) return;
    if (files.length >= 8) {
      begin(false);
      setProblem("已有 8 张图片，请先移除一张。");
      return;
    }
    busy.current = true;
    input.current?.input.blur();
    setProcessing(source === "camera" ? "正在拍照…" : "正在选图…");
    try {
      const photos = await choosePhotos(source, 8 - files.length);
      if (photos.length) {
        if (!editing) flushSync(() => begin(false));
        setProblem("");
        input.current?.insert(photos);
      }
    } catch (error) {
      begin(false);
      if (source === "camera") {
        setProblem(typeof error === "string" ? error : "未能拍照，请重试或从相册选图。");
      } else {
        setProblem("未能载入图片，请确认每张不超过 40 MB，合计不超过 8 张。");
      }
    } finally {
      setProcessing("");
      busy.current = false;
    }
  }
  const valid = !!(body.trim() || source.trim() || files.length || audio.length);
  async function submit() {
    if (!valid || busy.current) return;
    busy.current = true;
    setSaving(true);
    setProblem("");
    const link = source.trim() || (/^https?:\/\/\S+$/i.test(body.trim()) ? body.trim() : "");
    try {
      const job = await askResearch(draft.current.id, body.trim() || link);
      if (job === null) return;
      const done = await save(
        { ...draft.current, ...meta, body, source: link, audio, count: files.length, note: "" },
        files,
      );
      if (done) void feedback("success");
      clear();
      setGeneration((i) => i + 1);
      setNotice(done ? "已存本机" : "已收进本机，等待导入");
      if (job && done) {
        try {
          queueResearch(job);
          setNotice("已保存，正在后台研究");
          if (job.scope) void collectReports();
          else void reports.run();
        } catch { setNotice("已保存，未能安排研究，请检查本机空间"); }
      }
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
      {editing && (
        <main
          className="editor"
          onFocus={(event) => setTyping(event.target.matches("textarea,input,[contenteditable=true]"))}
          onBlur={() => setTyping(false)}
          onMouseDown={(event) => {
            // 在 click 到达前保持工具栏位置，避免收键盘时按钮移到手指下方。
            if (typing && (event.target as Element).closest("button")) event.preventDefault();
          }}
          onClickCapture={(event) => {
            if (typing && (event.target as Element).closest("button") && !(event.target as Element).closest(".mobile-rich")) {
              (document.activeElement as HTMLElement)?.blur();
            }
          }}
        >
          <header>
            <button disabled={locked} onClick={() => (valid ? setDiscard(true) : clear())}>
              取消
            </button>
            <button className="editor-title" type="button" aria-label="快速记录" aria-description="轻点收起键盘"
              onClick={() => (document.activeElement as HTMLElement)?.blur()}>
              快速记录
              <small>
                <LockKeyhole size={13} />
                {processing ||
                  (photoState === "saving"
                    ? "正在暂存图片…"
                    : valid && safeText && photoState === "ready"
                      ? "草稿仅存本机"
                      : "仅存本机")}
              </small>
            </button>
            <button className="done" disabled={!valid || locked} onClick={submit}>
              {saving ? "保存中" : "保存"}
            </button>
          </header>
          <ProjectPicker disabled={locked} ids={meta.magpieProjects} title={meta.projectTitle}
            choose={(magpieProjects,projectTitle)=>setMeta(old=>({...old,magpieProjects,projectTitle}))}/>
          {(meta.title || meta.tags || meta.summary || meta.magpieOriginal) && (
            <details className="ai-applied">
              <summary>{meta.title || "整理结果"} · 编辑</summary>
              <input aria-label="标题" value={meta.title} placeholder="标题" onChange={e => setMeta({ ...meta, title: e.target.value })} />
              <input aria-label="标签" value={meta.tags} placeholder="标签，用逗号分隔" onChange={e => setMeta({ ...meta, tags: e.target.value })} />
              {meta.summary && <p>{meta.summary}</p>}
              {meta.magpieOriginal && <details><summary>整理前的转写</summary><p>{meta.magpieOriginal}</p></details>}
            </details>
          )}
          <Recordings
            files={audio}
            disabled={locked}
            remove={(name) => {
              setAudio((old) => old.filter((file) => file !== name));
              void invoke("drop_audio", { name }).catch(() => setProblem("未能清除本机暂存的录音。"));
            }}
          />
          <RichBody
            ref={input}
            disabled={locked}
            label="记录内容"
            placeholder={audio.length ? "校对转写或补充文字…" : "记下此刻的想法…"}
            value={body}
            photos={files}
            onChange={setBody}
            onPhotos={next => {
              if (files.some((file, i) => file !== next[i])) draft.current.id = identifier();
              replacePhotos(next as File[]);
            }}
            error={setProblem}
          />
          {files.length > 0 && (
            <button className="ocr-action" disabled={locked} onClick={tap(recognize)}>
              <ScanText size={18} /> 提取图片文字
            </button>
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
            <button disabled={locked} onClick={tap(() => pickImages("files"))}>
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
            <button aria-label="拍照" disabled={locked} onClick={tap(() => pickImages("camera"))}>
              <Camera size={20} />
              <span>拍照</span>
            </button>
            <button aria-label="选图" disabled={locked} onClick={tap(() => pickImages())}>
              <ImagePlus size={20} />
              <span>相册</span>
            </button>
            <OrganizeButton fields={{ ...meta, body }} photos={files} audio={!!audio.length} disabled={locked}
              apply={next => {
                setMeta({ ...meta, title: next.title, tags: next.tags, summary: next.summary, magpieOriginal: next.magpieOriginal || "" });
                setBody(next.body);
                void feedback("selection");
              }} />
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
          projectRemoved={id=>{
            if(meta.magpieProjects?.includes(id)){
              const next={...meta,magpieProjects:[],projectTitle:undefined};
              setMeta(next);
              const saved=readDraft<QuickDraft>(quickKey);
              if(saved?.id===draft.current.id)storeDraft(quickKey,{...saved,...next});
            }
            void reload();
          }}
          hydrating={hydrating}
          notice={notice}
          expanded={expanded}
          reload={reload}
          onUpdate={(note) => setRecords((prev) => prev.map((n) => (n.id === note.id ? note : n)))}
          record={() => {
            begin();
            void feedback();
          }}
          voice={voice}
          camera={() => pickImages("camera")}
          album={() => void pickImages()}
        />
      </div>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
