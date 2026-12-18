// 只移除与元数据完全一致的摘要块，避免把用户的引用误作摘要。
function block(summary,nl) {
  const text=summary.replace(/\s+/g," ").trim().replace(/[\\\x60*_{}[\]<>()#!|~=]/g,"\\$&");
  return "> **AI 摘要**"+nl+"> "+text;
}
export function withoutSummary(rest,summary,position,nl) {
  if(!summary)return rest;
  const quote=block(summary,nl);
  if(position==="bottom"){
    const suffix=nl+nl+quote+nl;
    return rest.endsWith(suffix)?rest.slice(0,-suffix.length):rest;
  }
  const prefix=nl+quote+nl+nl;
  return rest.startsWith(prefix)?rest.slice(prefix.length):rest;
}
export function withSummary(raw,summary,position="top"){
  if(!summary?.trim())return raw;
  const nl=raw.includes("\r\n")?"\r\n":"\n";
  const quote=block(summary,nl);
  if(position==="bottom")return raw+nl+nl+quote+nl;
  const offset=/^\uFEFF?---\r?\n[\s\S]*?\n---\r?\n/.exec(raw)?.[0].length||0;
  return raw.slice(0,offset)+nl+quote+nl+nl+raw.slice(offset);
}
