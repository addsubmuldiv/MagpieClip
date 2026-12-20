import { reports, collectReports } from "./research";
import { RichArticle, RichBody, type BodyHandle } from "./RichBody";
import { OrganizeButton } from "./OrganizeSheet";
import { usePushPage } from "./navigation";
import { feedback, tap } from "./haptics";
import { useState, useEffect, useMemo, useLayoutEffect, useRef } from "react";
import { ArrowLeft, Bookmark, Star, Sparkles, PencilLine } from "lucide-react";
import { flushSync } from "react-dom";
import { editFields, editChanges, keptImages, type EditFields } from "./edits";
import { choosePhotos, identifier, onIndexed, update, type Entry, type PhotoSource } from "./inbox";
import { SourceActions, webSource } from "./SourceActions";
import { readDraft, storeDraft, readPhotos, writePhotos } from "./LocalDraft";
import { readableLine } from "./personalFeed.js";
import { Recordings } from "./Recordings";

type DraftMedia = { kept: number[]; count: number; token: string };

export function Detail({
  note,
  quote,
  back,
  save,
  ask,
}: {
  note: Entry;
  quote: string;
  back: () => void;
  save: (note: Entry) => void;
  ask: () => void;
}) {
  const draftKey = "magpie.mobile.edit.v1." + note.id;
  const original = useMemo(() => editFields(note), [note]);
  const [restored] = useState(() => {
    const d = readDraft<Partial<EditFields> & { version: string; media?: DraftMedia }>(draftKey);
    if (d?.version !== note.memoryVersion) return;
    // 兼容旧草稿。旧版会连同没改过的自动标题和正文一起存下。
    const { version, media, ...fields } = d;
    if (fields.title === note.title) delete fields.title;
    if (fields.body === note.body) delete fields.body;
    return { fields: { ...original, ...fields }, media };
  });
  const [edit, setEdit] = useState(!!restored);
  const [fields, setFields] = useState(restored?.fields ?? original);
  const bodyInput = useRef<BodyHandle>(null);
  const thoughtInput = useRef<HTMLTextAreaElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [protectedDraft, protect] = useState(true);
  const [media, setMedia] = useState(restored?.media);
  const [photos, setPhotos] = useState<(string | File)[]>(() =>
    restored?.media ? restored.media.kept.map(i => note.images[i]) : note.images);
  const [loading, setLoading] = useState(!!restored?.media?.count);
  const [missing, setMissing] = useState(false);
  const [writing, setWriting] = useState(false);
  const [mediaSafe, setMediaSafe] = useState(true);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = saving || picking || loading;
  const [error, setError] = useState("");
  const dirty = edit && (!!media ||
    (Object.keys(original) as (keyof EditFields)[]).some(key => fields[key] !== original[key]));
  const onlyLink = !!webSource(note.source) && note.body.trim() === note.source;
  const generation = useRef(0);
  useEffect(() => {
    const saved = restored?.media;
    if (!saved?.count) return;
    let disposed = false;
    void readPhotos(saved.token, draftKey).catch(() => []).then(files => {
      if (disposed) return;
      if (files.length === saved.count) setPhotos(old => [...old, ...files]);
      else {
        setMissing(true);
        setError("未能恢复草稿图片。请返回并重新打开记录，或放弃这次修改。");
      }
      setLoading(false);
    });
    return () => { disposed = true; };
  }, [draftKey, restored]);
  function replacePhotos(next: (string | File)[]) {
    setPhotos(next);
    const kept = keptImages(note, next);
    const added = next.filter((file): file is File => typeof file !== "string");
    const token = identifier();
    setMedia(added.length || kept.length !== note.images.length ? { kept, count: added.length, token } : undefined);
    const current = ++generation.current;
    setWriting(true);
    void writePhotos(token, added, draftKey).then(() => {
      if (current === generation.current) setMediaSafe(true);
    }).catch(() => {
      if (current === generation.current) setMediaSafe(false);
    }).finally(() => {
      if (current === generation.current) setWriting(false);
    });
  }
  function clearDraft() {
    storeDraft(draftKey);
    generation.current++;
    setWriting(false);
    setMediaSafe(true);
    setMedia(undefined);
    if (media || writing) void writePhotos("", [], draftKey).catch(() => {});
  }
  useLayoutEffect(() => {
    if (edit && !loading && !missing)
      protect(storeDraft(draftKey, dirty ? { version: note.memoryVersion, ...fields, media } : undefined));
  }, [edit, draftKey, dirty, note.memoryVersion, fields, media, loading, missing]);
  async function pick(source: PhotoSource) {
    if (busy || missing) return;
    if (photos.length >= 8) return setError("已有 8 张图片，请先移除一张。");
    setError("");
    setPicking(true);
    bodyInput.current?.input.blur();
    try {
      bodyInput.current?.insert(await choosePhotos(source, 8 - photos.length));
    } catch (error) {
      setError(typeof error === "string" ? error : "未能载入图片，请重新选择。");
    } finally {
      setPicking(false);
    }
  }
  useLayoutEffect(() => onIndexed((next, previous) => {
    if (edit || busy || next.id !== note.id || previous !== note.version) return;
    setFields(editFields(next));
    save(next);
  }), [note, busy, edit, save]);
  async function change(changes: Parameters<typeof update>[1], close = false) {
    if (busy) return;
    setSaving(true);
    setError("");
    try {
      const next = await update(note, changes, edit && media ? photos : undefined);
      if (edit) {
        clearDraft();
        setFields(editFields(next));
        page.current?.scrollTo(0, 0);
      }
      void feedback(edit ? "success" : "selection");
      save(next);
      setEdit(false);
      if (close) dismissAfterSave();
    } catch {
      setError("未能保存，请检查记录是否已在其他设备上更新。修改仍在这里。");
      page.current?.scrollTo(0, 0);
    } finally {
      setSaving(false);
    }
  }
  function submit(close = false) {
    if (busy || missing) return;
    setLeaving(false);
    try {
      const changes = editChanges(note, fields, photos.length);
      if (dirty && (media || Object.keys(changes).length)) return void change(changes, close);
      clearDraft();
      setFields(original);
      setEdit(false);
      setError("");
      if (close) dismissAfterSave();
    } catch (e) {
      setError(e instanceof Error ? e.message : "请检查填写的内容。");
      page.current?.scrollTo(0, 0);
    }
  }
  function startEdit(target: typeof bodyInput | typeof thoughtInput = bodyInput) {
    flushSync(() => {
      setPhotos(note.images);
      setEdit(true);
      setError("");
    });
    page.current?.scrollTo(0, 0);
    if (target === bodyInput) {
      const field = bodyInput.current?.input;
      if (field) bodyInput.current?.focus(field.scrollHeight <= field.clientHeight + 1);
      return;
    }
    const field = thoughtInput.current;
    if (!field) return;
    // 短记录默认接着写，长文保持在开头，避免打开编辑页时跳到底部。
    if (field.scrollHeight <= field.clientHeight + 1)
      field.setSelectionRange(field.value.length, field.value.length);
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  }
  function bind(name: keyof EditFields) {
    return {
      value: fields[name],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setFields({ ...fields, [name]: e.currentTarget.value });
        setError("");
      },
    };
  }
  const saved = useRef(false);
  const { page, dismiss: exit } = usePushPage(back, () => {
    if (saved.current) return true;
    if (busy || leaving) return false;
    if (dirty) {
      (document.activeElement as HTMLElement)?.blur();
      setLeaving(true);
      return false;
    }
    return true;
  });
  function dismissAfterSave() {
    saved.current = true;
    exit();
  }
  return (
    <main className="detail overlay" ref={page} data-edit-id={edit ? note.id : undefined}>
      <header>
        <button disabled={busy} onClick={exit}>
          <ArrowLeft size={20} />
          返回
        </button>
        {edit ? (
          <button className="edit-done" disabled={busy || missing} onClick={() => submit()}>
            {saving ? "保存中" : "保存"}
          </button>
        ) : (
          <div className="tools">
            <button
              disabled={busy || edit}
              aria-label="收藏"
              aria-pressed={note.favorite}
              onClick={() => change({ favorite: !note.favorite })}
            >
              <Star fill={note.favorite ? "currentColor" : "none"} size={21} />
            </button>
            <button
              disabled={busy || edit}
              aria-label="稍后读"
              aria-pressed={note.later}
              onClick={() => change({ later: !note.later })}
            >
              <Bookmark fill={note.later ? "currentColor" : "none"} size={21} />
            </button>
            <button
              disabled={busy}
              aria-label="编辑资料"
              onClick={() => {
                startEdit();
                void feedback();
              }}
            >
              <PencilLine size={21} />
            </button>
          </div>
        )}
      </header>
      <small>
        {note.date.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })} ·{" "}
        <span>
          {loading ? "正在恢复图片…" : picking ? "正在选图…" : saving
            ? "正在保存…"
            : dirty
              ? protectedDraft && mediaSafe && !writing && !missing
                ? "草稿已暂存，尚未保存修改"
                : "尚未保存，请勿退出"
              : "已存本机"}
        </span>
      </small>
      {!edit && note.title !== note.source && readableLine(note.title) !== readableLine(note.body.trim().split("\n")[0]) && (
        <h2>{readableLine(note.title)}</h2>
      )}
      <Recordings files={note.audio} correct={edit ? undefined : () => startEdit()} disabled={busy} />
      {error && <p role="alert">{error}</p>}
      {edit ? (
        <>
          <form
            className="meta"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <fieldset disabled={busy || missing}>
              <div className="insert-tools">
                <button type="button" onClick={() => pick("camera")}>拍照</button>
                <button type="button" onClick={() => pick("album")}>相册</button>
                <button type="button" onClick={() => pick("files")}>从文件选图</button>
                <OrganizeButton fields={fields} photos={photos} audio={!!note.audio.length} disabled={busy}
                  apply={next => setFields({ ...fields, ...next, magpieOriginal: next.magpieOriginal ?? "" })} />
              </div>
              {!loading && !missing && <RichBody
                ref={bodyInput} label={note.audio.length ? "校对转写" : "正文"}
                placeholder={note.audio.length ? "按原录音补充或修改文字" : "补充正文…"}
                photos={photos} disabled={busy} value={fields.body}
                onChange={body => { setFields(old => ({...old, body})); setError(""); }}
                onPhotos={replacePhotos} error={setError}
              />}
              <label>
                标题
                <input aria-label="标题" placeholder="留空使用正文首行" {...bind("title")} />
              </label>
              <label>
                我的想法
                <textarea
                  ref={thoughtInput}
                  aria-label="我的想法"
                  placeholder="补充你的想法…"
                  {...bind("thought")}
                />
              </label>
              <label>
                标签
                <input aria-label="标签" placeholder="用逗号分隔多个标签" {...bind("tags")} />
              </label>
              <label>
                来源
                <input
                  aria-label="来源"
                  inputMode="url"
                  autoCapitalize="none"
                  placeholder="网址或来源名称"
                  {...bind("source")}
                />
              </label>
              {(fields.summary || note.summary) && (
                <label>
                  摘要
                  <textarea aria-label="摘要" {...bind("summary")} />
                </label>
              )}
            </fieldset>
          </form>
        </>
      ) : (
        <>
          {!!note.tags.length && <p className="tags">{note.tags.map((t) => "#" + t).join("  ")}</p>}
          {note.summary && <section className="note-summary"><RichArticle note={{body:note.summary}} /></section>}
          {note.magpieOriginal && <details className="ai-applied">
            <summary>整理前的转写</summary><p>{note.magpieOriginal}</p>
          </details>}
          {note.thought && <blockquote><RichArticle note={{body:note.thought}} /></blockquote>}
          {onlyLink && <SourceActions source={note.source} only />}
          {(!onlyLink || !!note.images.length) && <RichArticle note={note} quote={quote} onlyLink={onlyLink} />}
          {note.source && !onlyLink && <SourceActions source={note.source} only={false} />}
          <div className="actions">
            {note.magpieId && note.body.trim() && <button className="soft" disabled={busy}
              onClick={() => void reports.study(note.magpieId,note.body).then(collectReports)
                .catch(e => setError(String(e).replace(/^Error: /,"")))}>深度研究</button>}
            {onlyLink || !note.body.trim() ? (
              <button className="soft" disabled={busy} onClick={tap(() => startEdit(thoughtInput))}>
                补充想法
              </button>
            ) : (
              <button
                className="soft"
                disabled={busy || !note.body.trim() || note.body.trim() === note.source}
                onClick={tap(ask)}
              >
                <Sparkles size={17} />
                问这条记录
              </button>
            )}
          </div>
        </>
      )}
      {leaving && (
        <div className="backdrop">
          <section role="alertdialog" aria-modal="true" aria-label="保存修改" className="leave-menu">
            <h3>要保存刚才的修改吗？</h3>
            <button disabled={busy || missing} onClick={() => submit(true)}>
              保存并返回
            </button>
            <button onClick={() => setLeaving(false)}>继续编辑</button>
            <button
              className="danger"
              onClick={() => {
                clearDraft();
                dismissAfterSave();
              }}
            >
              放弃修改
            </button>
          </section>
        </div>
      )}
    </main>
  );
}
