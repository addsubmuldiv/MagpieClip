// 仅此适配器知道知识库读写、历史和同步的桌面命令名与事件封装。
export function desktopLibrary(invoke,listen){
  const command=name=>args=>invoke(name,args);
  return {
    load:()=>invoke("load_library"),
    batch:command("library_batch"),
    tags:command("update_tags"),
    manage:command("manage_library"),
    history:command("library_history"),
    restore:command("restore_version"),
    sync:command("sync_library"),
    compareResearch:command("compare_research"),
    resolveResearch:command("resolve_research"),
    resolve:command("resolve_sync"),
    onProgress:fn=>listen("sync-progress",({payload})=>fn(payload)),
    onFinished:fn=>listen("sync-finished",({payload})=>fn(payload))
  };
}
