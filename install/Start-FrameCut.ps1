#Requires -Version 5.1
<#
.SYNOPSIS
  Start FrameCut with preflight checks and open the browser.

.DESCRIPTION
  Verifies Node.js and FFmpeg are available, starts the local server from the
  repo root, opens http://localhost:5178, and keeps the console attached so
  Ctrl+C stops the server cleanly when possible.

.PARAMETER SkipChecks
  Skip preflight checks and start immediately.

.PARAMETER NoBrowser
  Do not open the default browser.

.PARAMETER Port
  Override the server port (default 5178; also respects $env:PORT).

.EXAMPLE
  .\install\Start-FrameCut.ps1
  .\install\Start-FrameCut.ps1 -NoBrowser
#>
[CmdletBinding()]
param(
    [switch]$SkipChecks,
    [switch]$NoBrowser,
    [int]$Port = 0
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Ok   { param([string]$Message) Write-Host "[OK]   $Message" -ForegroundColor Green }
function Write-Info { param([string]$Message) Write-Host "[INFO] $Message" -ForegroundColor Cyan }
function Write-Warn { param([string]$Message) Write-Host "[WARN] $Message" -ForegroundColor Yellow }
function Write-Fail { param([string]$Message) Write-Host "[FAIL] $Message" -ForegroundColor Red }

function Get-RepoRoot {
    $scriptDir = $PSScriptRoot
    if (-not $scriptDir) {
        $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    }
    $candidate = (Resolve-Path (Join-Path $scriptDir '..')).Path
    $serverJs = Join-Path $candidate 'server\server.js'
    if (-not (Test-Path -LiteralPath $serverJs)) {
        throw "Cannot find FrameCut repo root (expected server\server.js)."
    }
    return $candidate
}

function Test-CommandOnPath {
    param([Parameter(Mandatory)][string]$Name)
    return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

function Get-NodeMajorVersion {
    try {
        $raw = (& node -v 2>&1 | Out-String).Trim()
        if ($raw -match 'v?(\d+)\.') { return [int]$Matches[1] }
        return -1
    } catch {
        return -1
    }
}

# ---------------------------------------------------------------------------
# Resolve paths / port
# ---------------------------------------------------------------------------

$repoRoot = Get-RepoRoot
$serverJs = Join-Path $repoRoot 'server\server.js'
$logDir   = Join-Path $repoRoot 'data\logs'

if ($Port -le 0) {
    if ($env:PORT -and $env:PORT -match '^\d+$') {
        $Port = [int]$env:PORT
    } else {
        $Port = 5178
    }
}
$url = "http://localhost:$Port"

Write-Host ''
Write-Host '========================================' -ForegroundColor White
Write-Host '  FrameCut' -ForegroundColor White
Write-Host '========================================' -ForegroundColor White
Write-Info "Repo:  $repoRoot"
Write-Info "URL:   $url"
Write-Info "Logs:  $logDir"
Write-Host ''

# ---------------------------------------------------------------------------
# Preflight
# ---------------------------------------------------------------------------

if (-not $SkipChecks) {
    $failed = $false

    if (-not (Test-CommandOnPath 'node')) {
        Write-Fail 'Node.js is not on PATH.'
        Write-Host '  Install: winget install OpenJS.NodeJS.LTS' -ForegroundColor Yellow
        Write-Host '  Or:      https://nodejs.org/' -ForegroundColor Yellow
        Write-Host '  Then run:  .\install\Install-FrameCut.ps1' -ForegroundColor Yellow
        $failed = $true
    } else {
        $major = Get-NodeMajorVersion
        $ver = (& node -v 2>&1 | Out-String).Trim()
        if ($major -ge 0 -and $major -lt 20) {
            Write-Fail "Node.js $ver is too old (need >= 20)."
            Write-Host '  Upgrade: winget install OpenJS.NodeJS.LTS' -ForegroundColor Yellow
            $failed = $true
        } else {
            Write-Ok "Node.js $ver"
        }
    }

    $hasFfmpeg  = Test-CommandOnPath 'ffmpeg'
    $hasFfprobe = Test-CommandOnPath 'ffprobe'
    if (-not $hasFfmpeg -or -not $hasFfprobe) {
        if (-not $hasFfmpeg)  { Write-Fail 'ffmpeg is not on PATH.' }
        if (-not $hasFfprobe) { Write-Fail 'ffprobe is not on PATH.' }
        Write-Host '  Install: winget install Gyan.FFmpeg' -ForegroundColor Yellow
        Write-Host '  Or:      choco install ffmpeg' -ForegroundColor Yellow
        Write-Host '  Then run:  .\install\Install-FrameCut.ps1' -ForegroundColor Yellow
        $failed = $true
    } else {
        Write-Ok 'ffmpeg and ffprobe found on PATH'
    }

    if ($failed) {
        Write-Host ''
        Write-Fail 'Preflight failed. Fix the issues above and try again.'
        Write-Host '  Tip: .\install\Install-FrameCut.ps1' -ForegroundColor Yellow
        exit 1
    }
    Write-Host ''
}

# Ensure log directory exists so users have a place to look
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

# ---------------------------------------------------------------------------
# Start server
# ---------------------------------------------------------------------------

Write-Info 'Starting server... (press Ctrl+C to stop)'
Write-Info "Working directory: $repoRoot"
Write-Host ''

# Open browser after a short delay so the server can bind first.
if (-not $NoBrowser) {
    $browserJob = Start-Job -ScriptBlock {
        param($TargetUrl)
        Start-Sleep -Seconds 1.5
        try {
            Start-Process $TargetUrl
        } catch {
            # Non-fatal if browser cannot open
        }
    } -ArgumentList $url
} else {
    $browserJob = $null
}

$prevLocation = Get-Location
try {
    Set-Location -LiteralPath $repoRoot
    $env:PORT = "$Port"

    # Run node in the foreground so Ctrl+C is delivered to the process tree.
    # Using direct invocation (not Start-Process) keeps this console attached.
    & node $serverJs
    $nodeExit = $LASTEXITCODE
    if ($null -eq $nodeExit) { $nodeExit = 0 }
} catch {
    Write-Fail "Server failed: $($_.Exception.Message)"
    $nodeExit = 1
} finally {
    Set-Location -LiteralPath $prevLocation.Path
    if ($browserJob) {
        Stop-Job -Job $browserJob -ErrorAction SilentlyContinue
        Remove-Job -Job $browserJob -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ''
if ($nodeExit -ne 0) {
    Write-Warn "Server exited with code $nodeExit"
    Write-Info "Check logs under: $logDir"
} else {
    Write-Info 'Server stopped.'
}

exit $nodeExit
