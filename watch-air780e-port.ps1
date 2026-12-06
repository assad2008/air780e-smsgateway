# Watch Air780E serial ports and beep when the BOOT download port appears.
# Normal mode : 3 ports, VID 19D1
# BOOT mode   : 1 port,  VID 17D1
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\watch-air780e-port.ps1
#   powershell -ExecutionPolicy Bypass -File .\watch-air780e-port.ps1 -TimeoutSec 300

[CmdletBinding()]
param(
    [int]$TimeoutSec = 120
)

$ErrorActionPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$cli = Join-Path $env:LOCALAPPDATA "airsms-flash\luatos-cli.exe"
if (-not (Test-Path $cli)) {
    $cmd = Get-Command "luatos-cli.exe" -ErrorAction SilentlyContinue
    if ($cmd) { $cli = $cmd.Source } else { throw "luatos-cli.exe not found." }
}

$deadline = (Get-Date).AddSeconds($TimeoutSec)
Write-Host "=== Air780E BOOT port watcher ===" -ForegroundColor Cyan
Write-Host "Watching for VID 17D1 (single download port) for $TimeoutSec seconds."
Write-Host "Sequence: hold BOOT -> tap RST -> keep holding BOOT -> release when FOUND." -ForegroundColor Yellow
Write-Host ""

while ((Get-Date) -lt $deadline) {
    try {
        $raw = & $cli --format json serial list 2>$null
        $obj = ($raw | Out-String | ConvertFrom-Json)
        $items = @($obj.data)
    } catch {
        $items = @()
    }

    $boot = @($items | Where-Object { $_.vid -eq "17d1" -and $_.pid -eq "0001" })
    if ($boot.Count -gt 0) {
        Write-Host ""
        Write-Host "==================================================" -ForegroundColor Green
        Write-Host " BOOT PORT FOUND: $($boot[0].port_name)   VID 17D1" -ForegroundColor Green
        Write-Host " You can release BOOT now." -ForegroundColor Green
        Write-Host "==================================================" -ForegroundColor Green
        1..3 | ForEach-Object {
            [console]::Beep(1200, 300)
            Start-Sleep -Milliseconds 150
        }
        exit 0
    }

    $names = @($items | ForEach-Object { "$($_.port_name)(vid=$($_.vid))" })
    $stamp = Get-Date -Format "HH:mm:ss"
    if ($names.Count -eq 0) {
        Write-Host "[$stamp] no COM port (device is re-enumerating...)"
    } else {
        Write-Host "[$stamp] $($names -join ', ')"
    }
    Start-Sleep -Milliseconds 1000
}

Write-Host ""
Write-Host "Timeout: BOOT port not found." -ForegroundColor Red
Write-Host "Repeat the sequence: hold BOOT -> tap RST -> keep holding BOOT." -ForegroundColor Yellow
exit 1
