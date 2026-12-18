using System;
using System.IO;
using System.Reflection;
using System.Diagnostics;
using System.Windows.Forms;

class Setup {
    const string Home = @"D:\software\Magpie";
    static readonly string[] Files = { "MagpieClip.exe", "Microsoft.Web.WebView2.Core.dll",
        "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll", "LICENSE.txt" };

    static void Install(string path) {
        Directory.CreateDirectory(path);
        foreach (var name in Files) {
            var file = Path.Combine(path, name);
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
                if (stream == null) throw new IOException("安装包缺少 " + name);
                if (File.Exists(file)) {
                    using (var prev = File.OpenRead(file)) {
                        if (prev.Length != stream.Length) throw new IOException("已有不同版本的文件，请先移走 " + file);
                        for (int i=0; i<stream.Length; i++)
                            if (prev.ReadByte()!=stream.ReadByte()) throw new IOException("已有不同版本的文件，请先移走 " + file);
                    }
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
            if (MessageBox.Show("将快捷摘录安装到 " + Home + "，创建桌面快捷方式并启动。\n\n选中文字后按 Alt + Q，保存时按 Ctrl + Enter。","拾趣 · 安装快捷摘录",MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK) return 0;
            Install(Home);
            var exe = Path.Combine(Home,Files[0]);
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
            Process.Start(exe);
            return 0;
        } catch(Exception e) {
            if (!test) MessageBox.Show(e.Message,"安装未完成");
            return 1;
        }
    }
}
