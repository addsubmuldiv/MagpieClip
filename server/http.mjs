import {schedules} from "./schedules.mjs";
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import {BlockList,isIP} from "node:net";
import {init,valid,fail,digest,atomic,attachment,audio,maxAudio,research,history,note,validatePage} from "./store.mjs";
import {AccessError,authorize,libraries,manage,openSpace,pair,directory,registration} from "./access.mjs";
import {accounts} from "./accounts.mjs";
import {mailbox} from "./reports.mjs";
import {queue} from "./jobs.mjs";

// 管理与配对只走内网或私有网络。反代仍应在外层拒绝这两条路径。
const privatePeers=new BlockList();
for(const [ip,bits] of [["127.0.0.0",8],["10.0.0.0",8],["172.16.0.0",12],["192.168.0.0",16],
  ["100.64.0.0",10],["169.254.0.0",16],["::1",128],["fc00::",7],["fe80::",10]])
  privatePeers.addSubnet(ip,bits,isIP(ip)===6?"ipv6":"ipv4");
function localManagement(req){
  const ip=req.socket.remoteAddress;
  return !!ip&&privatePeers.check(ip,isIP(ip)===6?"ipv6":"ipv4")&&
    !["forwarded","x-forwarded-for","x-real-ip"].some(key=>key in req.headers);
}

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
  try{return JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(raw));}catch{fail(400);}
}
function put(store,jobs,p,data,headers){
  const f=store.target(p);
  if(!p||(!/\.md$/i.test(p)&&!attachment.test(p)))fail(403);
  const match=p.match(attachment);
  if(match){
    const limit=audio(p)?maxAudio:3145728;
    if(!data.length||data.length>limit||digest(data)!==match[1])fail(422);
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
  const admin=store,spaces=new Map([[undefined,{store,jobs}]]);
  const identity=accounts(admin);
  function scope(key){
    if(!spaces.has(key)){
      const library=openSpace(dir,key);
      spaces.set(key,{store:library,jobs:queue(library)});
    }
    return spaces.get(key);
  }
  const tls={cert:fs.readFileSync(store.file("server.crt")),key:fs.readFileSync(store.file("server.key")),minVersion:"TLSv1.2"};
  // 公网入口先限制无凭据请求。只用实际来源，反向代理在入口另外按客户端限流。
  const attempts=[];
  let uploadBytes=0;
  function gate(req){
    const now=Date.now(),ip=req.socket.remoteAddress;
    while(attempts[0]?.time<now-60000)attempts.shift();
    if(attempts.length>=240||attempts.filter(a=>a.ip===ip).length>=40)fail(429);
    attempts.push({ip,time:now});
  }
  const server=https.createServer({...tls,handshakeTimeout:10000,maxHeaderSize:16384},async(req,res)=>{
    const send=(status,data="",type="application/json")=>{
      res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
      res.end(typeof data==="object"&&!Buffer.isBuffer(data)?JSON.stringify(data):data);
    };
    try{
      const {url,method,headers}=req;
      if(headers.origin)fail(403);
      if(url==="/health"&&method==="GET")return send(200,{ok:true});
      if((url==="/v1/admin"||url==="/v1/pair")&&!localManagement(req))fail(403);
      if(["/v1/pair","/v1/register","/v1/login"].includes(url))gate(req);
      if(url==="/v1/pair"&&method==="POST")return send(201,pair(admin,json(await body(req,2048))));
      if(url==="/v1/login"||url==="/v1/register"){
        if(headers["x-magpie-library"]!==undefined||headers.authorization!==undefined)fail(403);
        if(url==="/v1/register"&&method==="GET")return send(200,{open:!!registration(directory(admin))});
        if(method!=="POST")fail(405);
        const action=url==="/v1/login"?identity.login:identity.register;
        return send(201,await action(req,json(await body(req,4096))));
      }
      if(url==="/v1/account"||url==="/v1/logout"){
        authorize(admin,req,false);
        if(method!=="POST"&&!(url==="/v1/account"&&method==="GET"))fail(405);
        const data=await body(req,4096);
        if(method==="GET"&&data.length)fail(400);
        const result=await identity.account(req,method==="POST"?json(data):null);
        return send(url==="/v1/logout"?204:200,result);
      }
      const searching=url==="/v1/search"&&method==="POST";
      const write=!searching&&!["GET","HEAD","PROPFIND"].includes(method);
      authorize(admin,req,write);
      if(url==="/v1/admin"){
        if(!["GET","POST"].includes(method))fail(405);
        const data=await body(req,4096);
        if(method==="GET"&&data.length)fail(400);
        return send(200,manage(admin,req,method==="POST"?json(data):null));
      }
      // 仅放宽合法音频路径的上限。正文、图片及其他接口沿用原限制。
      const upload=method==="PUT"&&audio(rel(url));
      // 限制同时缓存在内存中的大文件，防止慢连接占满进程内存。
      const limit=upload||url==="/v1/reports"&&method==="POST"?maxAudio:method==="PUT"?4194304:0;
      if(uploadBytes+limit>2*maxAudio)fail(429);
      uploadBytes+=limit;
      let data;
      try{data=await body(req,limit||8192);}
      finally{uploadBytes-=limit;}
      // 接收正文可能很慢，使用最新的设备和成员授权。只缓存每库独立的队列和文件实例。
      const {id:device,device:policy,key,user,access}=authorize(admin,req,write);
      if(url==="/v1/libraries"&&method==="GET")return send(200,libraries(access,user,policy));
      const {store,jobs}=scope(key);
      const {storageOnly}=store;
      if(method==="GET"&&url==="/v1/sync-revision")return send(200,{revision:store.syncRevision()});
      if(url==="/v1/reports"&&method==="POST"){
        if(policy.appendOnly||(headers["x-magpie-library"]??"personal")!=="personal")fail(403);
        const message=json(data);
        return send(200,message.action==="schedule"?await schedules(store,device,{...message,label:policy.label}):mailbox(store,device,message));
      }
      if(write){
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
      if(method==="GET"&&/^\/v1\/changes\?after=-?\d+$/.test(url)){
        res.setHeader("X-Magpie-Audio","1");
        return send(200,jobs.changes(Number(url.split("=")[1])));
      }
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
    }catch(e){
      if(e.status===429)res.setHeader("Retry-After","60");
      if(["/v1/account","/v1/login","/v1/register","/v1/logout"].includes(req.url)){
        const messages={400:"请检查账号信息",401:"请重新登录",403:"此设备没有操作权限",405:"不支持的请求方式",
          413:"提交的内容过长",429:"尝试次数过多，请稍后再试"};
        const status=e.status||500;
        return send(status,{error:e instanceof AccessError?e.message:messages[status]??"操作失败，请稍后重试"});
      }
      if(req.url==="/v1/admin"){
        const messages={400:"请检查管理操作参数",401:"请重新配对设备",403:"此设备没有管理权限",405:"不支持的请求方式",413:"提交的内容过长"};
        const status=e.status||500;
        return send(status,{error:e instanceof AccessError?e.message:messages[status]??"管理操作失败，请稍后重试"});
      }
      send(e.status||(e.code==="ENOENT"?404:400),{error:"未完成请求"});
    }
  });
  server.maxConnections=128;
  server.maxRequestsPerSocket=500;
  server.requestTimeout=30000;
  server.headersTimeout=10000;
  if(!storageOnly){
    const timer=setInterval(()=>jobs.tick(false),1000);
    const scan=setInterval(()=>jobs.tick(true),30000);
    server.once("close",()=>{clearInterval(timer);clearInterval(scan);});
  }
  return {store,server,jobs};
}
