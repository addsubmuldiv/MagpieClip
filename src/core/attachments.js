// 文件名包含内容摘要。同一库按存储位置复用原图与缩略图，切换库时作废所有在途请求。
export function createAttachmentCache({read,thumbnail}){
  const originals=new Map(),thumbs=new Map(),pending=new Map();
  let generation=0;
  function clear(){
    generation++;
    originals.clear();
    thumbs.clear();
    pending.clear();
  }
  async function get(name,file,small=false){
    const epoch=generation;
    if(file.startsWith("data:")){
      const url=small?await thumbnail(file):file;
      return epoch===generation?url:undefined;
    }
    const key=(small?"thumb:":"original:")+name.split(":")[0]+":"+file;
    const cache=small?thumbs:originals;
    if(cache.has(key))return cache.get(key);
    if(pending.has(key))return pending.get(key);
    const load=async()=>{
      if(!small)return read(name,file);
      const url=await get(name,file);
      return epoch===generation&&url?thumbnail(url):undefined;
    };
    const request=load().then(url=>{
      if(epoch!==generation)return;
      cache.set(key,url);
      if(cache.size>(small?96:2))cache.delete(cache.keys().next().value);
      return url;
    }).finally(()=>{
      if(epoch===generation)pending.delete(key);
    });
    pending.set(key,request);
    return request;
  }
  return {clear,get,get generation(){return generation;}};
}
