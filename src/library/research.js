import {invoke} from "@tauri-apps/api/core";
import {loadResearch,uid} from "./research-store.js";
import {evidence,related,suggestTopics} from "./research-engine.js";
import {researchAI} from "./research-ai.js";
import {aiClassify} from "./research-classify.js";
import {attachmentImage} from "./attachments.js";
import {parse,split,key} from "./notes.js";
import "./research.css";

const $=id=>document.getElementById(id);
function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function action(label,fn,style=""){
  const b=el("button",label,style);
  b.type="button";b.onclick=fn;return b;
}
function box(title){
  const d=el("dialog",null,"researchDialog"),content=el("div",null,"researchContent");
  const header=el("header");
  header.append(el("h2",title),action("关闭",()=>d.close(),"link"));
  d.append(header,content);
  document.body.append(d);
  d.onclose=()=>d.remove();
  d.showModal();
  return {d,content};
}
const rootOf=name=>name.split(":")[0];
const label=k=>k==="nas"?"NAS":"本地";
const msg=e=>String(e).replace(/^Error: /,"");
const pageTitle=raw=>raw.split("\n")[0].replace(/^# /,"").replace(/\\(.)/g,"$1");
export function mountResearch({notify,openNote,markdown,reload}){
  const button=$("research"),list=$("researchTopics");
  let roots=new Map(),epoch=0,queue=Promise.resolve(),targetName="",feedback=null,hub=null;
  function visit(n){
    if(!roots.get(rootOf(n.name))?.data?.docs.some(doc=>doc.name===n.name))return notify("资料已变化，请重新选择。");
    hub?.d.close();openNote(n.name);
  }
  function drawSide(){
    list.replaceChildren();
    let count=0,pending=false,failed=false;
    for(const r of roots.values()){
      pending||=r.busy;failed||=!!r.error;
      if(!r.data)continue;
      count+=r.data.rules.topics.length;
      for(const t of r.data.rules.topics.slice(0,3)){
        const b=action((roots.size>1?label(r.key)+" · ":"")+t.title,()=>center(r,"topics/"+t.id+".md"));
        b.title=label(r.key)+" · "+t.title;
        b.append(el("small",r.data.docs.filter(n=>n.topicIds.includes(t.id)).length));
        list.append(b);
      }
    }
    button.querySelector("small").textContent=failed?"!":pending?"…":count;
    button.title=[...roots.values()].map(r=>label(r.key)+" · "+(r.error||r.status)).join("\n");
  }
  function refresh(r){
    if(roots.get(r.key)!==r)return;
    drawSide();
    if(hub?.d.open&&hub.root===r&&hub.page==="home")home(r);
    if(rootOf(targetName)===r.key||!r.busy)drawFeedback();
  }
  function load(result,notes,repair=false){
    const token=++epoch;
    hub?.d.close();hub=null;
    document.querySelectorAll("dialog.researchDialog").forEach(d=>d.close());
    roots=new Map();
    const {identity,nas:connection,readonly}=result.status||{};
    if(!identity){drawSide();return;}
    for(const k of ["local","nas"]){
      if(!result.folders.includes(k+":"))continue;
      const nas=k==="nas", rows=notes.filter(n=>!n.trash&&rootOf(n.name)===k);
      const r={key:k,busy:true,status:"正在读取课题…",error:"",data:null};
      roots.set(k,r);
      const check=()=>{if(token!==epoch)throw Error("已重新加载");};
      const io={
        read:file=>{check();return invoke("research_read",{identity,nas,file});},
        write:(file,before,content)=>{check();return invoke("research_write",{identity,nas,file,before,content});},
        snapshot:({name,version,id})=>{check();return invoke("research_snapshot",{identity,name,version,id});}
      };
      const run=async()=>{
        try{
          check();
          if(readonly||nas&&connection!=="online")throw Error("NAS 未完整连接，暂不写入。");
          r.data=await loadResearch(rows,io);
          check();
          if(result.status.completeRoots?!result.status.completeRoots.includes(k):result.skipped||result.errors?.length)throw Error("有资料未读完整，暂停更新 Wiki。");
          r.status="已归类，正在保存快照和 Wiki…";refresh(r);
          await r.data.publish(repair);
          r.status="已整理 "+rows.length+" 条资料";
        }catch(e){r.error=msg(e);}
        finally{r.busy=false;refresh(r);}
      };
      queue=queue.then(run,run);
    }
    drawSide();
  }
  async function save(r,edit){
    if(r.busy||r.error||r!==roots.get(r.key))throw Error("请等待整理完成或刷新后再试。");
    const next=structuredClone(r.data.rules);
    edit(next);
    await r.data.saveRules(next);
    notify("已保存研究规则，正在更新 Wiki");
    const reopen=hub?.root===r&&hub.d.open;
    await reload();
    const active=roots.get(r.key);
    if(active&&reopen)center(active);
  }
  function editTopic(r,topic){
    const {d,content}=box(topic?"编辑课题":"新建课题");
    const fields={};
    for(const [name,title,hint] of [["title","课题名称","例如 多智能体调度"],["question","研究问题","你希望解决什么问题？"],["terms","匹配词","用逗号分隔，命中任一词即可"],["exclude","排除词","命中后不自动归入"]]){
      const l=el("label",title),field=el(name==="question"?"textarea":"input");
      field.value=Array.isArray(topic?.[name])?topic[name].join("，"):topic?.[name]||"";
      field.placeholder=hint;field.maxLength=name==="title"?80:600;
      fields[name]=field;l.append(field);content.append(l);
    }
    const status=el("p","","danger"),bar=el("footer");
    async function apply(remove){
      const title=fields.title.value.trim();
      if(!remove&&!title)return status.textContent="请填写课题名称。";
      if(!remove&&r.data.rules.topics.some(t=>t.id!==topic?.id&&key(t.title)===key(title)))return status.textContent="该课题已存在。";
      bar.inert=true;
      try{
        await save(r,rules=>{
          if(remove){
            rules.topics=rules.topics.filter(t=>t.id!==topic.id);
            for(const [id,ids] of Object.entries(rules.assign)){
              if(!ids.includes(topic.id))continue;
              rules.assign[id]=ids.filter(t=>t!==topic.id);
              if(!rules.assign[id].length)delete rules.assign[id];
            }
          }else{
            const t={id:topic?.id||uid(),title,question:fields.question.value.trim(),terms:split(fields.terms.value),exclude:split(fields.exclude.value)};
            if(topic)rules.topics=rules.topics.map(old=>old.id===t.id?t:old);
            else rules.topics.push(t);
          }
        });
        d.close();
      }catch(e){status.textContent=msg(e);}
      finally{bar.inert=false;}
    }
    if(topic){
      const del=action("删除课题",()=>{
        if(del.dataset.ready)return apply(true);
        del.dataset.ready="1";del.textContent="确认删除课题";
        status.textContent="只移除课题和归类规则，保留原笔记。";
      },"danger");bar.append(del);
    }
    bar.append(action("保存并重新归类",()=>apply(false),"primary"));
    content.append(el("small",label(r.key)+" · 标题、标签、正文和摘要参与匹配，手动指定优先。"),status,bar);
    fields.title.focus();
  }
  function assign(r,n){
    const {d,content}=box("指定课题");
    content.append(el("h3",n.title),el("small","可选择多个课题。手动指定后不再自动变更，可随时恢复自动归类。"));
    const chosen=new Set(n.topicIds);
    for(const t of r.data.rules.topics){
      const l=el("label"),input=el("input");input.type="checkbox";input.checked=chosen.has(t.id);
      input.onchange=()=>input.checked?chosen.add(t.id):chosen.delete(t.id);
      l.append(input,t.title);content.append(l);
    }
    const bar=el("footer"),error=el("p","","danger");
    async function apply(auto){
      bar.inert=true;
      try{
        await save(r,next=>{if(auto)delete next.assign[n.id];else next.assign[n.id]=[...chosen];});
        d.close();
      }catch(e){error.textContent=msg(e);}
      finally{bar.inert=false;}
    }
    bar.append(action("恢复自动归类",()=>apply(true)),action("保存指定",()=>apply(false),"primary"));
    content.append(error,bar);
  }
  function center(r=[...roots.values()][0],page="home"){
    if(!r)return notify("请先读取知识库。");
    if(!hub?.d.open)hub=box("研究中心");
    hub.root=r;hub.page=page;
    if(page==="home")return home(r);
    const {content}=hub;
    content.replaceChildren(action("← "+label(r.key)+" · 研究中心",()=>center(r),"link"));
    const display=el("div",null,"read wikiPage");
    content.append(display);
    if(page==="log.md"){
      display.textContent="正在读取…";
      r.data.io.read(page).then(raw=>display.replaceChildren(el("pre",raw||"暂无更新记录"))).catch(e=>display.textContent=msg(e));
    }else{
      markdown(display,r.data.pages[page],href=>{
        const base="https://wiki.invalid/.magpieclip-research/";
        let url;
        try{url=new URL(href,base+page);}catch{return;}
        if(url.origin!=="https://wiki.invalid")return;
        if(url.href.startsWith(base)){
          const file=url.href.slice(base.length);
          if(Object.hasOwn(r.data.pages,file))return ()=>center(r,file);
        }
        let path;
        try{path=decodeURIComponent(url.pathname.slice(1));}catch{return;}
        const n=r.data.docs.find(n=>n.name===r.key+":"+path);
        if(n)return ()=>visit(n);
      });
    }
    content.scrollTop=0;
  }
  function home(r){
    const {content}=hub,bar=el("div",null,"researchBar");
    content.replaceChildren(bar);
    for(const other of roots.values())bar.append(action(label(other.key),()=>center(other),other===r?"active":""));
    bar.append(el("small",r.error||r.status,r.error?"danger":""));
    if(r.error)bar.append(action("刷新重试",()=>reload(),"link"));
    if(!r.data)return;
    const {rules,docs}=r.data,editable=!r.busy&&!r.error;
    const tools=el("div",null,"researchBar");
    if(editable)tools.append(action("＋ 新建课题",()=>editTopic(r),"primary"));
    tools.append(action("Wiki 索引",()=>center(r,"index.md")),action("更新日志",()=>center(r,"log.md")));
    if(editable)tools.append(action("检查并重建",()=>reload(true)));
    const auto=docs.filter(n=>!Object.hasOwn(rules.assign,n.id));
    if(editable&&rules.topics.length&&auto.length)tools.append(aiClassify(auto,rules.topics,items=>save(r,next=>{
      for(const item of items)next.assign[item.id]=item.topicIds;
    })));
    content.append(tools,el("small","每个位置单独保存课题和快照。按名称、研究问题与匹配词归类，不移动文件。"));
    for(const t of rules.topics){
      const card=el("div",null,"topicCard"),head=el("div",null,"researchBar");
      head.append(action(t.title,()=>center(r,"topics/"+t.id+".md"),"topicName"),el("small",docs.filter(n=>n.topicIds.includes(t.id)).length+" 条"));
      if(editable)head.append(action("编辑规则",()=>editTopic(r,t),"link"));
      card.append(head);
      if(t.question)card.append(el("p",t.question));
      if(t.terms.length)card.append(el("small",t.terms.join(" · ")));
      content.append(card);
    }
    const suggested=suggestTopics(docs).filter(s=>!rules.topics.some(t=>key(t.title)===key(s.title)));
    if(editable&&suggested.length){
      const suggestions=el("div",null,"researchBar");
      suggestions.append(el("small","建议课题"));
      for(const t of suggested)suggestions.append(action("＋ "+t.title,()=>save(r,next=>next.topics.push({...t,id:uid()})).catch(e=>notify(msg(e))),"link"));
      content.append(suggestions);
    }
    const manual=docs.filter(n=>Object.hasOwn(rules.assign,n.id));
    if(manual.length){
      const review=el("details");
      review.append(el("summary","手动归类 · "+manual.length));
      for(const n of manual)review.append(action(n.title,()=>visit(n),"link"));
      content.append(review);
    }
    const pending=docs.filter(n=>!n.topicIds.length);
    content.append(el("h3","待归类 · "+pending.length));
    for(const n of pending){
      const line=el("div",null,"researchBar");
      line.append(action(n.title,()=>visit(n),"ellipsis"));
      if(editable&&rules.topics.length)line.append(action("指定课题",()=>assign(r,n),"link"));
      content.append(line);
    }
    content.append(el("small","首次快照保存在 .magpieclip-research/originals，删除笔记不会删除独立快照。"));
  }
  async function original(r,n){
    const {content}=box("原始资料");
    try{
      const raw=await r.data.io.read("originals/"+n.id+".md");
      if(!raw)throw Error("尚无快照，请在研究中心检查并重建。");
      const first=parse({raw,name:n.name});
      content.append(el("small","首次归档 · "+n.id));
      if(first.magpieOriginal)content.append(el("h3","AI 整理前正文"),el("pre",first.magpieOriginal));
      for(const picture of first.images)content.append(attachmentImage(first,picture));
      content.append(el("h3","首次保存的 Markdown"),el("pre",raw.replace(/^image: "data:image[^\n]+/m,"[原图见上方]")));
    }catch(e){content.textContent=msg(e);}
  }
  function recordClaim(r,n,proposal,sources){
    const {content,d}=box("观点与证据 · "+label(r.key));
    const form=el("label","观点或待验证假设"),field=el("textarea");
    field.placeholder="写下判断、前提条件或下一步实验";field.rows=4;field.maxLength=6000;
    if(proposal)field.value=[proposal.reason,proposal.limit,proposal.hypothesis,proposal.experiment].join("\n");
    form.append(field);content.append(form);
    const refs=(sources||[{note:n,text:n.body.slice(0,6000)}]).map(row=>{
      const input=el("textarea");input.rows=3;input.maxLength=800;
      const best=evidence(row.note);
      input.value=(row.text.includes(best)&&best?best:row.text.slice(0,300));
      content.append(el("b",row.note.title),input);
      return {input,note:row.note};
    });
    const error=el("p","","danger"),bar=el("footer");
    const add=action("保存到 Wiki",async()=>{
      try{
        add.disabled=true;
        const text=field.value.trim();
        if(!text)throw Error("请填写观点。");
        const sources=refs.map(({note,input})=>{
          const quote=input.value.trim();
          if(!quote||!note.body.includes(quote))throw Error("请逐字引用对应正文中的证据。");
          return {id:note.id,version:note.version,quote};
        });
        const claim={id:uid(),kind:proposal?"AI 推断 · "+proposal.kind:"个人观点",text,sources};
        await save(r,next=>(next.claims??=[]).push(claim));
        d.close();
      }catch(e){error.textContent=msg(e);}
      finally{add.disabled=false;}
    },"primary");
    bar.append(add);content.append(el("small","可修改观点和证据摘句。证据必须来自对应正文，来源版本发生变化时将提示复核。"),error,bar);
    field.focus();
  }
  function drawFeedback(){
    if(!feedback?.isConnected)return;
    const r=roots.get(rootOf(targetName));
    const n=r?.data?.docs.find(doc=>doc.name===targetName);
    feedback.replaceChildren();
    if(!n){
      if(r?.busy)feedback.append(el("small","正在整理研究线索…"));
      if(r?.error)feedback.append(action("课题暂不可用 · 查看原因",()=>center(r),"link"));
      return;
    }
    const {rules}=r.data;
    const bar=el("div",null,"researchBar");
    for(const t of rules.topics)if(n.topicIds.includes(t.id))bar.append(action(t.title,()=>center(r,"topics/"+t.id+".md"),"researchChip"));
    if(!r.error&&!r.busy)bar.append(action(rules.topics.length?"指定课题":"新建课题",()=>rules.topics.length?assign(r,n):editTopic(r),"link"));
    bar.append(action("原始资料",()=>original(r,n),"link"));
    const all=[...roots.values()].filter(other=>other.data);
    const topics=all.flatMap(other=>other.data.rules.topics);
    const versions=new Set([n.version]);
    const candidates=all.flatMap(other=>other.data.docs).filter(other=>{
      if(versions.has(other.version))return false;
      versions.add(other.version);return true;
    });
    const relations=related(n,candidates,topics);
    const more=el("details"),lead=el("summary","研究线索 · "+relations.length+" 条关联"+(relations.some(s=>s.cross)?" · 含跨课题启发":""));
    const quote=evidence(n);
    more.append(lead);
    if(quote)more.append(el("small","本篇观点候选 · 原文摘句"),el("blockquote",quote));
    if(!relations.length)more.append(el("p","未发现有依据的关联。可添加课题词或补充正文。"));
    for(const row of relations){
      const card=el("div",null,"topicCard");
      card.append(el("small",(row.cross?"跨课题启发":"相关资料")+" · "+label(rootOf(row.note.name))),action(row.note.title,()=>visit(row.note),"topicName"),
        el("p",row.reason));
      if(row.quote)card.append(el("blockquote",row.quote));
      card.append(el("small","待验证 · "+row.prompt));more.append(card);
    }
    const editable=!r.error&&!r.busy;
    const claims=(rules.claims||[]).filter(c=>c.sources.some(s=>s.id===n.id));
    for(const c of claims){
      const card=el("div",null,"topicCard");
      card.append(el("b",c.kind),el("p",c.text));
      for(const s of c.sources){
        const source=r.data.docs.find(doc=>doc.id===s.id);
        if(!source){card.append(el("small","来源已移出，待复核"));continue;}
        card.append(action(source.title,()=>visit(source),"link"),el("blockquote",s.quote));
        if(source.version!==s.version)card.append(el("small","来源已变化，请复核","danger"));
      }
      if(editable)card.append(action("移除观点",event=>{
        const b=event.currentTarget;
        if(!b.dataset.ready){b.dataset.ready="1";b.textContent="确认移除";return;}
        save(r,next=>next.claims=next.claims.filter(v=>v.id!==c.id)).catch(e=>notify(msg(e)));
      },"link"));
      more.append(card);
    }
    if(n.body.trim()){
      if(editable)more.append(action("记录观点",()=>recordClaim(r,n),"link"));
      const sameRoot=relations.every(row=>rootOf(row.note.name)===r.key);
      more.append(researchAI(n,relations,visit,editable&&sameRoot?(item,rows)=>recordClaim(r,n,item,rows):null));
    }
    more.open=!!n.magpieId&&n.magpieId===focus;
    feedback.append(bar,more);
  }
  button.onclick=()=>center();
  let focus="";
  return {
    load,
    focus(id){focus=id;},
    attach(node,n){feedback=node;targetName=n.name;drawFeedback();}
  };
}
