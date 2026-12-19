import {candidateRows} from "./feed-store.js";
import {independentSources} from "../semantic/evidence.js";

// 归类的预览与发送使用同一个快照。长文取首、中、尾，剩余位置给命中课题的段落。
// 对超长输入只扫描一次段落，避免将数 MB 的全文展开成字符数组。
export function classificationPayload(doc,topics){
  const {title,summary,body}=doc;
  if(body.length<=2000||body.length<=4000&&Array.from(body).length<=2000)return {title,summary,body};
  const terms=[...new Set(topics.flatMap(t=>[t.title,...t.terms,...t.exclude])
    .map(s=>s.trim().toLowerCase()).filter(s=>s.length>1&&s.length<=128))].slice(0,64);
  const windows=[];
  function add(start,size){
    if(/[\uDC00-\uDFFF]/.test(body[start]))start++;
    const text=Array.from(body.slice(start,start+size*2)).slice(0,size).join("");
    windows.push({start,end:start+text.length});
  }
  add(0,500);
  add(Math.floor(body.length/2)-240,480);
  add(body.length-Array.from(body.slice(-1000)).slice(-500).join("").length,500);
  let best=-1,position=0;
  for(let i=0;i<body.length;i+=360){
    if(windows.some(w=>i>=w.start&&i+480<=w.end))continue;
    const text=body.slice(i,i+480).toLowerCase();
    let score=0;
    for(const word of terms){
      const at=text.indexOf(word);
      if(at>=0&&!windows.some(w=>i+at>=w.start&&i+at+word.length<=w.end))score++;
    }
    if(score>best){best=score;position=i;}
  }
  if(best<=0)position=Math.floor(body.length/4);
  add(position,490);
  let end=0,selected="";
  for(const item of windows.sort((a,b)=>a.start-b.start)){
    if(item.end<=end)continue;
    if(item.start>end)selected+="\n[…]\n";
    selected+=body.slice(Math.max(item.start,end),item.end);
    end=item.end;
  }
  return {title,summary,body:selected};
}

const excerpt=(s,n)=>Array.from(s.slice(0,2*n)).slice(0,n).join("");
function permitted(n,other,data,cross,allowCross){
  if(!independentSources(n,other)||n.name.split(":")[0]!==other.name.split(":")[0])return false;
  const known=id=>data.rules.topics.find(t=>t.id===id);
  const same=n.topicIds.some(id=>known(id)&&other.topicIds.includes(id));
  if(same)return !cross;
  return !!(cross&&allowCross&&n.topicIds.length&&other.topicIds.length&&
    [...n.topicIds,...other.topicIds].every(id=>known(id)&&known(id).cross!==false));
}

// 只在已经授权的同一位置、同一课题范围内更换候选顺序。引用只取已发送的原文。
// 选中的语义来源若不在本篇前 6000 字内，不得用长文后段替换已经授权的范围。
export function researchRows(n,data,insights,allowCross){
  const body=excerpt(n.body,6000).trim();
  const rows=[{note:n,text:body,cross:false}];
  const semantic=insights?.get(n.name)?.links||[];
  const fallback=candidateRows(n,data,allowCross);
  for(const link of [...semantic,...fallback]){
    if(rows.length>=3)break;
    const other=data.docs.find(d=>d.id===link.note.id&&d.version===link.note.version&&d.name===link.note.name);
    if(!other||!permitted(n,other,data,link.cross,allowCross))continue;
    if(!link.quote?.trim()||!other.body.includes(link.quote)||rows.some(r=>r.note.id===other.id||r.note.version===other.version))continue;
    if(semantic.includes(link)){
      if(!link.sourceQuote?.trim()||!body.includes(link.sourceQuote))continue;
      rows[0].anchors??=[];
      rows[0].anchors.push({source:rows.length+1,quote:link.sourceQuote});
    }
    rows.push({note:other,text:excerpt(link.quote.trim(),800),cross:!!link.cross});
  }
  return rows.map((r,i)=>({...r,source:i+1,title:excerpt(r.note.title,160)}));
}
export function validResearchRows(rows,data,allowCross){
  const live=rows.map(r=>data.docs.find(n=>n.id===r.note.id&&n.name===r.note.name&&n.version===r.note.version));
  return live.every((n,i)=>n&&!n.trash&&n.body.includes(rows[i].text)&&(!i||permitted(live[0],n,data,rows[i].cross,allowCross)));
}
export function cite({note,text}){
  return {id:note.id,version:note.version,quote:excerpt(text,800)};
}
export function bindCitations(items,rows){
  return items.map(item=>({...item,sources:item.sources.map(i=>{
    const anchor=i===1&&rows[0].anchors?.find(a=>item.sources.includes(a.source));
    return cite(anchor?{note:rows[0].note,text:anchor.quote}:rows[i-1]);
  })}));
}
