// 发现进程只挂载公开的地址和 CA 证书。Docker 网桥不会转发局域网广播，
// 单独使用宿主机网络，HTTPS 服务继续使用原有隔离网络和端口。
import dgram from "node:dgram";
import fs from "node:fs";
import os from "node:os";
import {X509Certificate} from "node:crypto";
import {fileURLToPath} from "node:url";

const ipv4 = ip => ip.split(".").reduce((v,n)=>(v<<8)|Number(n),0);
export function advertise(info,cert){
  const {address,name}=JSON.parse(fs.readFileSync(info,"utf8"));
  const host=new URL(address).hostname;
  const nic=Object.values(os.networkInterfaces()).flat().find(entry=>entry.address===host);
  if(!nic)throw Error("未找到知识服务的局域网地址");
  const mask=ipv4(nic.netmask);
  const ca=new X509Certificate(fs.readFileSync(cert)).raw.toString("base64");
  const socket=dgram.createSocket("udp4");
  let remaining=30,second=0;
  socket.on("message",(packet,peer)=>{
    if(packet.length!==46||peer.port<1024||((ipv4(peer.address)^ipv4(host))&mask)!==0)return;
    const query=packet.toString();
    if(!/^MagpieClip\/1\? [0-9a-f]{32}$/.test(query))return;
    const now=Math.floor(Date.now()/1000);
    if(now!==second){remaining=30;second=now;}
    if(remaining<=0)return;
    remaining--;
    const reply=Buffer.from(JSON.stringify({nonce:query.slice(14),address,name,ca}));
    if(reply.length<=1400)socket.send(reply,peer.port,peer.address,()=>{});
  });
  socket.bind(17644, nic.internal?host:"0.0.0.0");
  return socket;
}
if(process.argv[1]===fileURLToPath(import.meta.url))advertise("/info.json","/ca.crt");
