// 在 windows-clip 目录用 .NET Framework csc 编译，测试无需 API Key 或联网。
// csc /codepage:65001 /r:System.Net.Http.dll /r:System.Web.Extensions.dll /r:System.Security.dll ClipAiTests.cs ClipAi.cs
using System;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
class ClipAiTests {
    static void Check(bool pass) {if(!pass) throw new Exception("Failed");}
    static void Main() {
        var json=new JavaScriptSerializer();
        var payload=json.Deserialize<Dictionary<string,object>>(ClipAi.Payload("gpt-4.1-mini",new string('x',15999)+"😀demo"));
        Check((string)payload["input"]==new string('x',15999) && !(bool)payload["store"]);
        string response=json.Serialize(new {status="completed",output=new object[]{
            new {type="reasoning"},new {type="message",content=new[]{new {
                type="output_text",text=json.Serialize(new {title="标题",tags=new[]{"#vLLM","vllm","推理"," "}})
            }}}
        }});
        var got=ClipAi.Parse(response);
        Check(got.title=="标题" && String.Join(",",got.tags)=="vLLM,推理");
        try {ClipAi.Parse(response.Replace("completed","incomplete")); Check(false);} catch(ClipAi.AiError) {}
        string dir=Path.Combine(Path.GetTempPath(),Guid.NewGuid().ToString());
        Directory.CreateDirectory(dir);
        var cfg=new ClipAi.Config{key="offline-test-only",auto=true};
        ClipAi.Store(dir,cfg);
        Check(!Encoding.UTF8.GetString(File.ReadAllBytes(Path.Combine(dir,"openai.dat"))).Contains(cfg.key));
        Check(ClipAi.Load(dir).auto && ClipAi.Load(dir).key==cfg.key);
        cfg.auto=false; ClipAi.Store(dir,cfg);
        Check(!ClipAi.Load(dir).auto);
        ClipAi.Store(dir,new ClipAi.Config());
        Check(ClipAi.Load(dir).key=="");
        Directory.Delete(dir);
        Console.WriteLine("Payload, parsing, DPAPI and reset passed.");
    }
}
