import fs from "node:fs";
import https from "node:https";
import {createHash,randomUUID} from "node:crypto";
import {createInterface} from "node:readline";
import {createInterface as prompt} from "node:readline/promises";
import {valid,note,audio,maxAudio} from "./store.mjs";
import {parseArgs} from "node:util";

const commands=[
  {name:"search_notes",description:"在已授权共享库中按原文检索，最多返回 20 个片段。",inputSchema:{type:"object",properties:{query:{type:"string"}},required:["query"]}},
  {name:"read_note",description:"按相对路径读取 Markdown 原文、路径及内容版本。",inputSchema:{type:"object",properties:{path:{type:"string"}},required:["path"]}}
];
export function connect({address,ca,id,token,libraryId="personal"}){
  const root=new URL(address);
  if(root.protocol!=="https:"||root.pathname!=="/library/"||root.username||root.password)throw Error("地址无效");
  if(libraryId!=="personal"&&!/^s_[a-zA-Z0-9_-]{32}$/.test(libraryId))throw Error("共享库编号无效");
  const shared=libraryId!=="personal";
  const login=shared?id+"~"+libraryId:id;
  const auth=id?{Authorization:"Basic "+Buffer.from(login+":"+token).toString("base64")}:{};
  if(shared)auth["X-Magpie-Library"]=libraryId;
  function request(method,p,body="",headers={}){
    return new Promise((resolve,reject)=>{
      const url=new URL(p,root);
      if(url.origin!==root.origin)throw Error("超出库范围");
      const options={method,ca:"-----BEGIN CERTIFICATE-----\n"+ca.match(/.{1,64}/g).join("\n")+"\n-----END CERTIFICATE-----\n",
        headers:{...auth,...headers,"Content-Length":Buffer.byteLength(body)}};
      const req=https.request(url,options,res=>{
        const limit=url.pathname.startsWith(root.pathname)&&audio(url.pathname.slice(root.pathname.length))?maxAudio:8388608;
        const chunks=[];let total=0;
        res.on("error",reject);
        res.on("data",data=>{
          total+=data.length;
          if(total>limit)res.destroy(Error("结果过大"));else chunks.push(data);
        });
        res.on("end",()=>{
          if(res.statusCode<200||res.statusCode>=300)return reject(Error("未完成请求 "+res.statusCode));
          resolve({data:Buffer.concat(chunks),tag:res.headers.etag,status:res.statusCode,
            storageOnly:res.headers["x-magpie-storage-only"]==="1"});
        });
      });
      req.setTimeout(15000,()=>req.destroy(Error("操作超时")));
      req.on("error",reject);req.end(body);
    });
  }
  function url(file){
    if(!valid(file)||!note(file))throw Error("请选择活动文档");
    return file.split("/").map(encodeURIComponent).join("/");
  }
  async function read(file){
    const {data,tag}=await request("GET",url(file));
    return {path:file,version:tag.slice(1,-1),raw:data.toString("utf8")};
  }
  async function search(term){
    if(typeof term!=="string"||!term.trim()||term.length>200)throw Error("请输入关键词");
    const {data}=await request("POST","/v1/search",JSON.stringify({term}));
    return JSON.parse(data);
  }
  return {request,read,search,url};
}
export async function mcp(client,msg){
  const {method,params,id}=msg;
  if(id===undefined)return;
  const base={id,jsonrpc:"2.0"};
  if(method==="initialize"){
    return {...base,result:{protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"MagpieClip",version:"1.0.0"}}};
  }
  if(method==="ping")return {...base,result:{}};
  if(method==="tools/list")return {...base,result:{tools:commands}};
  if(method!=="tools/call"||!commands.some(c=>c.name===params?.name))return {...base,error:{code:-32601,message:"仅支持读取与搜索"}};
  try{
    const result=params.name==="search_notes"?await client.search(params.arguments.query):await client.read(params.arguments.path);
    return {...base,result:{content:[{type:"text",text:JSON.stringify(result)}]}};
  }catch{return {...base,result:{isError:true,content:[{type:"text",text:"请检查授权、连接和资料路径。"}]}};}
}

// CLI 只使用显式指定的凭据文件。MCP 不提供写入、外发或任意 URL 工具。
async function main(){
  const {positionals:[cmd,profile,arg,file],values:{library}}=parseArgs({allowPositionals:true,options:{library:{type:"string"}}});
  if(!profile)throw Error("需要指定凭据文件");
  process.umask(0o077);
  if(cmd==="pair"){
    const ticket=fs.readFileSync(0,"utf8").trim();
    if(!/^mc[12]\./.test(ticket)||fs.existsSync(profile)||library!==undefined)throw Error("请检查配对码并指定新文件");
    const member=ticket.startsWith("mc2.");
    const {address,ca,code}=JSON.parse(Buffer.from(ticket.slice(4),"base64url"));
    const {data}=await connect({address,ca}).request("POST","/v1/pair",JSON.stringify({code,version:member?2:1}));
    const {id,token,user}=JSON.parse(data);
    if(((user?.id??"owner")!=="owner")!==member)throw Error("配对信息不一致，请重新生成配对码");
    fs.writeFileSync(profile,JSON.stringify({address,ca,id,token}),{flag:"wx",mode:0o600});
    return;
  }
  const stat=fs.lstatSync(profile);
  if(!stat.isFile()||process.platform!=="win32"&&(stat.mode&0o077))throw Error("凭据文件应仅当前用户可读");
  const c=connect({...JSON.parse(fs.readFileSync(profile)),libraryId:library});
  if(cmd==="libraries"){
    console.log((await c.request("GET","/v1/libraries")).data.toString("utf8"));
  }else if(cmd==="mcp"){
    for await (const line of createInterface({input:process.stdin})){
      try{const result=await mcp(c,JSON.parse(line));if(result)console.log(JSON.stringify(result));}
      catch{console.log(JSON.stringify({jsonrpc:"2.0",id:null,error:{code:-32700,message:"请求格式无效"}}));}
    }
  }else if(cmd==="search")console.log(JSON.stringify(await c.search(arg)));
  else if(cmd==="read")console.log(JSON.stringify(await c.read(arg)));
  else if(cmd==="append"||cmd==="edit"){
    if(!process.stdin.isTTY)throw Error("仅支持在交互式终端确认写入");
    const data=fs.readFileSync(file,"utf8");
    const target=c.url(arg);
    const existing=cmd==="edit"?await c.read(arg):null;
    console.log(JSON.stringify({path:arg,before:existing?.raw,after:data},null,2));
    const rl=prompt({input:process.stdin,output:process.stdout});
    let ok;
    try{ok=await rl.question("确认提交以上内容？输入 YES 继续：");}finally{rl.close();}
    if(ok!=="YES")return;
    await c.request("PUT",target,data,existing?{"If-Match":'"'+existing.version+'"'}:
      {"If-None-Match":"*","X-Magpie-Operation":randomUUID()});
    console.log(createHash("sha256").update(data).digest("hex"));
  }else throw Error("pair | libraries | mcp | read | search | append | edit [--library ID]");
}
if(process.argv[1] && (await import("node:url")).pathToFileURL(process.argv[1]).href===import.meta.url)
  main().catch(e=>{console.error("操作失败",e.message);process.exitCode=1;});
