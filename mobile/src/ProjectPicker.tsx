import {useEffect,useState} from "react";
import {Check,ChevronRight,Folder,FolderPlus} from "lucide-react";
import {Modal} from "../../src/shared/Modal";
import {phoneScope} from "../../src/core/phone-projects.js";
import {api,createProject,localId,projectError,loadProjectPage,type ProjectInfo,type QuestionProject,type AskProject} from "./projectApi";
import {tap,feedback} from "./haptics";
import "./projects.css";

type Props={
  disabled:boolean; ids?:string[]; title?:string;
  choose:(ids?:string[],title?:string)=>void;
};

export function ProjectPicker(props:Props){
  const [open,show]=useState(false);
  return <>
    <button className="pick-project" disabled={props.disabled} onClick={tap(()=>show(true))}>
      <Folder size={17}/>项目<span>{props.ids===undefined?"自动归类":props.title||"不归类"}</span><ChevronRight size={16}/>
    </button>
    {open&&<Picker {...props} close={()=>show(false)}/>}
  </>;
}

export function QuestionPicker({current,askProject,close}:{
  current?:QuestionProject;askProject:AskProject;close:()=>void;
}){
  return <Picker current={current} askProject={askProject} close={close}/>;
}

function Picker({ids,choose,close,current,askProject}:{
  ids?:string[];choose?:Props["choose"];close:()=>void;current?:QuestionProject;askProject?:AskProject;
}){
  const [local,switchLocal]=useState(current?.library===localId),[scope,bind]=useState(""),[data,set]=useState<ProjectInfo>();
  const [adding,add]=useState(false),[title,name]=useState(""),[saving,save]=useState(false),[error,warn]=useState("");
  useEffect(()=>{
    let active=true;
    set(undefined);warn("");bind("");
    void (async()=>{
      const id=local?localId:await api.scope();
      const result=await api.request(id,"list") as ProjectInfo;
      if(!local&&await api.scope()!==id)throw Error("个人库已切换");
      if(active){set(result);bind(id);}
    })().catch(e=>{if(active)warn(projectError(e));});
    return ()=>{active=false;};
  },[local]);
  function select(id?:string,label?:string,created=false){
    void feedback(created?"success":"selection");
    choose?.(id===undefined?undefined:id?[id]:[],label);
    close();
  }
  async function change(project?:QuestionProject){
    if(!askProject||saving)return;
    save(true);warn("");
    try{
      const page=project&&data?await loadProjectPage(scope,project.id,data):undefined;
      await askProject(project,page);
      close();
    }catch(e){warn(projectError(e));save(false);}
  }
  async function create(){
    if(!data||saving||!title.trim())return;
    save(true);warn("");
    try{
      const project=await createProject(scope,data,title);
      select(project.id,project.title,true);
    }catch(e){void feedback();warn(projectError(e));save(false);}
  }
  return <Modal title={askProject?"提问范围":adding?"新建项目":"选择项目"} className="deep-panel project-picker" onClose={()=>{if(!saving)tap(close)();}}>
    {adding?<form onSubmit={e=>{e.preventDefault();void create();}}>
      <input aria-label="项目名称" placeholder="输入项目名称" value={title} onChange={e=>name(e.target.value)} disabled={saving}/>
      <p>创建后会选中这个项目。返回记录后，点「保存」即可归入。</p>
      <div><button type="button" disabled={saving} onClick={tap(()=>{warn("");add(false);})}>返回</button>
        <button className="done" disabled={!title.trim()||saving}>{saving?"创建中…":"创建并选中"}</button></div>
    </form>:<>
      {askProject?<button disabled={saving} onClick={tap(()=>change())}>全部本机记录</button>:<>
      <button onClick={()=>select()}>自动归类{!ids&&<Check size={17}/>}</button>
      <button onClick={()=>select("")}>不归类{ids?.length===0&&<Check size={17}/>}</button>
      </>}
      {data?<><p>{scope===phoneScope||local?"本机项目 · 仅保存在这台手机":"个人库项目"}</p>
        {askProject?<>{!data.topics.length&&<p>这里还没有项目。</p>}
          {data.topics.map(t=><button key={t.id} disabled={saving} onClick={tap(()=>change({...t,library:scope}))}>
            <Folder size={17}/>{t.title}{current?.library===scope&&current.id===t.id&&<Check size={17}/>}
          </button>)}
        </>:<>
        <button onClick={tap(()=>add(true))}><FolderPlus size={18}/>新建项目</button>
        {data.topics.map(t=><button key={t.id} onClick={()=>select(t.id,t.title)}>{t.title}{ids?.includes(t.id)&&<Check size={17}/>}</button>)}
        </>}
      </>:!error&&<p>正在读取项目…</p>}
      {scope!==phoneScope&&<button disabled={saving} onClick={tap(()=>switchLocal(!local))}>{local?"查看个人库项目":"使用本机项目"}</button>}
    </>}
    {askProject&&<p role="status">{saving?"正在读取项目记录…":"切换范围会开始新对话，只查本机已有的正文。"}</p>}
    {error&&<p role="alert">{error}</p>}
  </Modal>;
}
