import { QuestionPicker } from "./ProjectPicker";
import type { QuestionProject,Page } from "./projectApi";
import { usePushPage } from "./navigation";
import { generate, models, type Models } from "./modelRoute";
import { feedback, tap } from "./haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  FileText,
  Folder,
  ListChecks,
  MessagesSquare,
  Sparkles,
  Columns2,
  RotateCcw,
} from "lucide-react";
import { createEvidenceMemory } from "../../src/core/evidence-memory.js";
import { sameEvidence } from "../../src/core/retrieval.js";
import { createResearchMemory } from "../../src/core/research-memory.js";
import { toolRequest, stepText, maxRounds } from "../../src/core/knowledge-harness.js";
import { research, promptFor } from "./discovery.js";
import type { Entry } from "./inbox";
import type { Engine, Reference } from "./knowledge";

type Mode = "ask" | "overview" | "compare" | "todo";
type Thread = { id: string; label: string; refs: Reference[] };
type Step = { id: string; label: string; detail: string; count: number };
type Turn = {
  steps: Step[];
  round: number;
  stopped?: boolean;
  online?: boolean;
  expanded?: boolean;
  title: string;
  text: string;
  refs: Reference[];
  error: string;
  mode: Mode;
};
const actions = [
  { mode: "overview", label: "提炼要点", icon: FileText, question: "按主题整理这些摘录的要点。" },
  { mode: "compare", label: "对照资料", icon: Columns2, question: "对照这些摘录，概括共同点和不同之处。" },
  { mode: "todo", label: "找出待办", icon: ListChecks, question: "列出原文明确提到的待办和时间。" },
] as const;

export function Assistant({
  covered,
  onlineEnabled,
  docs,
  scope,
  project,
  missing,
  draft = "",
  initialModel = true,
  askProject,
  back,
  read,
  client,
  phase,
}: {
  covered: boolean;
  onlineEnabled: boolean;
  docs: Entry[];
  scope: string;
  project?: QuestionProject;
  missing?: number;
  draft?: string;
  initialModel?: boolean;
  askProject: (project?:QuestionProject,page?:Page,draft?:string,useModel?:boolean)=>Promise<void>;
  back: () => void;
  read: (ref: Reference) => void;
  client: Engine;
  phase: string;
}) {
  const { page, dismiss } = usePushPage(back);
  const [available, setAvailable] = useState<Models>({ device: false, online: false });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState(draft);
  const [choosing, choose] = useState(false);
  const [waiting, setWaiting] = useState("");
  const [useModel, setModel] = useState(initialModel);
  const [sources, setSources] = useState(false);
  const [memory] = useState(() => createEvidenceMemory(localStorage, "iphone"));
  const [researchStore] = useState(() => createResearchMemory(localStorage, "iphone"));
  const [edit, setEdit] = useState<{ id?: string; label: string }>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [memoryOpen, openMemory] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [memoryError, setMemoryError] = useState(false);
  const [revision, refresh] = useState(0);
  const [pin, setPin] = useState<Reference>();
  const end = useRef<HTMLDivElement>(null);
  const nameEditor = useRef<HTMLFormElement>(null);
  useEffect(() => {
    nameEditor.current?.scrollIntoView({ block: "nearest" });
  }, [!!edit, edit?.id]);
  const canGenerate = (available.online || available.device) && useModel;
  const automatic = available.online && useModel;
  const modelLabel = available.online ? "在线 AI" : "设备端 AI";
  const usable = useMemo(() => docs.filter((n) => n.body.trim() && n.body.trim() !== n.source.trim()), [docs]);
  const remembered = useMemo(() => memory.list(usable) as Reference[], [memory, usable, revision]);
  const threads = useMemo(() => researchStore.list(usable) as Thread[], [researchStore, usable, revision]);
  function nameForm(refs: Reference[]) {
    if (!edit) return null;
    return (
      <form
        ref={nameEditor}
        className="threadName"
        onSubmit={(e) => {
          e.preventDefault();
          const ok = edit.id ? researchStore.rename(edit.id, edit.label) : researchStore.save(edit.label, refs);
          updateMemory(ok);
        }}
      >
        <small>本机只记住名称和原文位置。相关提问会带回原句。</small>
        <input
          aria-label="研究名称"
          maxLength={160}
          value={edit.label}
          onChange={(e) => setEdit({ ...edit, label: e.target.value })}
        />
        <button disabled={!edit.label.trim()}>保存研究</button>
        <button type="button" onClick={() => setEdit(undefined)}>
          取消
        </button>
      </form>
    );
  }
  const has = (ref: Reference) => remembered.some((saved) => sameEvidence(saved, ref));
  function updateMemory(ok: boolean) {
    setMemoryError(!ok);
    setConfirmClear(false);
    if (ok) {
      void feedback("selection");
      setEdit(undefined);
      refresh((v) => v + 1);
      if (pin && !memory.list(usable).some((r) => sameEvidence(r, pin))) setPin(undefined);
    }
  }
  useEffect(() => {
    void models(onlineEnabled).then(setAvailable);
  }, [onlineEnabled]);
  useEffect(() => {
    if (waiting) end.current?.scrollIntoView({ block: "end" });
    else if (turns.length)
      end.current?.parentElement
        ?.querySelectorAll(".turn")
        .item(turns.length - 1)
        ?.scrollIntoView({ block: "start" });
  }, [turns, waiting]);
  async function submit(question: string, mode: Mode = "ask") {
    const title = question.trim();
    if (!title || waiting || !usable.length) return;
    void feedback();
    setEdit(undefined);
    setWaiting(title);
    setText("");
    setSources(false);
    openMemory(false);
    setPin(undefined);
    const latest = turns[turns.length - 1];
    const turn: Turn = { steps: [], round: 0, title, text: "", refs: [], error: "", mode };
    try {
      Object.assign(
        turn,
        await research(usable, title, client, mode, latest?.refs, {
          threads,
          active: () => mounted.current,
          memories: remembered,
          previousTitle: latest?.title,
          seeds: pin ? [pin] : [],
        }),
      );
      if (!mounted.current) return;
      if (mode === "compare" && new Set(turn.refs.map((ref) => ref.note.id)).size < 2) {
        turn.refs = [];
        turn.error = "可引用的正文不足两份，请再选择其他资料。";
      } else if (!turn.refs.length) {
        turn.error =
          mode === "todo" ? "没有找到明确的待办。" : "没找到可引用的正文。如果只保存了链接，请先补充原文。";
      } else if (canGenerate) {
        // 自动回答沿用本机选材。主动勾选的个人想法只能在单独预览后发送。
        const refs = turn.refs.map(ref => ({ ...ref, includeThought: false }));
        const answer = await generate("answer", available, promptFor(title, refs, turns), value => value);
        if (answer) {
          turn.text = answer.value;
          turn.online = answer.online;
          if (automatic && !turn.online) turn.error = "在线 AI 不可用，已在设备上生成回答。";
        } else {
          turn.error = "暂时无法生成回答，已保留相关原文。";
        }
      }
    } catch {
      turn.error = turn.refs.length ? "这次没能生成回答，可以先核对下面的原文。" : "查找中断，请再试一次。";
    }
    setTurns((prev) => [...prev, turn]);
    setWaiting("");
  }
  async function extend(turn: Turn) {
    if (waiting || (!canGenerate && !onlineEnabled) || turn.round >= maxRounds || turn.stopped) return;
    setEdit(undefined);
    openMemory(false);
    setWaiting("正在规划补查…");
    try {
      const { instructions, rows } = toolRequest(turn.title, turn.refs, turn.steps);
      const prompt = JSON.stringify([{ title: "本地检索工具说明", text: instructions }, ...rows]);
      const raw = canGenerate
        ? (await generate("plan", available, prompt, value => value))?.value
        : await invoke<string | null>("online_preview", { prompt });
      if (canGenerate && !raw) throw Error("未能生成补查计划");
      if (!raw || !mounted.current) return;
      const next = await research(usable, turn.title, client, "ask", [], {
        memories: remembered,
        threads,
        active: () => mounted.current,
        extension: { raw, refs: turn.refs, round: turn.round, steps: turn.steps },
      });
      if (!mounted.current) return;
      // 已有回答的引用编号不可重排。补查有收获时另列一轮，保留旧回答。
      const updated: Turn = { ...turn, ...next, error: next.stopped ? "没有补到新的原文。" : "" };
      if (!next.stopped) {
        updated.text = "";
        updated.online = false;
      }
      setTurns((prev) => (turn.text && !next.stopped ? [...prev, updated] : [...prev.slice(0, -1), updated]));
    } catch {
      setTurns((prev) => [...prev.slice(0, -1), { ...turn, error: "这次没能完成补查，已保留原文。" }]);
    } finally {
      setWaiting("");
    }
  }
  async function deviceAnswer(turn: Turn) {
    setWaiting(turn.title);
    try {
      const answer = await invoke<string>("generate_answer", {
        prompt: promptFor(turn.title, turn.refs, turns.slice(0, -1)),
      });
      setTurns((prev) => [...prev.slice(0, -1), { ...turn, text: answer, error: "" }]);
    } catch {
      setTurns((prev) => [...prev.slice(0, -1), { ...turn, error: "未能生成回答，请先核对下面的原文。" }]);
    } finally {
      setWaiting("");
    }
  }
  async function online(turn: Turn, i: number) {
    if (!onlineEnabled || waiting) return;
    setWaiting("正在核对发送内容…");
    try {
      const answer = await invoke<string | null>("online_preview", {
        prompt: promptFor(turn.title, turn.refs, turns.slice(0, i)),
      });
      if (answer)
        setTurns((prev) => prev.map((t, j) => (i === j ? { ...t, text: answer, online: true, error: "" } : t)));
    } catch {
      setTurns((prev) => prev.map((t, j) => (j === i ? { ...t, error: "暂时无法打开预览，请再试一次。" } : t)));
    } finally {
      setWaiting("");
    }
  }
  function changeTurn(turn: Turn, changes: Partial<Turn>) {
    setTurns((previous) => previous.map((t) => (t === turn ? { ...t, ...changes } : t)));
  }
  const last = turns[turns.length - 1];
  return (
    <main className="assistant overlay" ref={page} aria-hidden={covered}>
      <header>
        <button aria-label="返回" onClick={dismiss}>
          <ArrowLeft size={21} />
        </button>
        <b>
          <Sparkles size={18} />
          问知识库
        </b>
        <button
          aria-label="新对话"
          disabled={!!waiting || !turns.length}
          onClick={() => {
            void feedback();
            setText("");
            setEdit(undefined);
            setTurns([]);
            setPin(undefined);
          }}
        >
          <RotateCcw size={19} />
        </button>
      </header>
      {choosing && <QuestionPicker current={project} close={()=>choose(false)}
        askProject={(target,page)=>askProject(target,page,text,useModel)}/>}
      <div className="scroll">
        <button className="question-project" disabled={!!waiting} onClick={tap(()=>choose(true))}>
          <Folder size={18}/><span>{project ? project.title : "按项目提问"}</span>
          {project && <small>切换</small>}<ChevronRight size={16}/>
        </button>
        {!!missing && <small role="status">有 {missing} 条记录尚未同步，暂不参与提问。</small>}
        <div className="scope">
          <button
            aria-expanded={sources}
            onClick={() => {
              void feedback("selection");
              setSources(!sources);
              openMemory(false);
            }}
          >
            <FileText size={16} />
            {scope} · {usable.length} 条正文
            <ChevronRight size={14} />
          </button>
          <button
            className="memory-count"
            disabled={!!waiting}
            aria-expanded={memoryOpen}
            onClick={() => {
              setEdit(undefined);
              void feedback("selection");
              openMemory(!memoryOpen);
              setSources(false);
              setConfirmClear(false);
            }}
          >
            记忆 · {remembered.length + threads.length}
          </button>
          {available.device || available.online ? (
            <button
              aria-pressed={useModel}
              disabled={!!waiting}
              onClick={() => {
                void feedback("selection");
                setModel(!useModel);
              }}
            >
              {useModel ? modelLabel : "仅查原文"}
            </button>
          ) : (
            <small>离线检索</small>
          )}
        </div>
        {memoryError && <p role="status">未能更新记忆，请核对原文或本机存储空间。</p>}
        {memoryOpen && (
          <section className="memories">
            <small>仅显示当前范围内的本机记忆。查找时优先使用相关原句，资料改动后需重新记住。</small>
            {threads.map((thread) => (
              <div key={thread.id}>
                <strong>
                  {thread.label} · {thread.refs.length} 段
                </strong>
                <div className="memory-actions">
                  <button
                    disabled={!!waiting}
                    onClick={() => {
                      setTurns([
                        {
                          title: thread.label,
                          text: "",
                          refs: thread.refs,
                          mode: "ask",
                          steps: [{ id: "saved", label: "回顾记忆", detail: "", count: thread.refs.length }],
                          round: 0,
                          error: "",
                        },
                      ]);
                      setPin(undefined);
                      setEdit(undefined);
                      openMemory(false);
                    }}
                  >
                    继续研究
                  </button>
                  <button onClick={() => setEdit({ id: thread.id, label: thread.label })}>改名</button>
                  <button onClick={() => updateMemory(researchStore.forget(thread.id))}>忘记研究</button>
                </div>
                {edit?.id === thread.id && nameForm(thread.refs)}
              </div>
            ))}
            {remembered.map((ref, i) => (
              <div key={i}>
                <button className="extract" onClick={tap(() => read(ref))}>
                  <small>{ref.note.title}</small>
                  {ref.quote}
                </button>
                <div className="memory-actions">
                  <button
                    onClick={() => {
                      setPin(ref);
                      openMemory(false);
                    }}
                  >
                    加入下次提问
                  </button>
                  <button disabled={!!waiting} onClick={() => updateMemory(memory.set(ref, false))}>
                    忘记
                  </button>
                </div>
              </div>
            ))}
            <button
              onClick={() =>
                confirmClear ? updateMemory(memory.clear() && researchStore.clear()) : setConfirmClear(true)
              }
            >
              {confirmClear ? "确认清空本机所有范围的记忆" : "清空本机记忆"}
            </button>
          </section>
        )}
        {sources && (
          <div className="materials">
            {docs.map((note) => (
              <button key={note.id} onClick={() => read({ note, quote: "" })}>
                {note.title}
                {!usable.includes(note) && "（无正文）"}
              </button>
            ))}
          </div>
        )}
        {!turns.length && !waiting && (
          <div className="intro">
            <div className="spark">
              <Sparkles size={30} />
            </div>
            <h2>{project ? "想了解这个项目的什么？" : docs.length === 1 ? "问问这条记录" : "想从资料里找什么？"}</h2>
            <p>
              {!usable.length
                ? project ? "这个项目在本机还没有可提问的正文。请先添加记录或同步个人库。" : "这些记录只有图片或链接。请选择含正文的资料。"
                : automatic
                  ? "提问时会将问题、相关原文和最多两轮相关对话直接发给在线 AI。点「在线 AI」可切换为仅查原文。"
                  : canGenerate
                    ? "在设备上生成回答，点引用可核对原文。"
                    : !useModel
                      ? "仅列出相关原文。点「仅查原文」可重新开启 AI。"
                      : onlineEnabled
                        ? "将从摘录中找出相关原句。需要 AI 回答时，可先预览再发送。"
                        : "仅在本机查找相关原句。"}
            </p>
            {!!usable.length && (
              <div className="prompts">
                {usable.slice(0, 3).map((n) => (
                  <button key={n.id} onClick={() => submit("关于「" + n.title + "」，记录里提到了什么？")}>
                    <MessagesSquare size={17} />
                    <span>{n.title}</span>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {turns.map((turn, i) => (
          <div className="turn" key={i}>
            <div className="question">{turn.title}</div>
            <strong>
              <Sparkles size={17} />
              {turn.online
                ? "在线 AI"
                : turn.text
                  ? "设备端 AI"
                  : turn.mode === "todo"
                    ? "待办原句"
                    : turn.mode === "overview"
                      ? "原文要点"
                      : turn.mode === "compare"
                        ? "原文对照"
                        : "相关原文"}
            </strong>
            {turn.refs.length > 0 && (
              <small>
                从 {usable.length} 条正文中选用 {new Set(turn.refs.map((r) => r.note.id)).size} 条，共{" "}
                {turn.refs.length} 段原文。个人想法默认不发送。
              </small>
            )}
            {!!turn.steps.length && (
              <details className="researchTrail">
                <summary>查找过程 · {turn.steps.length} 步</summary>
                {turn.steps.map((step) => (
                  <div key={step.id}>{stepText(step)}</div>
                ))}
              </details>
            )}
            {turn.error && <p>{turn.error}</p>}
            {turn.text && (
              <article>
                {(!/\[\d+\]/.test(turn.text) ||
                  [...turn.text.matchAll(/\[(\d+)\]/g)].some((m) => !turn.refs[Number(m[1]) - 1])) && (
                  <small role="alert">回答缺少有效出处，请核对下方原文。</small>
                )}
                {turn.text.replace(/^[-*] +/gm, "• ").replace(/\*\*([^*\n]+)\*\*/g, "$1").split(/(\[\d+\])/g).map((part, j) => {
                  const ref = turn.refs[Number(part.match(/^\[(\d+)\]$/)?.[1]) - 1];
                  return ref ? (
                    <button key={j} className="cite" onClick={tap(() => read(ref))}>
                      {part}
                    </button>
                  ) : (
                    part
                  );
                })}
              </article>
            )}
            {turn.refs.map((ref, j) => {
              const visible = turn.expanded || j < 3 || ref.why === "统计口径与限制";
              if (!visible) return null;
              const memoryButton = (
                <button disabled={!!waiting} onClick={() => updateMemory(memory.set(ref, !has(ref)))}>
                  {has(ref) ? "忘记" : "记住原句"}
                </button>
              );
              const attach =
                turn === last &&
                !turn.online &&
                (canGenerate || onlineEnabled) &&
                ref.note.thought?.trim() &&
                turn.refs.findIndex((r) => r.note.id === ref.note.id) === j;
              return (
                <div key={j}>
                  <button className="extract" onClick={tap(() => read(ref))}>
                    <small>
                      <b>{j + 1}</b>
                      <span>{ref.note.title}</span>
                      <ChevronRight size={15} />
                    </small>
                    {ref.quote}
                  </button>
                  {turn.refs.length <= 3 ? (
                    <div className="memory-actions">
                      <small>{ref.why}</small>
                      {memoryButton}
                    </div>
                  ) : (
                    <details className="researchTrail">
                      <summary>{ref.why || "原文"} · 更多</summary>
                      {memoryButton}
                    </details>
                  )}
                  {attach && (
                    <details className="researchTrail">
                      <summary>{ref.includeThought ? "本次附上我的想法" : "我的想法 · 未附上"}</summary>
                      <p>{ref.note.thought.slice(0, 400)}</p>
                      <button
                        disabled={!!waiting}
                        onClick={() =>
                          changeTurn(turn, {
                            refs: turn.refs.map((r) =>
                              r === ref ? { ...r, includeThought: !r.includeThought } : r,
                            ),
                          })
                        }
                      >
                        {ref.includeThought ? "取消附上" : "下次回答附上，仅供背景"}
                      </button>
                    </details>
                  )}
                </div>
              );
            })}
            {!turn.expanded && turn.refs.some((ref, j) => j >= 3 && ref.why !== "统计口径与限制") && (
              <button className="soft" onClick={() => changeTurn(turn, { expanded: true })}>
                查看全部 {turn.refs.length} 段原文
              </button>
            )}
            {turn === last && !waiting && (
              <>
                <div className="memory-actions thread-actions">
                  {!!turn.refs.length && (
                    <button onClick={() => setEdit({ label: turn.title.slice(0, 160) })}>记住这次研究</button>
                  )}
                  {(onlineEnabled || canGenerate) &&
                    !turn.stopped &&
                    turn.round < maxRounds &&
                    turn.mode !== "todo" && (
                      <button onClick={tap(() => extend(turn))}>
                        {canGenerate ? modelLabel + " 补查" : "预览并让 AI 补查"}
                      </button>
                    )}
                </div>
                {edit && !edit.id && nameForm(turn.refs)}
                {available.device && useModel &&
                  (!turn.text || turn.refs.some((r) => r.includeThought)) &&
                  !!turn.refs.length && (
                    <button className="soft" onClick={tap(() => deviceAnswer(turn))}>
                      用设备端 AI 回答
                    </button>
                  )}
              </>
            )}
            {onlineEnabled && turn.refs.length > 0 && !turn.online && i === turns.length - 1 && (
              <button disabled={!!waiting} className="soft" onClick={tap(() => online(turn, i))}>
                <Sparkles size={16} />
                预览并用在线 AI 回答
              </button>
            )}
          </div>
        ))}
        {waiting && (
          <div role="status" className="turn">
            <div className="question">{waiting}</div>
            <p>{canGenerate ? "正在整理回答…" : "正在查找原文…"}</p>
          </div>
        )}
        <div ref={end} />
      </div>
      <div className="composer">
        {pin ? (
          <button className="pin" onClick={() => setPin(undefined)}>
            将引用「{pin.quote.slice(0, 18)}」 · 取消
          </button>
        ) : (
          <div className="chips">
            {actions
              .filter((a) => a.mode !== "compare" || usable.length > 1)
              .map((a) => (
                <button
                  key={a.mode}
                  disabled={!!waiting || !usable.length}
                  onClick={() => submit(a.question, a.mode)}
                >
                  <a.icon size={15} />
                  {a.mode === "overview" && !canGenerate ? "看关键原句" : a.label}
                </button>
              ))}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(text);
          }}
        >
          <input
            value={text}
            disabled={!usable.length}
            aria-label="输入问题"
            maxLength={450}
            enterKeyHint="send"
            placeholder={last ? "继续追问…" : "输入问题，查找相关原文…"}
            onChange={(e) => setText(e.target.value)}
          />
          <button disabled={!text.trim() || !!waiting} aria-label="提问">
            <ArrowUp size={21} />
          </button>
        </form>
        <small>
          {phase === "indexing"
            ? "正在准备智能检索，可先查关键词"
            : phase === "error"
              ? "智能检索不可用，已切换到关键词"
              : automatic
                ? "提问和补查会发送相关原文给在线 AI"
                : onlineEnabled ? "当前在本机处理 · 可预览后在线回答" : "仅在本机处理"}
        </small>
      </div>
    </main>
  );
}
