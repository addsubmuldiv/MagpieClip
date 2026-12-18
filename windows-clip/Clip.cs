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

class Clip : ApplicationContext {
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
    class Draft { public string text="", html="", app="", folder=""; }
    class Command { public string cmd {get;set;} public string content {get;set;} }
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
                    break;
                }
            }
        } catch { /* 受保护的窗口和不实现 UIA 的程序可以手动粘贴 */ }
        return d;
    }
    void Tip(string s) { tray.ShowBalloonTip(2500,"拾趣 · 快捷摘录",s,ToolTipIcon.Info); }
    public Clip() {
        Directory.CreateDirectory(config);
        if(File.Exists(location)) folder=File.ReadAllText(location);
        tray.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray.Text="拾趣 · 快捷摘录 (Alt + Q)";
        var menu=new ContextMenuStrip();
        menu.Items.Add("新建摘录     Alt + Q",null,(s,e)=>Open(false));
        menu.Items.Add("打开摘录目录",null,(s,e)=>{
            try {Directory.CreateDirectory(folder); Process.Start("explorer.exe","\""+folder+"\"");}
            catch(Exception ex){ MessageBox.Show(ex.Message); }
        });
        menu.Items.Add("选择保存目录…",null,(s,e)=>{
            if(current!=null){current.Activate();return;}
            using(var dialog=new FolderBrowserDialog {Description="选择存放 Markdown 摘录的文件夹", SelectedPath=folder}) {
                if(dialog.ShowDialog()!=DialogResult.OK) return;
                try { File.WriteAllText(location,dialog.SelectedPath); folder=dialog.SelectedPath; }
                catch(Exception ex){MessageBox.Show(ex.Message);}
            }
        });
        menu.Items.Add("退出",null,(s,e)=>ExitThread());
        tray.ContextMenuStrip=menu;
        tray.DoubleClick+=(s,e)=>Open(false);
        tray.Visible=true;
        key.Press=()=>Open(true);
        if(!RegisterHotKey(key.Handle,1,0x4001,0x51)) MessageBox.Show("Alt + Q 已被占用。可双击托盘图标新建摘录。","拾趣");
        else Tip("选中文字后按 Alt + Q。右键托盘图标可选择保存目录。");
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
        if(current!=null){current.WindowState=FormWindowState.Normal;current.Activate();return;}
        if(opening) return;
        opening=true;
        try {
            var d=new Draft();
            if(capture) {
                var hwnd=GetForegroundWindow();
                var read=Task.Run(()=>ReadSelection(hwnd));
                if(await Task.WhenAny(read,Task.Delay(850))==read) d=await read;
            }
            d.folder=folder;
            var form=new Form { Text="拾趣 · 快捷摘录", Icon=tray.Icon, StartPosition=FormStartPosition.CenterScreen,
                TopMost=true,AutoScaleMode=AutoScaleMode.Dpi,AutoScaleDimensions=new SizeF(96,96),
                ClientSize=new Size(530,640), MinimumSize=new Size(380,440) };
            current=form;
            form.FormClosed+=(s,e)=>current=null;
            var view=new WebView2 {Dock=DockStyle.Fill,CreationProperties=new CoreWebView2CreationProperties {UserDataFolder=Path.Combine(config,"WebView")}};
            form.Controls.Add(view);
            form.Show(); form.Activate();
            await view.EnsureCoreWebView2Async(null);
            if(form.IsDisposed) return;
            var web=view.CoreWebView2;
            web.Settings.AreDevToolsEnabled=false;
            web.Settings.AreHostObjectsAllowed=false;
            web.NavigationStarting+=(s,e)=>{if(e.Uri!="about:blank" && !e.Uri.StartsWith("data:text/html")) e.Cancel=true;};
            web.NewWindowRequested+=(s,e)=>e.Handled=true;
            bool saved=false;
            web.WebMessageReceived+=(s,e)=>{
                try {
                    var request=json.Deserialize<Command>(e.WebMessageAsJson);
                    if(request.cmd=="close") {form.BeginInvoke(new Action(form.Close));return;}
                    if(request.cmd=="clip_draft") web.PostWebMessageAsJson(json.Serialize(new {value=d}));
                    if(request.cmd=="save_clip" && !saved) {
                        WriteNote(d.folder,request.content);
                        saved=true;
                        web.PostWebMessageAsJson("{\"value\":true}");
                        Tip("已保存到 "+d.folder);
                    }
                } catch(Exception ex) {web.PostWebMessageAsJson(json.Serialize(new {error=ex.Message}));}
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
        bool fresh;
        using(var single=new System.Threading.Mutex(true,@"Local\MagpieQuickClip",out fresh)) {
            if(!fresh){MessageBox.Show("拾趣已在运行，按 Alt + Q 摘录。");return 0;}
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            SynchronizationContextInit();
            Application.Run(new Clip());
        }
        return 0;
    }
    static void SynchronizationContextInit() {
        System.Threading.SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
    }
}
