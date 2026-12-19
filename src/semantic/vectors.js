// 核心仅使用标准 JavaScript。调用方负责取得模型字节，不在这里访问网络、文件、DOM 或 IPC。
const DIM=256,STRIDE=4+DIM/2;

export function normalize(v){
  let norm=0;
  for(let i=0;i<DIM;i++)norm+=v[i]*v[i];
  if(!norm)return null;
  const scale=1/Math.sqrt(norm);
  for(let i=0;i<DIM;i++)v[i]*=scale;
  return v;
}
export function cosine(a,b){
  let sum=0;
  for(let i=0;i<DIM;i++)sum+=a[i]*b[i];
  return sum;
}
export function average(vectors){
  const sum=new Float32Array(DIM);
  for(const v of vectors)for(let i=0;i<DIM;i++)sum[i]+=v[i];
  return normalize(sum);
}

export function loadEncoder(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(view.getUint32(0)!==0x4d435631)throw Error("无法识别语义模型");
  const start=8+view.getUint32(4,true);
  const vocab=JSON.parse(new TextDecoder().decode(bytes.subarray(8,start)));
  if(start+STRIDE*vocab.length!==bytes.length)throw Error("语义模型不完整");
  const offsets=new Map(vocab.map((word,i)=>[word,start+i*STRIDE]));
  // 中文最长词优先。英文优先整词，其次按词首和词中片段组合，避免把未知词当成独立语义。
  function encode(text){
    const sum=new Float32Array(DIM);
    for(const [run] of text.normalize("NFKC").toLowerCase().matchAll(/[一-鿿]+|[a-z]+/g)){
      const latin=run.charCodeAt(0)<128;
      for(let i=0;i<run.length;){
        let end=Math.min(run.length,i+(latin?24:8)),p;
        for(;end>i;end--){
          const s=run.slice(i,end);
          p=latin&&!i?offsets.get("▁"+s)??offsets.get(s):offsets.get(s);
          if(p!=null)break;
        }
        if(p==null){i++;continue;}
        const scale=view.getFloat32(p,true)*(latin&&end-i===1?0.2:1);
        p+=4;
        for(let j=0;j<DIM;j+=2){
          const packed=bytes[p++];
          sum[j]+=((packed&15)-7)*scale;
          sum[j+1]+=((packed>>4)-7)*scale;
        }
        i=end;
      }
    }
    return normalize(sum);
  }
  return encode;
}
