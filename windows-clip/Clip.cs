using System;
using System.IO;
using System.Drawing;
using System.Text;
using System.Windows.Forms;
using System.Windows.Automation;
using System.Threading.Tasks;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

partial class Clip : ApplicationContext {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd,int id);
    class Hotkey : NativeWindow {
        public Action Press;
        public Hotkey() { CreateHandle(new CreateParams()); }
        protected override void WndProc(ref Message m) {
            if(m.Msg==0x312 && Press!=null) Press();
            base.WndProc(ref m);
        }
    }
    class Draft { public string text="", html="", app="", folder="", source=""; public bool ai=true, automatic; }
    class Command { public int id {get;set;} public string cmd {get;set;} public string content {get;set;} }
    readonly NotifyIcon tray = new NotifyIcon();
    readonly Hotkey key = new Hotkey();
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength=16777216 };
    static readonly string config = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MagpieClip");
    static readonly string location = Path.Combine(config,"folder.txt");
    string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),"Magpie","Clips");
    bool opening;
    Form current;

    static string WriteNote(string dir,string body) {
        if(String.IsNullOrWhiteSpace(body)) throw new IOException("内容为空");
        Directory.CreateDirectory(dir);
        var name = DateTime.Now.ToString("yyyyMMdd-HHmmss-fff")+"-"+Guid.NewGuid().ToString("N").Substring(0,8)+".md";
        var path=Path.Combine(dir,name);
        using(var f=new FileStream(path,FileMode.CreateNew,FileAccess.Write)) {
            var data=Encoding.UTF8.GetBytes(body);
            f.Write(data,0,data.Length);
            f.Flush(true);
        }
        return path;
    }
    static bool IsBrowser(string app) {
        switch(app.ToLowerInvariant()) {
            case "msedge.exe": case "chrome.exe": case "brave.exe":
            case "vivaldi.exe": case "firefox.exe": case "opera.exe": return true;
            default: return false;
        }
    }
    // 地址栏有时会隐藏协议。文档值必须是完整网址，不从正文或搜索词猜测。
    static string WebUrl(string raw, bool addressBar) {
        if(String.IsNullOrWhiteSpace(raw)) return "";
        string s=raw.Trim();
        if(s.Length>16384 || s.IndexOfAny(new[]{'\r','\n','\t','\\'})>=0) return "";
        if(addressBar && !s.Contains("://")) {
            var host=s.Split('/','?','#')[0];
            if(!host.Contains(".") || host.Contains(" ") || host.Contains(":")) return "";
            s="https://"+s;
        }
        Uri u;
        if(!Uri.TryCreate(s,UriKind.Absolute,out u) || (u.Scheme!="http" && u.Scheme!="https")
            || u.Host.Length==0 || u.UserInfo.Length!=0) return "";
        return s;
    }
    static string ElementUrl(AutomationElement element, bool addressBar) {
        object value;
        if(element.TryGetCurrentPattern(ValuePattern.Pattern,out value))
            return WebUrl(((ValuePattern)value).Current.Value,addressBar);
        return "";
    }
    static string BrowserUrl(IntPtr hwnd,AutomationElement selection) {
        try {
            // 优先读选区所属文档，保留浏览器折叠的协议、查询参数和锚点。
            for(int i=0;selection!=null && i<12;i++,selection=TreeWalker.ControlViewWalker.GetParent(selection)) {
                if(selection.Current.ControlType==ControlType.Document) {
                    string url=ElementUrl(selection,false);
                    if(url!="") return url;
                    break;
                }
                if(selection.Current.ControlType==ControlType.Window) break;
            }
        } catch(InvalidOperationException) {}
        try {
            if(GetForegroundWindow()!=hwnd) return "";
            var root=AutomationElement.FromHandle(hwnd);
            var known=new OrCondition(
                new PropertyCondition(AutomationElement.ClassNameProperty,"OmniboxViewViews"),
                new PropertyCondition(AutomationElement.AutomationIdProperty,"addressEditBox"),
                new PropertyCondition(AutomationElement.AutomationIdProperty,"urlbar-input"),
                new PropertyCondition(AutomationElement.NameProperty,"地址和搜索栏"),
                new PropertyCondition(AutomationElement.NameProperty,"地址栏和搜索栏"),
                new PropertyCondition(AutomationElement.NameProperty,"Address and search bar"));
            var bar=root.FindFirst(TreeScope.Descendants,new AndCondition(known,
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit),
                new PropertyCondition(AutomationElement.IsOffscreenProperty,false)));
            if(bar==null || bar.Current.IsPassword || bar.Current.HasKeyboardFocus) return "";
            // 拒绝网页里冒充浏览器地址栏的输入框。
            for(var parent=TreeWalker.ControlViewWalker.GetParent(bar);parent!=null;
                parent=TreeWalker.ControlViewWalker.GetParent(parent)) {
                if(parent.Current.ControlType==ControlType.Document) return "";
                if(Automation.Compare(parent,root)) return ElementUrl(bar,true);
            }
        } catch { /* 没有可读的地址栏时保留手填入口 */ }
        return "";
    }
    static Draft ReadSelection(IntPtr source) {
        var d=new Draft();
        try {
            uint pid;
            GetWindowThreadProcessId(source,out pid);
            if(pid==0 || pid==Process.GetCurrentProcess().Id) return d;
            var el=AutomationElement.FocusedElement;
            if(el==null || el.Current.IsPassword || GetForegroundWindow()!=source) return d;
            d.app=Process.GetProcessById((int)pid).ProcessName+".exe";
            for(int i=0;i<9 && el!=null;i++,el=TreeWalker.ControlViewWalker.GetParent(el)) {
                object pattern;
                if(!el.TryGetCurrentPattern(TextPattern.Pattern,out pattern)) continue;
                var ranges=((TextPattern)pattern).GetSelection();
                if(ranges.Length==0) continue;
                var text=ranges[0].GetText(-1);
                if(!String.IsNullOrWhiteSpace(text) && GetForegroundWindow()==source) {
                    d.text=text;
                    if(IsBrowser(d.app)) {
                        var selected=el;
                        var url=Task.Run(()=>BrowserUrl(source,selected));
                        if(url.Wait(400) && GetForegroundWindow()==source) d.source=url.Result;
                    }
                    break;
                }
            }
        } catch { /* 受保护的窗口和不实现 UIA 的程序可以手动粘贴 */ }
        return d;
    }
    void Tip(string s) { tray.ShowBalloonTip(2500,"拾趣 · 快捷摘录",s,ToolTipIcon.Info); }
    Form settingsWindow;
    void ConfigureAi() {
        if(settingsWindow!=null) {settingsWindow.Activate();return;}
        try { ClipAi.Settings(config,current,f=>settingsWindow=f); }
        finally { settingsWindow=null; }
    }
    public Clip() {
        Directory.CreateDirectory(config);
        if(File.Exists(location)) folder=File.ReadAllText(location);
        tray.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray.Text="拾趣 · 双击打开知识库 | Alt + Q 摘录";
        var menu=new ContextMenuStrip();
        menu.Items.Add("打开知识库",null,(s,e)=>Browse());
        menu.Items.Add("AI 设置…",null,(s,e)=>ConfigureAi());
        menu.Items.Add("新建摘录     Alt + Q",null,(s,e)=>Open(false));
        menu.Items.Add("打开摘录目录",null,(s,e)=>{
            try {Directory.CreateDirectory(folder); Process.Start("explorer.exe","\""+folder+"\"");}
            catch(Exception ex){ MessageBox.Show(ex.Message); }
        });
        menu.Items.Add("选择保存目录…",null,(s,e)=>{
            if(current!=null){current.Activate();return;}
            using(var dialog=new FolderBrowserDialog {Description="选择存放 Markdown 摘录的文件夹", SelectedPath=folder}) {
                if(dialog.ShowDialog()!=DialogResult.OK) return;
                try { File.WriteAllText(location,dialog.SelectedPath); folder=dialog.SelectedPath; RefreshLibrary(); }
                catch(Exception ex){MessageBox.Show(ex.Message);}
            }
        });
        menu.Items.Add("退出",null,(s,e)=>ExitThread());
        tray.ContextMenuStrip=menu;
        tray.DoubleClick+=(s,e)=>Browse();
        tray.Visible=true;
        key.Press=()=>Open(true);
        if(!RegisterHotKey(key.Handle,1,0x4001,0x51)) MessageBox.Show("Alt + Q 已被占用。可双击托盘图标新建摘录。","拾趣");
        else Tip("双击托盘图标打开知识库，按 Alt + Q 摘录。");
    }
    protected override void ExitThreadCore() {
        UnregisterHotKey(key.Handle,1);
        key.DestroyHandle();
        tray.Visible=false; tray.Dispose();
        base.ExitThreadCore();
    }
    static string Page() {
        using(var reader=new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("clip.html")))
            return reader.ReadToEnd();
    }
    async void Open(bool capture) {
        if(settingsWindow!=null){settingsWindow.Activate();return;}
        if(current!=null){current.WindowState=FormWindowState.Normal;current.Activate();return;}
        if(opening) return;
        opening=true;
        try {
            var d=new Draft();
            if(capture) {
                var hwnd=GetForegroundWindow();
                var read=Task.Run(()=>ReadSelection(hwnd));
                if(await Task.WhenAny(read,Task.Delay(1300))==read) d=await read;
            }
            d.folder=folder;
            try {d.automatic=ClipAi.Load(config).auto;} catch {d.automatic=false;}
            var form=new Form { Text="拾趣 · 快捷摘录", Icon=tray.Icon, StartPosition=FormStartPosition.CenterScreen,
                TopMost=true,AutoScaleMode=AutoScaleMode.Dpi,AutoScaleDimensions=new SizeF(96,96),
                ClientSize=new Size(530,640), MinimumSize=new Size(380,440) };
            current=form;
            var stop=new System.Threading.CancellationTokenSource();
            form.FormClosed+=(s,e)=>{stop.Cancel();stop.Dispose();current=null;};
            var view=new WebView2 {Dock=DockStyle.Fill,CreationProperties=new CoreWebView2CreationProperties {UserDataFolder=Path.Combine(config,"WebView")}};
            form.Controls.Add(view);
            form.Show(); form.Activate();
            await view.EnsureCoreWebView2Async(null);
            if(form.IsDisposed) return;
            var web=view.CoreWebView2;
            web.Settings.AreDevToolsEnabled=false;
            web.Settings.AreHostObjectsAllowed=false;
            bool firstNavigation=true;
            web.NavigationStarting+=(s,e)=>{
                e.Cancel=!firstNavigation || !(e.Uri=="about:blank" || e.Uri.StartsWith("data:text/html"));
                firstNavigation=false;
            };
            web.NewWindowRequested+=(s,e)=>e.Handled=true;
            bool saved=false;
            bool generating=false;
            web.WebMessageReceived+=async(s,e)=>{
                int id=0;
                Action<object,string> reply=(value,error)=>{
                    if(!form.IsDisposed && !view.IsDisposed)
                        web.PostWebMessageAsJson(json.Serialize(new {id=id,value=value,error=error}));
                };
                try {
                    var request=json.Deserialize<Command>(e.WebMessageAsJson);
                    id=request.id;
                    if(request.cmd=="close") {form.BeginInvoke(new Action(form.Close));return;}
                    if(request.cmd=="clip_draft") reply(d,null);
                    if(request.cmd=="ai_settings") {
                        // 退出 WebView2 的事件回调后再打开原生模态窗口。
                        form.BeginInvoke(new Action(()=>{
                            try {ConfigureAi();reply(true,null);}
                            catch {reply(null,"无法打开设置，请从托盘重试。");}
                        }));
                    }
                    if(request.cmd=="suggest") {
                        if(generating) {reply(null,"正在生成，请稍候。");return;}
                        generating=true;
                        try {
                            var result=await ClipAi.Generate(ClipAi.Load(config),request.content,stop.Token);
                            if(!saved) reply(result,null);
                        } catch(ClipAi.AiError err) {reply(null,err.Message);}
                          catch {reply(null,"请检查 AI 设置和本机网络。");}
                        finally {generating=false;}
                    }
                    if(request.cmd=="save_clip" && !saved) {
                        WriteNote(d.folder,request.content);
                        saved=true;
                        reply(true,null);
                        RefreshLibrary();
                        Tip("已保存到 "+d.folder);
                    }
                } catch(Exception) {reply(null,"操作失败，请检查设置或保存目录。");}
            };
            web.NavigateToString(Page());
            view.Focus();
        } catch(Exception ex) {
            if(current!=null) {current.Close();MessageBox.Show(ex.Message,"打开摘录失败");}
        } finally {opening=false;}
    }
    [STAThread] static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--verify") {
            var page=Page();
            if(!page.Contains("clip_draft") || !page.Contains("save_clip") || page.Contains("/src/clip/")) return 2;
            var dir=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"sample");
            var file=WriteNote(dir,"# 测试\n\n**Quick Clip**");
            return File.ReadAllText(file)=="# 测试\n\n**Quick Clip**" ? 0 : 3;
        }
        System.Net.ServicePointManager.SecurityProtocol=System.Net.SecurityProtocolType.Tls12;
        bool fresh;
        using(var single=new System.Threading.Mutex(true,@"Local\MagpieQuickClip",out fresh)) {
            if(!fresh){MessageBox.Show("拾趣已在运行，双击托盘图标打开知识库。");return 0;}
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            SynchronizationContextInit();
            var clip=new Clip();
            if(Array.IndexOf(args,"--library")>=0) clip.Browse();
            Application.Run(clip);
        }
        return 0;
    }
    static void SynchronizationContextInit() {
        System.Threading.SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
    }
}
