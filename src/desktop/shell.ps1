# 生词本 · 窗口外壳
#
# 用 Windows 自带、微软签名的组件显示所有窗口：WinForms + WebView2（主窗口、划词弹窗）、托盘图标、
# 剪贴板、文件对话框、API Key 加密（DPAPI）、快捷方式。
# 以前用 Electron，但它的程序没有数字签名，2026-10-20 起被 Windows 的“智能应用控制”拦截；
# PowerShell、.NET、WebView2 都有微软签名，不会被拦。
#
# 由 src/desktop/app.js（Node.js 后台）启动：标准输入收命令、标准输出报事件，每行一个 JSON。
# 注意：这个文件必须保存成“带 BOM 的 UTF-8”，否则 Windows 自带的 PowerShell 5.1 会把中文读成乱码。
param(
  [Parameter(Mandatory = $true)][string]$Init   # base64 编码的 JSON 配置（见 app.js 的 startShell）
)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$cfg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Init)) | ConvertFrom-Json

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CdWin {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hwnd, int index, int value);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint dpiX, out uint dpiY);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int SetCurrentProcessExplicitAppUserModelID(string id);
  public static double ScaleAt(int x, int y) {
    POINT p; p.X = x; p.Y = y;
    uint dx, dy;
    return GetDpiForMonitor(MonitorFromPoint(p, 2), 0, out dx, out dy) == 0 ? dx / 96.0 : 1.0;
  }
  // 从后台把窗口带到最前面：Windows 只允许前台程序切换焦点，先模拟按一下 Alt 才能拿到许可
  public static void Activate(IntPtr hwnd) {
    if (GetForegroundWindow() == hwnd) return;
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    SetForegroundWindow(hwnd);
  }
}
'@
# 高分屏：按每个显示器的缩放比例清晰显示（必须在创建任何窗口之前设置）
if (-not [CdWin]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [void][CdWin]::SetProcessDPIAware() }
# 任务栏上和其他 PowerShell 窗口分开，显示生词本自己的图标
[void][CdWin]::SetCurrentProcessExplicitAppUserModelID([string]$cfg.aumid)

Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Security
Add-Type -Path (Join-Path $cfg.dll 'Microsoft.Web.WebView2.Core.dll')
Add-Type -Path (Join-Path $cfg.dll 'Microsoft.Web.WebView2.WinForms.dll')
try { [Microsoft.Web.WebView2.Core.CoreWebView2Environment]::SetLoaderDllFolderPath([string]$cfg.dll) } catch { $env:PATH = "$($cfg.dll);$env:PATH" }
[System.Windows.Forms.Application]::EnableVisualStyles()
[System.Windows.Forms.Application]::SetUnhandledExceptionMode('CatchException')

function Send($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}
function Report($where, $err) { Send @{ evt = 'error'; msg = "${where}: $err" } }

$HWND_TOPMOST = [IntPtr](-1)
$SWP_NOSIZE = 0x0001
$SWP_NOACTIVATE = 0x0010
$SWP_SHOWWINDOW = 0x0040
$OFF = -32000
$POPUP_W = 400
$POPUP_MIN_H = 96
$POPUP_MAX_H = 560

$state = @{
  quitting = $false
  closeToTray = [bool]$cfg.closeToTray
  theme = [string]$cfg.theme
  popupVisible = $false; popupPinned = $false; popupActivated = $false; placing = $false
  px = 0; py = 0; pw = 0; ph = 0; pscale = 1.0
  clips = @{}
  boundsTimer = $null
}
$icon = $null
if ($cfg.icon -and (Test-Path $cfg.icon)) { $icon = New-Object System.Drawing.Icon([string]$cfg.icon) }

# ---------------- 主题 ----------------
function Is-Dark {
  if ($state.theme -eq 'dark') { return $true }
  if ($state.theme -eq 'light') { return $false }
  try { return (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -ErrorAction Stop).AppsUseLightTheme -eq 0 } catch { return $false }
}
function Apply-Theme {
  $dark = Is-Dark
  $bg = if ($dark) { [System.Drawing.Color]::FromArgb(22, 24, 29) } else { [System.Drawing.Color]::FromArgb(245, 246, 248) }
  foreach ($f in @($main, $popup)) {
    if (-not $f) { continue }
    $f.BackColor = $bg
    if ($f.IsHandleCreated) { $v = [int]$dark; [void][CdWin]::DwmSetWindowAttribute($f.Handle, 20, [ref]$v, 4) }
  }
  foreach ($w in @($wvMain, $wvPopup)) {
    if (-not $w) { continue }
    $w.DefaultBackgroundColor = $bg
    if ($w.CoreWebView2) {
      $scheme = switch ($state.theme) { 'dark' { 2 } 'light' { 1 } default { 0 } }
      try { $w.CoreWebView2.Profile.PreferredColorScheme = [Microsoft.Web.WebView2.Core.CoreWebView2PreferredColorScheme]$scheme } catch { }
    }
  }
}

# ---------------- WebView2 公共设置 ----------------
function New-WebView {
  $w = New-Object Microsoft.Web.WebView2.WinForms.WebView2
  $w.Dock = 'Fill'
  $props = New-Object Microsoft.Web.WebView2.WinForms.CoreWebView2CreationProperties
  $props.UserDataFolder = [string]$cfg.dataDir
  $w.CreationProperties = $props
  # 事件处理在界面线程上运行，能看到脚本里的变量和函数（不要用 GetNewClosure，会看不到）
  $w.add_CoreWebView2InitializationCompleted({
    param($s, $e)
    $name = if ($s -eq $wvPopup) { 'popup' } else { 'main' }
    try {
      if (-not $e.IsSuccess) { Send @{ evt = 'error'; msg = "WebView2 启动失败（$name）：$($e.InitializationException.Message)" }; return }
      $st = $s.CoreWebView2.Settings
      $st.AreDefaultContextMenusEnabled = $false
      $st.AreDevToolsEnabled = [bool]$cfg.devtools
      $st.IsZoomControlEnabled = $false
      $st.IsStatusBarEnabled = $false
      $st.AreBrowserAcceleratorKeysEnabled = [bool]$cfg.devtools
      if ($name -eq 'popup') { try { $st.IsNonClientRegionSupportEnabled = $true } catch { } }
      # 网页里点链接：在默认浏览器里打开，不在生词本窗口里跳走
      $s.CoreWebView2.add_NewWindowRequested({ param($a, $b) $b.Handled = $true; Open-External $b.Uri })
      $s.CoreWebView2.add_NavigationStarting({
        param($a, $b)
        if (-not $b.Uri.StartsWith([string]$cfg.base)) { $b.Cancel = $true; Open-External $b.Uri }
      })
      Apply-Theme
      Send @{ evt = 'ready'; what = $name }
    } catch { Report "WebView2 初始化（$name）" $_ }
  })
  return $w
}

function Open-External([string]$target) {
  try {
    if ($target -match '^https?://') { [void][Diagnostics.Process]::Start($target) }
    elseif (Test-Path $target) { [void][Diagnostics.Process]::Start('explorer.exe', "`"$target`"") }
  } catch { Report '打开' $_ }
}

# ---------------- 主窗口 ----------------
$main = New-Object System.Windows.Forms.Form
$main.Text = '生词本'
if ($icon) { $main.Icon = $icon }
$main.StartPosition = 'Manual'
$sysScale = [CdWin]::ScaleAt(0, 0)
$main.MinimumSize = New-Object System.Drawing.Size([int](920 * $sysScale), [int](600 * $sysScale))
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$b = $cfg.bounds
$restored = $false
if ($b -and $b.w -gt 200 -and $b.h -gt 200) {
  $rect = New-Object System.Drawing.Rectangle([int]$b.x, [int]$b.y, [int]$b.w, [int]$b.h)
  foreach ($scr in [System.Windows.Forms.Screen]::AllScreens) { if ($scr.WorkingArea.IntersectsWith($rect)) { $restored = $true } }
  if ($restored) { $main.Bounds = $rect }
}
if (-not $restored) {
  $w0 = [Math]::Min([int](1240 * $sysScale), $wa.Width - 40)
  $h0 = [Math]::Min([int](800 * $sysScale), $wa.Height - 40)
  $main.Bounds = New-Object System.Drawing.Rectangle(($wa.X + [int](($wa.Width - $w0) / 2)), ($wa.Y + [int](($wa.Height - $h0) / 2)), $w0, $h0)
}
if ($b -and $b.max) { $main.WindowState = 'Maximized' }
$wvMain = New-WebView
$main.Controls.Add($wvMain)

function Send-Bounds {
  try {
    $r = if ($main.WindowState -eq 'Normal') { $main.Bounds } else { $main.RestoreBounds }
    Send @{ evt = 'main-bounds'; x = $r.X; y = $r.Y; w = $r.Width; h = $r.Height; max = ($main.WindowState -eq 'Maximized') }
  } catch { }
}
$boundsTimer = New-Object System.Windows.Forms.Timer
$boundsTimer.Interval = 800
$boundsTimer.add_Tick({ $boundsTimer.Stop(); Send-Bounds })
$main.add_ResizeEnd({ $boundsTimer.Stop(); $boundsTimer.Start() })
$main.add_SizeChanged({ if ($main.WindowState -ne 'Minimized') { $boundsTimer.Stop(); $boundsTimer.Start() } })
$main.add_FormClosing({
  param($s, $e)
  if ($state.quitting) { return }
  Send-Bounds
  # 关机 / 注销：不拦着，让 Windows 正常关，生词本跟着退出
  if ($e.CloseReason -eq 'WindowsShutDown') { Send @{ evt = 'tray'; action = 'quit'; from = 'shutdown' }; return }
  # 关掉窗口只是缩到托盘，划词照常可用。从任务栏右键“关闭窗口”、缩略图上的 × 关闭时，
  # WinForms 报的不是 UserClosing 而是 TaskManagerClosing，也按普通关闭处理
  $e.Cancel = $true
  $main.Hide()
  if (-not $state.closeToTray) { Send @{ evt = 'tray'; action = 'quit'; from = 'close' } }
})

function Show-Main {
  if (-not $main.Visible) { $main.Show() }
  # 外壳是 node 用 windowsHide 启动的，Windows 会把进程里第一次 ShowWindow 换成“隐藏”：
  # WinForms 以为窗口已经显示了，其实没出来，所以按真实状态再显示一次
  if (-not [CdWin]::IsWindowVisible($main.Handle)) { [void][CdWin]::ShowWindow($main.Handle, $(if ($main.WindowState -eq 'Maximized') { 3 } else { 5 })) }
  if ($main.WindowState -eq 'Minimized') { $main.WindowState = 'Normal' }
  [CdWin]::Activate($main.Handle)
  $main.Activate()
}

# ---------------- 划词弹窗：一直开着，不用时放在屏幕外，划词时直接移到鼠标旁边（所以几毫秒就能弹出） ----------------
$popup = New-Object System.Windows.Forms.Form
$popup.FormBorderStyle = 'None'
$popup.ShowInTaskbar = $false
$popup.TopMost = $true
$popup.StartPosition = 'Manual'
$popup.Location = New-Object System.Drawing.Point($OFF, $OFF)
$popup.Size = New-Object System.Drawing.Size(400, 300)
$popup.Text = '生词本 · 查词'
if ($icon) { $popup.Icon = $icon }
$wvPopup = New-WebView
$popup.Controls.Add($wvPopup)

function Post-Popup($obj) {
  if ($wvPopup.CoreWebView2) { $wvPopup.CoreWebView2.PostWebMessageAsJson(($obj | ConvertTo-Json -Compress -Depth 5)) }
}

function Place-Popup([double]$cssHeight, [int]$x, [int]$y) {
  $scale = [CdWin]::ScaleAt($x, $y)
  $wa = [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point($x, $y))).WorkingArea
  $w = [int][Math]::Round($POPUP_W * $scale)
  $h = [int][Math]::Round([Math]::Max($POPUP_MIN_H, [Math]::Min($cssHeight, $POPUP_MAX_H)) * $scale)
  $px = $x + [int](12 * $scale)
  $py = $y + [int](18 * $scale)
  if ($px + $w -gt $wa.Right) { $px = [Math]::Max($wa.Left, $x - $w - [int](12 * $scale)) }
  if ($py + $h -gt $wa.Bottom) { $py = [Math]::Max($wa.Top, $y - $h - [int](14 * $scale)) }
  $px = [Math]::Min([Math]::Max($px, $wa.Left), $wa.Right - $w)
  $py = [Math]::Min([Math]::Max($py, $wa.Top), $wa.Bottom - $h)
  $state.placing = $true
  [void][CdWin]::SetWindowPos($popup.Handle, $HWND_TOPMOST, $px, $py, $w, $h, ($SWP_NOACTIVATE -bor $SWP_SHOWWINDOW))
  $state.placing = $false
  $state.popupVisible = $true
  $state.popupActivated = $false
  $state.px = $px; $state.py = $py; $state.pw = $w; $state.ph = $h; $state.pscale = $scale
}

function Resize-Popup([double]$cssHeight) {
  if (-not $state.popupVisible) { return }
  $h = [int][Math]::Round([Math]::Max($POPUP_MIN_H, [Math]::Min($cssHeight, $POPUP_MAX_H)) * $state.pscale)
  if ($h -eq $state.ph) { return }
  $wa = [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point($state.px, $state.py))).WorkingArea
  $py = [Math]::Min($state.py, $wa.Bottom - $h)
  $state.placing = $true
  [void][CdWin]::SetWindowPos($popup.Handle, $HWND_TOPMOST, $state.px, $py, $state.pw, $h, $SWP_NOACTIVATE)
  $state.placing = $false
  $state.py = $py; $state.ph = $h
}

function Hide-Popup {
  if (-not $state.popupVisible) { return }
  $state.placing = $true
  [void][CdWin]::SetWindowPos($popup.Handle, $HWND_TOPMOST, $OFF, $OFF, 0, 0, ($SWP_NOACTIVATE -bor $SWP_NOSIZE))
  $state.placing = $false
  $state.popupVisible = $false
  $state.popupPinned = $false
  Post-Popup @{ type = 'hidden' }
}

# 用户拖动弹窗（拖标题栏）：视为“固定”，不再因点别处而关闭
$popup.add_LocationChanged({
  if ($state.placing -or -not $state.popupVisible) { return }
  $state.px = $popup.Left; $state.py = $popup.Top
  if (-not $state.popupPinned) {
    $state.popupPinned = $true
    Post-Popup @{ type = 'pinned'; on = $true }
  }
})
$popup.add_Activated({ $state.popupActivated = $true })
$popup.add_Deactivate({
  if ($state.popupActivated -and $state.popupVisible -and -not $state.popupPinned) { Hide-Popup }
  $state.popupActivated = $false
})

# 弹窗页面发来的消息
$wvPopup.add_WebMessageReceived({
  param($s, $e)
  try {
    $m = $e.WebMessageAsJson | ConvertFrom-Json
    switch ($m.type) {
      'ready' {
        Place-Popup ([double]$m.h) ([int]$m.x) ([int]$m.y)
        Post-Popup @{ type = 'shown'; t0 = $m.t0 }
        Send @{ evt = 'shown'; t0 = $m.t0 }
      }
      'resize' { Resize-Popup ([double]$m.h) }
      'close' { Hide-Popup }
      'pin' { $state.popupPinned = [bool]$m.on }
      'openMain' { Hide-Popup; Show-Main }
    }
  } catch { Report '弹窗消息' $_ }
})

# ---------------- 剪贴板 ----------------
function Retry([scriptblock]$fn) {
  for ($i = 0; $i -lt 6; $i++) {
    try { return & $fn } catch { Start-Sleep -Milliseconds 25 }
  }
  return $null
}
function Clip-Text { $t = Retry { [System.Windows.Forms.Clipboard]::GetText() }; if ($null -eq $t) { '' } else { $t } }
function Clip-SetText([string]$text) {
  $ok = Retry { if ($text) { [System.Windows.Forms.Clipboard]::SetText($text) } else { [System.Windows.Forms.Clipboard]::Clear() }; $true }
  return [bool]$ok
}
# 保存剪贴板现有内容（所有格式：文字、网页、图片、文件……），取完词再放回去；slot 区分不同用途的存档
function Clip-Save([string]$slot) {
  $saved = New-Object System.Windows.Forms.DataObject
  $n = 0
  $do = Retry { [System.Windows.Forms.Clipboard]::GetDataObject() }
  if ($do) {
    foreach ($f in $do.GetFormats($false)) {
      try { $d = $do.GetData($f, $false); if ($null -ne $d) { $saved.SetData($f, $false, $d); $n++ } } catch { }
    }
  }
  $state.clips[$slot] = if ($n) { $saved } else { $null }
  return $n
}
function Clip-Restore([string]$slot) {
  $saved = $state.clips[$slot]
  if ($saved) {
    $ok = Retry { [System.Windows.Forms.Clipboard]::SetDataObject($saved, $true); $true }
    if (-not $ok) {
      # 有些格式写不回去：至少把文字放回去
      $t = $saved.GetData('UnicodeText')
      if ($t) { [void](Clip-SetText ([string]$t)) }
    }
  } else { [void](Clip-SetText '') }
  $state.clips.Remove($slot)
  return $true
}

# ---------------- 其他系统功能 ----------------
function Protect-Text([string]$text) {
  $bytes = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($text), $null, 'CurrentUser')
  return [Convert]::ToBase64String($bytes)
}
function Unprotect-Text([string]$data) {
  $bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($data), $null, 'CurrentUser')
  return [Text.Encoding]::UTF8.GetString($bytes)
}
function Owner { if ($main.Visible) { $main } else { $null } }
function Save-Dialog($c) {
  $d = New-Object System.Windows.Forms.SaveFileDialog
  $d.Title = [string]$c.title
  $d.FileName = [string]$c.filename
  if ($c.dir) { $d.InitialDirectory = [string]$c.dir }
  if ($c.filter) { $d.Filter = [string]$c.filter }
  $d.OverwritePrompt = $true
  if ($d.ShowDialog((Owner)) -eq 'OK') { return $d.FileName } else { return '' }
}
function Open-Dialog($c) {
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = [string]$c.title
  if ($c.filter) { $d.Filter = [string]$c.filter }
  if ($d.ShowDialog((Owner)) -eq 'OK') { return $d.FileName } else { return '' }
}
function New-Shortcut($c) {
  $ws = New-Object -ComObject WScript.Shell
  $dir = Split-Path ([string]$c.path)
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
  $l = $ws.CreateShortcut([string]$c.path)
  $l.TargetPath = [string]$c.target
  $l.Arguments = [string]$c.args
  if ($c.icon) { $l.IconLocation = "$($c.icon),0" }
  if ($c.workdir) { $l.WorkingDirectory = [string]$c.workdir }
  if ($c.description) { $l.Description = [string]$c.description }
  $l.Save()
  return $true
}

# ---------------- 托盘图标 ----------------
$tray = New-Object System.Windows.Forms.NotifyIcon
if ($icon) { $tray.Icon = $icon } else { $tray.Icon = [System.Drawing.SystemIcons]::Application }
$tray.Text = '生词本'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $menu.Items.Add('打开生词本')
$miReview = $menu.Items.Add('开始复习')
$miLookup = $menu.Items.Add('查词…')
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$miCapture = New-Object System.Windows.Forms.ToolStripMenuItem('启用划词')
$miCapture.CheckOnClick = $true
$miCapture.Checked = [bool]$cfg.captureOn
[void]$menu.Items.Add($miCapture)
$miSettings = $menu.Items.Add('设置')
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$miQuit = $menu.Items.Add('退出')
$miOpen.add_Click({ Send @{ evt = 'tray'; action = 'open' } })
$miReview.add_Click({ Send @{ evt = 'tray'; action = 'review' } })
$miLookup.add_Click({ Send @{ evt = 'tray'; action = 'lookup' } })
$miCapture.add_Click({ Send @{ evt = 'tray'; action = 'toggle-capture'; on = $miCapture.Checked } })
$miSettings.add_Click({ Send @{ evt = 'tray'; action = 'settings' } })
$miQuit.add_Click({ Send @{ evt = 'tray'; action = 'quit'; from = 'menu' } })
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { Send @{ evt = 'tray'; action = 'open' } } })
$tray.Visible = $true

function Set-Due([int]$n) {
  $text = if ($n -gt 0) { "生词本 · 今天还有 $n 个要复习" } else { '生词本' }
  $tray.Text = $text.Substring(0, [Math]::Min(63, $text.Length))
  $miReview.Text = if ($n -gt 0) { "开始复习（$n）" } else { '开始复习' }
}

function Quit-Shell {
  $state.quitting = $true
  try { Send-Bounds } catch { }
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
}

# ---------------- 读 Node 发来的命令（后台线程读标准输入，界面线程处理） ----------------
$queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$reader = [powershell]::Create()
[void]$reader.AddScript({
  param($q)
  $in = [Console]::In
  while ($true) {
    $line = $in.ReadLine()
    if ($null -eq $line) { $q.Enqueue('{"cmd":"quit"}'); break }
    $q.Enqueue($line)
  }
}).AddArgument($queue)
[void]$reader.BeginInvoke()

function Handle($c) {
  $r = $null
  switch ($c.cmd) {
    'showMain' { Show-Main }
    'hideMain' { $main.Hide() }
    'mousedown' {
      # 点到弹窗外面就收起（固定了的不收）
      if ($state.popupVisible -and -not $state.popupPinned) {
        $inside = $c.x -ge $state.px -and $c.x -lt ($state.px + $state.pw) -and $c.y -ge $state.py -and $c.y -lt ($state.py + $state.ph)
        if (-not $inside) { Hide-Popup }
      }
    }
    'escape' { if ($state.popupVisible -and -not $state.popupPinned) { Hide-Popup } }
    'hidePopup' { Hide-Popup }
    'fg' {
      $f = [CdWin]::GetForegroundWindow()
      $r = @{ ours = ($f -eq $main.Handle -or $f -eq $popup.Handle) }
    }
    'state' { $r = @{ mainVisible = [CdWin]::IsWindowVisible($main.Handle); mainHwnd = $main.Handle.ToInt64() } }
    'config' {
      if ($null -ne $c.closeToTray) { $state.closeToTray = [bool]$c.closeToTray }
      if ($null -ne $c.captureOn) { $miCapture.Checked = [bool]$c.captureOn }
      if ($null -ne $c.due) { Set-Due ([int]$c.due) }
      if ($c.theme) { $state.theme = [string]$c.theme; Apply-Theme }
    }
    'clip-text' { $r = @{ text = (Clip-Text) } }
    'clip-set' { $r = @{ ok = (Clip-SetText ([string]$c.text)) } }
    'clip-save' { $r = @{ formats = (Clip-Save ([string]$c.slot)) } }
    'clip-restore' { $r = @{ ok = (Clip-Restore ([string]$c.slot)) } }
    'protect' { $r = @{ data = (Protect-Text ([string]$c.text)) } }
    'unprotect' { $r = @{ text = (Unprotect-Text ([string]$c.data)) } }
    'save-dialog' { $r = @{ path = (Save-Dialog $c) } }
    'open-dialog' { $r = @{ path = (Open-Dialog $c) } }
    'open' { Open-External ([string]$c.target); $r = @{ ok = $true } }
    'shortcut' { $r = @{ ok = (New-Shortcut $c) } }
    'quit' { Quit-Shell }
  }
  if ($c.id) {
    if ($null -eq $r) { $r = @{} }
    $r.id = $c.id
    Send $r
  }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 10
$timer.add_Tick({
  $line = $null
  while ($queue.TryDequeue([ref]$line)) {
    $c = $null
    try {
      $c = $line | ConvertFrom-Json
      Handle $c
    } catch {
      Report "命令 $line" $_
      if ($c -and $c.id) { Send @{ id = $c.id; error = "$_" } }
    }
  }
})
$timer.Start()

# ---------------- 启动 ----------------
# 弹窗先在屏幕外显示出来（不抢焦点），网页提前加载好
$null = $popup.Handle
[void][CdWin]::SetWindowLong($popup.Handle, -20, ([CdWin]::GetWindowLong($popup.Handle, -20) -bor 0x80))  # 工具窗口：不出现在任务栏和 Alt+Tab 里
[void][CdWin]::ShowWindow($popup.Handle, 4)
$wvPopup.Source = New-Object System.Uri([string]$cfg.popupUrl)

# 主窗口：开机自启动时先藏在托盘里，网页也提前加载
$null = $main.Handle
$null = $wvMain.Handle
Apply-Theme
$wvMain.Source = New-Object System.Uri([string]$cfg.mainUrl)
if ($cfg.showMain) { Show-Main }

Send @{ evt = 'started' }
[System.Windows.Forms.Application]::Run()
