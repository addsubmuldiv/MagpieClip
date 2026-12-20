import { useState, useEffect } from "react";
import { ImagePlus } from "lucide-react";
import { picture } from "./inbox";

export function Photo({ file }: { file: string | File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let disposed = false,
      src = "";
    const task = typeof file === "string" ? picture(file) : Promise.resolve(URL.createObjectURL(file));
    task
      .then((value) => {
        if (disposed) URL.revokeObjectURL(value);
        else {
          src = value;
          setUrl(value);
        }
      })
      .catch(() => setUrl(""));
    return () => {
      disposed = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [file]);
  return url ? <img src={url} alt="摘录图片" /> : <ImagePlus />;
}
