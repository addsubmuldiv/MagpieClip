import { usePushPage } from "./navigation";
import { feedback, tap } from "./haptics";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { ArrowLeft, Bookmark, Star, Sparkles, PencilLine, Check, BookOpen } from "lucide-react";
import { split } from "../../src/library/notes.js";
import { update, type Entry } from "./inbox";
import { SourceActions, webSource } from "./SourceActions";
import { readDraft, storeDraft } from "./LocalDraft";
import { Recordings } from "./Recordings";
import { Photo } from "./Photo";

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
  const original = { title: note.title, tags: note.tags.join("，"), thought: note.thought, body: note.body };
  const [restored] = useState(() => {
    const d = readDraft<typeof original & { version: string }>(draftKey);
    return d?.version === note.memoryVersion ? d : undefined;
  });
  const [edit, setEdit] = useState(!!restored);
  const [title, setTitle] = useState(restored?.title ?? original.title);
  const [tags, setTags] = useState(restored?.tags ?? original.tags);
  const [thought, setThought] = useState(restored?.thought ?? original.thought);
  const [body, setBody] = useState(restored?.body ?? original.body);
  const [leaving, setLeaving] = useState(false);
  const [protectedDraft, protect] = useState(true);
  const dirty =
    edit &&
    (title !== original.title ||
      tags !== original.tags ||
      thought !== original.thought ||
      body !== original.body);
  const onlyLink = !!webSource(note.source) && note.body.trim() === note.source;
  useLayoutEffect(() => {
    if (edit)
      protect(
        storeDraft(draftKey, dirty ? { version: note.memoryVersion, title, tags, thought, body } : undefined),
      );
  }, [edit, draftKey, dirty, note.memoryVersion, title, tags, thought, body]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const highlight = useRef<HTMLElement>(null);
  const pos = quote ? note.body.indexOf(quote) : -1;
  useEffect(() => {
    highlight.current?.scrollIntoView({ block: "center" });
  }, [pos]);
  async function change(changes: Parameters<typeof update>[1], close = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await update(note, changes);
      if (edit) {
        storeDraft(draftKey);
        setTitle(next.title);
        setTags(next.tags.join("，"));
        setThought(next.thought);
        setBody(next.body);
      }
      void feedback(edit ? "success" : "selection");
      save(next);
      setEdit(false);
      if (close) dismissAfterSave();
    } catch {
      setError("未能保存，修改仍在这里。请检查本机空间后重试。");
    } finally {
      setBusy(false);
    }
  }
  function submit(close = false) {
    if (!title.trim() || busy) return;
    setLeaving(false);
    if (/^## 摘录\s*$/m.test(thought)) {
      setError("请去掉想法中单独成行的「## 摘录」后再保存。");
      return;
    }
    void change(
      {
        title: title.trim(),
        tags: split(tags),
        thought: thought.trim(),
        ...(note.audio.length ? { body } : {}),
      },
      close,
    );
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
    <main className="detail overlay" ref={page}>
      <header>
        <button disabled={busy} onClick={exit}>
          <ArrowLeft size={20} />
          返回
        </button>
        {edit ? (
          <button className="edit-done" disabled={busy || !title.trim()} onClick={() => submit()}>
            {busy ? "保存中" : "保存"}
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
                void feedback();
                setEdit(true);
                setError("");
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
          {busy
            ? "正在保存…"
            : dirty
              ? protectedDraft
                ? "草稿已暂存，尚未保存修改"
                : "尚未保存，请勿退出"
              : "已存本机"}
        </span>
      </small>
      {!edit && note.title !== note.source && note.title.trim() !== note.body.trim().split("\n")[0].trim() && (
        <h2>{note.title}</h2>
      )}
      <Recordings files={note.audio} correct={edit ? undefined : () => setEdit(true)} disabled={busy} />
      {error && <p role="alert">{error}</p>}
      {edit ? (
        <form
          className="meta"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <fieldset disabled={busy}>
            {!!note.audio.length && (
              <label>
                校对转写
                <textarea
                  className="transcript"
                  aria-label="校对转写"
                  placeholder="按原录音补充或修改文字"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </label>
            )}
            <label>
              标题
              <input aria-label="标题" value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              标签
              <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="用逗号分隔多个标签" />
            </label>
            <label>
              我的想法
              <textarea value={thought} onChange={(e) => setThought(e.target.value)} />
            </label>
          </fieldset>
        </form>
      ) : (
        <>
          {!!note.tags.length && <p className="tags">{note.tags.map((t) => "#" + t).join("  ")}</p>}
          {note.summary && <p>{note.summary}</p>}
          {note.thought && <blockquote>{note.thought}</blockquote>}
          {onlyLink ? (
            <SourceActions source={note.source} only />
          ) : note.body.trim() ? (
            <article>
              {pos < 0 ? (
                note.body
              ) : (
                <>
                  {note.body.slice(0, pos)}
                  <mark ref={highlight}>{quote}</mark>
                  {note.body.slice(pos + quote.length)}
                </>
              )}
            </article>
          ) : null}
          {note.images.map((file, i) => (
            <Photo key={i} file={file} />
          ))}
          {note.source && !onlyLink && <SourceActions source={note.source} only={false} />}
          <div className="actions">
            {onlyLink || !note.body.trim() ? (
              <button className="soft" disabled={busy} onClick={tap(() => setEdit(true))}>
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
            <button disabled={busy} onClick={() => change({ read: !note.read })}>
              {note.read ? <Check size={17} /> : <BookOpen size={17} />}
              {note.read ? "已读" : "标记已读"}
            </button>
          </div>
        </>
      )}
      {leaving && (
        <div className="backdrop">
          <section role="alertdialog" aria-modal="true" aria-label="保存修改" className="leave-menu">
            <h3>要保存刚才的修改吗？</h3>
            <button disabled={!title.trim()} onClick={() => submit(true)}>
              保存并返回
            </button>
            <button onClick={() => setLeaving(false)}>继续编辑</button>
            <button
              className="danger"
              onClick={() => {
                storeDraft(draftKey);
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
