import fs from "node:fs";
import path from "node:path";
import {createHash, randomBytes, webcrypto} from "node:crypto";
import {parse} from "../src/library/notes.js";
import {loadResearch,validateRules} from "../src/library/research-store.js";
import {decodeFeed} from "../src/library/feed-store.js";

globalThis.crypto ??= webcrypto;
export const digest = data => createHash("sha256").update(data).digest("hex");
export const random = () => randomBytes(24).toString("base64url");
export const md = (title,value) => "# "+title+"\n\n~~~json\n"+JSON.stringify(value,null,2)+"\n~~~\n";
export function decode(raw) {
  const result = JSON.parse(raw.match(/\n~~~json\r?\n([\s\S]+)\r?\n~~~\s*$/)?.[1] ?? "");
  if(result.format !== 1) throw Error("不支持的研究数据版本");
  return result;
}
export function fail(status,message="操作失败") { throw Object.assign(Error(message),{status}); }
export const research = ".magpieclip-research/";
export const history = ".magpieclip-history/";
const revision = /^\.magpieclip-history\/[a-f0-9]{64}\/[1-9]\d{0,18}-[a-f0-9]{32}-([a-f0-9]{64})\.md$/;
export const attachment = /^attachments\/([a-f0-9]{64})\.(png|jpg|m4a|mp3|wav|aac|flac|caf|aiff|aif)$/;
export const audio = p => attachment.test(p) && !/\.(?:png|jpg)$/.test(p);
export const maxAudio = 32 * 1024 * 1024;
const visible = p => !p.split("/").some(s=>/^[.@]/.test(s)||s==="#recycle");
export const note = p => /\.md$/i.test(p) && visible(p);
export function valid(p) {
  if(p.startsWith(".magpieclip-history"))
    return /^\.magpieclip-history(?:\/[a-f0-9]{64})?$/.test(p)||revision.test(p);
  const parts=p.split("/");
  return p.length<=4096 && parts.length<=64 && parts.every(s=>s && Buffer.byteLength(s)<=255 &&
    !/[<>:"\\|?*\x00-\x1f\x7f]|[ .]$/.test(s) && !/^(?:@|#recycle$)/.test(s) &&
    (!s.startsWith(".") || s===".magpieclip-trash" || s===".magpieclip-research"));
}
export function atomic(file,data) {
  const tmp=path.join(path.dirname(file),".partial-"+random());
  const fd=fs.openSync(tmp,"wx",0o600);
  try {
    try {fs.writeFileSync(fd,data);fs.fsyncSync(fd);} finally { fs.closeSync(fd); }
    // Windows 后台扫描可能短暂占用刚写入的授权文件。只重试原子替换，不能先删旧文件。
    for(let attempt=0;;attempt++){
      try{fs.renameSync(tmp,file);break;}
      catch(e){
        if(process.platform!=="win32"||!["EPERM","EBUSY"].includes(e.code)||attempt>=4)throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*(2**attempt));
      }
    }
  } finally { fs.rmSync(tmp,{force:true}); }
}
export const readJSON=(file,otherwise)=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):otherwise;
export function init(dir,{storageOnly=true}={}) {
  process.umask(0o077);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  for(const file of [dir,path.join(dir,"library"),path.join(dir,"private")]){
    if(!fs.existsSync(file))fs.mkdirSync(file,{mode:0o700});
    if(!fs.lstatSync(file).isDirectory()) throw Error("需要独立目录");
  }
  const root=path.join(dir,"library"),priv=path.join(dir,"private");
  const file=name=>path.join(priv,name);
  const save=(name,data)=>atomic(file(name),JSON.stringify(data));
  const read=(name,otherwise)=>readJSON(file(name),otherwise);
  // 每次启动都换一个标记。轮询只读内存，不遍历目录。生成页、快照和历史不参与双向同步。
  let syncRevision=random();
  function changed(p,folder=false){
    if(folder?visible(p):note(p)||attachment.test(p)||p===research+"schema.md"||p===research+"feed.md")
      syncRevision=random();
  }
  // 所有用户路径都从库根逐段解析。拒绝软链、硬链、特殊文件和保留目录。
  function target(rel) {
    if(!rel)return root;
    if(!valid(rel))fail(400);
    let current=root;
    for(const part of rel.split("/")){
      current=path.join(current,part);
      const stat=fs.lstatSync(current,{throwIfNoEntry:false});
      if(stat && !(stat.isDirectory()||stat.isFile()&&stat.nlink===1))fail(403);
    }
    return current;
  }
  function bytes(rel) {
    const f=target(rel),s=fs.statSync(f);
    if(!s.isFile()||s.size>(audio(rel)?maxAudio:4194304))fail(413);
    return fs.readFileSync(f);
  }
  function files(dir="",out=[]) {
    for(const name of fs.readdirSync(target(dir))){
      if(name.startsWith(".partial-")||name.startsWith("@")||name==="#recycle")continue;
      const p=dir?dir+"/"+name:name;
      if(!valid(p))continue;
      const s=fs.statSync(target(p));
      if(s.isDirectory())files(p,out);
      else if(/\.md$/i.test(p)||attachment.test(p))out.push(p);
    }
    return out.sort();
  }
  const readPage=async p=>fs.existsSync(target(research+p))?bytes(research+p).toString("utf8"):null;
  function page(p,data){
    if(Buffer.byteLength(data)>4194304)fail(413);
    const f=target(research+p);
    fs.mkdirSync(path.dirname(f),{recursive:true});
    atomic(f,data);
    changed(research+p);
  }
  if(!storageOnly&&!fs.existsSync(target(research+"schema.md"))&&!fs.existsSync(target(research+"state.md")))
    page("schema.md",md("课题规则",{format:1,topics:[],assign:{}}));
  const io={
    acceptReplicaLinks:true,
    read:readPage,
    async write(p,before,data){
      if(await readPage(p)!==before)fail(409);
      page(p,data);
    },
    async snapshot(r){
      const key="originals/"+r.id+".md";
      if(await readPage(key)!==null)return;
      const raw=bytes(r.name.slice(4));
      if(r.version!==digest(raw))fail(409);
      page(key,raw.toString("utf8"));
    }
  };
  async function rebuild(){
    const rows=files().filter(note).map(p=>{
      const raw=bytes(p).toString("utf8");
      return parse({name:"nas:"+p,version:digest(raw),raw});
    });
    const data=await loadResearch(rows,io);
    await data.publish();
    return data;
  }
  // 外部修改巡检只为元数据有变化的文件重算摘要，避免每次扫描都读入全部图片。
  let stamps=new Map();
  function manifest() {
    const next=new Map();
    for(const p of files()){
      const s=fs.statSync(target(p),{bigint:true});
      const stamp=[s.ino,s.size,s.mtimeNs,s.ctimeNs].join(":");
      const prev=stamps.get(p);
      next.set(p,prev?.stamp===stamp?prev:{stamp,hash:digest(bytes(p))});
    }
    stamps=next;
    return Object.fromEntries([...next].map(([p,row])=>[p,row.hash]));
  }
  return {root,priv,file,save,read,bytes,files,target,io,rebuild,manifest,storageOnly,changed,syncRevision:()=>syncRevision};
}

export function validatePage(rel,text,storageOnly){
  if(rel===research+"schema.md")validateRules(decode(text));
  else if(rel===research+"feed.md")decodeFeed(text);
  else if(rel.startsWith(history)){
    if(revision.exec(rel)?.[1]!==digest(text))fail(422);
  }else if(rel.startsWith(research)){
    if(!storageOnly)fail(403);
    const page=rel.slice(research.length);
    if(page==="state.md"){
      const {records,pages}=decode(text);
      if(!Array.isArray(records)||!pages||typeof pages!=="object"||Array.isArray(pages))fail(422);
    }else if(!/^(?:index|log|(?:topics|concepts|originals)\/[a-zA-Z0-9_-]{1,100})\.md$/.test(page))fail(403);
  }
}
