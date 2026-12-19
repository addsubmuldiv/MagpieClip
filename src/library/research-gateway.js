// 桌面命令只在入口注入。研究层只依赖某一知识库、某一位置的文件读写和原文快照。
export function researchGateway(invoke){
  return ({identity,nas,check,saving,acceptReplicaLinks})=>({
    acceptReplicaLinks,
    digest:crypto.subtle?undefined:text=>invoke("research_digest",{text}),
    read(file){
      check();
      return invoke("research_read",{identity,nas,file});
    },
    async write(file,before,content){
      check();
      saving(1);
      try{await invoke("research_write",{identity,nas,file,before,content});}
      finally{saving(-1);}
    },
    snapshot({name,version,id}){
      check();
      return invoke("research_snapshot",{identity,name,version,id});
    }
  });
}
