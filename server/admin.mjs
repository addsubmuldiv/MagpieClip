import {init,digest,random,decode,research,note,attachment,audio,maxAudio,valid} from "./store.mjs";
import {decodeFeed} from "../src/library/feed-store.js";
import {validateRules} from "../src/library/research-store.js";
import fs from "node:fs";
import path from "node:path";
import {createService} from "./http.mjs";
import {parseArgs} from "node:util";
import {changeDirectory,devices,directory,issue,openSpace,revoke,setAdmin,userInfo} from "./access.mjs";

const dir=path.resolve(process.env.MAGPIE_DATA||"/data");
const {positionals,values:options}=parseArgs({allowPositionals:true,options:{
  user:{type:"string"},library:{type:"string"},readonly:{type:"boolean"},
  append:{type:"boolean"},qr:{type:"boolean"},apply:{type:"boolean"}
}});
const [cmd,arg,flag]=positionals;
const backup=cmd==="import"||cmd==="export";
if(options.user!==undefined&&cmd!=="pair"&&!backup||
   options.library!==undefined&&(!backup||options.user!==undefined)||
   options.apply&&!backup||(options.append||options.qr)&&cmd!=="pair"||
   options.readonly&&cmd!=="pair"&&cmd!=="grant")
  throw Error("请检查命令参数");
const args={serve:[0],users:[0],libraries:[0],devices:[0],"add-user":[1,2],"add-library":[1],
  grant:[2],remove:[2],revoke:[1],"revoke-user":[1],pair:[1],export:[1],import:[1],
  "grant-admin":[1],"remove-admin":[1]};
if(Object.hasOwn(args,cmd)&&!args[cmd].includes(positionals.length-1))throw Error("请检查参数个数，含空格的名称请加引号");
if(!fs.existsSync(path.join(dir,"private/info.json")))throw Error("请先初始化独立目录");
const admin=init(dir);
if(cmd==="serve"){
  const {server,store}=createService(dir);
  const stop=process.env.MAGPIE_NAS_RESEARCH==="1"?
    (await import("./runner.mjs")).startNasResearch(store):null;
  server.listen(17643,process.env.MAGPIE_BIND||"127.0.0.1",()=>console.log("MagpieClip ready"));
  process.once("SIGTERM",()=>{void stop?.();server.close(()=>process.exit(0));});
}else if(cmd==="add-user"){
  console.log(changeDirectory(admin,{action:cmd,user:arg,name:flag??arg}));
}else if(cmd==="add-library"){
  console.log(changeDirectory(admin,{action:cmd,name:arg}));
}else if(cmd==="grant"||cmd==="remove"){
  const role=cmd==="remove"?"none":options.readonly?"read":"write";
  console.log(changeDirectory(admin,{action:"set-role",library:arg,user:flag,role}));
}else if(cmd==="users"){
  for(const [id,v] of Object.entries(directory(admin).users))console.log(id,v.name);
}else if(cmd==="libraries"){
  for(const [id,v] of Object.entries(directory(admin).shared))
    console.log(id,v.name,[...v.members,...(v.readers??[]).map(user=>user+":read")].join(","));
}else if(cmd==="pair"){
  if(options.readonly&&options.append)throw Error("只读和仅追加不能同时选择");
  const ticket=issue(admin,options.user??"owner",arg,options.readonly?"read":options.append?"append":"write");
  if(options.qr){
    const {default:qr}=await import("qrcode-generator");
    const q=qr(0,"L");q.addData(ticket);q.make();console.log(q.createAscii(1,4));
  }
  console.log(ticket);
}else if(["devices","revoke","revoke-user","grant-admin","remove-admin"].includes(cmd)){
  if(cmd==="grant-admin"||cmd==="remove-admin")setAdmin(admin,arg,cmd==="grant-admin");
  else if(cmd!=="devices")revoke(admin,arg,cmd==="revoke-user");
  for(const d of devices(admin))console.log(d.id,d.label,d.mode,d.user,...(d.admin?["admin"]:[]));
}else if(backup){
  const access=directory(admin);
  const user=userInfo(access,options.user??"owner");
  if(options.library!==undefined&&!Object.hasOwn(access.shared,options.library))throw Error("共享库不存在");
  const store=options.library===undefined&&user.id==="owner"?admin:openSpace(dir,options.library??access.users[user.id].space);
  // 停服后对完整库做快照。恢复只写入空库，外部目录不会被修改。
  const source=cmd==="export"?store.root:path.resolve(arg);
  const dest=cmd==="export"?path.resolve(arg):store.root;
  if(!fs.lstatSync(source).isDirectory()||dest===source||dest.startsWith(source+path.sep))throw Error("目录无效");
  const files=[];
  function visit(rel){
    const name=path.join(source,rel),s=fs.lstatSync(name);
    if(s.isDirectory()){
      for(const child of fs.readdirSync(name))visit(path.join(rel,child));
    }else if(s.isFile()&&s.nlink===1)files.push(rel.split(path.sep).join("/"));
    else throw Error("仅支持独立文件，请移开链接");
  }
  visit("");
  const rules=files.includes(research+"schema.md")?validateRules(decode(fs.readFileSync(path.join(source,research+"schema.md"),"utf8"))):null;
  const feed=files.includes(research+"feed.md")?decodeFeed(fs.readFileSync(path.join(source,research+"feed.md"),"utf8")):null;
  const missing=new Set(),conflicts=[];
  for(const file of files){
    const data=fs.readFileSync(path.join(source,file));
    if(!valid(file)||(audio(file)?!data.length||data.length>maxAudio:data.length>4194304)||(!/\.md$/i.test(file)&&!attachment.test(file))||
       (attachment.test(file)&&attachment.exec(file)[1]!==digest(data)))conflicts.push(file);
    if(note(file))for(const m of data.toString().matchAll(/(?:!\[MagpieClip\]|\[原始录音\])\((?:\.\.\/)*(attachments\/[a-f0-9]{64}\.[a-z0-9]+)\)/g)){
      if(attachment.test(m[1])&&!files.includes(m[1]))missing.add(m[1]);
    }
  }
  const occupied=fs.existsSync(dest)&&(cmd==="export"||fs.readdirSync(dest).some(s=>s!==".magpieclip-research")||
    fs.existsSync(path.join(dest,research))&&fs.readdirSync(path.join(dest,research)).some(s=>s!=="schema.md")||
    fs.existsSync(path.join(dest,research+"schema.md"))&&Object.values(validateRules(decode(fs.readFileSync(path.join(dest,research+"schema.md"),"utf8")))).some(v=>typeof v==="object"&&Object.keys(v).length));
  const hash=digest(JSON.stringify(files.map(p=>[p,digest(fs.readFileSync(path.join(source,p)))])));
  console.log(JSON.stringify({documents:files.filter(note),attachments:files.filter(p=>attachment.test(p)),topics:rules?.topics.map(t=>t.title),
    assignments:Object.keys(rules?.assign||{}),hypotheses:feed?.hypotheses?.map(h=>h.text),missing:[...missing],conflicts,occupied,hash}));
  if(options.apply){
    if(occupied||conflicts.length||missing.size||!files.length)throw Error("请先解决预览中列出的问题或使用空目录");
    const staging=dest+".staging-"+random();
    fs.mkdirSync(staging,{mode:0o700});
    for(const f of files){
      const out=path.join(staging,f);
      fs.mkdirSync(path.dirname(out),{recursive:true});
      fs.copyFileSync(path.join(source,f),out,fs.constants.COPYFILE_EXCL);
    }
    if(fs.existsSync(dest))fs.renameSync(dest,dest+".before-"+random());
    fs.renameSync(staging,dest);
  }
}else throw Error("serve | add-user ID [NAME] | users | add-library NAME | libraries | grant LIBRARY USER [--readonly] | remove LIBRARY USER | pair NAME [--user ID] [--readonly | --append] [--qr] | devices | grant-admin ID | remove-admin ID | revoke ID | revoke-user USER | export DIR | import DIR [--user ID | --library ID] [--apply]");
