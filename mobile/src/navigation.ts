import { useLayoutEffect, useRef } from "react";
import { feedback } from "./haptics";

// 手势和返回键共用退出条件。页面动画只移动最上层，底下的列表保留滚动位置和选中状态。
export function usePushPage(back: () => void, beforeBack?: () => boolean, mounted = true) {
  const page = useRef<HTMLElement>(null);
  const exit = useRef<() => void>(() => {});
  const callbacks = useRef({ back, beforeBack });
  useLayoutEffect(() => {
    callbacks.current = { back, beforeBack };
    if (page.current) page.current.inert = page.current.getAttribute("aria-hidden") === "true";
  });
  useLayoutEffect(() => {
    const target = page.current;
    if (!mounted || !target) return;
    const el = target;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    let leaving = false;
    let drag: { x: number; y: number; time: number; distance: number; locked: boolean } | undefined;

    function animate(from: number, to: number, duration: number, done?: () => void) {
      animation?.cancel();
      el.style.transform = "";
      const frames = reduced.matches
        ? [{ opacity: from ? 0 : 1 }, { opacity: to ? 0 : 1 }]
        : [from, to].map((x) => ({ transform: "translate3d(" + x + "px,0,0)" }));
      animation = el.animate(frames, {
        duration: reduced.matches ? 90 : duration,
        fill: done ? "forwards" : "none",
        easing: "cubic-bezier(.22,.8,.23,1)",
      });
      animation.onfinish = () => done?.();
    }
    function restore() {
      if (drag?.locked && !reduced.matches) animate(drag.distance, 0, 170);
      drag = undefined;
    }
    function goBack() {
      if (leaving) return;
      if (callbacks.current.beforeBack?.() === false) {
        restore();
        return;
      }
      leaving = true;
      const from = drag?.distance ?? 0;
      drag = undefined;
      el.classList.add("leaving");
      if (el.contains(document.activeElement)) (document.activeElement as HTMLElement)?.blur();
      animate(from, el.offsetWidth, Math.max(110, 210 * (1 - from / el.offsetWidth)), () =>
        callbacks.current.back(),
      );
    }
    exit.current = goBack;
    animate(el.offsetWidth, 0, 260);

    function start(e: TouchEvent) {
      if (e.touches.length !== 1) {
        restore();
        return;
      }
      const point = e.touches[0];
      if (
        leaving ||
        point.clientX > 36 ||
        el.querySelector('[aria-modal="true"]') ||
        (e.target as Element).closest("input,textarea,select,.tracks,.chips,[contenteditable]") ||
        window.getSelection()?.isCollapsed === false
      )
        return;
      drag = { x: point.clientX, y: point.clientY, time: e.timeStamp, distance: 0, locked: false };
    }
    function move(e: TouchEvent) {
      if (!drag) return;
      if (e.touches.length !== 1 || !e.cancelable) {
        restore();
        return;
      }
      const dx = e.touches[0].clientX - drag.x;
      const dy = e.touches[0].clientY - drag.y;
      if (!drag.locked) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
        if (dx <= Math.abs(dy) * 1.35) {
          drag = undefined;
          return;
        }
        drag.locked = true;
        animation?.cancel();
      }
      e.preventDefault();
      drag.distance = Math.min(el.offsetWidth, Math.max(0, dx));
      if (!reduced.matches) el.style.transform = "translate3d(" + drag.distance + "px,0,0)";
    }
    function end(e: TouchEvent) {
      if (!drag?.locked) {
        drag = undefined;
        return;
      }
      if (e.cancelable) e.preventDefault();
      const speed = drag.distance / Math.max(1, e.timeStamp - drag.time);
      if (drag.distance > el.offsetWidth * 0.32 || (drag.distance > 48 && speed > 0.55)) {
        void feedback("selection");
        goBack();
      } else restore();
    }
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end, { passive: false });
    el.addEventListener("touchcancel", restore);
    return () => {
      animation?.cancel();
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", restore);
    };
  }, [mounted]);
  return { page, dismiss: () => exit.current() };
}
