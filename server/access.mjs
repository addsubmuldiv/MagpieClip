// 设备和成员关系由 NAS 管理员维护。客户端只能选择已获准的库，不能指定用户或物理路径。
// 保留旧版的 owner 文件。其他人的设备与配对码另存，避免旧服务把它们当作库主凭据。
import fs from "node:fs";
import path from "node:path";
import {timingSafeEqual,X509Certificate} from "node:crypto";
import {digest,fail,init,random} from "./store.mjs";

const OWNER="owner";
const memberDevices="member-devices.json";
const memberPairs="member-pairs.json";
const equal=(a,b)=>typeof a==="string"&&typeof b==="string"&&
  timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const owns=(map,key)=>typeof key==="string"&&Object.hasOwn(map,key);
// 只允许明确写给管理界面的提示返回客户端，文件路径和内部异常不外传。
export class AccessError extends Error{
  constructor(message,status=400){super(message);this.status=status;}
}
function invalid(message,status){throw new AccessError(message,status);}
export function directory(admin){
  return admin.read("access.json",{users:{owner:{name:"库主"}},shared:{}});
}
export function userInfo(access,id){
  if(!owns(access.users,id))invalid("用户不存在");
  return {id,name:access.users[id].name};
}
// 旧版成员保留读写权限。只读授权单独保存，旧服务不会把这些成员当成可写成员。
function role(library,user){
  if(library.readers?.includes(user))return "read";
  return library.members.includes(user)?"write":"none";
}
export function mode(device){
  return device.readonly?"read":device.appendOnly?"append":"write";
}
export function isAdmin(device){
  return device.admin===true&&(device.user??OWNER)===OWNER&&mode(device)==="write";
}
export function libraries(access,user,device){
  const readonly=!!device.readonly;
  const list=[{id:"personal",kind:"private",name:"个人知识库",readonly}];
  for(const [id,lib] of Object.entries(access.shared)){
    const permission=role(lib,user.id);
    if(permission!=="none")list.push({id,kind:"shared",name:lib.name,readonly:readonly||permission==="read"});
  }
  return {user,canAdmin:isAdmin(device),libraries:list};
}
export function name(value){
  if(typeof value!=="string"||!value.trim()||value.length>60||/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value))
    invalid("请提供 1 到 60 个字符的名称");
  return value.trim();
}

// 管理命令和 HTTPS 配对可能同时读写设备登记表，不能让旧快照恢复刚撤销的设备。
export function edit(admin,fn){
  const lock=admin.file("access.lock");
  try{fs.mkdirSync(lock,{mode:0o700});}
  catch(e){
    if(e.code==="EEXIST")invalid("正在更新授权，请稍后重试",409);
    throw e;
  }
  try{return fn();}finally{fs.rmdirSync(lock);}
}
// 旧目录没有此字段，一律按关闭处理。只有已授权的管理设备可以改变开放时间。
export function registration(access){
  const until=access.registrationUntil;
  return until===-1||Number.isSafeInteger(until)&&until>Date.now()?until:0;
}
export function addMember(access,user,label){
  if(typeof user!=="string"||!/^[a-z][a-z0-9_-]{0,31}$/.test(user))invalid("用户 ID 须以小写字母开头，最多 32 位，可含数字、下划线和连字符");
  if(user in access.users)invalid("用户 ID 已占用",409);
  access.users[user]={name:name(label),space:"u_"+random()};
}
function change(admin,{action,user,library,name:label,role:permission,mode}){
  const access=directory(admin);
  if(action==="add-user"){
    addMember(access,user,label);
  }else if(action==="set-registration"){
    if(!["closed","30m","open"].includes(mode))invalid("请选择开放时间");
    access.registrationUntil=mode==="30m"?Date.now()+1800000:mode==="open"?-1:0;
  }else if(action==="add-library"||action==="rename-library"){
    const title=name(label);
    if(action==="add-library")library="s_"+random();
    else if(!owns(access.shared,library))invalid("共享库不存在");
    if(Object.entries(access.shared).some(([id,row])=>id!==library&&row.name===title))invalid("已有同名共享库",409);
    if(action==="add-library")access.shared[library]={name:title,members:[]};
    else access.shared[library].name=title;
  }else if(action==="set-role"){
    if(!owns(access.shared,library))invalid("共享库不存在");
    userInfo(access,user);
    if(!["read","write","none"].includes(permission))invalid("请选择有效的成员权限");
    const lib=access.shared[library];
    lib.members=lib.members.filter(id=>id!==user);
    lib.readers=(lib.readers??[]).filter(id=>id!==user);
    if(permission==="read")lib.readers.push(user);
    if(permission==="write")lib.members.push(user);
  }else invalid("不支持的操作");
  admin.save("access.json",access);
  return library??user;
}
export function changeDirectory(admin,request){
  return edit(admin,()=>change(admin,request));
}

// 新库只在服务自己的 spaces 下按内部编号创建，不能落入原库同步树。默认仅作存储。
export function openSpace(dir,key){
  if(!/^[us]_[a-zA-Z0-9_-]{32}$/.test(key))fail(403);
  const base=path.join(dir,"spaces");
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  if(!fs.lstatSync(base).isDirectory())fail(403);
  return init(path.join(base,key));
}

function createTicket(admin,id,label,mode){
  if(!["read","write","append"].includes(mode))invalid("请选择有效的设备权限");
  const user=userInfo(directory(admin),id),code=random();
  const ticket={hash:digest(code),expires:Date.now()+300000,label:name(label),readonly:mode==="read",appendOnly:mode==="append"};
  const {address,name:service}=admin.read("info.json");
  const ca=new X509Certificate(fs.readFileSync(admin.file("ca.crt"))).raw.toString("base64");
  if(id===OWNER)admin.save("pair.json",ticket);
  else{
    const pending=admin.read(memberPairs,{});
    pending[id]=ticket;
    admin.save(memberPairs,pending);
  }
  return (id===OWNER?"mc1.":"mc2.")+Buffer.from(JSON.stringify({address,name:service,ca,code,user})).toString("base64url");
}
export function issue(admin,id,label,mode){
  return edit(admin,()=>createTicket(admin,id,label,mode));
}
export function pair(admin,payload){
  if(typeof payload?.code!=="string")fail(403);
  return edit(admin,()=>{
    const hash=digest(payload.code);
    const personal=admin.read("pair.json",null);
    let owner=OWNER,entry=personal;
    if(!personal||!equal(personal.hash,hash)){
      if(payload.version!==2)fail(403);
      const pending=admin.read(memberPairs,{});
      owner=Object.keys(pending).find(id=>equal(pending[id].hash,hash));
      if(!owner||owner===OWNER)fail(403);
      entry=pending[owner];
      delete pending[owner];
      admin.save(memberPairs,pending);
    }else fs.unlinkSync(admin.file("pair.json"));
    if(!(entry.expires>Date.now()))fail(403);
    return registerDevice(admin,owner,entry);
  });
}
// 仅在 edit 锁内调用。密码登录和配对共用登记表，均不继承管理权限。
export function registerDevice(admin,owner,{label,readonly=false,appendOnly=false}){
  const user=userInfo(directory(admin),owner);
  const id="mc1_"+random(),token=random(),file=owner===OWNER?"devices.json":memberDevices;
  const devices=admin.read(file,{});
  devices[id]={user:owner,hash:digest(token),label,readonly,appendOnly,created:Date.now()};
  admin.save(file,devices);
  return {id,token,user,library:admin.read("info.json").name};
}
export function devices(admin,current){
  const records={...admin.read("devices.json",{}),...admin.read(memberDevices,{})};
  return Object.entries(records).map(([id,d])=>({
    id,label:d.label??id,user:d.user??OWNER,mode:mode(d),admin:isAdmin(d),current:id===current
  }));
}
// 只有持有 NAS 文件管理权限的本机管理员可授予管理权，配对不会继承它。
export function setAdmin(admin,id,enabled){
  edit(admin,()=>{
    const owners=admin.read("devices.json",{});
    if(!owns(owners,id)||(owners[id].user??OWNER)!==OWNER||mode(owners[id])!=="write")
      invalid("只能为库主的读写设备设置管理权限");
    if(enabled)owners[id].admin=true;
    else delete owners[id].admin;
    admin.save("devices.json",owners);
  });
}
export function revokeDevice(admin,id,current,user){
  const owners=admin.read("devices.json",{});
  const file=owns(owners,id)?"devices.json":memberDevices;
  const map=file===memberDevices?admin.read(file,{}):owners;
  if(user&&(!owns(map,id)||(map[id].user??OWNER)!==user))fail(403);
  if(!owns(map,id))invalid("设备不存在");
  if(current&&(id===current||isAdmin(map[id])))invalid("不能在此撤销管理设备",409);
  delete map[id];
  admin.save(file,map);
}
export function revoke(admin,id,byUser){
  edit(admin,()=>{
    if(!byUser)return revokeDevice(admin,id);
    userInfo(directory(admin),id);
    if(id===OWNER)fs.rmSync(admin.file("pair.json"),{force:true});
    else{
      const pending=admin.read(memberPairs,{});
      delete pending[id];
      admin.save(memberPairs,pending);
    }
    const file=id===OWNER?"devices.json":memberDevices;
    const map=admin.read(file,{});
    for(const [key,row] of Object.entries(map)){
      if((row.user??OWNER)===id)delete map[key];
    }
    admin.save(file,map);
  });
}

export function authorize(admin,req,write){
  const auth=req.headers.authorization||"";
  if(!auth.startsWith("Basic "))fail(401);
  const [login,pw,...suffix]=Buffer.from(auth.slice(6),"base64").toString().split(":");
  if(suffix.length||!pw)fail(401);
  const [id,bound,...extra]=login.split("~");
  const legacy=admin.read("devices.json",{});
  const isOwner=owns(legacy,id);
  const records=isOwner?legacy:admin.read(memberDevices,{});
  const device=owns(records,id)&&records[id];
  if(!device||!equal(device.hash,digest(pw)))fail(401);
  if(isOwner&&device.user!==undefined&&device.user!==OWNER)fail(401);
  const owner=isOwner?OWNER:device.user;
  const access=directory(admin);
  if(!owns(access.users,owner)||(!isOwner&&owner===OWNER))fail(401);
  if(write&&device.readonly)fail(403);
  const header=req.headers["x-magpie-library"];
  if((req.url==="/v1/account"||req.url==="/v1/logout")&&(header!==undefined||bound!==undefined))fail(403);
  if(req.url==="/v1/admin"&&(!isAdmin(device)||header!==undefined||bound!==undefined))fail(403);
  const space=header??"personal";
  // 共享库的桌面连接把库编号也绑定到登录名，旧版服务无法忽略请求头后回退到私有库。
  if(extra.length||!space||bound!==undefined&&bound!==header)fail(403);
  const self=space==="personal";
  if(!self){
    if(!owns(access.shared,space))fail(403);
    const permission=role(access.shared[space],owner);
    if(permission==="none"||write&&permission!=="write")fail(403);
  }
  const key=self?access.users[owner].space:space;
  if(!(self&&isOwner)&&!key)fail(403);
  return {id,device,key,user:userInfo(access,owner),access};
}

function overview(admin,current){
  const access=directory(admin);
  return {
    registrationUntil:registration(access),
    users:Object.keys(access.users).map(id=>userInfo(access,id)),
    libraries:Object.entries(access.shared).map(([id,lib])=>({
      id,name:lib.name,members:[...new Set([...lib.members,...(lib.readers??[])])].map(user=>({user,role:role(lib,user)}))
    })),
    devices:devices(admin,current)
  };
}
const fields={
  "set-registration":["mode"],
  "add-user":["user","name"],"add-library":["name"],"rename-library":["library","name"],
  "set-role":["library","user","role"],pair:["user","label","mode"],revoke:["device"]
};
export function manage(admin,req,request){
  return edit(admin,()=>{
    // 在与 CLI 共用的锁内重新鉴权，确保刚被降权的设备不能继续签发配对码。
    const {id,device}=authorize(admin,req,req.method==="POST");
    if(!isAdmin(device))fail(403);
    if(req.method==="GET")return overview(admin,id);
    if(req.method!=="POST")fail(405);
    if(!request||!owns(fields,request.action))invalid("不支持的管理操作");
    const keys=fields[request.action];
    if(Object.keys(request).length!==keys.length+1||keys.some(k=>typeof request[k]!=="string"))
      invalid("请检查管理操作参数");
    let ticket;
    if(request.action==="pair")ticket=createTicket(admin,request.user,request.label,request.mode);
    else if(request.action==="revoke")revokeDevice(admin,request.device,id);
    else change(admin,request);
    const result=overview(admin,id);
    if(ticket)result.ticket=ticket;
    return result;
  });
}
