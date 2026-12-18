param([Parameter(Mandatory=$true)][string]$WebViewSdk,[string]$Esbuild="esbuild",[string]$Out="$PSScriptRoot\..\target\build-clip")
$ErrorActionPreference="Stop"
Set-Location "$PSScriptRoot\.."
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out=(Resolve-Path $Out).Path
$net="$env:windir\Microsoft.NET\Framework64\v4.0.30319"
$tools=@('Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','runtimes\win-x64\native\WebView2Loader.dll')
foreach($lib in $tools) {
    $path=Join-Path $WebViewSdk $lib
    if((Get-AuthenticodeSignature $path).Status -ne "Valid"){throw "Signature check failed: $lib"}
    Copy-Item -LiteralPath $path -Destination $Out -Force
}
node windows-clip/bundle.cjs $Esbuild $Out
if($LASTEXITCODE){throw 'bundle failed'}
$opts=@('/nologo','/platform:x64','/codepage:65001','/target:winexe','/optimize+','/win32icon:src-tauri\icons\icon.ico')
& "$net\csc.exe" @opts "/out:$Out\MagpieClip.exe" "/resource:$Out\clip.html,clip.html" "/r:$Out\Microsoft.Web.WebView2.WinForms.dll" "/r:$Out\Microsoft.Web.WebView2.Core.dll" "/r:$net\WPF\UIAutomationClient.dll" "/r:$net\WPF\UIAutomationTypes.dll" "/r:$net\WPF\WindowsBase.dll" /r:System.Web.Extensions.dll /r:System.Net.Http.dll /r:System.Security.dll "/resource:$Out\library.html,library.html" /resource:windows-clip\vendor\marked-LICENSE.md,marked-LICENSE.md windows-clip\Library.cs windows-clip\ClipAi.cs windows-clip\Clip.cs
if($LASTEXITCODE){throw 'clip compilation failed'}
$res=@('MagpieClip.exe','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll') | ForEach-Object {"/resource:$Out\$_,$_"}
& "$net\csc.exe" @opts "/out:$Out\MagpieClip-Setup.exe" @res /resource:LICENSE,LICENSE.txt windows-clip\Setup.cs
if($LASTEXITCODE){throw 'setup compilation failed'}
