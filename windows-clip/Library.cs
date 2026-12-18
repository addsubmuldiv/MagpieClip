using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Drawing;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

// 直接读取已有的 Markdown。标签写回只替换 tags 行，不重新序列化文章。
internal class ClipStore {
    public class Change {
        public string name {get;set;}
        public string version {get;set;}
        public string[] tags {get;set;}
    }
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false,true);
    static string Version(byte[] data) {
        using(var hash=System.Security.Cryptography.SHA256.Create())
            return Convert.ToBase64String(hash.ComputeHash(data));
    }
    public static IEnumerable<FileInfo> Files(string dir) {
        Directory.CreateDirectory(dir);
        return new DirectoryInfo(dir).EnumerateFiles("*.md")
            .Where(f=>String.Equals(f.Extension,".md",StringComparison.OrdinalIgnoreCase)
                && (f.Attributes & FileAttributes.ReparsePoint)==0);
    }
    public static object Read(FileInfo f) {
        var bytes=File.ReadAllBytes(f.FullName);
        return new {name=f.Name,version=Version(bytes),raw=Utf8.GetString(bytes).TrimStart('\uFEFF'),
            date=f.CreationTimeUtc.ToString("o")};
    }
    internal static string SetTags(string raw,string[] tags) {
        if(tags==null || tags.Length>256 || tags.Any(t=>String.IsNullOrWhiteSpace(t) || t.Length>256 || t.Any(Char.IsControl)))
            throw new InvalidDataException("标签无效");
        var line="tags: "+new JavaScriptSerializer().Serialize(tags.Distinct(StringComparer.OrdinalIgnoreCase).ToArray());
        var bom=raw.StartsWith("\uFEFF",StringComparison.Ordinal) ? "\uFEFF" : "";
        raw=raw.Substring(bom.Length);
        var nl=raw.Contains("\r\n") ? "\r\n" : "\n";
        if(!raw.StartsWith("---"+nl,StringComparison.Ordinal))
            return bom+"---"+nl+line+nl+"---"+nl+raw;
        int end=raw.IndexOf(nl+"---"+nl,3,StringComparison.Ordinal);
        if(end<0) throw new InvalidDataException("无法确认属性区的结束位置");
        var head=raw.Substring(0,end);
        var m=Regex.Match(head,@"(?m)^tags:[^\r\n]*");
        if(!m.Success) return bom+head+nl+line+raw.Substring(end);
        if(Regex.IsMatch(head.Substring(m.Index+m.Length),@"^\r?\n[ \t-]"))
            throw new InvalidDataException("暂不修改多行标签");
        return bom+raw.Substring(0,m.Index)+line+raw.Substring(m.Index+m.Length);
    }
    public static void Update(string dir,Change[] changes) {
        if(changes==null || changes.Length==0) throw new InvalidDataException();
        var files=Files(dir).ToDictionary(f=>f.Name,StringComparer.OrdinalIgnoreCase);
        var staged=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        var backups=new Dictionary<string,string>();
        try {
            foreach(var c in changes) {
                FileInfo f;
                if(!files.TryGetValue(c.name,out f)) throw new IOException("文件已移动，请刷新后重试。");
                var bytes=File.ReadAllBytes(f.FullName);
                if(Version(bytes)!=c.version) throw new IOException("有摘录已被其他程序修改，请刷新后重试。");
                string tmp=f.FullName+"."+Guid.NewGuid().ToString("N")+".tmp";
                staged.Add(f.FullName,tmp);
                File.WriteAllText(tmp,SetTags(Utf8.GetString(bytes),c.tags),Utf8);
            }
            foreach(var c in changes) {
                var path=files[c.name].FullName;
                if(Version(File.ReadAllBytes(path))!=c.version) throw new IOException("文件发生变化，请刷新。");
                var bak=staged[path]+".bak";
                File.Replace(staged[path],path,bak);
                backups.Add(path,bak);
            }
        } catch {
            foreach(var pair in backups) File.Replace(pair.Value,pair.Key,null);
            throw;
        } finally {
            foreach(var tmp in staged.Values) if(File.Exists(tmp)) File.Delete(tmp);
        }
        foreach(var bak in backups.Values) try {File.Delete(bak);} catch(IOException) {}
    }
}

partial class Clip {
    Form library;
    CoreWebView2 libraryWeb;
    class LibraryCommand {
        public string cmd {get;set;}
        public string url {get;set;}
        public ClipStore.Change[] changes {get;set;}
    }
    void RefreshLibrary() {
        if(libraryWeb!=null && library!=null && !library.IsDisposed)
            libraryWeb.PostWebMessageAsJson("{\"kind\":\"refresh\"}");
    }
    async void Browse() {
        if(library!=null) {
            if(library.WindowState==FormWindowState.Minimized) library.WindowState=FormWindowState.Normal;
            library.Activate(); RefreshLibrary(); return;
        }
        var form=new Form {Text="拾趣 · 知识库",Icon=tray.Icon,StartPosition=FormStartPosition.CenterScreen,
            AutoScaleMode=AutoScaleMode.Dpi,AutoScaleDimensions=new SizeF(96,96),
            ClientSize=new Size(1180,760),MinimumSize=new Size(780,510)};
        library=form;
        var view=new WebView2 {Dock=DockStyle.Fill,CreationProperties=new CoreWebView2CreationProperties {UserDataFolder=Path.Combine(config,"WebView")}};
        form.Controls.Add(view);
        form.FormClosed+=(s,e)=>{libraryWeb=null;library=null;};
        form.Show();
        try {
            await view.EnsureCoreWebView2Async(null);
            if(form.IsDisposed)return;
            var web=view.CoreWebView2;
            libraryWeb=web;
            web.Settings.AreHostObjectsAllowed=false;
            web.Settings.AreDevToolsEnabled=false;
            web.NewWindowRequested+=(s,e)=>e.Handled=true;
            bool first=true;
            web.NavigationStarting+=(s,e)=>{e.Cancel=!first || !(e.Uri=="about:blank" || e.Uri.StartsWith("data:text/html"));first=false;};
            var codec=new JavaScriptSerializer {MaxJsonLength=16777216};
            Action<object> send=x=>{if(!form.IsDisposed)web.PostWebMessageAsJson(codec.Serialize(x));};
            bool loading=false, pending=false,writing=false;
            web.WebMessageReceived+=async(s,e)=>{
                try {
                    var msg=codec.Deserialize<LibraryCommand>(e.WebMessageAsJson);
                    if(msg.cmd=="new"){Open(false);return;}
                    if(msg.cmd=="link"){
                        string url=WebUrl(msg.url,false);
                        if(url.Length>0)Process.Start(new ProcessStartInfo(url){UseShellExecute=true});
                        return;
                    }
                    if(msg.cmd=="tags"){
                        if(writing || loading) {send(new {kind="error",message="正在刷新，请稍后再试。"});return;}
                        writing=true;
                        string target=folder;
                        try {await Task.Run(()=>ClipStore.Update(target,msg.changes));}
                        finally {writing=false;}
                        send(new {kind="saved"});
                    } else if(msg.cmd!="load") return;
                    if(loading || writing) {pending=true;return;}
                    loading=true;
                    try {
                        do {
                            pending=false;
                            var dir=folder;
                            send(new {kind="begin",dir=dir});
                            var files=await Task.Run(()=>ClipStore.Files(dir).ToList());
                            int skipped=0;
                            for(int i=0;i<files.Count && !form.IsDisposed;i+=32) {
                                var batch=files.Skip(i).Take(32).ToList();
                                var result=await Task.Run(()=>{
                                    var rows=new List<object>();
                                    foreach(var f in batch) {
                                        try {if(f.Length>4194304) {skipped++;continue;} rows.Add(ClipStore.Read(f));}
                                        catch(Exception){skipped++;}
                                    }
                                    return rows;
                                });
                                foreach(var row in result) send(new {kind="row",row=row});
                            }
                            send(new {kind="end",skipped=skipped});
                        } while(pending && !form.IsDisposed);
                    } finally {loading=false;}
                } catch(Exception ex) {send(new {kind="error",message=ex.Message});}
            };
            using(var reader=new StreamReader(typeof(Clip).Assembly.GetManifestResourceStream("library.html")))
                web.NavigateToString(reader.ReadToEnd());
        } catch(Exception ex) {
            if(!form.IsDisposed){form.Close();MessageBox.Show(ex.Message,"知识库打开失败");}
        }
    }
}
