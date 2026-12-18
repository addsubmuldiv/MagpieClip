using System;
using System.IO;
using System.Reflection;
using System.Diagnostics;
using System.Windows.Forms;

class Setup {
    const string Home = @"D:\software\Magpie";
    static readonly string[] Files = { "Microsoft.Web.WebView2.Core.dll",
        "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll", "LICENSE.txt", "MagpieClip.exe" };
    const string LibraryVersion = "EBDE1A4A0B240D369C5F292A9EBEC9F2ED890FE07E6615FE4C522F78026E9978";
    const string AiVersion = "7C4E21D3C572A5A2851591763042DF4024CF4472AF0E8D413FDDA674FDB16849";
    const string Previous = "7F17294102B1154B6D8C76F19564F0C5E80E8DABE5E8874D78C9C0A7A0DA4AC4";
    const string BrowserVersion = "5E1B2F7D2126420AB72892D22DA9578A0305D21AD943F9D24CA096720D8B1157";
    static string Hash(Stream s) {
        using(var sha=System.Security.Cryptography.SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(s)).Replace("-","");
    }

    static void Install(string path) {
        Directory.CreateDirectory(path);
        foreach (var name in Files) {
            var file = Path.Combine(path, name);
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
                if (stream == null) throw new IOException("安装包缺少 " + name);
                if (File.Exists(file)) {
                    string old;
                    using (var prev = File.OpenRead(file)) old=Hash(prev);
                    if(old==Hash(stream)) continue;
                    if(name!="MagpieClip.exe" || (old!=Previous && old!=BrowserVersion && old!=AiVersion && old!=LibraryVersion)) throw new IOException("发现未知版本，已保留原文件 " + file);
                    stream.Position=0;
                    string temp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
                    try {
                        using(var output=new FileStream(temp,FileMode.CreateNew,FileAccess.Write)) stream.CopyTo(output);
                        File.Replace(temp,file,file+"."+Guid.NewGuid().ToString("N")+".bak");
                    } finally { if(File.Exists(temp)) File.Delete(temp); }
                } else {
                    using (var output = new FileStream(file,FileMode.CreateNew,FileAccess.Write)) stream.CopyTo(output);
                }
            }
        }
    }

    [STAThread] static int Main(string[] args) {
        bool test = args.Length == 1 && args[0] == "--verify";
        try {
            if (test) {
                Install(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"test-install"));
                return 0;
            }
            Application.EnableVisualStyles();
            if (MessageBox.Show("安装或更新快捷摘录到 " + Home + "，保留笔记与设置。\n\n请先保存草稿，右键托盘里的拾趣图标并选择退出。","拾趣 · 原版配色更新",MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK) return 0;
            System.Threading.Mutex active;
            while(System.Threading.Mutex.TryOpenExisting(@"Local\MagpieQuickClip",out active)) {
                active.Dispose();
                if(MessageBox.Show("拾趣仍在运行。请从托盘退出后点重试。","拾趣",MessageBoxButtons.RetryCancel)!=DialogResult.Retry) return 0;
            }
            Install(Home);
            var exe = Path.Combine(Home,"MagpieClip.exe");
            try {
                var link = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"拾趣快捷摘录.lnk");
                if(!File.Exists(link)) {
                    dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                    dynamic shortcut = shell.CreateShortcut(link);
                    shortcut.TargetPath=exe;
                    shortcut.WorkingDirectory=Home;
                    shortcut.Save();
                }
            } catch { MessageBox.Show("未能创建桌面快捷方式，之后可从这里启动\n" + exe); }
            Process.Start(exe,"--library");
            return 0;
        } catch(Exception e) {
            if (!test) MessageBox.Show(e.Message,"安装未完成");
            return 1;
        }
    }
}
