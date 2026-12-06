<#
  一键启动：检查环境 → 首次安装依赖 → 启动前后端 → 打开浏览器。
  用法：
    .\start.ps1              开发模式（Vite 5173 + API 8787）
    .\start.ps1 -Prod        构建后以生产模式启动（8787）
    .\start.ps1 -NoBrowser   不自动打开浏览器
    .\start.ps1 -Restart     先结束占用 8787 / 5173 的进程再启动

  注意：本文件必须保存为「UTF-8 带 BOM」，否则 Windows PowerShell 5.1
  会把中文读成乱码。
#>
param(
  [switch]$Prod,
  [switch]$NoBrowser,
  [switch]$Restart
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

function Write-Step([string]$message) { Write-Host "[start] $message" -ForegroundColor Cyan }
function Write-Warn([string]$message) { Write-Host "[start] $message" -ForegroundColor Yellow }
function Fail([string]$message) {
  Write-Host "[start] $message" -ForegroundColor Red
  exit 1
}

function Get-PortOwner([int]$port) {
  try {
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop |
      Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
  } catch {
    # 老系统没有 Get-NetTCPConnection 时退回 netstat
    try {
      $line = netstat -ano | Select-String -Pattern ":$port\s" | Select-Object -First 1
      if ($line) {
        $parts = ($line.ToString() -split '\s+') | Where-Object { $_ }
        return [int]$parts[-1]
      }
    } catch {}
  }
  return $null
}

function Test-OurApp([int]$port) {
  # Vite 有时只监听 ::1，所以 127.0.0.1 和 localhost 都要试一遍。
  # 只匹配 ASCII 标记（入口脚本），避免 PowerShell 5.1 按 ANSI 解码中文标题导致误判。
  foreach ($hostName in @('127.0.0.1', 'localhost')) {
    try {
      $res = Invoke-WebRequest -Uri "http://${hostName}:$port/" -UseBasicParsing -TimeoutSec 3
      if ($res.StatusCode -eq 200 -and $res.Content -match '(/src/main\.tsx|/assets/index-)') {
        return $true
      }
    } catch {}
  }
  return $false
}

function Stop-Port([int]$port) {
  $procId = Get-PortOwner $port
  if (-not $procId) { return }
  try {
    $proc = Get-Process -Id $procId -ErrorAction Stop
    Write-Warn "结束占用端口 $port 的进程：$($proc.ProcessName)（PID $procId）"
    Stop-Process -Id $procId -Force -ErrorAction Stop
  } catch {
    Write-Warn "无法结束端口 $port 的进程（PID $procId），请手动关闭。"
  }
}

function Open-Browser([string]$target) {
  if ($NoBrowser) { return }
  Start-Job -ScriptBlock {
    param($url)
    Start-Sleep -Seconds 3
    Start-Process $url
  } -ArgumentList $target | Out-Null
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Fail '未找到 Node.js。请先安装 Node.js 20 或更高版本。' }

$nodeVersion = (& node -v).Trim()
$nodeMajor = [int](($nodeVersion -replace '^v', '').Split('.')[0])
if ($nodeMajor -lt 20) { Fail "当前 Node.js 版本为 $nodeVersion，低于要求的 20。" }

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail '未找到 npm。' }

if (-not (Test-Path (Join-Path $root 'node_modules'))) {
  Write-Step '首次运行，安装依赖（npm install）…'
  npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Fail '依赖安装失败，请检查网络或 npm 配置。' }
}

$envFile = Join-Path $root 'server\.env'
if (-not (Test-Path $envFile)) {
  Copy-Item (Join-Path $root '.env.example') $envFile
  Write-Warn '已生成 server/.env。请填入 DEEPSEEK_API_KEY 后重新运行。'
  Start-Process notepad.exe $envFile
  exit 1
}

$serverPort = 8787
$webPort = 5173
$url = if ($Prod) { "http://127.0.0.1:$serverPort" } else { "http://localhost:$webPort" }

if ($Restart) {
  foreach ($p in @($serverPort, $webPort)) { Stop-Port $p }
  Start-Sleep -Seconds 1
}

if ($Prod) {
  if (Test-OurApp $serverPort) {
    Write-Step "已经在运行：$url"
    Open-Browser $url
    Start-Sleep -Seconds 1
    exit 0
  }
  $owner = Get-PortOwner $serverPort
  if ($owner) {
    Fail "端口 $serverPort 被其他程序占用（PID $owner）。运行 .\start.ps1 -Restart 可自动结束它。"
  }
  Write-Step '构建前端（npm run build）…'
  npm run build
  if ($LASTEXITCODE -ne 0) { Fail '前端构建失败。' }
  Write-Step "生产模式启动：$url（Ctrl+C 停止）"
  Open-Browser $url
  npm run start
  exit 0
}

$serverOwner = Get-PortOwner $serverPort
$webOwner = Get-PortOwner $webPort
$serverUp = if ($serverOwner) { Test-OurApp $serverPort } else { $false }
$webUp = if ($webOwner) { Test-OurApp $webPort } else { $false }

if ($serverOwner -and -not $serverUp) {
  Fail "端口 $serverPort 被其他程序占用（PID $serverOwner）。运行 .\start.ps1 -Restart 可自动结束它。"
}
if ($webOwner -and -not $webUp) {
  Fail "端口 $webPort 被其他程序占用（PID $webOwner）。运行 .\start.ps1 -Restart 可自动结束它。"
}

if ($serverUp -and $webUp) {
  Write-Step "已经在运行：$url"
  Open-Browser $url
  Start-Sleep -Seconds 1
  exit 0
}

if ($serverUp) {
  Write-Step "接口已在运行，只启动前端：$url（Ctrl+C 停止）"
  Open-Browser $url
  npm run dev -w web
  exit 0
}

if ($webUp) {
  Write-Step "前端已在运行，只启动接口：$url（Ctrl+C 停止）"
  Open-Browser $url
  npm run dev -w server
  exit 0
}

foreach ($p in @($serverPort, $webPort)) {
  $owner = Get-PortOwner $p
  if ($owner) {
    Fail "端口 $p 被其他程序占用（PID $owner）。运行 .\start.ps1 -Restart 可自动结束它。"
  }
}

Write-Step "开发模式启动：$url（Ctrl+C 停止）"
Open-Browser $url
npm run dev
