import { ArrowDown, Check, CircleAlert, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { feedback } from "./haptics";

const threshold = 84;
type Props = {
  list: RefObject<HTMLElement>;
  connected: boolean;
  refresh: () => Promise<void>;
  result: string;
  warning: boolean;
};

// WKWebView 开始原生纵向滚动时会取消 pointer 事件。只接管从列表顶端开始的单指下拉。
export function PullSync({ list, connected, refresh, result, warning }: Props) {
  const latest = useRef(refresh);
  latest.current = refresh;
  const [pull, setPull] = useState(0);
  const [phase, setPhase] = useState<"idle" | "running" | "done">("idle");
  useEffect(() => {
    if (!list.current) return;
    const node = list.current;
    let origin: { x: number; y: number } | undefined;
    let tracking = false, armed = false, running = false, live = true;
    let timer: number | undefined;
    function cancel() {
      origin = undefined;
      if (tracking) setPull(0);
      tracking = armed = false;
    }
    function start(e: TouchEvent) {
      cancel();
      if (running || e.touches.length !== 1 || node.scrollTop > 0 || node.inert ||
          (e.target as Element).closest("input,textarea,select,[contenteditable],.swipe-row[data-open]")) return;
      const point = e.touches[0];
      origin = { x: point.clientX, y: point.clientY };
    }
    function move(e: TouchEvent) {
      if (!origin) return;
      if (e.touches.length !== 1 || !e.cancelable || node.scrollTop > 0) return cancel();
      const dx = e.touches[0].clientX - origin.x;
      const dy = e.touches[0].clientY - origin.y;
      if (!tracking) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
        if (dy < Math.abs(dx) * 1.35 || dy <= 0) return cancel();
        tracking = true;
        window.clearTimeout(timer);
        setPhase("idle");
      }
      e.preventDefault();
      if (dy >= threshold && !armed) void feedback("selection");
      armed = dy >= threshold;
      setPull(Math.max(0, Math.min(134, dy)));
    }
    async function end() {
      const trigger = tracking && armed && !document.hidden && !node.inert;
      cancel();
      if (!trigger) return;
      running = true;
      setPhase("running");
      try {
        await latest.current();
      } finally {
        running = false;
        if (live) {
          setPhase("done");
          timer = window.setTimeout(() => setPhase("idle"), 1700);
        }
      }
    }
    node.addEventListener("touchstart", start, { passive: true });
    node.addEventListener("touchmove", move, { passive: false });
    node.addEventListener("touchend", end);
    node.addEventListener("touchcancel", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      live = false;
      window.clearTimeout(timer);
      node.removeEventListener("touchstart", start);
      node.removeEventListener("touchmove", move);
      node.removeEventListener("touchend", end);
      node.removeEventListener("touchcancel", cancel);
      document.removeEventListener("visibilitychange", cancel);
    };
  }, [list]);

  const action = connected ? "同步" : "刷新";
  const armed = pull >= threshold;
  const Icon = phase === "running" ? LoaderCircle : phase === "done" ? (warning ? CircleAlert : Check) : ArrowDown;
  return (
    <div className="pull-sync" role="status" data-phase={phase} data-armed={armed} data-pulling={pull > 0}
      style={{height: phase === "idle" ? pull * 0.55 : 38}}>
      {(pull > 0 || phase !== "idle") && <>
        <Icon size={17} aria-hidden="true"/>
        {phase === "running" ? "正在" + action + "…" : phase === "done" ? result : (armed ? "松开" : "下拉") + action}
      </>}
    </div>
  );
}
