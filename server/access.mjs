// 设备和成员关系由 NAS 管理员维护。客户端只能选择已获准的库，不能指定用户或物理路径。
// 保留旧版的 owner 文件。其他人的设备与配对码另存，避免旧服务把它们当作库主凭据。
import fs from "node:fs";
import path from "node:path";
import {timingSafeEqual} from "node:crypto";
import {digest,fail,init,random} from "./store.mjs";

const OWNER="owner";
const memberDevices="member-devices.json";
const memberPairs="member-pairs.json";
const equal=(a,b)=>typeof a==="string"&&typeof b==="string"&&
  timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)));
const owns=(map,key)=>typeof key==="string"&&Object.hasOwn(map,key);
export function directory(admin){
  return admin.read("access.json",{users:{owner:{name:"库主"}},shared:{}});
}
export function userInfo(access,id){
  if(!owns(access.users,id))throw Error("用户不存在");
  return {id,name:access.users[id].name};
}
export function libraries(access,user){
  const shared=Object.entries(access.shared).filter(([,v])=>v.members.includes(user.id));
  return {user,libraries:[{id:"personal",kind:"private",name:"个人知识库"},
    ...shared.map(([id,v])=>({id,kind:"shared",name:v.name}))]};
}
function name(value){
  if(!value?.trim()||value.length>60||/[\x00-\x1f\x7f]/.test(value))throw Error("请提供 1 到 60 个字符的名称");
  return value.trim();
}

// 管理命令和 HTTPS 配对可能同时读写设备登记表，不能让旧快照恢复刚撤销的设备。
function edit(admin,fn){
  const lock=admin.file("access.lock");
  try{fs.mkdirSync(lock,{mode:0o700});}
  catch(e){
    if(e.code==="EEXIST")fail(409,"正在更新授权，请稍后重试");
    throw e;
  }
  try{return fn();}finally{fs.rmdirSync(lock);}
}
export function changeDirectory(admin,action,id,arg){
  return edit(admin,()=>{
    const access=directory(admin);
    if(action==="add-user"){
      if(!id||!/^[a-z][a-z0-9_-]{0,31}$/.test(id)||id in access.users)throw Error("请使用未占用的小写用户 ID，以字母开头，最多 32 位，可含数字、下划线和连字符");
      access.users[id]={name:name(arg??id),space:"u_"+random()};
    }else if(action==="add-library"){
      const label=name(id);
      if(Object.values(access.shared).some(row=>row.name===label))throw Error("已有同名共享库");
      id="s_"+random();
      access.shared[id]={name:label,members:[]};
    }else{
      if(!owns(access.shared,id))throw Error("共享库不存在");
      userInfo(access,arg);
      const members=new Set(access.shared[id].members);
      if(action==="grant")members.add(arg);
      else if(action==="remove")members.delete(arg);
      else throw Error("不支持的成员操作");
      access.shared[id].members=[...members];
    }
    admin.save("access.json",access);
    return id;
  });
}

// 新库只在服务自己的 spaces 下按内部编号创建，不能落入原库同步树。默认仅作存储。
export function openSpace(dir,key){
  if(!/^[us]_[a-zA-Z0-9_-]{32}$/.test(key))fail(403);
  const base=path.join(dir,"spaces");
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  if(!fs.lstatSync(base).isDirectory())fail(403);
  return init(path.join(base,key));
}

export function issue(admin,id,label,readonly,appendOnly){
  return edit(admin,()=>{
    const user=userInfo(directory(admin),id),code=random();
    const ticket={hash:digest(code),expires:Date.now()+300000,label:name(label),readonly,appendOnly};
    if(id===OWNER)admin.save("pair.json",ticket);
    else{
      const pending=admin.read(memberPairs,{});
      pending[id]=ticket;
      admin.save(memberPairs,pending);
    }
    return {user,code};
  });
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
    const user=userInfo(directory(admin),owner);
    const id="mc1_"+random(),token=random(),file=owner===OWNER?"devices.json":memberDevices;
    const devices=admin.read(file,{});
    devices[id]={user:owner,hash:digest(token),label:entry.label,readonly:entry.readonly,appendOnly:entry.appendOnly,created:Date.now()};
    admin.save(file,devices);
    return {id,token,user,library:admin.read("info.json").name};
  });
}
export function devices(admin){
  return {...admin.read("devices.json",{}),...admin.read(memberDevices,{})};
}
export function revoke(admin,id,byUser){
  edit(admin,()=>{
    if(byUser){
      userInfo(directory(admin),id);
      if(id===OWNER)fs.rmSync(admin.file("pair.json"),{force:true});
      else{
        const pending=admin.read(memberPairs,{});
        delete pending[id];
        admin.save(memberPairs,pending);
      }
    }
    const file=(byUser?id===OWNER:owns(admin.read("devices.json",{}),id))?"devices.json":memberDevices;
    const map=admin.read(file,{});
    if(!byUser&&!owns(map,id))throw Error("设备不存在");
    for(const [key,row] of Object.entries(map)){
      if(byUser?(row.user??OWNER)===id:key===id)delete map[key];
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
  const space=header??"personal";
  // 共享库的桌面连接把库编号也绑定到登录名，旧版服务无法忽略请求头后回退到私有库。
  if(extra.length||!space||bound!==undefined&&bound!==header)fail(403);
  const self=space==="personal";
  if(!self&&(!owns(access.shared,space)||!access.shared[space].members.includes(owner)))fail(403);
  const key=self?access.users[owner].space:space;
  if(!(self&&isOwner)&&!key)fail(403);
  return {id,device,key,user:userInfo(access,owner),access};
}
