import { invoke } from "@tauri-apps/api/core";

// 只在用户明确触发的操作上调用。触感不可用不阻塞输入、拍照或保存。
export function feedback(kind: "tap" | "selection" | "success" = "tap") {
  return invoke<void>("haptic", { kind }).catch(() => {});
}

export function tap(action: () => unknown) {
  return () => {
    void feedback();
    action();
  };
}
