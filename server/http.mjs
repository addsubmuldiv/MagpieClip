import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import {timingSafeEqual} from "node:crypto";
import {init,valid,fail,random,digest,atomic,attachment,research,history,note,validatePage} from "./store.mjs";
import {queue} from "./jobs.mjs";

const equal=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.length===b.length&&
  timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const tag=data=>'"'+digest(data)+'"';
const opId=/^[a-zA-Z0-9_-]{16,90}$/;
const prefix="/library/";
const urlOf=p=>prefix+p.split("/").map(encodeURIComponent).join("/");
function rel(url){
  if(!url.startsWith(prefix)||/%2f|%5c/i.test(url))fail(400);
  let p;
  try{p=decodeURIComponent(url.slice(prefix.length).replace(/\/$/,""));}catch{fail(400);}
  if(p&&!valid(p))fail(400);
  return p;
}
function xmlResource(p,dir){
  const href=urlOf(p)+(dir&&p?"/":"");
  return "<d:response><d:href>"+href+"</d:href><d:propstat><d:prop><d:resourcetype>"+
    (dir?"<d:collection/>":"")+"</d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>";
}
async function body(req,max){
  let size=0;
  const parts=[];
  for await(const part of req){
    size+=part.length;
    if(size>max)fail(413);
    parts.push(part);
  }
  return Buffer.concat(parts);
}
function json(raw){
  try{return JSON.parse(raw.toString("utf8"));}catch{fail(400);}
}
function checkDevice(store,req,write){
  const auth=req.headers.authorization||"";
  if(!auth.startsWith("Basic "))fail(401);
  const [id,pw]=Buffer.from(auth.slice(6),"base64").toString().split(":");
  const device=store.read("devices.json",{})[id];
  if(!device||!pw||!equal(device.hash,digest(pw)))fail(401);
  if(write&&device.readonly)fail(403);
  return id;
}
function pair(store,payload){
  const entry=store.read("pair.json",null);
  if(!entry||entry.expires<Date.now()||typeof payload.code!=="string"||!equal(entry.hash,digest(payload.code)))fail(403);
  fs.unlinkSync(store.file("pair.json"));
  const id="mc1_"+random(),token=random();
  const devices=store.read("devices.json",{});
  devices[id]={hash:digest(token),label:entry.label,readonly:entry.readonly,appendOnly:entry.appendOnly,created:Date.now()};
  store.save("devices.json",devices);
  return {id,token,library:store.read("info.json").name};
}
function put(store,jobs,p,data,headers){
  const f=store.target(p);
  if(!p||(!/\.md$/i.test(p)&&!attachment.test(p)))fail(403);
  const match=p.match(attachment);
  if(match){
    if(data.length>3145728||digest(data)!==match[1])fail(422);
  }else{
    try{validatePage(p,new TextDecoder("utf8",{fatal:true,ignoreBOM:true}).decode(data),store.storageOnly);}catch{fail(422);}
  }
  const exists=fs.existsSync(f);
  const op=headers["x-magpie-operation"];
  if(op&&!opId.test(op))fail(400);
  const receipt=op?"op-"+digest(op)+".json":null;
  const prior=receipt&&store.read(receipt,null);
  if(prior){
    if(prior.version!==digest(data)||prior.path!==p)fail(409);
    if(exists&&digest(store.bytes(p))===prior.version)return 204;
    fail(409);
  }
  let modified=true;
  if(exists){
    const previous=store.bytes(p);
    if(headers["if-match"]!==tag(previous)){
      if(op&&headers["if-none-match"]==="*"&&previous.equals(data))return 204;
      fail(412);
    }
    if(p.startsWith(research+"originals/")||p.startsWith(history))fail(403);
    modified=!previous.equals(data);
  }else if(headers["if-none-match"]!=="*")fail(412);
  if(!fs.existsSync(path.dirname(f)))fail(409);
  atomic(f,data);
  if(modified)store.changed(p);
  if(!store.storageOnly&&note(p)&&headers["x-magpie-research"]==="yes")
    jobs.schedule(p,digest(data),headers["x-magpie-cross"]==="yes");
  if(receipt)store.save(receipt,{version:digest(data),path:p});
  jobs.mark();
  return exists?204:201;
}

export function createService(dir,{storageOnly=process.env.MAGPIE_STORAGE_ONLY!=="0"}={}){
  const store=init(dir,{storageOnly}),jobs=queue(store);
  const tls={cert:fs.readFileSync(store.file("server.crt")),key:fs.readFileSync(store.file("server.key")),minVersion:"TLSv1.2"};
  const server=https.createServer(tls,async(req,res)=>{
    const send=(status,data="",type="application/json")=>{
      res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
      res.end(typeof data==="object"&&!Buffer.isBuffer(data)?JSON.stringify(data):data);
    };
    try{
      const {url,method,headers}=req;
      if(headers.origin)fail(403);
      if(url==="/health"&&method==="GET")return send(200,{ok:true});
      if(url==="/v1/pair"&&method==="POST")return send(201,pair(store,json(await body(req,2048))));
      const searching=url==="/v1/search"&&method==="POST";
      const write=!searching&&!["GET","HEAD","PROPFIND"].includes(method);
      checkDevice(store,req,write);
      const data=await body(req,method==="PUT"?4194304:8192);
      const device=checkDevice(store,req,write);
      if(method==="GET"&&url==="/v1/sync-revision")return send(200,{revision:store.syncRevision()});
      if(write){
        const policy=store.read("devices.json")[device];
        if(policy.appendOnly&&(method!=="PUT"||headers["if-none-match"]!=="*"||headers["if-match"]||
          !note(rel(url))||headers["x-magpie-research"]==="yes"))fail(403);
        const stamp={at:Date.now(),device,method,resource:digest(url)};
        const audit=store.read("audit.json",[]);
        store.save("audit.json",[...audit.slice(-999),stamp]);
      }
      if(searching){
        const {term}=json(data);
        if(typeof term!=="string"||!term.trim()||term.length>200)fail(400);
        const result=[];
        for(const file of store.files().filter(note)){
          const raw=store.bytes(file).toString("utf8"),index=raw.toLowerCase().indexOf(term.toLowerCase());
          if(index>=0)result.push({path:file,version:digest(raw),quote:raw.slice(Math.max(0,index-80),index+term.length+80)});
          if(result.length>=20)break;
        }
        return send(200,result);
      }
      if(url==="/v1/analyze"&&method==="POST"){
        const {path,version,cross}=json(data);
        if(!note(path)||digest(store.bytes(path))!==version)fail(409);
        if(!jobs.report().model)return send(204);
        jobs.schedule(path,version,cross===true);
        return send(201);
      }
      if(url==="/v1/tasks"){
        if(method==="POST"){
          if(storageOnly)fail(403);
          const {action,id}=json(data);
          jobs.control(action,id);
        }else if(method!=="GET")fail(405);
        return send(200,jobs.report());
      }
      if(method==="GET"&&/^\/v1\/changes\?after=-?\d+$/.test(url))return send(200,jobs.changes(Number(url.split("=")[1])));
      if(method==="GET"&&url.startsWith("/v1/operations/")){
        const id=url.slice(15);
        if(!opId.test(id))fail(400);
        const receipt=store.read("op-"+digest(id)+".json",null);
        return send(receipt?200:404,receipt||{});
      }
      const p=rel(url),f=store.target(p);
      if(method==="PUT")return send(put(store,jobs,p,data,headers));
      if(method==="MKCOL"){
        if(!p||fs.existsSync(f))fail(405);
        if(p.startsWith(research)&&(!storageOnly||!["topics","concepts","originals"].includes(p.slice(research.length))))fail(403);
        if(p.startsWith(history)&&p.endsWith(".md"))fail(403);
        fs.mkdirSync(f,{mode:0o700});
        store.changed(p,true);
        return send(201);
      }
      const s=fs.statSync(f),dir=s.isDirectory();
      if(method==="PROPFIND"){
        if(!["0","1"].includes(headers.depth))fail(400);
        res.setHeader("X-Magpie-Storage-Only",storageOnly?"1":"0");
        let xml=xmlResource(p,dir);
        if(dir&&headers.depth==="1")for(const name of fs.readdirSync(f)){
          const child=p?p+"/"+name:name;
          if(!valid(child))continue;
          const item=fs.statSync(store.target(child));
          if(item.isDirectory()||/\.md$/i.test(name)||attachment.test(child))xml+=xmlResource(child,item.isDirectory());
        }
        return send(207,'<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">'+xml+'</d:multistatus>',"application/xml; charset=utf-8");
      }
      if(method==="MOVE"&&dir){
        const dest=new URL(headers.destination);
        if(dest.origin!=="https://"+headers.host||headers.overwrite!=="F")fail(403);
        const to=rel(dest.pathname),out=store.target(to);
        if(!p||!to||[p,to].some(x=>x.split("/").some(n=>n.startsWith("."))||x==="attachments")||fs.existsSync(out))fail(412);
        fs.renameSync(f,out);store.changed(to,true);jobs.mark();return send(201);
      }
      if(dir||(!/\.md$/i.test(p)&&!attachment.test(p)))fail(403);
      const bytes=store.bytes(p);
      if(method==="GET"||method==="HEAD"){
        res.setHeader("ETag",tag(bytes));
        res.setHeader("Last-Modified",s.mtime.toUTCString());
        return send(200,bytes,attachment.test(p)?"application/octet-stream":"text/markdown; charset=utf-8");
      }
      if(method==="DELETE"){
        if(p.startsWith(research)||p.startsWith(history)||attachment.test(p))fail(403);
        if(headers["if-match"]!==tag(bytes))fail(412);
        fs.unlinkSync(f);store.changed(p);jobs.mark();return send(204);
      }
      fail(405);
    }catch(e){send(e.status||(e.code==="ENOENT"?404:400),{error:"未完成请求"});}
  });
  server.requestTimeout=30000;
  server.headersTimeout=10000;
  if(!storageOnly){
    const timer=setInterval(()=>jobs.tick(false),1000);
    const scan=setInterval(()=>jobs.tick(true),30000);
    server.once("close",()=>{clearInterval(timer);clearInterval(scan);});
  }
  return {store,server,jobs};
}
