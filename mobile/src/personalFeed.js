// 只在内存里合并。下载完成后本机记录接替在线条目，保留本机草稿和待同步修改。
export function combineNotes(local,online){
  const ids=new Set(local.map(n=>n.id));
  const incoming=online.filter(n=>!n.magpieId||!ids.has(n.magpieId.replaceAll("-","")));
  if(!incoming.length)return local;
  return [...local,...incoming].sort((a,b)=>(+b.date||0)-(+a.date||0));
}

// 列表摘要去掉常见排版符号，完整正文仍交给共享 Markdown 渲染器。
export function readableLine(text){
  return text.replace(/^\s*#{1,6}\s+/gm,"").replace(/!\[图片\d+\](?!\()/g,"")
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g,"$1").replace(/(\*\*|__|~~|\x60)([^\n]+?)\1/g,"$2")
    .replace(/\s+/g," ").trim();
}
