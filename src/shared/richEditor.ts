import {EditorState, NodeSelection, Selection, TextSelection, type Command} from "prosemirror-state";
import {EditorView} from "prosemirror-view";
import {Slice, Fragment} from "prosemirror-model";
import {baseKeymap, chainCommands, lift, setBlockType, toggleMark, wrapIn} from "prosemirror-commands";
import {wrapInList, splitListItem, liftListItem, sinkListItem} from "prosemirror-schema-list";
import {inputRules, InputRule, textblockTypeInputRule, undoInputRule, wrappingInputRule} from "prosemirror-inputrules";
import {keymap} from "prosemirror-keymap";
import {history, closeHistory, undo, redo, undoDepth, redoDepth} from "prosemirror-history";
import {editorSchema as schema, readDocument, writeDocument, documentPhotos} from "./richDocument.ts";
import {convert,webSource} from "../clip/format";
import {photoMark} from "../core/inline-photos.js";
import "prosemirror-view/style/prosemirror.css";
import "./richText.css";
import "./richEditor.css";

// 这两个窗口把拖放交给 WebView。编辑器以外松手时，避免系统直接打开文件或网址覆盖未保存内容。
window.addEventListener("drop",event=>event.preventDefault());
const {nodes,marks}=schema;
const enterBreak:Command=(state,dispatch)=>{
  if(state.selection.$from.parent.type.spec.code)return false;
  if(!state.selection.$from.parent.canReplaceWith(state.selection.$from.index(),state.selection.$from.index(),nodes.hard_break))return false;
  dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
  return true;
};

function inlineRule(regex:RegExp,name:string){
  return new InputRule(regex,(state,m,start,end)=>{
    if(name==="em"&&m[0].length>m[1].length+2)start++;
    const tr=state.tr.insertText(m[1],start,end);
    return tr.addMark(start,start+m[1].length,marks[name].create()).removeStoredMark(marks[name]);
  },{inCodeMark:false});
}

// 表格单元格内的换行仍属于当前格。跨行移动用文档位置，不依赖当前 DOM 的滚动位置。
function moveCell(direction:1|-1):Command{
  return (state,dispatch)=>{
    const {$from}=state.selection;
    if($from.parent.type!==nodes.cell)return false;
    const table=$from.node(-2),start=$from.start(-2);
    const cells:number[]=[];
    table.descendants((node,pos)=>{
      if(node.type===nodes.cell){cells.push(start+pos+1);return false;}
    });
    const at=cells[cells.indexOf($from.start())+direction];
    if(at===undefined)return false;
    dispatch?.(state.tr.setSelection(TextSelection.create(state.doc,at)).scrollIntoView());
    return true;
  };
}

function plugins(link:Command){
  return [
    history({depth:80}),
    inputRules({rules:[
      textblockTypeInputRule(/^(#{1,6})\s$/,nodes.heading,m=>({level:m[1].length})),
      textblockTypeInputRule(/^\x60\x60\x60([\w-]*)\s$/,nodes.code_block,m=>({params:m[1]})),
      wrappingInputRule(/^\s*>\s$/,nodes.blockquote),
      wrappingInputRule(/^\s*([-+*])\s$/,nodes.bullet_list,{tight:true}),
      wrappingInputRule(/^(\d+)\.\s$/,nodes.ordered_list,m=>({order:+m[1],tight:true})),
      inlineRule(/\*\*([^*\n]+)\*\*$/,"strong"),inlineRule(/~~([^~\n]+)~~$/,"strike"),
      inlineRule(/(?:^|[^*])\*([^*\n]+)\*$/,"em"),
      inlineRule(/==([^=\n]+)==$/,"highlight"),inlineRule(/\x60([^\x60\n]+)\x60$/,"code"),
      new InputRule(/(?:^|[^!])\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/,(state,m,start,end)=>{
        const href=webSource(m[2]);
        if(!href)return null;
        if(!m[0].startsWith("["))start++;
        return state.tr.replaceWith(start,end,schema.text(m[1],[marks.link.create({href})])).removeStoredMark(marks.link);
      },{inCodeMark:false}),
      new InputRule(/^\[([ xX])\] $/,(state,m,start,end)=>{
        if(!inBlock(state,"list_item"))return null;
        return state.tr.replaceWith(start,end,nodes.task.create({checked:m[1]!==" "}));
      })
    ]}),
    keymap({
      "Mod-k":link,"Mod-b":toggleMark(marks.strong),"Mod-i":toggleMark(marks.em),"Mod-e":toggleMark(marks.code),
      "Mod-z":undo,"Shift-Mod-z":redo,"Mod-y":redo,
      "Backspace":undoInputRule,"Shift-Enter":enterBreak,
      "Enter":chainCommands((s,d)=>s.selection.$from.parent.type===nodes.cell&&enterBreak(s,d),splitListItem(nodes.list_item)),
      "Tab":chainCommands(moveCell(1),sinkListItem(nodes.list_item)),
      "Shift-Tab":chainCommands(moveCell(-1),liftListItem(nodes.list_item))
    }),
    keymap(baseKeymap)
  ];
}

function inBlock(state:EditorState,name:string){
  const {$from}=state.selection;
  for(let d=$from.depth;d>0;d--)if($from.node(d).type.name===name)return true;
  return false;
}

function toolbar(bar:HTMLElement,view:EditorView,link:Command){
  const states:((state:EditorState)=>void)[]=[];
  const run=(cmd:Command)=>{cmd(view.state,view.dispatch,view);view.focus();};
  const type=document.createElement("select");
  type.setAttribute("aria-label","段落格式");
  ["正文","标题 1","标题 2","标题 3","标题 4","标题 5","标题 6","代码块"].forEach((label,i)=>type.add(new Option(label,String(i))));
  type.onchange=()=>{
    const level=Number(type.value);
    run(level===7?setBlockType(nodes.code_block):level?setBlockType(nodes.heading,{level}):setBlockType(nodes.paragraph));
  };
  bar.append(type);
  states.push(state=>{
    const block=state.selection.$from.parent;
    type.value=block.type===nodes.code_block?"7":String(block.attrs.level||0);
  });
  function button(name:string,caption:string,cmd:Command,active?:(state:EditorState)=>boolean){
    const b=document.createElement("button");
    b.type="button";b.textContent=caption;b.setAttribute("aria-label",name);b.title=name;
    b.onmousedown=e=>e.preventDefault();
    b.onclick=()=>run(cmd);bar.append(b);
    if(active)states.push(state=>b.setAttribute("aria-pressed",String(active(state))));
    return b;
  }
  for(const [key,name,caption] of [["strong","加粗","B"],["em","斜体","I"],["strike","删除线","S"],["highlight","高亮","A"]]){
    button(name,caption,toggleMark(marks[key]),state=>{
      const {from,to,$from,empty}=state.selection;
      return empty?!!marks[key].isInSet(state.storedMarks||$from.marks()):state.doc.rangeHasMark(from,to,marks[key]);
    }).className="format-"+key;
  }
  button("链接","链接",link,s=>!!marks.link.isInSet(s.selection.$from.marks())).className="format-link";
  for(const [key,name,caption] of [["bullet_list","无序列表","• ≡"],["ordered_list","有序列表","1 ≡"],["blockquote","引用","❝"]]){
    const wrap=key==="blockquote"?wrapIn(nodes[key]):wrapInList(nodes[key],{tight:true});
    const unwrap=key==="blockquote"?lift:liftListItem(nodes.list_item);
    button(name,caption,(s,d,v)=>(inBlock(s,key)?unwrap:wrap)(s,d,v),s=>inBlock(s,key));
  }
  const back=button("撤销","↶",undo),forward=button("重做","↷",redo);
  back.className="format-undo";
  states.push(state=>{back.disabled=!undoDepth(state);forward.disabled=!redoDepth(state);});
  return ()=>states.forEach(update=>update(view.state));
}

type Options={
  label?:string;
  touch?:boolean;
  files:string[];
  image:(file:string)=>HTMLImageElement;
  attach:(files:File[])=>void;
  error:(message:string)=>void;
  onPaste?:(source:string)=>void;
  selectPhoto?:(i:number)=>void;
};

// 供草稿、整理和保存读取的 textarea 始终隐藏。只有文档变更才写回，选区、聚焦和图片加载不会改动原稿。
export function richEditor(host:HTMLElement,source:HTMLTextAreaElement,options:Options){
  const {files}=options,initialFiles=[...files],original=source.value;
  const initial=readDocument(original,files,true);
  let current=original;
  const bar=document.createElement("div");
  bar.className="rich-tools";bar.setAttribute("role","toolbar");bar.setAttribute("aria-label","正文格式");
  host.replaceChildren(bar);
  let copied:Slice|undefined,clipId="";
  const copy=(event:ClipboardEvent,cut:boolean)=>{
    if(!event.clipboardData||view.state.selection.empty)return false;
    const slice=view.state.selection.content();
    // 在本窗口剪切/粘贴时保留图片对象，系统剪贴板只放普通文本和一次性标识。
    if(!documentPhotos(schema.topNodeType.create(null,slice.content)).length)return false;
    copied=slice;clipId=crypto.randomUUID();
    event.preventDefault();
    event.clipboardData.setData("text/plain",slice.content.textBetween(0,slice.content.size,"\n","[图片]"));
    event.clipboardData.setData("application/x-magpie-selection",clipId);
    if(cut)view.dispatch(closeHistory(view.state.tr).deleteSelection());
    return true;
  };
  const paste=(data:DataTransfer)=>{
    if(copied&&data.getData("application/x-magpie-selection")===clipId){
      view.dispatch(closeHistory(view.state.tr).replaceSelection(copied).scrollIntoView());return;
    }
    const plain=data.getData("text/plain"),html=data.getData("text/html");
    const pictures=Array.from(data.files).filter(f=>f.type.startsWith("image/"));
    if(pictures.length&&!plain&&!/<(?:p|div|h[1-6]|table|li)\b/i.test(html)){options.attach(pictures);return;}
    if(view.state.selection.$from.parent.type.spec.code){
      view.dispatch(view.state.tr.insertText(plain));return;
    }
    const batch=[...files];
    const rich=html?convert(html,src=>{
      if(!batch.includes(src))batch.push(src);
      return photoMark(batch.indexOf(src));
    }):null;
    if(batch.length>8)return options.error("每条最多 8 张图片。");
    const raw=rich?.markdown||plain;
    if(!raw)return;
    const doc=readDocument(raw,batch);
    const single=doc.childCount===1&&doc.firstChild?.type===nodes.paragraph;
    const slice=single?new Slice(doc.firstChild!.content,0,0):new Slice(doc.content,0,0);
    const {from,to}=view.state.selection;
    const replacesAll=from<=1&&to>=view.state.doc.content.size-1;
    view.dispatch(closeHistory(view.state.tr).replaceSelection(slice).scrollIntoView());
    if(replacesAll)options.onPaste?.(rich?.source||"");
  };
  // 链接栏不会抢走文档选区。地址只接受普通网页，编辑时点击链接也不离开当前记录。
  const links=document.createElement("div");
  links.className="rich-link";links.hidden=true;
  links.innerHTML='<input type="text" inputmode="url" placeholder="粘贴网页地址" aria-label="链接地址"><button type="button">确定</button><button type="button">取消</button>';
  bar.after(links);
  const address=links.querySelector("input")!;
  const [accept,cancel]=links.querySelectorAll("button");
  const resetLink=()=>{links.hidden=true;address.setCustomValidity("");address.value="";};
  const hide=()=>{resetLink();view.focus();};
  cancel.onclick=hide;
  accept.onclick=()=>{
    const href=webSource(address.value);
    if(!href){address.setCustomValidity("请填写完整的网页地址");address.reportValidity();address.setCustomValidity("");return;}
    const {tr,selection}=view.state;
    const mark=marks.link.create({href});
    if(selection.empty)tr.replaceSelectionWith(schema.text(href,[mark]),false);
    else tr.addMark(selection.from,selection.to,mark);
    view.dispatch(tr.removeStoredMark(marks.link));hide();
  };
  address.oninput=()=>address.setCustomValidity("");
  address.onkeydown=e=>{
    if(e.isComposing||!["Enter","Escape"].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    if(e.key==="Enter")accept.click();else hide();
  };
  const link:Command=(s,d)=>{
    const {from,to,empty,$from}=s.selection;
    if(s.doc.rangeHasMark(from,to,marks.link)||empty&&marks.link.isInSet($from.marks())){
      let left=from,right=to;
      if(empty){
        while(left>$from.start()&&s.doc.rangeHasMark(left-1,left,marks.link))left--;
        while(right<$from.end()&&s.doc.rangeHasMark(right,right+1,marks.link))right++;
      }
      d?.(s.tr.removeMark(left,right,marks.link));return true;
    }
    links.hidden=false;address.setCustomValidity("");address.value=webSource(s.doc.textBetween(from,to));
    queueMicrotask(()=>{address.focus();address.select();});return true;
  };
  const view:EditorView=new EditorView(host,{
    state:EditorState.create({doc:initial,plugins:plugins(link)}),
    attributes:{class:"rich-body",role:"textbox","aria-label":options.label||"正文","aria-multiline":"true",spellcheck:"true"},
    nodeViews:{
      paragraph(node){
        const dom=document.createElement("p");
        const paint=(n:typeof node)=>{
          dom.classList.toggle("photo-line",n.childCount===1&&n.firstChild?.type===nodes.image);
          return true;
        };
        paint(node);
        return {dom,contentDOM:dom,update:paint};
      },
      image(node,_view,getPos){
        const {file,src,alt}=node.attrs;
        if(file){
          const dom=options.image(file);
          dom.classList.add("editor-photo");
          dom.draggable=!options.touch;
          dom.alt=alt||"正文图片";
          if(options.touch)dom.onclick=event=>{
            const pos=getPos();
            if(pos===undefined)return;
            event.preventDefault();
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc,pos)));
          };
          return {dom};
        }
        if(/^data:image\/(?:jpeg|png|gif|webp);base64,[a-z0-9+/]+=*$/i.test(src)&&src.length<4000000){
          const dom=new Image();dom.src=src;dom.alt=alt;dom.className="editor-photo";return {dom};
        }
        const dom=document.createElement("span");dom.className="picture-link";
        dom.textContent=(alt||"图片")+" · 外部图片";dom.title=src;
        return {dom};
      }
    },
    handleClickOn(v,_pos,node,at,event,direct){
      if(!direct)return false;
      if(node.type===nodes.task){
        event.preventDefault();
        v.dispatch(v.state.tr.setNodeMarkup(at,undefined,{checked:!node.attrs.checked}));return true;
      }
      if(node.type===nodes.image&&node.attrs.file)options.selectPhoto?.(files.indexOf(node.attrs.file));
      return false;
    },
    handleDOMEvents:{
      paste(_v,e){if(!e.clipboardData)return false;e.preventDefault();paste(e.clipboardData);return true;},
      copy:(_v,e)=>copy(e,false),cut:(_v,e)=>copy(e,true),
      drop(v,e){
        if(v.dragging||!e.dataTransfer)return false;
        e.preventDefault();
        const hit=v.posAtCoords({left:e.clientX,top:e.clientY});
        if(hit)v.dispatch(v.state.tr.setSelection(Selection.near(v.state.doc.resolve(hit.pos))));
        paste(e.dataTransfer);return true;
      }
    },
    dispatchTransaction(tr){
      const next=view.state.apply(tr);
      if(!links.hidden&&(tr.selectionSet||tr.docChanged))resetLink();
      if(tr.docChanged){
        const seen=documentPhotos(next.doc);
        if(seen.length>8)return options.error("每条最多 8 张图片。");
        const order=[...new Set([...initialFiles,...files,...seen])].filter(f=>seen.includes(f));
        const restored=next.doc.eq(initial);
        files.splice(0,files.length,...(restored?initialFiles:order));
        current=restored?original:writeDocument(next.doc,files);
        source.value=current;
      }
      view.updateState(next);
      refresh();
      if(tr.docChanged&&!tr.getMeta("external"))source.dispatchEvent(new Event("input",{bubbles:true}));
    }
  });
  const updateBar=toolbar(bar,view,link);
  function refresh(){
    updateBar();
    host.classList.toggle("is-empty",view.state.doc.childCount===1&&!view.state.doc.firstChild?.content.size&&view.state.doc.firstChild?.type===nodes.paragraph);
  }
  refresh();
  return {
    dom:view.dom,
    focus(end=false){
      if(end)view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)).scrollIntoView());
      view.focus();
    },
    destroy(){view.destroy();host.replaceChildren();copied=undefined;},
    sync(){
      if(source.value===current)return;
      const doc=readDocument(source.value,files,true);
      const tr=closeHistory(view.state.tr).replaceWith(0,view.state.doc.content.size,doc.content);
      view.dispatch(tr.setMeta("external",true));
    },
    insert(pictures:string[],asParagraphs=false){
      if(view.isDestroyed||!pictures.length)return;
      const tr=closeHistory(view.state.tr);
      if(tr.selection.$from.parent.type.spec.code){
        const after=tr.selection.$from.after();
        tr.insert(after,nodes.paragraph.create());
        tr.setSelection(TextSelection.create(tr.doc,after+1));
      }
      const images=pictures.map(file=>nodes.image.create({file}));
      if(asParagraphs && tr.selection.$from.depth===1){
        // 手机没有方向键。在文末插图时留一个可以直接落笔的段落。
        const blocks=images.map(image=>nodes.paragraph.create(null,image));
        if(tr.selection.to===tr.doc.content.size-1)blocks.push(nodes.paragraph.create());
        tr.replaceSelection(new Slice(Fragment.fromArray(blocks),0,0));
        view.dispatch(tr.scrollIntoView());
      }else{
        view.dispatch(tr.replaceSelection(new Slice(Fragment.fromArray(images),0,0)).scrollIntoView());
        view.focus();
      }
    },
    adjustPicture(direction:-1|0|1){
      const {selection,doc}=view.state;
      if(!(selection instanceof NodeSelection)||selection.node.type!==nodes.image)return;
      const {$from,node,from,to}=selection;
      const tr=closeHistory(view.state.tr);
      const solo=$from.depth===1&&$from.parent.childCount===1;
      const start=solo?$from.before(1):from,end=solo?$from.after(1):to;
      if(!direction){view.dispatch(tr.delete(start,end).scrollIntoView());return;}
      const index=$from.index(0);
      const adjacent=doc.maybeChild(index+direction);
      if(solo&&!adjacent)return;
      const boundary=direction<0?$from.before(1):$from.after(1);
      const target=boundary+(solo?direction*adjacent!.nodeSize:0);
      tr.delete(start,end);
      const at=tr.mapping.map(target);
      tr.insert(at,nodes.paragraph.create(null,node));
      view.dispatch(tr.setSelection(NodeSelection.create(tr.doc,at+1)).scrollIntoView());
    },
    remove(file:string){
      const tr=closeHistory(view.state.tr);
      view.state.doc.descendants((node,pos)=>{
        if(node.type===nodes.image&&node.attrs.file===file)tr.delete(tr.mapping.map(pos),tr.mapping.map(pos+node.nodeSize));
      });
      if(tr.docChanged)view.dispatch(tr);
    }
  };
}
