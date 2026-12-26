param(
  [string]$Repo = (Split-Path -Parent $PSScriptRoot)
)
# Устанавливает автозапуск фабрики при входе в Windows: скрытый VBScript в Startup,
# который запускает scripts/start-factory.mjs (Docker/Plane -> OpenCode -> dispatcher).
$ErrorActionPreference = "Stop"
$repoFull = (Resolve-Path $Repo).Path
$starter = Join-Path $repoFull "scripts\start-factory.mjs"
if (-not (Test-Path $starter)) { throw "Не найден $starter" }
$startup = [Environment]::GetFolderPath("Startup")
$vbsPath = Join-Path $startup "FlexaleFactory.vbs"
$logDir = Join-Path $repoFull "state"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$repoEsc = $repoFull.Replace('"', '""')
$vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$repoEsc"
cmd = "cmd /c cd /d ""$repoEsc"" && node scripts\start-factory.mjs >> state\startup.log 2>&1"
sh.Run cmd, 0, False
"@
Set-Content -Path $vbsPath -Value $vbs -Encoding ASCII
Write-Output "[ok] автозапуск установлен: $vbsPath"
Write-Output "[ok] запускаемый скрипт: $starter"
Write-Output "Проверить сейчас: node scripts/start-factory.mjs"
