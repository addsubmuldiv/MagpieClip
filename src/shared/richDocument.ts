// 文档里保留附件本身的标识，只有保存时才按当前的附件顺序编号。
// 这样拖动、删除和撤销图片都不会让图号指向另一张图，也不需要把原图写进 Markdown。
import MarkdownIt from "markdown-it";
import {Schema, type Node as DocNode} from "prosemirror-model";
import {schema, MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer} from "prosemirror-markdown";
import {photoIndex, photoMark} from "../core/inline-photos.js";

export const editorSchema = new Schema({
  nodes: schema.spec.nodes.update("image", {
    inline:true, group:"inline", draggable:true,
    attrs:{file:{default:null},src:{default:""},alt:{default:"图片"},title:{default:null}},
    // 剪贴板和拖动过程中也不能通过不受信任的图片地址发起网络请求。
    toDOM:n=>["span",n.attrs.alt || "图片"]
  }).append({
    table:{group:"block",content:"row+",isolating:true,toDOM:()=>["table",["tbody",0]]},
    row:{content:"cell+",toDOM:()=>["tr",0]},
    cell:{content:"inline*",isolating:true,attrs:{header:{default:false},align:{default:""}},
      toDOM:n=>[n.attrs.header?"th":"td",{style:"text-align:"+n.attrs.align},0]},
    task:{group:"inline",inline:true,attrs:{checked:{default:false}},
      toDOM:n=>["input",{type:"checkbox","aria-label":"完成任务",contenteditable:"false",checked:n.attrs.checked?"checked":null}]}
  }),
  marks:schema.spec.marks.update("link",{
    ...schema.spec.marks.get("link"),
    toDOM:mark=>["a",{title:mark.attrs.href},0]
  }).append({
    strike:{toDOM:()=>["del",0]},
    highlight:{toDOM:()=>["mark",{class:"emphasis"},0]}
  })
});

const md = new MarkdownIt({html:false});
md.core.ruler.after("inline","magpie",state=>{
  const files=state.env.files as string[];
  for(const [i,block] of state.tokens.entries()){
    if(block.type!=="inline"||!block.children)continue;
    const output=[];
    for(const token of block.children){
      if(token.type==="image"){
        const index=photoIndex(String(token.attrGet("src")||""),files);
        if(index>=0)token.meta={file:files[index]};
      }
      if(token.type!=="text"){output.push(token);continue;}
      let text=token.content;
      if(!output.length&&state.tokens[i-2]?.type==="list_item_open"&&/^\[[ xX]\] /.test(text)){
        const task=new state.Token("task","input",0);
        task.meta={checked:text[1]!==" "};output.push(task);text=text.slice(4);
      }
      const add=(value:string)=>{
        if(!value)return;
        const t=new state.Token("text","",0);t.content=value;output.push(t);
      };
      let offset=0;
      for(const match of text.matchAll(/==([^=\n]+)==|<br\s*\/?>/gi)){
        add(text.slice(offset,match.index));
        if(match[1]){
          output.push(new state.Token("highlight_open","mark",1));
          add(match[1]);output.push(new state.Token("highlight_close","mark",-1));
        }else output.push(new state.Token("hardbreak","br",0));
        offset=match.index!+match[0].length;
      }
      add(text.slice(offset));
    }
    block.children=output;
  }
});

const parser=new MarkdownParser(editorSchema,md,{
  ...defaultMarkdownParser.tokens,
  softbreak:{node:"hard_break"},
  s:{mark:"strike"},highlight:{mark:"highlight"},
  task:{node:"task",getAttrs:t=>({checked:t.meta?.checked})},
  image:{node:"image",getAttrs:t=>({file:t.meta?.file||null,src:t.meta?.file?"":String(t.attrGet("src")),alt:t.content,title:t.attrGet("title")})},
  table:{block:"table"},thead:{ignore:true},tbody:{ignore:true},tr:{block:"row"},
  th:{block:"cell",getAttrs:t=>({header:true,align:String(t.attrGet("style")).split(":")[1]||""})},
  td:{block:"cell",getAttrs:t=>({align:String(t.attrGet("style")).split(":")[1]||""})}
});

export function readDocument(raw:string,files:string[],includeUnused=false){
  const references=Object.fromEntries(files.map((_,i)=>["图片"+(i+1),{href:"magpie-photo:"+(i+1),title:""}]));
  const doc=parser.parse(raw,{files,references});
  if(!includeUnused)return doc;
  // 老记录没有插图位置，按阅读页的顺序把附件放到末尾，用户可直接拖动。
  const present=new Set(documentPhotos(doc));
  const extra=files.filter(file=>!present.has(file)).map(file=>
    editorSchema.nodes.paragraph.create(null,editorSchema.nodes.image.create({file})));
  if(!extra.length)return doc;
  return editorSchema.topNodeType.create(null,[...(raw.trim()?doc.content.content:[]),...extra]);
}

export function documentPhotos(doc:DocNode){
  const found=new Set<string>();
  doc.descendants(node=>{if(node.type.name==="image"&&node.attrs.file)found.add(node.attrs.file);});
  return [...found];
}

export function writeDocument(doc:DocNode,files:string[]){
  const base=defaultMarkdownSerializer;
  const serializer=new MarkdownSerializer({
    ...base.nodes,
    image(state,node,parent,index){
      if(!node.attrs.file)return base.nodes.image(state,node,parent,index);
      const position=files.indexOf(node.attrs.file);
      if(position<0)throw Error("图片尚未加载完成");
      state.write(photoMark(position));
    },
    task(state,node){state.write(node.attrs.checked?"[x] ":"[ ] ");},
    hard_break(state){state.write("\n");},
    table(state,node){
      node.forEach((row,_,i)=>{
        const cells:string[]=[],alignments:string[]=[];
        row.forEach(cell=>{
          const paragraph=editorSchema.nodes.paragraph.create(null,cell.content);
          const value=serializer.serialize(editorSchema.topNodeType.create(null,paragraph));
          cells.push(value.replace(/\|/g,"\\|").replace(/\n/g,"<br>"));
          const align=cell.attrs.align;
          alignments.push(align==="center"?":---:":align==="right"?"---:":align==="left"?":---":"---");
        });
        state.write("| "+cells.join(" | ")+" |\n");
        if(!i)state.write("| "+alignments.join(" | ")+" |\n");
      });
      state.closeBlock(node);
    }
  },{
    ...base.marks,
    strike:{open:"~~",close:"~~",mixable:true,expelEnclosingWhitespace:true},
    highlight:{open:"==",close:"==",mixable:true,expelEnclosingWhitespace:true}
  });
  return serializer.serialize(doc);
}
