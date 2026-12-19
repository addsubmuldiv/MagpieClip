import {init,digest,random,decode,research,note,attachment,valid} from "./store.mjs";
import {decodeFeed} from "../src/library/feed-store.js";
import {validateRules} from "../src/library/research-store.js";
import {X509Certificate} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {createService} from "./http.mjs";

const dir=path.resolve(process.env.MAGPIE_DATA||"/data");
const [cmd,arg,flag]=process.argv.slice(2);
if(!fs.existsSync(path.join(dir,"private/info.json")))throw Error("请先初始化独立目录");
const store=init(dir);
if(cmd==="serve"){
  const {server}=createService(dir);
  server.listen(17643,process.env.MAGPIE_BIND||"127.0.0.1",()=>console.log("MagpieClip ready"));
  process.once("SIGTERM",()=>server.close(()=>process.exit(0)));
}else if(cmd==="pair"){
  if(!arg||arg.length>60)throw Error("请提供设备名称");
  const code=random(),expires=Date.now()+300000;
  const info=store.read("info.json");
  const ca=new X509Certificate(fs.readFileSync(store.file("ca.crt"))).raw.toString("base64");
  const ticket="mc1."+Buffer.from(JSON.stringify({...info,ca,code})).toString("base64url");
  store.save("pair.json",{hash:digest(code),expires,label:arg,readonly:process.argv.includes("--readonly"),appendOnly:process.argv.includes("--append")});
  if(process.argv.includes("--qr")){
    const {default:qr}=await import("qrcode-generator");
    const q=qr(0,"L");q.addData(ticket);q.make();console.log(q.createAscii(1,4));
  }
  console.log(ticket);
}else if(cmd==="devices"||cmd==="revoke"){
  const devices=store.read("devices.json",{});
  if(cmd==="revoke"){
    if(!Object.hasOwn(devices,arg))throw Error("设备不存在");
    delete devices[arg];store.save("devices.json",devices);
  }
  for(const [id,d] of Object.entries(devices))console.log(id,d.label,d.readonly?"read":d.appendOnly?"append":"write");
}else if(cmd==="export"||cmd==="import"){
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
    if(!valid(file)||data.length>4194304||(!/\.md$/i.test(file)&&!attachment.test(file))||
       (attachment.test(file)&&attachment.exec(file)[1]!==digest(data)))conflicts.push(file);
    if(note(file))for(const m of data.toString().matchAll(/!\[MagpieClip\]\((?:\.\.\/)*(attachments\/[a-f0-9]{64}\.(?:png|jpg))\)/g))
      if(!files.includes(m[1]))missing.add(m[1]);
  }
  const occupied=fs.existsSync(dest)&&(cmd==="export"||fs.readdirSync(dest).some(s=>s!==".magpieclip-research")||
    fs.existsSync(path.join(dest,research))&&fs.readdirSync(path.join(dest,research)).some(s=>s!=="schema.md")||
    fs.existsSync(path.join(dest,research+"schema.md"))&&Object.values(validateRules(decode(fs.readFileSync(path.join(dest,research+"schema.md"),"utf8")))).some(v=>typeof v==="object"&&Object.keys(v).length));
  const hash=digest(JSON.stringify(files.map(p=>[p,digest(fs.readFileSync(path.join(source,p)))])));
  console.log(JSON.stringify({documents:files.filter(note),attachments:files.filter(p=>attachment.test(p)),topics:rules?.topics.map(t=>t.title),
    assignments:Object.keys(rules?.assign||{}),hypotheses:feed?.hypotheses?.map(h=>h.text),missing:[...missing],conflicts,occupied,hash}));
  if(flag==="--apply"){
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
}else throw Error("serve | pair NAME [--readonly] [--qr] | devices | revoke ID | export DIR [--apply] | import DIR [--apply]");
