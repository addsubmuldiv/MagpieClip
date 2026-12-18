const fs = require("node:fs");
const esbuild = require(process.argv[2] || "esbuild");
const read = p => fs.readFileSync(p, "utf8");
const src = read("src/clip/main.ts").replace(/^import .*"@tauri-apps\/api\/.*";$/gm, "");
const bridge = `
const host = window.chrome.webview;
let nextId = 0;
function invoke(cmd, payload = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const receive = ({data}) => {
      if (data.id !== id) return;
      host.removeEventListener("message", receive);
      data.error ? reject(data.error) : resolve(data.value);
    };
    host.addEventListener("message", receive);
    host.postMessage({cmd,id,...payload});
  });
}
function getCurrentWindow() {return {close: () => host.postMessage({cmd:"close"})}}
`;
const js = esbuild.buildSync({stdin:{contents:bridge+src,loader:"ts",resolveDir:process.cwd()+"/src/clip"},bundle:true,write:false,format:"iife",target:"es2021"}).outputFiles[0].text;
const html = read("clip.html")
 .replace(/<link rel="stylesheet".*?>/,()=>"<style>"+read("src/clip/clip.css")+"</style>")
 .replace(/<script .*?<\/script>/,()=>"<script>"+js+"</script>")
 .replace("<head>",`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`);
fs.writeFileSync(process.argv[3]+"/clip.html",html);
const reader = esbuild.buildSync({entryPoints:["windows-clip/library.js"],bundle:true,write:false,format:"iife",target:"es2021",minify:true}).outputFiles[0].text;
// Share the upstream main window palette (default + system dark mode) without its layout rules.
const theme = read("src/main/main.css").split("/* ----")[0];
if (!theme.includes("--accent:") || !theme.includes("prefers-color-scheme: dark")) throw Error("Missing Magpie theme");
const library = read("windows-clip/library.html")
  .replace("LOGO_DATA",fs.readFileSync("src-tauri/icons/64x64.png").toString("base64"))
  .replace("/*style*/",()=>theme+read("windows-clip/library.css"))
  .replace("/*script*/",()=>reader);
fs.writeFileSync(process.argv[3]+"/library.html",library);
