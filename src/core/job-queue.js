// 本机队列只记录标识、授权和版本摘要，不保存原文、模型响应或密钥。中断中不自动重发可能计费的请求。
export const jobKey="magpieclip.job.";
export function loadJobs(storage,identity){
  const jobs=[];
  for(let index=0;index<storage.length;index++){
    const key=storage.key(index);
    if(!key?.startsWith(jobKey))continue;
    try{
      const item=JSON.parse(storage.getItem(key));
      if(item.identity===identity&&jobKey+item.id===key&&item.id)jobs.push(item);
    }catch{/* 不因一条无法读取的记录停掉其他任务 */}
  }
  return jobs.sort((a,b)=>a.created-b.created);
}

export function nextJob(job,permissions,service){
  if(job.organize&&permissions.organize)return "organize";
  if(job.research&&permissions.research&&!service)return "research";
  return "";
}
