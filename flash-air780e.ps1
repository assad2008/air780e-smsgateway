# Air780E (EC618) LuatOS V1124 full flash helper
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\flash-air780e.ps1
#   powershell -ExecutionPolicy Bypass -File .\flash-air780e.ps1 -Port COM6
#   powershell -ExecutionPolicy Bypass -File .\flash-air780e.ps1 -ScriptOnly -Port COM4
#
# Notes:
#   - Full flash overwrites the current AT firmware (recorded: AirM2M_780E_V1021_LTE_AT).
#   - The board must be put into BOOT mode manually:
#       hold BOOT -> press RST (or power-cycle while holding BOOT) -> release BOOT.
#   - In BOOT mode the USB device changes from VID 19D1 to VID 17D1.
#   - Script-only mode keeps the LuatOS core and only updates the Lua scripts.

[CmdletBinding()]
param(
    [string]$Port = "",
    [switch]$ScriptOnly,
    [switch]$Yes,
    [int]$TailLogSecs = 20
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$toolDir = Join-Path $env:LOCALAPPDATA "airsms-flash"
$cli = Join-Path $toolDir "luatos-cli.exe"
$fwRoot = Join-Path $toolDir "firmware"
$soc = Join-Path $fwRoot "Air780E\LuatOS_Air780E\core_V1124\LuatOS-SoC_V1124_EC618_FULL.soc"
$scriptDir = Join-Path $toolDir "scripts"

function Ensure-Tool {
    if (Test-Path $cli) { return }

    New-Item -ItemType Directory -Force -Path $toolDir | Out-Null
    $zip = Join-Path $toolDir "luatos-cli.zip"
    $urls = @(
        "https://cdn18.luatos.com/files/public/luatos-cli/luatos-cli-v1.12.0.zip",
        "https://github.com/wendal/luatos-cli/releases/download/v1.12.0/luatos-cli-x86_64-pc-windows-msvc.zip"
    )
    foreach ($url in $urls) {
        try {
            Write-Host "Downloading luatos-cli: $url"
            Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
            break
        } catch {
            Write-Host "Download failed: $($_.Exception.Message)" -ForegroundColor DarkYellow
        }
    }
    if (-not (Test-Path $zip)) { throw "Could not download luatos-cli." }

    Expand-Archive -Path $zip -DestinationPath $toolDir -Force
    if (-not (Test-Path $cli)) {
        $found = Get-ChildItem $toolDir -Recurse -Filter "luatos-cli.exe" |
            Select-Object -First 1 -ExpandProperty FullName
        if (-not $found) { throw "luatos-cli.exe not found after extraction." }
        Copy-Item $found $cli -Force
    }
}

function Ensure-Firmware {
    if (Test-Path $soc) { return }

    New-Item -ItemType Directory -Force -Path $fwRoot | Out-Null
    Write-Host "Downloading Air780E LuatOS V1124 FULL firmware..."
    & $cli resource download Air780E V1124 --output $fwRoot
    if ($LASTEXITCODE -ne 0) { throw "Firmware download failed." }

    if (-not (Test-Path $soc)) {
        $found = Get-ChildItem $fwRoot -Recurse -Filter "LuatOS-SoC_V1124_EC618_FULL.soc" |
            Select-Object -First 1 -ExpandProperty FullName
        if (-not $found) { throw "LuatOS-SoC_V1124_EC618_FULL.soc not found." }
        $script:soc = $found
    }
}

function Prepare-Scripts {
    New-Item -ItemType Directory -Force -Path $scriptDir | Out-Null
    Copy-Item (Join-Path $projectRoot "device\*.lua") $scriptDir -Force
    Remove-Item (Join-Path $scriptDir "config.example.lua") -ErrorAction SilentlyContinue
    if (-not (Test-Path (Join-Path $scriptDir "config.lua"))) {
        throw "device\config.lua is missing."
    }
    $count = (Get-ChildItem $scriptDir -Filter "*.lua").Count
    Write-Host "Prepared $count Lua files in $scriptDir"
}

function Get-SerialItems {
    try {
        $raw = & $cli --format json serial list 2>$null
        if (-not $raw) { return @() }
        $obj = ($raw | Out-String | ConvertFrom-Json)
        if (-not $obj.data) { return @() }
        return @($obj.data)
    } catch {
        return @()
    }
}

function Find-BootPort {
    param([int]$TimeoutSec = 45)

    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $singleHits = 0
    while ((Get-Date) -lt $deadline) {
        $items = Get-SerialItems
        $boot = @($items | Where-Object { $_.vid -eq "17d1" -and $_.pid -eq "0001" } |
            Select-Object -First 1)
        if ($boot.Count -gt 0) { return $boot[0].port_name }

        # Fallback: boot mode usually leaves a single COM port.
        if ($items.Count -eq 1) {
            $singleHits++
            if ($singleHits -ge 3) { return $items[0].port_name }
        } else {
            $singleHits = 0
        }
        Start-Sleep -Milliseconds 1000
    }
    return ""
}

function Stop-StaleCli {
    Get-Process -Name "luatos-cli" -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith($toolDir, [System.StringComparison]::OrdinalIgnoreCase) } |
        ForEach-Object {
            Write-Host "Stopping stale luatos-cli process (PID $($_.Id))..." -ForegroundColor DarkYellow
            Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
        }
}

Write-Host "=== Air780E LuatOS flash helper ===" -ForegroundColor Cyan
Stop-StaleCli
Ensure-Tool
& $cli --version

Ensure-Firmware
Prepare-Scripts

Write-Host ""
Write-Host "Firmware : $soc"
Write-Host "Scripts  : $scriptDir"
Write-Host ""

if (-not $Yes) {
    if ($ScriptOnly) {
        Write-Host "WARNING: script-only update writes the Lua scripts; the LuatOS core and fskv are kept." -ForegroundColor Yellow
    } else {
        Write-Host "WARNING: full flash erases the current firmware (recorded AT V1021) and writes LuatOS V1124 + project scripts." -ForegroundColor Yellow
    }
    $answer = Read-Host "Type FLASH to continue"
    if ($answer -ne "FLASH") {
        Write-Host "Aborted."
        exit 1
    }
}

if (-not $Port) {
    $items = Get-SerialItems
    $names = @($items | ForEach-Object { $_.port_name })
    Write-Host "Current ports: $($names -join ', ')"

    Write-Host ""
    Write-Host "Put the board into BOOT mode now:" -ForegroundColor Yellow
    Write-Host "  1. Hold the BOOT button"
    Write-Host "  2. Press RST (or power-cycle while holding BOOT)"
    Write-Host "  3. Keep holding BOOT until the single download port appears"
    Write-Host "  4. Then release BOOT"
    Write-Host ""
    Write-Host "Waiting for the download port (VID 17D1) for up to 60 seconds..."
    $Port = Find-BootPort -TimeoutSec 60
    if (-not $Port) {
        Write-Host "Download mode was not detected. Current ports:" -ForegroundColor Red
        Get-SerialItems | Format-Table port_name, vid, pid, product -AutoSize
        $Port = Read-Host "Enter the COM port shown in Device Manager (for example COM6)"
    }
}

if (-not $Port) { throw "No COM port selected." }
Write-Host "Using port: $Port" -ForegroundColor Cyan

$cliArgs = @("flash", "run")
if ($ScriptOnly) { $cliArgs = @("flash", "script") }
$cliArgs += @("--soc", $soc, "--port", $Port, "--script", $scriptDir)
if (-not $ScriptOnly) {
    $cliArgs += @("--tail-log-secs", [string]$TailLogSecs)
}

Write-Host "Running: $cli $($cliArgs -join ' ')" -ForegroundColor DarkGray
& $cli @cliArgs
$code = $LASTEXITCODE

if ($code -ne 0) {
    Write-Host ""
    Write-Host "Flash failed (exit $code)." -ForegroundColor Red
    Write-Host "Make sure the board is in BOOT mode, then rerun with the detected port:" -ForegroundColor Yellow
    Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port"
    exit $code
}

Write-Host ""
Write-Host "Flash OK. The device should reboot and appear in the admin UI within about 1 minute." -ForegroundColor Green
Write-Host "Check: https://airsms.pubapp.dev -> Devices -> air780e-001"
