import test from "node:test";
import assert from "node:assert/strict";
import {instantSettings,reconcileSettings} from "../src/main/settingsSave.ts";

test("即时开关不提交其他页面的翻译凭据、模型和手动更改",()=>{
  const base={autoUpdateCheck:true,showDockIcon:false,providers:[],translate:{enabled:["ai"]},
    anki:{deck:"A",connectUrl:"old",defaultCard:"word"}};
  const draft={...base,autoUpdateCheck:false,showDockIcon:true,providers:[{id:"draft"}],
    translate:{enabled:["ai","baidu"]},anki:{deck:"B",connectUrl:"new",defaultCard:"content"}};
  const first=instantSettings(base,draft,["autoUpdateCheck"]);
  assert.deepEqual(first,{...base,autoUpdateCheck:false});
  const second=instantSettings(first,draft,["showDockIcon","anki.deck"]);
  assert.deepEqual(second,{...first,showDockIcon:true,anki:{...base.anki,deck:"B"}});
  assert.equal(base.anki.deck,"A");
  assert.equal(draft.anki.connectUrl,"new");
});

test("保存期间变更语言、外观、自启或通过划词禁用应用，均不被旧快照覆盖",()=>{
  const before={uiLocale:"zh",appearance:"auto",launchAtLogin:false,appBlacklist:["old"],providers:[]};
  const sent={...before,providers:[{id:"new"}],appBlacklist:[]};
  const latest={...before,uiLocale:"en",appearance:"dark",launchAtLogin:true,appBlacklist:["old","Editor.exe"]};
  assert.deepEqual(reconcileSettings(before,sent,latest),{...latest,providers:sent.providers,appBlacklist:["Editor.exe"]});
});
