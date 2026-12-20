// 密码只用于签发普通设备，后续同步仍走原设备认证。凭据不进入用户目录、库或备份接口。
import {scrypt,timingSafeEqual} from "node:crypto";
import {promisify} from "node:util";
import {AccessError,addMember,registration,authorize,devices,directory,edit,isAdmin,mode,name,registerDevice,revokeDevice} from "./access.mjs";
import {fail,random} from "./store.mjs";

const file="passwords.json";
const derive=promisify(scrypt);
// 第 1 版使用固定参数。未来调整成本时按记录版本读取，不能让配置文件控制内存开销。
const dummy={version:1,salt:random(),hash:Buffer.alloc(32).toString("base64url")};
const hash=(value,salt)=>derive(value,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024});
function credential(records,user){
  if(!Object.hasOwn(records,user))return undefined;
  const record=records[user];
  if(record?.version!==1||typeof record.salt!=="string"||typeof record.hash!=="string")fail(500);
  return record;
}
async function verify(record,value){
  // 不存在的用户和尚未设密码的用户也执行同样的计算，登录失败只返回统一提示。
  const ref=record??dummy;
  const actual=await hash(value,ref.salt);
  const expected=Buffer.from(ref.hash,"base64url");
  if(expected.length!==actual.length||!timingSafeEqual(expected,actual)||!record||/[\ud800-\udfff]/u.test(value))
    throw new AccessError("账号或密码不正确",401);
}
function checkFields(data,...keys){
  if(!data||typeof data!=="object"||Array.isArray(data)||Object.keys(data).length!==keys.length||
    keys.some(k=>typeof data[k]!=="string"))fail(400);
}
function canSetPassword({user,device},record){
  return mode(device)==="write"&&(user.id!=="owner"||!!record||isAdmin(device));
}
function profile(admin,session,record){
  const {id,user}=session;
  return {user,hasPassword:!!record,canSetPassword:canSetPassword(session,record),
    devices:devices(admin,id).filter(d=>d.user===user.id)};
}
function checkUnchanged(records,user,previous){
  const current=credential(records,user);
  if(current?.salt!==previous?.salt||current?.hash!==previous?.hash)
    throw new AccessError("密码已更改，请重新操作",409);
}

async function newPassword(password){
  const length=Array.from(password).length;
  if(length<10||length>128||/[\ud800-\udfff]/u.test(password))throw new AccessError("密码长度应为 10 到 128 个字符");
  const salt=random();
  return {version:1,salt,hash:(await hash(password,salt)).toString("base64url")};
}

export function accounts(admin){
  // 每个服务同时最多两次计算。限制整站请求及来源、账号失败次数，短期计数只保留在内存。
  let active=0;
  const attempts=[],failures=[];
  async function limited(req,user,run){
    const ip=req.socket.remoteAddress,now=Date.now();
    while(attempts[0]<now-60000)attempts.shift();
    while(failures[0]?.time<now-60000)failures.shift();
    if(active>=2||attempts.length>=60||failures.filter(f=>f.ip===ip).length>=8||
      failures.filter(f=>f.user===user).length>=8)fail(429);
    attempts.push(now);
    active++;
    try{return await run();}
    catch(e){
      if(e.status===401)failures.push({ip,user,time:Date.now()});
      throw e;
    }finally{active--;}
  }
  // 限制注册消耗，不采信客户端自填的转发地址。旧设备同步不经过这个计数器。
  const signups=[];
  function checkOpen(ip){
    if(!registration(directory(admin)))throw new AccessError("管理员尚未开放注册",403);
    while(signups[0]?.time<Date.now()-3600000)signups.shift();
    if(signups.length>=20||signups.filter(s=>s.ip===ip).length>=5)fail(429);
  }
  function register(req,data){
    const ip=req.socket.remoteAddress;
    checkOpen(ip);
    checkFields(data,"user","password","label");
    const {user,password}=data,label=name(data.label);
    if(!/^[a-z][a-z0-9_-]{0,31}$/.test(user))fail(400);
    return limited(req,user,async()=>{
      const record=await newPassword(password);
      return edit(admin,()=>{
        // 在锁内重新检查注册开关、配额和重名。绝不接管已有但未设置密码的账号。
        checkOpen(ip);
        const access=directory(admin),records=admin.read(file,{});
        addMember(access,user,user);
        if(Object.hasOwn(records,user))fail(409);
        admin.save("access.json",access);
        try{
          records[user]=record;
          admin.save(file,records);
          const device=registerDevice(admin,user,{label});
          signups.push({ip,time:Date.now()});
          return device;
        }catch(e){
          // 先撤销密码，保证同名用户日后重建时不会继承凭据。
          delete records[user];
          admin.save(file,records);
          delete access.users[user];
          admin.save("access.json",access);
          throw e;
        }
      });
    });
  }
  function login(req,data){
    checkFields(data,"user","password","label");
    const {user,password}=data,label=name(data.label);
    return limited(req,user,async()=>{
      const record=credential(admin.read(file,{}),user);
      await verify(record,password);
      return edit(admin,()=>{
        checkUnchanged(admin.read(file,{}),user,record);
        if(!Object.hasOwn(directory(admin).users,user))fail(401);
        return registerDevice(admin,user,{label});
      });
    });
  }
  function account(req,data){
    const session=authorize(admin,req,false);
    const user=session.user.id;
    if(req.url==="/v1/logout"){
      checkFields(data);
      return edit(admin,()=>{
        const {id,device}=authorize(admin,req,false);
        if(isAdmin(device))throw new AccessError("请先在 NAS 上取消本机的管理权限",409);
        revokeDevice(admin,id,null,user);
      });
    }
    const previous=credential(admin.read(file,{}),user);
    if(req.method==="GET")return profile(admin,session,previous);
    if(mode(session.device)!=="write")fail(403);
    if(data?.action==="revoke"){
      checkFields(data,"action","device");
      return edit(admin,()=>{
        const live=authorize(admin,req,true);
        if(mode(live.device)!=="write")fail(403);
        revokeDevice(admin,data.device,live.id,user);
        return profile(admin,live,credential(admin.read(file,{}),user));
      });
    }
    if(data?.action!=="password")fail(400);
    checkFields(data,"action","currentPassword","password");
    if(!canSetPassword(session,previous))fail(403);
    const {password,currentPassword}=data;
    return limited(req,user,async()=>{
      if(previous)await verify(previous,currentPassword);
      const record=await newPassword(password);
      // 密码计算期间不占管理锁。写入前重新确认设备、权限和旧凭据，避免并发修改覆盖。
      return edit(admin,()=>{
        const live=authorize(admin,req,true);
        const records=admin.read(file,{});
        checkUnchanged(records,user,previous);
        if(!canSetPassword(live,previous))fail(403);
        records[user]=record;
        admin.save(file,records);
        return profile(admin,live,record);
      });
    });
  }
  return {login,account,register};
}
