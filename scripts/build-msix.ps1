# Builds the Microsoft Store package (.msix) of ZePhone from the .msi that Tauri has just built.
#
#   scripts/build-msix.ps1 -Msi <ZePhone.msi> -Version 1.2.3 -Out <folder>
#
# The .msi is opened with an administrative install, which lays down the files exactly as the installer would (the application, the
# engine, its libraries and its modules). They are put in a package with the manifest of scripts/msix/ and the icons of src-tauri/icons.
# The package is NOT signed: the Store signs it when it is published, and a package that is not signed cannot be installed by hand.
param(
  [Parameter(Mandatory = $true)][string]$Msi,
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

$msixVersion = (node (Join-Path $PSScriptRoot 'msix-version.mjs') $Version).Trim()
if ($LASTEXITCODE -ne 0 -or -not $msixVersion) { throw "no MSIX version for '$Version'" }

$work = Join-Path ([IO.Path]::GetTempPath()) 'zephone-msix'
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
$extracted = Join-Path $work 'extracted'
$package = Join-Path $work 'package'
New-Item -ItemType Directory -Force $extracted, $package, $Out | Out-Null

# 1. The files of the installer.
$process = Start-Process msiexec.exe -ArgumentList @('/a', "`"$((Resolve-Path $Msi).Path)`"", '/qn', "TARGETDIR=`"$extracted`"") -Wait -PassThru
if ($process.ExitCode -ne 0) { throw "msiexec /a failed with code $($process.ExitCode)" }

# 2. The folder that holds the application: the one with the executable that is not the engine.
$exe = Get-ChildItem $extracted -Recurse -Filter *.exe |
  Where-Object { $_.Name -notmatch '^(baresip|unins|uninstall)' } |
  Sort-Object { $_.FullName.Length } | Select-Object -First 1
if (-not $exe) { throw "no application executable in the installer" }
Write-Host "Application: $($exe.FullName)"
Copy-Item (Join-Path $exe.DirectoryName '*') $package -Recurse -Force

# 3. The manifest and the icons.
$assets = Join-Path $package 'Assets'
New-Item -ItemType Directory -Force $assets | Out-Null
foreach ($name in 'Square44x44Logo.png', 'Square150x150Logo.png', 'StoreLogo.png') {
  Copy-Item (Join-Path $root "src-tauri\icons\$name") $assets
}
(Get-Content (Join-Path $PSScriptRoot 'msix\AppxManifest.xml.in') -Raw).Replace('@VERSION@', $msixVersion).Replace('@EXECUTABLE@', $exe.Name) |
  Set-Content (Join-Path $package 'AppxManifest.xml') -Encoding utf8

# 4. The package, with the tool of the Windows SDK (it checks the manifest and that every file it names is there).
$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Recurse -Filter makeappx.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName | Select-Object -Last 1
if (-not $makeappx) { throw "makeappx.exe (Windows SDK) not found" }
$file = Join-Path $Out "ZePhone_${Version}_x64.msix"
& $makeappx.FullName pack /d $package /p $file /o
if ($LASTEXITCODE -ne 0) { throw "makeappx failed with code $LASTEXITCODE" }
Write-Host "Package: $file (version $msixVersion)"
