import { useRef, useState, type ReactNode } from "react";
import { Bookmark, Star, Trash2 } from "lucide-react";
import { feedback } from "./haptics";
import { update, type Entry } from "./inbox";

type Side = "left" | "right";
export type Revealed = { id: string; side: Side } | null;
const width = { left: 86, right: -160 };
type Flag = "favorite" | "later";

// 只露出操作，松手不修改资料。按下按钮后复用详情页的版本校验和保存路径。
export function SwipeRow({
  note,
  side,
  reveal,
  save,
  remove,
  disabled,
  children,
}: {
  note: Entry;
  side?: Side;
  reveal: (value: Revealed) => void;
  save: (next: Entry) => void;
  remove: () => void;
  disabled: boolean;
  children: ReactNode;
}) {
  const start = useRef<{ x: number; y: number; offset: number; locked: boolean }>();
  const blockClick = useRef(false);
  const [interacted, setInteracted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  const [drag, move] = useState<number | null>(null);
  const open = disabled ? undefined : side;
  const offset = drag ?? (open ? width[open] : 0);
  async function toggle(key: Flag) {
    if (busy || disabled) return;
    setBusy(true);
    fail(false);
    try {
      const next = await update(note, { [key]: !note[key] });
      save(next);
      void feedback("selection");
      reveal(null);
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  }
  function mark(key: Flag, label: string, icon: ReactNode) {
    return (
      <button
        className={"flag-" + key}
        tabIndex={open === (key === "later" ? "left" : "right") ? 0 : -1}
        disabled={busy}
        onClick={() => void toggle(key)}
      >
        {icon}
        {label}
      </button>
    );
  }
  return (
    <>
      <div
        className="swipe-row"
        data-open={open}
        onPointerDown={(e) => {
          blockClick.current = false;
          if (disabled || busy || !e.isPrimary || e.button !== 0) return;
          const target = (e.target as Element).closest(".row");
          if (!target) return;
          target.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, y: e.clientY, offset, locked: false };
        }}
        onPointerMove={(e) => {
          const point = start.current;
          if (!point || !e.isPrimary) return;
          const dx = e.clientX - point.x,
            dy = e.clientY - point.y;
          if (!point.locked) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
            if (Math.abs(dx) < Math.abs(dy) * 1.35) {
              start.current = undefined;
              return;
            }
            point.locked = true;
            setInteracted(true);
            blockClick.current = true;
          }
          move(
            Math.max(
              open === "left" ? 0 : width.right,
              Math.min(open === "right" ? 0 : width.left, point.offset + dx),
            ),
          );
        }}
        onPointerUp={(e) => {
          if (!e.isPrimary) return;
          const point = start.current;
          start.current = undefined;
          move(null);
          if (!point?.locked || disabled) return;
          const dx = e.clientX - point.x;
          const direction = dx > 0 ? "left" : "right";
          let next = open;
          if (Math.abs(dx) >= 32) next = open && open !== direction ? undefined : direction;
          if (next && next !== open) void feedback("selection");
          reveal(next ? { id: note.id, side: next } : null);
        }}
        onPointerCancel={() => {
          start.current = undefined;
          move(null);
        }}
        onClickCapture={(e) => {
          if (!(e.target as Element).closest(".row")) return;
          if (blockClick.current || open || busy) {
            e.stopPropagation();
            if (!blockClick.current && !busy) reveal(null);
            blockClick.current = false;
          }
        }}
      >
        <div
          className="swipe-content"
          style={{
            transform: "translate3d(" + offset + "px,0,0)",
            transition: drag !== null ? "none" : undefined,
          }}
        >
          {children}
          {interacted && (
            <div className="swipe-actions leading" aria-hidden={open !== "left"} style={{ width: width.left }}>
              {mark("later", note.later ? "取消稍后读" : "稍后读", <Bookmark size={19} />)}
            </div>
          )}
          {interacted && (
            <div
              className="swipe-actions trailing"
              aria-hidden={open !== "right"}
              style={{ width: -width.right }}
            >
              {mark("favorite", note.favorite ? "取消收藏" : "收藏", <Star size={19} />)}
              <button className="flag-delete" tabIndex={open === "right" ? 0 : -1}
                disabled={busy || !open} onClick={() => { void feedback(); remove(); }}>
                <Trash2 size={19} />删除
              </button>
            </div>
          )}
        </div>
      </div>
      {error && <small role="alert">标记未能保存，请重新打开这条记录后再试。</small>}
    </>
  );
}
