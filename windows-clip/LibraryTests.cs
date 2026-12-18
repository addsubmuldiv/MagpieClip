// csc /main:LibraryTests ... （与 build.ps1 相同的引用和源文件）
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

class LibraryTests {
    static void Check(bool value) { if(!value) throw new Exception("Library regression"); }
    static ClipStore.Change Change(string name) {
        var json=new JavaScriptSerializer();
        var item=json.Deserialize<ClipStore.Change>(json.Serialize(ClipStore.Read(new FileInfo(name))));
        item.tags=new[]{"NPU","npu","系统"};
        return item;
    }
    static int Main() {
        var dir=Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),"clip-test-"+Guid.NewGuid().ToString("N"))).FullName;
        var first=Path.Combine(dir,"1.md");
        var second=Path.Combine(dir,"2.md");
        string old="---\r\ntitle: \"标题\"\r\ntags: [\"旧\"]\r\n---\r\n\r\n## 我的想法\r\n\r\n想法\r\n\r\n## 摘录\r\ntags: 正文\r\n";
        File.WriteAllText(first,old,new UTF8Encoding(true));
        File.WriteAllText(second,"plain");
        var a=Change(first);
        var b=Change(second);
        File.AppendAllText(second," changed");
        try {ClipStore.Update(dir,new[]{a,b});return 1;} catch(IOException) {}
        Check(File.ReadAllText(first)==old && File.ReadAllText(second)=="plain changed");
        Check(Directory.GetFiles(dir).Length==2);
        ClipStore.Update(dir,new[]{a,Change(second)});
        Check(File.ReadAllText(first)==old.Replace("[\"旧\"]","[\"NPU\",\"系统\"]"));
        Check(File.ReadAllBytes(first).Take(3).SequenceEqual(new byte[]{239,187,191}));
        Check(File.ReadAllText(second).EndsWith("plain changed"));
        Check(Directory.GetFiles(dir).Length==2);
        a.name=@"..\1.md";
        try {ClipStore.Update(dir,new[]{a});return 2;} catch(IOException) {}
        File.Delete(first);File.Delete(second);Directory.Delete(dir);
        Console.WriteLine("Conflicts, batch integrity, BOM, CRLF, tag deduplication and filename checks passed.");
        return 0;
    }
}
