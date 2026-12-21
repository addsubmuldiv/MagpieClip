import { useState } from "react";
import { Bookmark, Ellipsis, Sparkles, Star, Trash2 } from "lucide-react";
import { Modal } from "../../src/shared/Modal";
import { tap } from "./haptics";
import type { Entry } from "./inbox";

type Props = {
  selected: Entry[];
  available: Entry[];
  busy: boolean;
  select: (ids: string[] | null) => void;
  ask: () => void;
  mark: (key: "favorite" | "later", value: boolean) => void;
  remove: () => void;
};

export function BatchBar({ selected, available, busy, select, ask, mark, remove }: Props) {
  const [menu, show] = useState(false);
  const count = selected.length;
  const all = !!count && count === available.length;
  const favorite = selected.every(n => n.favorite);
  const later = selected.every(n => n.later);
  const action = (run: () => void) => tap(() => { show(false); run(); });
  return (
    <div className="batch-bar">
      <button aria-label="取消选择" disabled={busy} onClick={tap(() => select(null))}>取消</button>
      <strong role="status">{busy ? "正在保存…" : "已选 " + count + " 条"}</strong>
      <button disabled={busy || !available.length}
        aria-label={all ? "取消全选" : "全选列表中的 " + available.length + " 条本机记录"}
        onClick={tap(() => select(all ? [] : available.map(n => n.id)))}>
        {all ? "取消全选" : "全选"}
      </button>
      <button className="batch-more" aria-label="更多操作" aria-expanded={menu}
        disabled={busy || !count} onClick={tap(() => show(true))}><Ellipsis size={24}/></button>
      {menu && count > 0 && (
        <Modal className="deep-panel batch-menu" title={"已选 " + count + " 条"} onClose={() => show(false)}>
          <button onClick={action(() => mark("favorite", !favorite))}>
            <Star size={19}/>{favorite ? "取消收藏" : "收藏"}
          </button>
          <button onClick={action(() => mark("later", !later))}>
            <Bookmark size={19}/>{later ? "移出稍后读" : "稍后读"}
          </button>
          <button onClick={action(ask)} disabled={!selected.some(n => n.body.trim() && n.body.trim() !== n.source.trim())}>
            <Sparkles size={19}/>问已选 {count}
          </button>
          <button className="danger" onClick={action(remove)}><Trash2 size={19}/>删除</button>
        </Modal>
      )}
    </div>
  );
}
