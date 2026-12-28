param(
  [string]$NodePath = ''
)

$ErrorActionPreference = 'Stop'
$source = Split-Path -Parent $MyInvocation.MyCommand.Path
$destination = Join-Path $env:LOCALAPPDATA 'NTW-Hardware-Bridge'

if (-not $NodePath) {
  $node = Get-Command node.exe -ErrorAction Stop
  $NodePath = $node.Source
}
if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
  throw 'No se encontró node.exe; instala Node.js LTS desde el sitio oficial o especifica -NodePath.'
}

New-Item -ItemType Directory -Path $destination -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $source 'server.mjs') -Destination $destination -Force
Copy-Item -LiteralPath (Join-Path $source 'escpos.mjs') -Destination $destination -Force
$configPath = Join-Path $destination 'config.json'
if (-not (Test-Path -LiteralPath $configPath)) {
  Copy-Item -LiteralPath (Join-Path $source 'config.example.json') -Destination $configPath
  Write-Warning "Edita $configPath y configura la IP privada, el puerto y el ancho real de tu impresora antes de iniciar el servicio."
}

$arguments = "`"$destination\server.mjs`" --config `"$configPath`""
$action = New-ScheduledTaskAction -Execute $NodePath -Argument $arguments -WorkingDirectory $destination
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'NTW Hardware Bridge' -Action $action -Trigger $trigger -Settings $settings -Description 'Puente local NTW para impresora ESC/POS' -Force | Out-Null
Write-Host "Instalado para el usuario actual. Configura $configPath y luego inicia la tarea NTW Hardware Bridge."
