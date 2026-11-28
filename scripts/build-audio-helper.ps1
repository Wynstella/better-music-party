param([string]$ProjectRoot = (Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference = 'Stop'
$project = Join-Path $ProjectRoot 'MusicParty.Audio/MusicParty.Audio.csproj'
$output = Join-Path $ProjectRoot 'artifacts/audio-helper'
$downloads = Join-Path $ProjectRoot 'music-party/public/downloads'
New-Item -ItemType Directory -Path $output,$downloads -Force | Out-Null
& dotnet.exe publish $project -c Release -r win-x64 --self-contained true -o $output -p:PublishSingleFile=true -p:EnableCompressionInSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -clp:ErrorsOnly
if ($LASTEXITCODE -ne 0) { throw 'Audio helper publish failed.' }
$executable = Join-Path $output 'BetterMusicParty.Audio.exe'
Copy-Item -LiteralPath $executable -Destination $downloads -Force
$checksum = (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash.ToLowerInvariant()
"$checksum  BetterMusicParty.Audio.exe" | Set-Content -LiteralPath (Join-Path $downloads 'SHA256SUMS.txt') -Encoding ASCII
Copy-Item -LiteralPath (Join-Path $ProjectRoot 'docs/audio-output.md') -Destination (Join-Path $downloads 'README.md') -Force
"Audio helper: $executable"
