# 生词本 · 安装 / 更新（不需要管理员权限）
#
# 把程序复制到 %LOCALAPPDATA%\Programs\ClaudeDictionary，创建桌面和开始菜单快捷方式，然后启动。
# 你的生词数据在 %APPDATA%\ClaudeDictionary，安装和更新都不会动它（更新前会另外备份一份）。
# 从旧的 Electron 版更新时，旧程序文件会移到回收站。
#
# 用法：双击“安装生词本.cmd”，或者 powershell -ExecutionPolicy Bypass -File install.ps1 [-NoStart]
param([switch]$NoStart)
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$dst = Join-Path $env:LOCALAPPDATA 'Programs\ClaudeDictionary'
$data = Join-Path $env:APPDATA 'ClaudeDictionary'
$version = (Get-Content (Join-Path $src 'app\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
Add-Type -AssemblyName Microsoft.VisualBasic

function Say($msg) { Write-Host $msg }
function Recycle($path) {
  if (-not (Test-Path -LiteralPath $path)) { return }
  if ((Get-Item -LiteralPath $path) -is [IO.DirectoryInfo]) {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
  } else {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
  }
}

if ((Resolve-Path $src).Path.TrimEnd('\') -ieq $dst.TrimEnd('\')) {
  # 在安装目录里双击了安装：已经装好了，直接打开
  Say '生词本已经装好了，正在打开。以后双击桌面上的“生词本”就行。'
  Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\conhost.exe') -ArgumentList "--headless `"$dst\node\node.exe`" `"$dst\app\src\desktop\launch.js`"" -WorkingDirectory $dst
  exit
}
Say "生词本 $version 安装到 $dst"

# 1. 让正在运行的生词本退出（新版：请它自己退出；旧版 Electron：结束进程）
$token = ''
try { $token = (Get-Content (Join-Path $data 'api-token.txt') -Raw).Trim() } catch { }
if ($token) {
  foreach ($port in 47921..47925) {
    try { Invoke-WebRequest -UseBasicParsing -Method POST -Uri "http://127.0.0.1:$port/api/quit" -Headers @{ 'X-CD-Token' = $token } -Body '{}' -ContentType 'application/json' -TimeoutSec 2 | Out-Null } catch { }
  }
}
$deadline = (Get-Date).AddSeconds(8)
do {
  $running = @(Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq 'ClaudeDictionary.exe') -or
    (($_.Name -eq 'node.exe' -or $_.Name -eq 'powershell.exe') -and $_.CommandLine -like "*$dst*")
  })
  if ($running.Count -eq 0) { break }
  Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)
foreach ($p in $running) { try { Stop-Process -Id $p.ProcessId -Force -Confirm:$false -ErrorAction Stop } catch { } }
if ($running.Count) { Start-Sleep -Milliseconds 800 }

# 2. 备份数据
if (Test-Path (Join-Path $data 'vocab.json')) {
  $bak = Join-Path $data ("backups\before-$version-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  New-Item -ItemType Directory -Force $bak | Out-Null
  foreach ($f in 'vocab.json', 'settings.json') { if (Test-Path (Join-Path $data $f)) { Copy-Item (Join-Path $data $f) $bak } }
  Say "已备份数据到 $bak"
}

# 3. 旧程序文件移到回收站（浏览器扩展的文件夹保留在原处：Edge 从这里加载扩展，只覆盖里面的文件）
New-Item -ItemType Directory -Force $dst | Out-Null
foreach ($item in Get-ChildItem -LiteralPath $dst -Force) {
  if ($item.Name -eq 'resources') {
    foreach ($sub in Get-ChildItem -LiteralPath $item.FullName -Force) {
      if ($sub.Name -ne 'extension') { Recycle $sub.FullName }
    }
  } else {
    Recycle $item.FullName
  }
}

# 4. 复制新程序
foreach ($dir in 'node', 'app') { Copy-Item -Recurse -Force (Join-Path $src $dir) (Join-Path $dst $dir) }
New-Item -ItemType Directory -Force (Join-Path $dst 'resources\extension') | Out-Null
foreach ($dir in 'dict', 'icons') { Copy-Item -Recurse -Force (Join-Path $src "resources\$dir") (Join-Path $dst "resources\$dir") }
Copy-Item -Recurse -Force (Join-Path $src 'resources\extension\*') (Join-Path $dst 'resources\extension')
foreach ($f in 'install.ps1', 'uninstall.ps1', '安装生词本.cmd') { if (Test-Path (Join-Path $src $f)) { Copy-Item -Force (Join-Path $src $f) $dst } }
Say '程序文件已复制'

# 5. 快捷方式：conhost --headless 在后台启动 Node（有签名），不弹黑色命令行窗口
$node = Join-Path $dst 'node\node.exe'
$launch = Join-Path $dst 'app\src\desktop\launch.js'
$icon = Join-Path $dst 'resources\icons\icon.ico'
$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$ws = New-Object -ComObject WScript.Shell
$places = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) '生词本.lnk'),
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\生词本.lnk')
)
foreach ($lnkPath in $places) {
  $l = $ws.CreateShortcut($lnkPath)
  $l.TargetPath = $conhost
  $l.Arguments = "--headless `"$node`" `"$launch`""
  $l.WorkingDirectory = $dst
  $l.IconLocation = "$icon,0"
  $l.Description = '生词本：划词查询、AI 释义、语块、间隔复习'
  $l.Save()
}
# 旧版留下的开机启动（指向已经不能运行的 ClaudeDictionary.exe）：去掉，新版启动时会按设置重新创建
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
foreach ($p in (Get-Item $run).Property) {
  if ((Get-ItemProperty $run).$p -like '*ClaudeDictionary.exe*') { Remove-ItemProperty $run -Name $p }
}
# “应用和功能”里的卸载项
$un = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ClaudeDictionary'
foreach ($k in Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue) {
  $dn = (Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue).DisplayName
  if (($dn -like 'ClaudeDictionary*' -or $dn -like '生词本*') -and $k.PSChildName -ne 'ClaudeDictionary') { Remove-Item $k.PSPath -Recurse -Force }
}
New-Item -Force $un | Out-Null
Set-ItemProperty $un -Name DisplayName -Value '生词本 ClaudeDictionary'
Set-ItemProperty $un -Name DisplayVersion -Value $version
Set-ItemProperty $un -Name Publisher -Value 'chenr'
Set-ItemProperty $un -Name DisplayIcon -Value $icon
Set-ItemProperty $un -Name InstallLocation -Value $dst
Set-ItemProperty $un -Name UninstallString -Value "`"$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoProfile -ExecutionPolicy Bypass -File `"$dst\uninstall.ps1`""
Set-ItemProperty $un -Name NoModify -Value 1 -Type DWord
Set-ItemProperty $un -Name NoRepair -Value 1 -Type DWord
Say '已创建桌面和开始菜单快捷方式'

# 6. 启动
if (-not $NoStart) {
  Start-Process -FilePath $conhost -ArgumentList "--headless `"$node`" `"$launch`"" -WorkingDirectory $dst
  Say '生词本已启动'
}
Say '安装完成。如果装了浏览器扩展，请到 edge://extensions 里点生词本扩展的“重新加载”。'
