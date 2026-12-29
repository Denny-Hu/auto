<#
  kicad-wasm build script (ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less
  scripts as ANSI, so keep this file ASCII).

  Usage:
      powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1
      powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Clean
      powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Emsdk D:\emsdk
      powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Publish

  Output: kicad-wasm\dist\kicad_wasm.js + kicad_wasm.wasm
#>
param(
    [string]$Emsdk = "C:\work\emsdk",
    [string]$BuildType = "Release",
    [switch]$Clean,
    [switch]$Publish
)

$ErrorActionPreference = "Stop"

$Here        = $PSScriptRoot
$WasmRoot    = Split-Path -Parent $Here
$RepoRoot    = Split-Path -Parent $WasmRoot
$KicadSource = Join-Path $RepoRoot "kicad-source"
$Toolchain   = Join-Path $Emsdk "upstream\emscripten\cmake\Modules\Platform\Emscripten.cmake"
$BuildDir    = Join-Path $Here "out"

if (-not (Test-Path -LiteralPath $Toolchain)) {
    throw "Emscripten toolchain not found: $Toolchain (install/activate emsdk first, or pass -Emsdk)"
}

if (-not (Test-Path -LiteralPath (Join-Path $KicadSource "libs\sexpr\sexpr.cpp"))) {
    throw "kicad-source submodule not found: $KicadSource (run: git submodule update --init kicad-source)"
}

if ($Clean -and (Test-Path -LiteralPath $BuildDir)) {
    Write-Host "[kicad-wasm] removing $BuildDir"
    Remove-Item -LiteralPath $BuildDir -Recurse -Force
}

Write-Host "[kicad-wasm] emsdk   : $Emsdk"
Write-Host "[kicad-wasm] kicad   : $KicadSource"
Write-Host "[kicad-wasm] build   : $BuildDir"

$ConfigureArgs = @(
    "-S", $WasmRoot,
    "-B", $BuildDir,
    "-G", "Ninja",
    "-DCMAKE_BUILD_TYPE=$BuildType",
    "-DCMAKE_TOOLCHAIN_FILE=$Toolchain",
    "-DKICAD_SOURCE=$KicadSource"
)

# Native tools write progress/warnings to stderr; Windows PowerShell 5.1 would treat that
# as a terminating error under "Stop", so run native calls with "Continue" and check codes.
$ErrorActionPreference = "Continue"

& cmake @ConfigureArgs
$ConfigureExit = $LASTEXITCODE

if ($ConfigureExit -eq 0) {
    & cmake --build $BuildDir
    $BuildExit = $LASTEXITCODE
} else {
    $BuildExit = 1
}

$ErrorActionPreference = "Stop"

if ($ConfigureExit -ne 0) { throw "cmake configure failed (exit $ConfigureExit)" }
if ($BuildExit -ne 0) { throw "cmake build failed (exit $BuildExit)" }

$Dist = Join-Path $WasmRoot "dist"
Write-Host "[kicad-wasm] dist:"
Get-ChildItem -LiteralPath $Dist -File | Where-Object { $_.Name -like 'kicad_wasm.*' } |
    Select-Object Name, Length | Format-Table -AutoSize

if ($Publish) {
    $Prebuilt        = Join-Path $RepoRoot "dsh-autoeda\prebuilt\kicad-wasm"
    $PrebuiltDist    = Join-Path $Prebuilt "dist"
    $PrebuiltSamples = Join-Path $Prebuilt "samples"
    New-Item -ItemType Directory -Force -Path $PrebuiltDist, $PrebuiltSamples | Out-Null
    Copy-Item -LiteralPath (Join-Path $Dist "kicad_wasm.js") -Destination $PrebuiltDist -Force
    Copy-Item -LiteralPath (Join-Path $Dist "kicad_wasm.wasm") -Destination $PrebuiltDist -Force
    Copy-Item -LiteralPath (Join-Path $RepoRoot "autoeda-web\samples\8051_min_system.kicad_sch") -Destination $PrebuiltSamples -Force
    Copy-Item -LiteralPath (Join-Path $KicadSource "LICENSE.GPLv3") -Destination (Join-Path $Prebuilt "LICENSE-GPL-3.0-or-later") -Force
    Write-Host "[kicad-wasm] published prebuilt artifacts to $Prebuilt"
}
