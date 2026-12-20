import { feedback, tap } from "./haptics";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AudioLines, PencilLine, X, Play, Pause } from "lucide-react";
type Playback = { playing: boolean; time: number; duration: number; output: string; muted: boolean };
// 序列化读取和释放。快速换段时，上一段的异步读取不能在新一段之后启动。
let pending = Promise.resolve();
function command(action: string, args: Record<string, unknown> = {}) {
  const next = pending.then(() => invoke<Playback>("recording_playback", { action, ...args }));
  pending = next.then(
    () => {},
    () => {},
  );
  return next;
}
export async function stopPlayback() {
  await command("close");
}
function timestamp(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)].map((v) => String(v).padStart(2, "0")).join(":");
}
function Player({ name, draft }: { name: string; draft: boolean }) {
  const [state, update] = useState<Playback>();
  const [failed, fail] = useState(false);
  const [seek, preview] = useState<number>();
  const [dragging, drag] = useState(false);
  function run(action: string, args?: Record<string, unknown>) {
    void command(action, args).then(update, () => fail(true));
  }
  useEffect(() => {
    run("open", { name, draft });
    const pause = () => {
      if (document.hidden) run("pause");
    };
    document.addEventListener("visibilitychange", pause);
    return () => {
      document.removeEventListener("visibilitychange", pause);
      void command("close").catch(() => {});
    };
  }, [name, draft]);
  useEffect(() => {
    if (failed || !state?.playing) return;
    const timer = window.setTimeout(() => run("status"), 250);
    return () => clearTimeout(timer);
  }, [state, failed]);
  if (failed) return <small role="alert">未能播放，请收起原音后重试。</small>;
  if (!state) return <small>正在打开原音…</small>;
  return (
    <div className="player">
      <button
        type="button"
        aria-label={state.playing ? "暂停录音" : "播放录音"}
        onClick={tap(() => run(state.playing ? "pause" : "play"))}
      >
        {state.playing ? <Pause size={21} /> : <Play size={21} />}
      </button>
      <div>
        <input
          aria-label="录音进度"
          type="range"
          min={0}
          max={state.duration}
          step={0.01}
          value={seek ?? state.time}
          onChange={(e) => {
            const position = e.currentTarget.valueAsNumber;
            if (dragging) preview(position);
            else run("seek", { position });
          }}
          onPointerDown={() => drag(true)}
          onPointerUp={(e) => {
            drag(false);
            if (seek !== undefined) run("seek", { position: e.currentTarget.valueAsNumber });
            preview(undefined);
          }}
          onPointerCancel={() => {
            drag(false);
            preview(undefined);
          }}
          onBlur={() => {
            drag(false);
            preview(undefined);
          }}
        />
        <small>
          {timestamp(seek ?? state.time)} / {timestamp(state.duration)}
          <span>{state.muted ? "媒体音量为零，请调高音量" : state.output}</span>
        </small>
      </div>
    </div>
  );
}

// 原音按需加载，一次只保留一段。切换录音、退出详情或丢弃草稿时立即停止并释放。
export function Recordings({
  files,
  remove,
  correct,
  disabled = false,
}: {
  files: string[];
  correct?: () => void;
  remove?: (file: string) => void;
  disabled?: boolean;
}) {
  const [selected, select] = useState("");
  const [confirm, ask] = useState("");
  const file = files.includes(selected) ? selected : "";
  useEffect(() => {
    if (disabled) select("");
  }, [disabled]);
  if (!files.length) return null;
  return (
    <div className="recordings">
      <div className="recording-tools">
        <div className="tracks">
          {files.map((name, i) => (
            <div key={name} className="track">
              <button
                type="button"
                aria-expanded={file === name}
                disabled={disabled}
                onClick={() => {
                  void feedback("selection");
                  select(file === name ? "" : name);
                  ask("");
                }}
              >
                <AudioLines size={17} />
                {(file === name ? "收起原音" : "回听原音") + (files.length > 1 ? " " + (i + 1) : "")}
              </button>
              {remove && (
                <button
                  type="button"
                  aria-label={"移除录音 " + (i + 1)}
                  disabled={disabled}
                  onClick={() => ask(name)}
                >
                  <X size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
        {correct && (
          <button className="correct" disabled={disabled} onClick={tap(correct)}>
            <PencilLine size={16} />
            校对转写
          </button>
        )}
      </div>
      {file && !disabled && <Player key={file} name={file} draft={!!remove} />}
      {remove && confirm && (
        <div className="backdrop">
          <section className="leave-menu" role="alertdialog" aria-modal="true">
            <h3>移除第 {files.indexOf(confirm) + 1} 段录音？</h3>
            <p>草稿中的文字会保留。</p>
            <button onClick={() => ask("")}>取消</button>
            <button
              className="danger"
              onClick={() => {
                if (file === confirm) select("");
                remove(confirm);
                ask("");
              }}
            >
              移除录音
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
