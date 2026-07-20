#Requires -Version 5.1
<#
.SYNOPSIS
  FrameCut Windows installer / bootstrapper.

.DESCRIPTION
  Checks prerequisites (Node.js >= 20, ffmpeg, ffprobe), creates data directories,
  and optionally creates a desktop shortcut or starts FrameCut.

  Does NOT download or execute remote scripts.
  Does NOT require administrator privileges.
  Does NOT open firewall rules.

.PARAMETER SkipChecks
  Skip Node.js / FFmpeg version checks (still creates data dirs).

.PARAMETER CreateShortcut
  Create a desktop shortcut that launches Start-FrameCut.bat (default: false).

.PARAMETER StartAfterInstall
  Launch FrameCut after a successful install (default: false).

.EXAMPLE
  .\install\Install-FrameCut.ps1
  .\install\Install-FrameCut.ps1 -CreateShortcut -StartAfterInstall
#>
[CmdletBinding()]
param(
    [switch]$SkipChecks,
    [switch]$CreateShortcut,
    [switch]$StartAfterInstall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

function Write-Ok   { param([string]$Message) Write-Host "[OK]   $Message" -ForegroundColor Green }
function Write-Info { param([string]$Message) Write-Host "[INFO] $Message" -ForegroundColor Cyan }
function Write-Warn { param([string]$Message) Write-Host "[WARN] $Message" -ForegroundColor Yellow }
function Write-Fail { param([string]$Message) Write-Host "[FAIL] $Message" -ForegroundColor Red }
function Write-Step { param([string]$Message) Write-Host ""; Write-Host "==> $Message" -ForegroundColor White }

function Get-RepoRoot {
    # Script lives in <repo>/install/ — parent is repo root.
    $scriptDir = $PSScriptRoot
    if (-not $scriptDir) {
        $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    }
    $candidate = (Resolve-Path (Join-Path $scriptDir '..')).Path

    $serverJs = Join-Path $candidate 'server\server.js'
    if (-not (Test-Path -LiteralPath $serverJs)) {
        # Fallback: maybe caller is already at repo root
        $cwdServer = Join-Path (Get-Location).Path 'server\server.js'
        if (Test-Path -LiteralPath $cwdServer) {
            return (Get-Location).Path
        }
        throw "Cannot find FrameCut repo root (expected server\server.js near script)."
    }
    return $candidate
}

function Test-CommandOnPath {
    param([Parameter(Mandatory)][string]$Name)
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    return $null -ne $cmd
}

function Get-CommandVersionText {
    param(
        [Parameter(Mandatory)][string]$Name,
        [string[]]$Args = @('-version')
    )
    try {
        $output = & $Name @Args 2>&1 | Out-String
        $line = ($output -split "`r?`n" | Where-Object { $_.Trim() -ne '' } | Select-Object -First 1)
        if ($line) { return $line.Trim() }
        return '(version unknown)'
    } catch {
        return '(version unknown)'
    }
}

function Get-NodeMajorVersion {
    try {
        $raw = (& node -v 2>&1 | Out-String).Trim()
        if ($raw -match 'v?(\d+)\.') {
            return [int]$Matches[1]
        }
        return -1
    } catch {
        return -1
    }
}

function Ensure-DataDirectories {
    param([Parameter(Mandatory)][string]$RepoRoot)
    $dirs = @(
        'data\library',
        'data\projects',
        'data\logs',
        'data\jobs'
    )
    foreach ($rel in $dirs) {
        $full = Join-Path $RepoRoot $rel
        if (-not (Test-Path -LiteralPath $full)) {
            New-Item -ItemType Directory -Path $full -Force | Out-Null
            Write-Ok "Created $rel"
        } else {
            Write-Ok "Exists  $rel"
        }
    }
}

function New-FrameCutDesktopShortcut {
    param([Parameter(Mandatory)][string]$RepoRoot)

    $batPath = Join-Path $RepoRoot 'Start-FrameCut.bat'
    if (-not (Test-Path -LiteralPath $batPath)) {
        Write-Warn "Start-FrameCut.bat not found; skipping shortcut."
        return
    }

    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnkPath = Join-Path $desktop 'FrameCut.lnk'

    try {
        $wsh = New-Object -ComObject WScript.Shell
        $shortcut = $wsh.CreateShortcut($lnkPath)
        $shortcut.TargetPath = $batPath
        $shortcut.WorkingDirectory = $RepoRoot
        $shortcut.Description = 'Start FrameCut local video montage editor'
        $shortcut.WindowStyle = 1
        $shortcut.Save()
        Write-Ok "Desktop shortcut created: $lnkPath"
    } catch {
        Write-Warn "Could not create desktop shortcut: $($_.Exception.Message)"
    }
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

$exitCode = 0
$nodeOk = $true
$ffmpegOk = $true

try {
    Write-Host ''
    Write-Host '========================================' -ForegroundColor White
    Write-Host '  FrameCut Windows Installer' -ForegroundColor White
    Write-Host '========================================' -ForegroundColor White

    $repoRoot = Get-RepoRoot
    Write-Info "Repo root: $repoRoot"

    # --- Prerequisite checks ---
    if (-not $SkipChecks) {
        Write-Step 'Checking Node.js (>= 20)'

        if (-not (Test-CommandOnPath 'node')) {
            $nodeOk = $false
            Write-Fail 'Node.js is not installed or not on PATH.'
            Write-Host ''
            Write-Host '  Install Node.js 20 LTS (or newer):' -ForegroundColor Yellow
            Write-Host '    winget install OpenJS.NodeJS.LTS' -ForegroundColor Yellow
            Write-Host '  Or download from: https://nodejs.org/' -ForegroundColor Yellow
            Write-Host '  Then close and reopen this terminal so PATH updates.' -ForegroundColor Yellow
        } else {
            $nodeVerText = Get-CommandVersionText -Name 'node' -Args @('-v')
            $major = Get-NodeMajorVersion
            if ($major -lt 0) {
                $nodeOk = $false
                Write-Fail "Node.js found but version could not be parsed: $nodeVerText"
            } elseif ($major -lt 20) {
                $nodeOk = $false
                Write-Fail "Node.js $nodeVerText found, but FrameCut requires >= 20."
                Write-Host ''
                Write-Host '  Upgrade Node.js:' -ForegroundColor Yellow
                Write-Host '    winget install OpenJS.NodeJS.LTS' -ForegroundColor Yellow
                Write-Host '  Or download from: https://nodejs.org/' -ForegroundColor Yellow
            } else {
                Write-Ok "Node.js: $nodeVerText"
            }
        }

        Write-Step 'Checking FFmpeg (ffmpeg + ffprobe on PATH)'

        $hasFfmpeg  = Test-CommandOnPath 'ffmpeg'
        $hasFfprobe = Test-CommandOnPath 'ffprobe'

        if (-not $hasFfmpeg -or -not $hasFfprobe) {
            $ffmpegOk = $false
            if (-not $hasFfmpeg)  { Write-Fail 'ffmpeg is not installed or not on PATH.' }
            if (-not $hasFfprobe) { Write-Fail 'ffprobe is not installed or not on PATH.' }
            Write-Host ''
            Write-Host '  Install FFmpeg (includes ffmpeg and ffprobe):' -ForegroundColor Yellow
            Write-Host '    winget install Gyan.FFmpeg' -ForegroundColor Yellow
            Write-Host '  Or with Chocolatey:' -ForegroundColor Yellow
            Write-Host '    choco install ffmpeg' -ForegroundColor Yellow
            Write-Host '  Or manual builds: https://www.gyan.dev/ffmpeg/builds/' -ForegroundColor Yellow
            Write-Host '                    https://ffmpeg.org/download.html' -ForegroundColor Yellow
            Write-Host '  After install, close and reopen this terminal so PATH updates.' -ForegroundColor Yellow
        } else {
            $ffVer = Get-CommandVersionText -Name 'ffmpeg' -Args @('-version')
            $fpVer = Get-CommandVersionText -Name 'ffprobe' -Args @('-version')
            Write-Ok "ffmpeg:  $ffVer"
            Write-Ok "ffprobe: $fpVer"
        }
    } else {
        Write-Warn 'Skipping prerequisite checks (-SkipChecks).'
    }

    # --- Data directories ---
    Write-Step 'Ensuring data directories'
    Ensure-DataDirectories -RepoRoot $repoRoot

    # --- Shortcut ---
    if ($CreateShortcut) {
        Write-Step 'Creating desktop shortcut'
        New-FrameCutDesktopShortcut -RepoRoot $repoRoot
    } else {
        Write-Info 'Desktop shortcut not requested (pass -CreateShortcut to add one).'
    }

    # --- Summary ---
    Write-Host ''
    Write-Host '----------------------------------------' -ForegroundColor White

    if (-not $SkipChecks -and (-not $nodeOk -or -not $ffmpegOk)) {
        Write-Fail 'Install incomplete: fix missing prerequisites above, then re-run.'
        Write-Host ''
        Write-Host '  Re-run:' -ForegroundColor Yellow
        Write-Host "    powershell -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`"" -ForegroundColor Yellow
        $exitCode = 1
        if (-not $nodeOk)   { $exitCode = 2 }
        if (-not $ffmpegOk) { $exitCode = if ($exitCode -eq 2) { 3 } else { 4 } }
    } else {
        Write-Ok 'FrameCut is ready.'
        Write-Host ''
        Write-Info 'Start with:  double-click Start-FrameCut.bat'
        Write-Info '         or:  .\install\Start-FrameCut.ps1'
        Write-Info 'UI URL:       http://localhost:5178'
        Write-Info 'Logs:         data\logs\'
        $exitCode = 0

        if ($StartAfterInstall) {
            Write-Step 'Starting FrameCut'
            $startScript = Join-Path $PSScriptRoot 'Start-FrameCut.ps1'
            if (Test-Path -LiteralPath $startScript) {
                & $startScript
            } else {
                Write-Warn "Start-FrameCut.ps1 not found at $startScript"
            }
        }
    }
} catch {
    Write-Fail $_.Exception.Message
    $exitCode = 10
}

Write-Host ''
exit $exitCode
