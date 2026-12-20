import { useRef, useState } from "react";
import { repair, type FailedCapture } from "./inbox";

export function Recovery({
  failures,
  reload,
  preview,
}: {
  failures: FailedCapture[];
  reload: () => Promise<unknown>;
  preview: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<{ id: string; files: File[] }>();
  const [expanded, expand] = useState(false);
  const album = useRef<HTMLInputElement>(null),
    selecting = useRef("");
  async function run() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (confirm) await repair(confirm.id, confirm.files);
      setConfirm(undefined);
      await reload();
    } catch {
      setError("未能导入，原件仍在本机。请检查剩余空间或重新选图。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="recovery">
      <button aria-expanded={expanded} disabled={busy} onClick={() => expand(!expanded)}>
        {busy ? "正在导入…" : "有 " + failures.length + " 条记录未导入"}{" "}
        <span>{expanded ? "收起" : "查看处理"}</span>
      </button>
      {expanded && (
        <>
          <input
            type="file"
            accept="image/*"
            multiple
            hidden
            ref={album}
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              event.target.value = "";
              if (!files.length) return;
              if (files.length > 8 || files.some((f) => !f.size || f.size > 40 * 1024 * 1024)) {
                setError("请选 1 到 8 张图片，每张不超过 40 MB。");
                return;
              }
              setError("");
              setConfirm({ id: selecting.current, files });
            }}
          />
          {failures.map(({ id, capture: c }, i) => (
            <div className="failed-item" key={id}>
              <strong>
                {c && preview
                  ? (c.title || c.body || c.source || (c.audio?.length ? "语音记录" : "图片记录")).slice(
                      0,
                      52,
                    )
                  : "待导入记录 " + (i + 1)}
              </strong>
              {c && (
                <small>
                  {new Date(c.created).toLocaleString("zh-CN")} · {c.count} 张图片
                  {c.audio?.length ? " · " + c.audio.length + " 段录音" : ""}
                </small>
              )}
              <p>
                {!c
                  ? "暂时无法读取这条记录。请检查本机空间，或回到原应用重新分享。"
                  : c.count
                    ? "图片或文字还没能存入资料库。可以重试，或替换这条记录的全部图片。"
                    : "请检查本机剩余空间后重试。"}
              </p>
              {!!c?.count && (
                <div className="source-tools">
                  {!!(c.body.trim() || c.source.trim() || c.audio?.length) && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        setConfirm({ id, files: [] });
                        setError("");
                      }}
                    >
                      {c.audio?.length ? "保留录音和文字" : "仅保留文字"}
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() => {
                      selecting.current = id;
                      album.current?.click();
                    }}
                  >
                    重新选图
                  </button>
                </div>
              )}
            </div>
          ))}
          <button className="soft" disabled={busy} onClick={() => run()}>
            重试导入
          </button>
          {error && !confirm && <p role="alert">{error}</p>}
          {confirm && (
            <div className="backdrop">
              <section className="leave-menu" role="alertdialog" aria-modal="true">
                <h3>
                  {confirm.files.length
                    ? "改用新选的 " + confirm.files.length + " 张图片？"
                    : "不导入原来的图片？"}
                </h3>
                <p>原来的图片会备份在本机，不再附在这条记录中。</p>
                {error && <p role="alert">{error}</p>}
                <button disabled={busy} onClick={run}>
                  {busy ? "正在导入…" : "确认导入"}
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    setConfirm(undefined);
                  }}
                >
                  取消
                </button>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
