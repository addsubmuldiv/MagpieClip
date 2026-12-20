import { useState, useEffect, useRef } from "react";
import { ImagePlus } from "lucide-react";
import { picture } from "./inbox";

export function Photo({ file, scope }: { file: string | File; scope?:string }) {
  const placeholder=useRef<SVGSVGElement>(null);
  const [near,show]=useState(false);
  // 项目列表可能很长，只为接近屏幕的记录下载附件。
  useEffect(()=>{
    if(!scope||near||!placeholder.current)return;
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting))show(true);
    },{rootMargin:"240px"});
    observer.observe(placeholder.current);
    return ()=>observer.disconnect();
  },[near,scope,file]);
  const [url, setUrl] = useState("");
  useEffect(() => {
    let disposed = false,
      src = "";
    setUrl("");
    if(scope&&!near)return;
    const task = typeof file === "string" ? picture(file, scope) : Promise.resolve(URL.createObjectURL(file));
    task
      .then((value) => {
        if (disposed) URL.revokeObjectURL(value);
        else {
          src = value;
          setUrl(value);
        }
      })
      .catch(() => {if(!disposed)setUrl("");});
    return () => {
      disposed = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [file, scope, near]);
  return url ? <img src={url} alt="摘录图片" /> : <ImagePlus ref={placeholder} />;
}
