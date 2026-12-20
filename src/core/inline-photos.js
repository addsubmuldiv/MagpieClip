// 文内图号只引用本条记录的附件顺序。文件尾仍使用旧版的托管链接，移动、同步和恢复不依赖正文排版。
export const photoMark = index => "![图片" + (index + 1) + "]";

// 代码示例、转义符和带完整链接的图片不参与编号。偏移量沿用原文，供手机定位引用。
export function photoParts(text, count) {
  const parts = [];
  let at = 0;
  const pattern = /^ {0,3}(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))|(\x60+)[^\n]*?\2|\\.|!\[图片([1-8])\](?![[(])/gm;
  for (const match of text.matchAll(pattern)) {
    if (!match[3] || +match[3] > count) continue;
    if (at < match.index) parts.push({at, text:text.slice(at, match.index)});
    parts.push({at:match.index, text:match[0], image:+match[3]-1});
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({at, text:text.slice(at)});
  return parts;
}

export function dropPhoto(text, index) {
  return photoParts(text,8).map(({text,image}) =>
    image == null || image < index ? text : image === index ? "" : photoMark(image-1)).join("");
}

export function photoIndex(src, files) {
  const marker = /^magpie-photo:([1-8])$/.exec(src);
  if (marker) return +marker[1] <= files.length ? +marker[1] - 1 : -1;
  const file = /^(?:\.\.?\/)*attachments\/([a-f0-9]{64}\.(?:png|jpg))$/.exec(src);
  return file ? files.indexOf(file[1]) : -1;
}
