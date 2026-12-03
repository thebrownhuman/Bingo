# Backs up the bingo-data Docker volume to a timestamped tarball and keeps the
# newest $Keep archives. Windows counterpart of backup-data.sh.
#
# Usage:  .\scripts\backup-data.ps1 [-BackupDir .\backups] [-Keep 14] [-Volume name]
# Task Scheduler example (daily 03:30):
#   schtasks /Create /SC DAILY /ST 03:30 /TN BingoBackup /TR "powershell -NoProfile -File C:\bingo\scripts\backup-data.ps1 -BackupDir D:\backups\bingo"
param(
  [string]$BackupDir = (Join-Path $PSScriptRoot '..\backups'),
  [int]$Keep = 14,
  [string]$Volume = ''
)
$ErrorActionPreference = 'Stop'

if (-not $Volume) {
  $Volume = docker volume ls -q --filter label=com.docker.compose.volume=bingo-data | Select-Object -First 1
}
if (-not $Volume) { throw 'No bingo-data volume found (pass -Volume <name>)' }

New-Item -ItemType Directory -Force $BackupDir | Out-Null
$BackupDir = (Resolve-Path $BackupDir).Path
$name = "bingo-data-$(Get-Date -Format 'yyyyMMdd-HHmmss').tar.gz"

docker run --rm -v "${Volume}:/data:ro" -v "${BackupDir}:/backup" alpine:3 tar -czf "/backup/$name" -C /data .
if ($LASTEXITCODE -ne 0) { throw "docker run failed ($LASTEXITCODE)" }
Write-Output "backup: $(Join-Path $BackupDir $name)"

Get-ChildItem $BackupDir -Filter 'bingo-data-*.tar.gz' |
  Sort-Object LastWriteTime -Descending |
  Select-Object -Skip $Keep |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName; Write-Output "pruned: $($_.FullName)" }
