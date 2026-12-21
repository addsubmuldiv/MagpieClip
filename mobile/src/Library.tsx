import { api,localId,type Page,type QuestionProject } from "./projectApi";
import { phoneScope } from "../../src/core/phone-projects.js";
import { questionNotes } from "./projectQuestion.js";
import { Projects } from "./Projects";
import { PersonalReader, usePersonalFeed } from "./PersonalReader";
import { readableLine } from "./personalFeed.js";
import { onReportLink, reports } from "./research";
import { feedback, tap } from "./haptics";
import { BatchBar } from "./BatchBar";
import { SwipeRow, type Revealed } from "./SwipeRow";
import { usePushPage } from "./navigation";
import { useNas } from "./Nas";
import { PullSync } from "./PullSync";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import {
  ArrowLeft,
  BookOpenText,
  FolderOpen,
  Bookmark,
  BookmarkPlus,
  Camera,
  Mic,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  ImagePlus,
  Settings as Gear,
  Plus,
  Search,
  Share,
  SlidersHorizontal,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { buildIndex, queryIndex } from "../../src/core/search.js";
import logo from "../../src-tauri/icons/128x128@2x.png";
import { useKnowledge, type Reference } from "./knowledge";
import {
  find,
  initial,
  kinds,
  marks,
  relations,
  normalizeSavedSearches,
  searchLabel,
  snippet,
} from "./discovery.js";
import { Assistant } from "./Assistant";
import { Detail } from "./Detail";
import { Photo } from "./Photo";
import { Settings, loadPreferences, useAppearance } from "./Settings";
import { Recovery } from "./Recovery";
import { webSource } from "./SourceActions";
import { update, type FailedCapture, type Entry } from "./inbox";

function group(date: Date) {
  if (!Number.isFinite(+date)) return "未标日期";
  const day = (d: Date) => d.toLocaleDateString("zh-CN");
  const now = new Date();
  if (day(date) === day(now)) return "今天";
  now.setDate(now.getDate() - 1);
  return day(date) === day(now) ? "昨天" : day(date);
}
function Highlight({ text, words }: { text: string; words: string[] }) {
  const norm = text.normalize("NFKC"),
    plain = norm.toLowerCase();
  const matches = words
    .map((w) => ({ pos: plain.indexOf(w), w }))
    .filter((m) => m.pos >= 0)
    .sort((a, b) => a.pos - b.pos);
  const first = matches[0];
  if (!first) return <>{text}</>;
  const { pos, w } = first;
  return (
    <>
      {norm.slice(0, pos)}
      <mark>{norm.slice(pos, pos + w.length)}</mark>
      {norm.slice(pos + w.length)}
    </>
  );
}

type Filters = typeof initial;
const storageKey = "magpie.mobile.saved.v1";
function readSaved(): Filters[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return normalizeSavedSearches(saved);
  } catch {
    return [];
  }
}
type Props = {
  records: Entry[];
  ready: boolean;
  issue: string;
  failures: FailedCapture[];
  hasDraft: boolean;
  projectRemoved:(id:string)=>void;
  hydrating: boolean;
  notice: string;
  expanded: boolean;
  reload: (all?: boolean) => Promise<Entry[] | undefined>;
  onUpdate: (n: Entry) => void;
  record: () => void;
  voice: () => void;
  camera: () => void;
  album: () => void;
};
export function Library({
  records,
  ready,
  issue,
  hasDraft,
  projectRemoved,
  failures,
  hydrating,
  notice,
  expanded,
  reload,
  onUpdate,
  record,
  voice,
  camera,
  album,
}: Props) {
  const nas = useNas(records, reload);
  const [projects,showProjects]=useState(false);
  useEffect(()=>{
    const open=()=>showProjects(true);
    window.addEventListener("magpie-projects",open);
    return ()=>window.removeEventListener("magpie-projects",open);
  },[]);
  const [preferences, setPreferences] = useState(loadPreferences);
  const [settings, showSettings] = useState<"general" | "sync" | null>(null);
  useAppearance(preferences.theme);
  const defaults = { ...initial, smart: preferences.smart };
  const [search, setSearch] = useState(false);
  const [filters, set] = useState(defaults);
  const fromHome = useRef(false);
  const [panel, setPanel] = useState<Filters | null>(null);
  const [saved, setSaved] = useState(readSaved);
  const [warning, setWarning] = useState("");
  const [revealed, reveal] = useState<Revealed>(null);
  const [removal, confirmRemoval] = useState<{notes: Entry[]; scope: string}>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [selection, select] = useState<string[] | null>(null);
  const [marking, setMarking] = useState(false);
  const [batchMessage, batchStatus] = useState("");
  useEffect(() => {
    if (!batchMessage) return;
    const timer = setTimeout(() => batchStatus(""), 4500);
    return () => clearTimeout(timer);
  }, [batchMessage]);
  const [detail, open] = useState<Reference>();
  useEffect(() => onReportLink((note, quote) => {
    showSettings(null);
    open({ note, quote });
    void reload(true);
  }), [reload]);
  const [scope, ask] = useState<{
    docs: Entry[]; label: string; project?: QuestionProject; missing?:number; draft?:string; useModel?:boolean; session?:number;
  }>();
  const [limit, setLimit] = useState(50);
  const inbox = useRef<HTMLElement>(null);
  const [atTop, setAtTop] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const feed=usePersonalFeed(records,nas.status?.scope,nas.status?.revision??(nas.error?'retry':null));
  const all=feed.notes;
  const index = useMemo(() => buildIndex(all), [all]);
  const active = search ? filters : initial;
  const query = useMemo(() => {
    let q = "";
    if (active.smart || panel?.smart)
      queryIndex(index, active.text, [], (value: string) => {
        q = value;
        return [];
      });
    return q;
  }, [active, index, panel?.smart]);
  const { client, phase, hits } = useKnowledge(
    scope?.project ? scope.docs : records,
    !!scope || (search && expanded && (filters.smart || !!panel?.smart)),
    query,
  );
  const { visible, words, similar } = useMemo(() => find(index, active, hits), [active, index, hits]);
  const online=useMemo(()=>all.filter(n=>n.remoteScope),[all]);
  const [onlineScope,showOnline]=useState<string>();
  const onlyOnline=!search&&!!online.length&&onlineScope===nas.status?.scope;
  const results=search?visible:onlyOnline?online:all;
  const list: Entry[] = results.slice(0, limit);
  const tags = useMemo(() => [...new Set(all.flatMap((n) => n.tags))], [all]);
  const sites = [...index.sites.keys()].filter((s) => s !== "iPhone");
  const label = searchLabel(filters);
  const summary = searchLabel({ ...filters, text: "" });
  const count = useMemo(() => (panel ? find(index, panel, hits).visible.length : 0), [panel, index, hits]);
  const savedIndex = saved.findIndex((f) => JSON.stringify(f) === JSON.stringify(filters));
  // 在线浏览不改变本机问答的资料范围，避免自动把未下载的文章发给模型。
  // 全选只作用于已经展示的记录，避免把尚未展开的下一页也删除。
  const available = list.filter(n => !n.remoteScope);
  const picked = new Set(selection);
  const selected: Entry[] = selection ? available.filter(n => picked.has(n.id)) : visible.filter((n:Entry) => !n.remoteScope);
  const noBody =
    !!selected.length &&
    selected.every((n) => !n.body.trim() || n.body.trim() === n.source.trim()) &&
    (expanded || search || records.length < 50);
  function change(overrides: Partial<Filters>) {
    inbox.current?.scrollTo(0, 0);
    set({ ...filters, ...overrides });
    select(null);
    setLimit(50);
    setWarning("");
  }
  function toggleSaved() {
    const next = savedIndex < 0 ? [filters, ...saved] : saved.filter((_, i) => i !== savedIndex);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setSaved(next);
      void feedback("selection");
      setWarning("");
    } catch {
      setWarning("本机未能保存搜索条件。");
    }
  }
  function explore() {
    showOnline(undefined);
    inbox.current?.scrollTo(0, 0);
    setSearch(true);
    if (!expanded && !search) void reload(true);
  }
  function close() {
    setSearch(false);
    setPanel(null);
    select(null);
    set(defaults);
    setLimit(50);
    setWarning("");
    input.current?.blur();
    inbox.current?.scrollTo(0, 0);
  }
  async function askAll() {
    if (selection) { ask({ docs: selected, label: "已选资料" }); return; }
    if (!expanded) {
      const docs = await reload(true);
      if (docs) ask({ docs, label: "本机知识库" });
      return;
    }
    ask({ docs: selected, label: label ? "本次结果" : "本机知识库" });
  }
  async function askProject(project?:QuestionProject,page?:Page,draft="",useModel=true) {
    const notes=await reload(true);
    if(!notes)throw Error("未能读取本机记录，请稍后重试。");
    if(!project){
      ask(prev=>({docs:notes,label:"本机知识库",draft,useModel,session:(prev?.session??0)+1}));
      return;
    }
    if(!page)throw Error("项目已变化");
    const local=project.library===localId||project.library===phoneScope;
    if(project.library!==localId&&await api.scope()!==project.library)throw Error("个人库已切换");
    const docs=questionNotes(notes,page.docs,local||!!page.offline);
    ask(prev=>({docs,label:"本项目",project,missing:page.docs.length-docs.length,draft,useModel,session:(prev?.session??0)+1}));
  }
  function read(ref: Reference) {
    // 引用可能来自几轮之前。再次打开时要带上最新的标记和保存版本。
    open({ ...ref, note: latest.get(ref.note.id) ?? ref.note });
  }
  function filterChoice(value: Filters) {
    void feedback("selection");
    setPanel(value);
  }
  const searching = search && !expanded;
  const filterPage = usePushPage(() => (fromHome.current ? close() : setPanel(null)), undefined, !!panel);
  // 收起搜索栏时补偿列表的高度变化，让长按的记录留在手指附近。
  const held = useRef<{ target: Element; top: number }>();
  useLayoutEffect(() => {
    const anchor = held.current;
    held.current = undefined;
    if (!anchor || !inbox.current || !anchor.target.isConnected) return;
    inbox.current.scrollTop += anchor.target.getBoundingClientRect().top - anchor.top;
  }, [!!selection]);
  function beginSelection(row?: Entry, target?: Element) {
    if (target && inbox.current) {
      held.current = {target, top: Math.max(target.getBoundingClientRect().top, inbox.current.getBoundingClientRect().top + 52)};
    }
    input.current?.blur();
    reveal(null);
    batchStatus("");
    select(row ? [row.id] : []);
    void feedback("selection");
  }
  async function markSelected(key: "favorite" | "later", value: boolean) {
    if (marking || !selected.length) return;
    setMarking(true);
    const failed: string[] = [];
    for (const note of selected) {
      if (note[key] === value) continue;
      try {
        await update(note, { [key]: value });
      } catch {
        failed.push(note.id);
      }
    }
    await reload();
    setMarking(false);
    select(failed.length ? failed : null);
    const action = key === "favorite" ? (value ? "已收藏" : "已取消收藏") : (value ? "已加入稍后读" : "已移出稍后读");
    batchStatus(failed.length ? failed.length + " 条未能保存，请核对后重试。" : action + " · " + selected.length + " 条");
    if (!failed.length) void feedback("success");
  }
  function confirmDelete(notes: Entry[]) {
    if (!notes.length || deleting) return;
    setDeleteError("");
    confirmRemoval({ notes, scope: nas.status?.scope ?? "" });
  }
  async function deleteRecord() {
    if (!removal || deleting || deleteError) return;
    const { notes, scope: expectedScope } = removal;
    setDeleting(true);
    try {
      await invoke("project_records", { scope: "iphone-local", data: {
        action: "deleteRecords", expectedScope,
        records: notes.map(({ name, version }) => ({ name, version })),
      } });
      await reload();
      feed.retry();
      confirmRemoval(undefined);
      select(null);
      if (notes.length > 1) batchStatus("已删除 " + notes.length + " 条记录");
      void feedback("success");
    } catch (error) {
      // NAS 可能已处理前几条。重新读取后再选择，不能重放旧的删除请求。
      const next = await reload();
      feed.retry();
      const ids = new Set(next?.map(n => n.id));
      const left = notes.filter(n => ids.has(n.id));
      if (selection && next) select(left.length ? left.map(n => n.id) : null);
      const changed = next && left.length !== notes.length;
      const message = String(error).replace("项目已变化", "记录已变化");
      setDeleteError(changed ? "删除中断，本机还剩 " + left.length + " 条所选记录，请核对同步状态。" : message);
    } finally {
      setDeleting(false);
    }
  }
  const covered = !!(detail || scope || settings || panel || projects || removal);
  useLayoutEffect(() => {
    if (inbox.current) inbox.current.inert = covered;
  }, [covered]);
  useEffect(() => {
    if (!revealed) return;
    function outside(e: Event) {
      if (!(e.target as Element).closest(".swipe-row[data-open]")) reveal(null);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [revealed]);
  useEffect(() => {
    reveal(null);
  }, [search, covered, !!selection]);
  // 与研究记忆使用相同的内容版本。收藏和稍后读不应让整段问答消失。
  const latest = useMemo(() => new Map(records.map((n) => [n.id, n])), [records]);
  const projectLibrary=scope?.project?.library;
  const changedLibrary=projectLibrary&&projectLibrary!==phoneScope&&projectLibrary!==localId&&projectLibrary!==nas.status?.scope;
  const needsRefresh = changedLibrary || scope?.docs.some((doc) => latest.get(doc.id)?.memoryVersion !== doc.memoryVersion);
  const currentDocs = useMemo(() => scope?.docs.map((doc) => latest.get(doc.id) ?? doc) ?? [], [scope, latest]);
  useEffect(()=>{
    if(detail?.note.remoteScope&&detail.note.remoteScope!==nas.status?.scope)open(undefined);
  },[detail,nas.status?.scope]);
  const preview = search || preferences.preview;
  return (
    <>
      {settings && (
        <Settings
          nas={nas}
          openSync={settings === "sync"}
          value={preferences}
          change={(next) => {
            setPreferences(next);
            set({ ...initial, smart: next.smart });
          }}
          back={() => showSettings(null)}
          issue={issue}
          latest={records[0]?.version}
          retry={() => reload()}
        />
      )}
      <main
        ref={inbox}
        className={"inbox" + (search ? " searching" : "") + (selection ? " selecting" : "")}
        aria-hidden={covered}
        onScroll={(event) => {
          setAtTop(event.currentTarget.scrollTop <= 1);
          if (revealed) reveal(null);
        }}
      >
        {ready && !search && !covered && !selection && (
          <PullSync list={inbox} connected={!!nas.status?.address}
            refresh={async () => {
              await nas.run("sync");
              if (feed.error) feed.retry();
            }}
            warning={!!(issue || feed.error || nas.error || nas.status?.conflicts.length || nas.status?.pending)}
            result={issue ? "本机记录未完全刷新" : feed.error ? "个人库列表未更新" : nas.error ? "同步未完成，请检查连接" :
              nas.status?.address ? nas.label : "已刷新本机记录"}/>
        )}
        {selection && <BatchBar selected={selected} available={available} busy={marking}
          select={select} mark={markSelected} ask={askAll} remove={() => confirmDelete(selected)} />}
        {!selection && <>
        {!search && (
          <header>
            <span className="brand">
              <img src={logo} alt="" />
              MagpieClip
            </span>
            <div className="inbox-tools">
              {nas.status?.address && (
                <button className="nas-badge" onClick={tap(() => showSettings("sync"))}>
                  {nas.label}
                </button>
              )}
              <button aria-label="深度研究" onClick={tap(() => reports.show())}>
                <BookOpenText size={21} />
              </button>
              <button aria-label="设置" onClick={tap(() => showSettings("general"))}>
                <Gear size={21} />
              </button>
            </div>
          </header>
        )}
        <div className="heading">
          {search ? (
            <button aria-label="返回知识库" onClick={close}>
              <ArrowLeft size={20} />
            </button>
          ) : null}
          <h1>{search ? "查找" : "知识库"}</h1>
          {!search&&<button className="project-entry" onClick={tap(()=>showProjects(true))}><FolderOpen size={18}/>项目</button>}
          <button className="ask-btn" disabled={onlyOnline || searching || !selected.length || noBody} onClick={tap(askAll)}>
            <Sparkles size={17} />
            {search && label ? "问结果" : "问 AI"}
          </button>
        </div>
        <div className="querybar">
          <label>
            <Search size={18} />
            <input
              type="text"
              enterKeyHint="search"
              ref={input}
              aria-label="搜索知识库"
              value={filters.text}
              onFocus={() => {
                setPanel(null);
                explore();
              }}
              onChange={(e) => change({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              placeholder={search ? "输入关键词" : "搜索正文、想法、标签或来源"}
              maxLength={250}
            />
          </label>
          {filters.text && (
            <button aria-label="清空关键词" onClick={() => change({ text: "" })}>
              <X size={17} />
            </button>
          )}
          <button
            aria-label="筛选"
            data-filter="true"
            aria-expanded={!!panel}
            className={summary ? "applied" : ""}
            onClick={() => {
              void feedback();
              fromHome.current = !search;
              explore();
              setPanel(filters);
              input.current?.blur();
            }}
          >
            <SlidersHorizontal size={18} />
            {search && "筛选"}
          </button>
        </div>
        {!search&&online.length>0&&(
          <button className="online-records" aria-pressed={onlyOnline} onClick={tap(()=>{
            showOnline(onlyOnline?undefined:nas.status?.scope);
            setLimit(50);
            reveal(null);
          })}>
            <span>个人库有 {online.length} 条记录未下载</span>
            <strong>{onlyOnline?"显示全部":"单独查看"}</strong>
          </button>
        )}
        {search && (
          <>
            {!!saved.length && !label && (
              <details className="saved">
                <summary>常用搜索（{saved.length}）</summary>
                {saved.map((f, i) => (
                  <button key={i} onClick={() => change(f)}>
                    {searchLabel(f)}
                  </button>
                ))}
              </details>
            )}
            {summary && (
              <div className="filter-label">
                <button aria-label="清除筛选" onClick={() => change({ ...defaults, text: filters.text })}>
                  {summary}
                  <X size={15} />
                </button>
              </div>
            )}
            {warning && <p role="alert">{warning}</p>}
            <div className="totals">
              <small>
                {searching ? "正在读取本机资料…" : visible.length + " 条结果"}
                {filters.smart &&
                  (phase === "ready"
                    ? " · 智能搜索"
                    : phase === "error"
                      ? " · 仅查关键词"
                      : phase === "indexing"
                        ? " · 智能索引准备中"
                        : "")}
              </small>
              {!!label && (
                <button
                  aria-label={savedIndex >= 0 ? "取消保存搜索" : "保存搜索"}
                  aria-pressed={savedIndex >= 0}
                  onClick={toggleSaved}
                >
                  {savedIndex >= 0 ? <Bookmark size={18} fill="currentColor" /> : <BookmarkPlus size={18} />}
                </button>
              )}
              <button disabled={!available.length} onClick={() => beginSelection()}>多选</button>
            </div>
          </>
        )}
        {!onlyOnline && noBody && (
          <small className="no-body">
            这些记录暂无可引用的正文。{search ? "请放宽筛选或打开记录。" : "打开记录可查看来源。"}
          </small>
        )}
        {hasDraft && !search && (
          <button className="draft-bar" onClick={record}>
            有一条未完成的记录 <b>继续草稿</b>
          </button>
        )}
        </>}
        {selection && online.length > 0 && <small className="batch-info">未下载的个人库记录暂不能勾选。</small>}
        {!!failures.length && <Recovery failures={failures} reload={reload} preview={preferences.preview} />}
        {issue && !failures.length && (
          <p role="alert">
            {issue} <button onClick={() => reload()}>重试</button>
          </p>
        )}
        {feed.error&&<p role="alert">个人库列表暂时无法更新。<button onClick={tap(feed.retry)}>重试</button></p>}
        {ready &&
          !feed.error &&
          !issue &&
          (!hasDraft || search) &&
          !searching &&
          !list.length &&
          (search ? (
            <div className="none">
              <Search />
              <h2>没找到匹配的资料</h2>
              <p>换个关键词，或放宽筛选条件。</p>
              <button onClick={() => change(defaults)}>清除条件</button>
            </div>
          ) : (
            <div className="empty">
              <div className="paper">
                <img src={logo} alt="" />
              </div>
              <h2>记下第一个想法</h2>
              <p>
                点下方「记录」写几句话，
                <br />
                也可以从相册或浏览器分享 <Share size={16} /> 到这里。
              </p>
            </div>
          ))}
        {list.map((row, i) => {
          const match = similar.get(row);
          const link = webSource(row.source);
          const urlTitle = link && row.title === row.source;
          const excerpt = search ? snippet(row, words, match) : row.thought;
          const checked = picked.has(row.id);
          return (
            <div key={row.id}>
              {!search && (!i || group(row.date) !== group(list[i - 1].date)) && (
                <div className="group-label">
                  <h3>{group(row.date)}</h3>
                  {!i && !selection && !!available.length && <button onClick={() => beginSelection()}>多选</button>}
                </div>
              )}
              <SwipeRow
                note={row}
                onHold={target => beginSelection(row, target)}
                disabled={!!selection||!!row.remoteScope}
                side={revealed?.id === row.id ? revealed.side : undefined}
                reveal={reveal}
                save={onUpdate}
                remove={() => confirmDelete([row])}
              >
                <button
                  className="row"
                  disabled={marking || (!!selection && !!row.remoteScope)}
                  aria-label={selection ? "选择 " + row.title : undefined}
                  aria-pressed={selection ? checked : undefined}
                  onClick={() => {
                    void feedback("selection");
                    if (selection)
                      select(checked ? selection.filter((id) => id !== row.id) : [...selection, row.id]);
                    else {
                      const direct = words.find((word: string) => row.body.toLowerCase().includes(word));
                      const at = direct ? row.body.toLowerCase().indexOf(direct) : -1;
                      read({
                        note: row,
                        quote:
                          match?.quote && row.body.includes(match.quote)
                            ? match.quote
                            : at >= 0
                              ? row.body.slice(at, at + direct.length)
                              : "",
                      });
                    }
                  }}
                >
                  {selection && (checked ? <CheckCircle2 size={20} /> : <Circle size={20} />)}
                  {preview && !!row.images.length && (
                    <span className="thumb">
                      <Photo file={row.images[0]} scope={row.remoteScope} />
                    </span>
                  )}
                  <span className="summary">
                    <strong>
                      {row.favorite && <Star size={14} fill="currentColor" />}
                      {row.later && <Bookmark size={14} fill="currentColor" />}
                      {preview ? (
                        <Highlight text={urlTitle ? link.hostname : readableLine(row.title)||row.title} words={words} />
                      ) : row.audio.length ? (
                        "语音记录"
                      ) : row.images.length ? (
                        "图片记录"
                      ) : row.source ? (
                        "链接记录"
                      ) : (
                        "文字记录"
                      )}
                    </strong>
                    {preview && excerpt && excerpt !== row.source && (
                      <span>
                        {search &&
                          words.some(
                            (word: string) =>
                              row.thought.toLowerCase().includes(word) &&
                              !row.body.toLowerCase().includes(word),
                          ) && <em>命中我的想法 · </em>}
                        <Highlight text={readableLine(excerpt)} words={words} />
                      </span>
                    )}
                    <small>
                      {preview && row.audio.length > 0 && <em>{row.audio.length} 段录音 · </em>}
                      {match && <em>语义相近 · </em>}
                      {row.remoteScope&&<em>个人库 · </em>}
                      {search||!Number.isFinite(+row.date)
                        ? group(row.date)
                        : row.date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                      {preview &&
                        (!row.audio.length || row.source || row.images.length > 0) &&
                        " · " +
                          ((urlTitle ? link.pathname + link.search : link?.hostname || row.source) ||
                            (row.images.length ? row.images.length + " 张图片" : "随手记"))}
                    </small>
                  </span>
                  {!selection && <ChevronRight size={17} />}
                </button>
              </SwipeRow>
            </div>
          );
        })}
        {(results.length>limit||(!search&&!onlyOnline&&!expanded&&records.length>=50)) && (
          <button className="more" onClick={tap(() => {if(!search&&!onlyOnline&&!expanded)void reload(true);setLimit(limit+50);})}>
            显示更多
          </button>
        )}
      </main>
      {panel && (
        <main
          ref={filterPage.page}
          className="filter-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="筛选资料"
        >
          <header>
            <button onClick={filterPage.dismiss}>取消</button>
            <b>筛选</b>
            <button onClick={() => filterChoice({ ...defaults, text: filters.text })}>重置</button>
          </header>
          <div className="filter-body">
            <h2>资料类型</h2>
            <div className="filter-grid" role="group" aria-label="资料类型">
              {Object.entries(kinds).map(([value, name]) => (
                <button
                  key={value}
                  aria-pressed={panel.kind === value}
                  onClick={() => filterChoice({ ...panel, kind: panel.kind === value ? "" : value })}
                >
                  {name}
                </button>
              ))}
            </div>
            <h2>
              标记 <span>可多选</span>
            </h2>
            <div className="filter-grid marks" role="group" aria-label="标记">
              {(Object.keys(marks) as (keyof typeof marks)[]).map((key) => (
                <button
                  key={key}
                  aria-pressed={panel[key]}
                  onClick={() => filterChoice({ ...panel, [key]: !panel[key] })}
                >
                  {panel[key] && <Check size={14} />}
                  {marks[key]}
                </button>
              ))}
            </div>
            <h2>范围与排序</h2>
            <div className="filters">
              <label>
                时间
                <select
                  value={panel.days}
                  onChange={(e) => setPanel({ ...panel, days: Number(e.target.value) })}
                >
                  <option value={0}>全部时间</option>
                  <option value={1}>今天</option>
                  <option value={7}>近 7 天</option>
                  <option value={30}>近 30 天</option>
                </select>
              </label>
              <label>
                来源
                <select value={panel.site} onChange={(e) => setPanel({ ...panel, site: e.target.value })}>
                  <option value="">全部网站</option>
                  {sites.map((site) => (
                    <option key={site}>{site}</option>
                  ))}
                </select>
              </label>
              <label>
                标签
                <select value={panel.tag} onChange={(e) => setPanel({ ...panel, tag: e.target.value })}>
                  <option value="">{tags.length ? "全部标签" : "暂无标签"}</option>
                  {tags.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label>
                资料关联
                <select value={panel.relation} onChange={(e) => setPanel({ ...panel, relation: e.target.value })}>
                  <option value="">不限</option>
                  {Object.entries(relations).map(([value, name]) => (
                    <option key={value} value={value}>{name}</option>
                  ))}
                </select>
              </label>
              <label>
                排序
                <select value={panel.sort} onChange={(e) => setPanel({ ...panel, sort: e.target.value })}>
                  <option value="rank">最相关</option>
                  <option value="newest">最新优先</option>
                  <option value="oldest">最早优先</option>
                  <option value="title">按标题</option>
                </select>
              </label>
            </div>
            <button
              className="smart-mode"
              aria-pressed={panel.smart}
              onClick={() => filterChoice({ ...panel, smart: !panel.smart })}
            >
              <Sparkles size={17} />
              {panel.smart ? "智能搜索" : "仅查关键词"}
              <span />
            </button>
          </div>
          <button
            className="primary"
            aria-label="查看结果"
            onClick={() => {
              void feedback();
              change(panel);
              setPanel(null);
            }}
          >
            {searching ? "查看结果" : "查看 " + count + " 条结果"}
          </button>
        </main>
      )}
      {removal && <div className="backdrop">
        <section role="alertdialog" aria-modal="true" aria-label="删除记录" className="leave-menu">
          <h3>{removal.notes.length === 1 ? "删除这条记录？" : "删除这 " + removal.notes.length + " 条记录？"}</h3>
          <div className="delete-list">
            {removal.notes.map(note => <p className="delete-title" key={note.id}>
              {note.title || readableLine(note.body).slice(0, 48) || "无标题记录"}
            </p>)}
          </div>
          <p className="delete-help">{removal.scope ? "已同步的记录也会从其他设备移除，可从电脑回收站恢复。仅存本机的记录删除后无法恢复。" : "将从本机删除，无法恢复。"}</p>
          {deleteError && <p role="alert">{deleteError}</p>}
          {!deleteError && <button className="danger" disabled={deleting} onClick={() => void deleteRecord()}>{deleting ? "正在删除…" : "确认删除"}</button>}
          <button disabled={deleting} onClick={() => confirmRemoval(undefined)}>{deleteError ? "返回列表" : "取消"}</button>
        </section>
      </div>}
      {projects&&<Projects askProject={askProject} removed={id=>{projectRemoved(id);feed.retry();}} covered={!!(detail||scope)} back={()=>showProjects(false)} read={note=>open({note,quote:""})}
        sync={()=>{showProjects(false);showSettings("sync");}}/>}
      {batchMessage && !covered && <aside className="notice batch-status" role="status">{batchMessage}</aside>}
      {!search && !covered && !selection && (
        <>
          {notice && !batchMessage && (
            <aside className="notice" role="status">
              <Check size={17} />
              {notice}
            </aside>
          )}
          <CaptureButton {...{ record, voice, camera, album, hydrating, atTop }} />
        </>
      )}
      {scope && !needsRefresh && (
        <Assistant
          key={scope.session??0}
          project={scope.project}
          missing={scope.missing}
          draft={scope.draft}
          initialModel={scope.useModel}
          askProject={askProject}
          covered={!!detail}
          onlineEnabled={preferences.online}
          docs={currentDocs}
          scope={scope.label}
          client={client}
          phase={phase}
          read={read}
          back={() => ask(undefined)}
        />
      )}
      {scope && needsRefresh && !detail && (
        <main className="overlay">
          <p>所选资料已更改，请重新选择后提问。</p>
          <button onClick={() => ask(undefined)}>返回</button>
        </main>
      )}
      {detail?.note.remoteScope&&detail.note.remoteScope===nas.status?.scope&&
        <PersonalReader note={detail.note} quote={detail.quote} scope={detail.note.remoteScope} back={()=>open(undefined)}/>}
      {detail && !detail.note.remoteScope && (
        <Detail
          key={detail.note.id}
          note={detail.note}
          quote={detail.quote}
          back={() => open(undefined)}
          save={(note) => {
            onUpdate(note);
            open({ note, quote: detail.quote });
          }}
          ask={() => {
            open(undefined);
            ask({ docs: [detail.note], label: "当前记录" });
          }}
        />
      )}
    </>
  );
}

// 轻点保留在用户手势内，让 iOS 可以同步弹出键盘。长按后可直接滑选，也可松手再点。
function CaptureButton({
  atTop,
  record,
  voice,
  camera,
  album,
  hydrating,
}: Pick<Props, "record" | "voice" | "camera" | "album" | "hydrating"> & { atTop: boolean }) {
  const choices = [
    { name: "相册", icon: ImagePlus, action: album },
    { name: "拍照", icon: Camera, action: camera },
    { name: "语音", icon: Mic, action: voice },
  ];
  const [open, show] = useState(false);
  const [hover, highlight] = useState(-1);
  const menu = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ id: number; y: number } | undefined>(undefined);
  const held = useRef(false);
  const gesture = useRef(0);
  function reset() {
    window.clearTimeout(timer.current);
    start.current = undefined;
    highlight(-1);
  }
  function close() {
    gesture.current++;
    reset();
    show(false);
  }
  useEffect(() => {
    const hide = () => {
      held.current = true;
      close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("keydown", key);
    return () => {
      gesture.current++;
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("keydown", key);
    };
  }, []);
  useLayoutEffect(() => {
    if (!atTop) {
      held.current = true;
      close();
    }
  }, [atTop]);
  async function expand() {
    if (held.current || open) return;
    window.clearTimeout(timer.current);
    held.current = true;
    const current = gesture.current;
    // 上滑和长按共用一次触感。取消或开始下一次手势后，迟到的回调不能重开菜单。
    await feedback();
    if (gesture.current === current) show(true);
  }
  function under(e: PointerEvent) {
    const box = menu.current?.getBoundingClientRect();
    if (!box || e.clientX < box.left || e.clientX > box.right) return -1;
    return Array.from(menu.current!.children).findIndex((el) => {
      const bounds = el.getBoundingClientRect();
      return e.clientY >= bounds.top && e.clientY <= bounds.bottom;
    });
  }
  function choose(i: number) {
    close();
    if (i >= 0 && !hydrating) choices[i].action();
  }
  return (
    <>
      {open && <button className="capture-shade" aria-label="关闭采集菜单" onClick={close} />}
      <nav className="capture-float" aria-label="快速采集" aria-hidden={!atTop}>
        {open && (
          <div className="capture-options" ref={menu}>
            {choices.map(({ name, icon: Icon }, i) => (
              <button
                key={name}
                className={hover === i ? "aimed" : ""}
                disabled={hydrating}
                onClick={tap(() => choose(i))}
              >
                <Icon size={21} />
                {name}
              </button>
            ))}
          </div>
        )}
        <button
          className="primary"
          aria-label="记录"
          aria-expanded={open}
          aria-description="轻点写文字，长按可选择语音、拍照或相册"
          disabled={hydrating || !atTop}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            reset();
            gesture.current++;
            held.current = false;
            start.current = { id: e.pointerId, y: e.clientY };
            e.currentTarget.setPointerCapture(e.pointerId);
            timer.current = window.setTimeout(expand, 360);
          }}
          onPointerMove={(e) => {
            const point = start.current;
            if (!point || e.pointerId !== point.id) return;
            if (!held.current && point.y - e.clientY > 12) void expand();
            if (held.current) highlight(under(e));
          }}
          onPointerUp={(e) => {
            if (start.current?.id !== e.pointerId) return;
            const y = start.current.y;
            reset();
            if (!held.current) return;
            const i = under(e);
            if (i >= 0) choose(i);
            else if (Math.abs(e.clientY - y) > 18) close();
          }}
          onPointerCancel={() => {
            held.current = true;
            close();
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") {
              e.preventDefault();
              show(true);
            }
          }}
          onClick={(e) => {
            if (held.current && e.detail > 0) return;
            if (open) close();
            else record();
          }}
        >
          <Plus size={21} />
          <span>记录</span>
        </button>
      </nav>
    </>
  );
}
