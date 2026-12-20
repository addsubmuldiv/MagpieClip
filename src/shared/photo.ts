// 端上解码；小图保留原件，超过同步上限的照片先在本机缩小再写入草稿。
export async function readPhoto(file:File):Promise<string>{
  if(!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)||!file.size||file.size>40*1024*1024)
    throw Error("请选择不超过 40 MB 的照片。");
  const src=await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(Error("图片读取失败。"));
    reader.onload=()=>resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
  if(file.size<=2940000&&/^image\/(jpeg|png)$/.test(file.type))return src;
  return compactPhoto(src,2500,3920000);
}

export async function compactPhoto(url:string,size=1280,limit=2000000) {
  const image=new Image();
  image.src=url;
  try{await image.decode();}catch{throw Error("无法打开图片，请换用 PNG 或 JPEG 图片。");}
  const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d")!;
  const scale=Math.min(1,size/image.naturalWidth,size/image.naturalHeight);
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  for(const quality of [.92,.82,.68,.52]){
    const src=canvas.toDataURL("image/jpeg",quality);
    if(src.startsWith("data:image/jpeg;base64,")&&src.length<=limit)return src;
  }
  throw Error("图片过大，请缩小后重试。");
}
