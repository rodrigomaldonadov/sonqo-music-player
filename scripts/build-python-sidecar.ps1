#requires -Version 5.1

<#
.SYNOPSIS
  Compila ytm_bridge.py como sidecar de Windows para Tauri.

.DESCRIPTION
  Requiere un entorno Python ya preparado con:
      python -m pip install -r requirements-build.txt

  El script nunca instala paquetes. PyInstaller no puede compilar de forma
  cruzada: TargetTriple debe coincidir con la arquitectura del Python usado.
  La salida se llama ytm-bridge-<TargetTriple>.exe.
#>
[CmdletBinding()]
param(
    [string]$TargetTriple = "",
    [string]$Python = "python"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($env:OS -ne "Windows_NT") {
    throw "Este sidecar está pensado para Windows/WebView2."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$tauriRoot = Join-Path $repoRoot "src-tauri"
$sourcePath = Join-Path $repoRoot "ytm_bridge.py"
$requirementsPath = Join-Path $repoRoot "requirements-build.txt"
$binariesDir = Join-Path $tauriRoot "binaries"

foreach ($requiredPath in @($sourcePath, $requirementsPath)) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) {
        throw "No existe el archivo requerido: $requiredPath"
    }
}

$pythonCommand = Get-Command $Python -ErrorAction SilentlyContinue
if (-not $pythonCommand) {
    throw "No se encontró Python '$Python'. Configura el parámetro -Python."
}
$Python = $pythonCommand.Source

if ([string]::IsNullOrWhiteSpace($TargetTriple)) {
    $rustcCommand = Get-Command rustc -ErrorAction SilentlyContinue
    if (-not $rustcCommand) {
        throw "No se encontró rustc. Indica -TargetTriple manualmente."
    }
    $rustcVersion = (& rustc -vV) -join "`n"
    $hostMatch = [regex]::Match($rustcVersion, "(?m)^host:\s*(.+)$")
    if (-not $hostMatch.Success) {
        throw "No se pudo obtener el target triple de rustc."
    }
    $TargetTriple = $hostMatch.Groups[1].Value.Trim()
}
$TargetTriple = $TargetTriple.Trim()

if ($TargetTriple -notmatch "^(x86_64|aarch64)-pc-windows-(msvc|gnu)$") {
    throw "TargetTriple no válido para este sidecar de Windows: $TargetTriple"
}

$probeCode = "import json, platform, struct, PyInstaller, ytmusicapi, yt_dlp, imageio_ffmpeg; print(json.dumps({'machine': platform.machine().lower(), 'bits': struct.calcsize('P') * 8, 'pyinstaller': PyInstaller.__version__}))"
$probeOutput = @(& $Python -c $probeCode)
if ($LASTEXITCODE -ne 0) {
    throw "Faltan dependencias de empaquetado. Prepara un entorno con: python -m pip install -r requirements-build.txt"
}
$probe = ($probeOutput | Select-Object -Last 1) | ConvertFrom-Json

$pythonArchitecture = switch -Regex ($probe.machine) {
    "^(amd64|x86_64)$" { if ($probe.bits -eq 64) { "x86_64" } else { "x86" } }
    "^(arm64|aarch64)$" { if ($probe.bits -eq 64) { "aarch64" } else { "unknown" } }
    "^(x86|i386|i686)$" { "x86" }
    default { "unknown" }
}

if ($pythonArchitecture -eq "unknown" -or -not $TargetTriple.StartsWith("$pythonArchitecture-pc-windows-")) {
    throw "Python ($($probe.machine), $($probe.bits) bits) no coincide con $TargetTriple. PyInstaller no compila de forma cruzada."
}

$buildRoot = Join-Path $tauriRoot "target\python-sidecar\$TargetTriple"
$distDir = Join-Path $buildRoot "dist"
$workDir = Join-Path $buildRoot "work"
$specDir = Join-Path $buildRoot "spec"

if (Test-Path -LiteralPath $buildRoot) {
    Remove-Item -LiteralPath $buildRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $distDir, $workDir, $specDir, $binariesDir -Force | Out-Null

$pyInstallerArgs = @(
    "--noconfirm",
    "--clean",
    "--onefile",
    "--noupx",
    "--name", "ytm-bridge",
    "--distpath", $distDir,
    "--workpath", $workDir,
    "--specpath", $specDir,
    "--paths", $repoRoot,
    "--collect-submodules", "ytmusicapi",
    "--collect-data", "ytmusicapi",
    "--collect-submodules", "yt_dlp",
    "--collect-data", "yt_dlp",
    "--collect-submodules", "imageio_ffmpeg",
    "--collect-data", "imageio_ffmpeg",
    "--collect-binaries", "imageio_ffmpeg",
    $sourcePath
)

& $Python -m PyInstaller @pyInstallerArgs
if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller falló. Revisa la salida anterior; los artefactos quedaron en $buildRoot"
}

$builtExecutable = Join-Path $distDir "ytm-bridge.exe"
if (-not (Test-Path -LiteralPath $builtExecutable -PathType Leaf)) {
    throw "PyInstaller terminó sin generar $builtExecutable"
}

$outputPath = Join-Path $binariesDir "ytm-bridge-$TargetTriple.exe"
Copy-Item -LiteralPath $builtExecutable -Destination $outputPath -Force
$sizeMb = [math]::Round((Get-Item -LiteralPath $outputPath).Length / 1MB, 1)
Write-Host "Sidecar listo: $outputPath ($sizeMb MB)"
