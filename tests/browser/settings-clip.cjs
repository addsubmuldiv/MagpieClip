// pnpm build 后，用已有的 playwright-core 和 Edge 运行。仅使用合成数据，不连接真实服务。
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");

async function open(browser, label) {
  const page = await browser.newPage({locale:"zh-CN",viewport:{width:920,height:720}});
  page.setDefaultTimeout(4000);
  page.on("pageerror", e=>console.error(e.message));
  await page.route("**/*", route=>{
    const url=new URL(route.request().url());
    if(url.origin!=="https://test.invalid")return route.abort();
    return route.fulfill({path:path.join("dist",url.pathname)});
  });
  await page.addInitScript(label=>{
    const callbacks=[], listeners={};
    window.calls=[];
    window.state=JSON.parse(sessionStorage.getItem("saved"))??{appearance:"auto",uiLocale:"zh",actionOrder:[],actions:{},customActions:[],
      providers:[],searchEngines:[],appBlacklist:[],compatApps:[],autoUpdateCheck:true,
      translate:{enabled:["google"],order:["google","baidu"],default:"google",credentials:{google:{key:"fake"}}}};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
    window.__TAURI_INTERNALS__={
      metadata:{currentWindow:{label},currentWebview:{label}},
      transformCallback:f=>callbacks.push(f)-1,
      async invoke(cmd,args={}){
        window.calls.push([cmd,structuredClone(args)]);
        if(cmd.endsWith("|listen")){
          (listeners[args.event]??=new Set()).add(args.handler);
          return args.handler;
        }
        if(cmd.endsWith("|unlisten"))return listeners[args.event]?.delete(args.eventId);
        if(cmd==="get_settings")return structuredClone(window.state);
        if(cmd==="save_settings"){window.state=args.settings;sessionStorage.setItem("saved",JSON.stringify(window.state));return;}
        if(cmd==="set_ui_locale"||cmd==="set_appearance"){
          const locale=cmd==="set_ui_locale",value=args.locale||args.theme;
          window.state[locale?"uiLocale":"appearance"]=value;
          for(const id of listeners[locale?"locale://changed":"theme://appearance"]||[])callbacks[id]({payload:value});
          return;
        }
        if(cmd==="clip_draft")return {text:"测试原文，仅供本地测试。",app:"Test",folder:"example",html:""};
        if(cmd==="draft_options")return {identity:"sample",enabled:false};
        if(cmd==="library_model")return {ready:true,id:"demo",model:"sample",destination:"test"};
        if(cmd==="capture_status")return {captureAvailable:false};
        if(cmd==="tts_status")return {supported:false};
        if(cmd==="plugin:app|version")return "0.3.0";
        return null;
      }
    };
  },label);
  await page.goto("https://test.invalid/"+(label==="main"?"index":"clip")+".html");
  return page;
}

async function settings(browser){
  const page=await open(browser,"main");
  const text=value=>page.getByText(value,{exact:true});
  await text("划词与查询").click();
  const baidu=page.locator(".svc").filter({hasText:"百度"});
  await baidu.locator("label.switch").click();
  await text("通用").click();
  await text("暗色").click();
  await text("English").click();
  await page.locator(".switch").nth(1).click();
  await page.waitForFunction(()=>window.calls.some(([cmd])=>cmd==="save_settings"));
  const state=await page.evaluate(()=>window.state);
  assert.deepEqual(state.translate.enabled,["google"]);
  assert.equal(state.autoUpdateCheck,false);
  assert.equal(state.appearance,"dark");
  assert.equal(state.uiLocale,"en");
  await page.keyboard.press("Control+s");
  await page.waitForSelector(".svc");
  assert.equal(await page.evaluate(()=>window.calls.filter(([cmd])=>cmd==="save_settings").length),1);
  await page.locator(".shell-save button").first().click();
  await page.waitForSelector(".shell-save",{state:"detached"});
  assert.equal(await baidu.count(),0); // 切到英文后不再有中文服务名
  assert.equal(await page.locator(".svc input[type=checkbox]:checked").count(),1);
  await page.reload();
  await page.waitForSelector("html.theme-dark[lang=en] .shell");
  assert.equal(await page.evaluate(()=>window.state.autoUpdateCheck),false);
  await page.close();
  console.log("PASS settings: scoped save, theme, locale, validation, discard");
}

async function clip(browser,answer){
  const page=await open(browser,"quick-clip-test");
  const save=()=>page.locator("#saveClip").click();
  await save();
  await page.waitForSelector(".deep-remember");
  assert.equal(await page.evaluate(()=>window.calls.filter(([cmd])=>cmd==="save_clip").length),1);
  await page.locator(".deep-remember input").check();
  if(answer==="close")await page.keyboard.press("Escape");
  else await page.getByText(answer,{exact:true}).click();
  await page.waitForFunction(()=>window.calls.some(([cmd])=>cmd==="draft_close"));
  const result=await page.evaluate(()=>({
    mode:JSON.parse(localStorage.getItem("magpie.deep.choice.v1")||"{}").mode,
    queued:Object.keys(localStorage).some(k=>k.startsWith("magpie.deep.job.")),
    wake:window.calls.filter(([cmd])=>cmd==="resume_research").length
  }));
  const start=answer==="开始研究";
  assert.equal(result.mode,start?"always":answer==="完成"?"never":undefined);
  assert.equal(result.queued,start);
  assert.equal(result.wake,start?1:0);
  if(answer==="完成"){
    await page.reload();await save();
    await page.waitForFunction(()=>window.calls.some(([cmd])=>cmd==="draft_close"));
    assert.equal(await page.locator(".deep-remember").count(),0);
  }
  await page.close();
  console.log("PASS clip:",answer);
}

(async()=>{
  const browser=await chromium.launch({channel:"msedge",headless:true});
  try {
    await settings(browser);
    for(const answer of ["完成","close","开始研究"])await clip(browser,answer);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
