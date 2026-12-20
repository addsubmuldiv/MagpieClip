// 项目定义与电脑共用规则文件。移动只写归属，删除先复核用户确认过的整份清单。
import {loadResearch,uid} from "../library/research-store.js";
import {updateTopic,removeTopic,assignTopics} from "./topics.js";

export const management=op=>["moveRecord","reviewProject","deleteProject"].includes(op);
const changed=()=>{throw Error("项目已变化，请刷新后重试。");};
export async function manageProject(rules,docs,args,version,save){
  const {op,topic,title}=args;
  if(!topic||!title||!rules.topics.some(t=>t.id===topic&&t.title===title))changed();
  const members=docs.filter(n=>n.topicIds.includes(topic));
  if(op==="moveRecord"){
    const note=members.find(n=>n.name===args.name&&n.version===args.version);
    const to=args.to;
    if(!note||to===topic||to!==""&&!rules.topics.some(t=>t.id===to))changed();
    const ids=to?[...new Set([...note.topicIds.filter(id=>id!==topic),to])]:[];
    assignTopics(rules,note.id,ids);
    await save();
    return {ok:true};
  }
  const records=members.map(({name,version,title,topicIds})=>({name,version,title,shared:topicIds.length>1}))
    .sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const snapshot=JSON.stringify([version,topic,records]);
  if(op==="reviewProject")return {records,snapshot};
  if(op!=="deleteProject"||args.snapshot!==snapshot)changed();
  removeTopic(rules,topic,title);
  for(const n of members){
    for(const field of ["assign","classified","dismissed","rejected"])if(rules[field])delete rules[field][n.id];
  }
  // 定时计划和报告由保存它们的设备或服务清理，不影响普通的项目改名或合并。
  (rules.deletedProjects??=[]).push(topic);
  await save(records.map(({name,version})=>({name,version})));
  return {ok:true};
}

export async function projectFiles(exchange,notes,op,args={}){
  const file=await exchange({action:"readProjects"});
  const input=op==="project"||management(op)?await notes():[];
  let deletion;
  const {docs,rules,saveRules}=await loadResearch(input.rows||input,{
    read:async name=>name==="schema.md"?file?.raw??null:input.state??null,
    write:async(_,before,raw)=>exchange({action:deletion?"deleteRecords":"writeProjects",
      version:file?.version,raw,...(deletion?{records:deletion,manifest:input.manifest}:{})})
  });
  if(management(op)){
    if(!file?.version)changed();
    return manageProject(rules,docs,{...args,op},file.version,records=>{
      deletion=records;
      return saveRules(rules);
    });
  }
  if(op==="createProject"){
    const id=uid();
    updateTopic(rules,[],{...args,id});
    await saveRules(rules);
    return {id};
  }
  if(op==="list")return {topics:rules.topics,online:[],history:[],plans:[],total:0,filesOnly:true};
  const topic=rules.topics.find(t=>t.id===args.topic);
  if(!topic||op!=="project")throw Error("请刷新项目列表。");
  return {docs:docs.filter(n=>n.topicIds.includes(topic.id)),terms:topic.terms,question:topic.question};
}
