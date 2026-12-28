# 生词本 · 卸载（不需要管理员权限）
# 删除程序、快捷方式、开机启动和 claudedict:// 协议；程序文件移到回收站。
# 你的生词数据（%APPDATA%\ClaudeDictionary）保留不删，以后重新安装还能接着用。
$ErrorActionPreference = 'Continue'
$dst = Join-Path $env:LOCALAPPDATA 'Programs\ClaudeDictionary'
$data = Join-Path $env:APPDATA 'ClaudeDictionary'
Add-Type -AssemblyName Microsoft.VisualBasic, System.Windows.Forms

$answer = [System.Windows.Forms.MessageBox]::Show("要卸载生词本吗？`n`n你的生词和复习记录会保留在 $data，以后重新安装还能接着用。", '卸载生词本', 'OKCancel', 'Question')
if ($answer -ne 'OK') { exit 0 }

# 让正在运行的生词本退出
try {
  $token = (Get-Content (Join-Path $data 'api-token.txt') -Raw).Trim()
  foreach ($port in 47921..47925) {
    try { Invoke-WebRequest -UseBasicParsing -Method POST -Uri "http://127.0.0.1:$port/api/quit" -Headers @{ 'X-CD-Token' = $token } -Body '{}' -ContentType 'application/json' -TimeoutSec 2 | Out-Null } catch { }
  }
} catch { }
Start-Sleep -Seconds 2
Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -or $_.Name -eq 'powershell.exe') -and $_.CommandLine -like "*$dst*" -and $_.ProcessId -ne $PID } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -Confirm:$false -ErrorAction SilentlyContinue }

foreach ($lnk in @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) '生词本.lnk'),
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\生词本.lnk'),
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\生词本.lnk')
)) { Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue }
Remove-Item 'HKCU:\Software\Classes\claudedict' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ClaudeDictionary' -Recurse -Force -ErrorAction SilentlyContinue

# 程序文件夹移到回收站（这个脚本自己也在里面，先复制到临时文件夹再删）
Set-Location $env:TEMP
if (Test-Path $dst) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($dst, 'OnlyErrorDialogs', 'SendToRecycleBin') }
[void][System.Windows.Forms.MessageBox]::Show("生词本已卸载。`n`n浏览器扩展请到 edge://extensions 里移除。你的数据还在 $data。", '卸载生词本')
