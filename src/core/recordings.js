// 文件名只有摘要与受支持的扩展名。附件链接不属于转写正文，也不进入检索或模型输入。
const types = { m4a:"audio/mp4", mp3:"audio/mpeg", wav:"audio/wav", aac:"audio/aac",
  flac:"audio/flac", caf:"audio/x-caf", aif:"audio/aiff", aiff:"audio/aiff" };
export function audioType(file){
  const match=/^[a-f0-9]{64}\.([a-z0-9]+)$/.exec(file);
  return match && Object.hasOwn(types,match[1]) ? types[match[1]] : "";
}
export function audioURL(file,bytes){
  const type=audioType(file);
  if(!type||!bytes.byteLength)throw Error("无法读取录音");
  return URL.createObjectURL(new Blob([bytes],{type}));
}
