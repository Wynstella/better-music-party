$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$destination = Join-Path $root 'MusicPartyLauncher/publish-local'
New-Item -ItemType Directory -Path $destination -Force | Out-Null
& dotnet.exe publish (Join-Path $root 'MusicPartyLauncher/MusicPartyLauncher.csproj') -c Release -r win-x64 --self-contained true -o $destination -p:AssemblyName=BetterMusicParty -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -clp:ErrorsOnly
if($LASTEXITCODE -ne 0){ throw 'Local launcher publish failed.' }
& dotnet.exe publish (Join-Path $root 'MusicParty.Audio/MusicParty.Audio.csproj') -c Release -r win-x64 --self-contained true -o $destination -p:PublishSingleFile=true -p:EnableCompressionInSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -clp:ErrorsOnly
if($LASTEXITCODE -ne 0){ throw 'Local audio helper publish failed.' }
'{"localDesktop":true}' | Set-Content -LiteralPath (Join-Path $destination 'local-desktop.json') -Encoding UTF8
$shortcutPath = Join-Path $root 'MP.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $destination 'BetterMusicParty.exe'
$shortcut.WorkingDirectory = $root
$shortcut.IconLocation = (Join-Path $destination 'BetterMusicParty.exe') + ',0'
$shortcut.Description = '音趴本机版：启动房间、自动连接音频助手并驻留托盘'
$shortcut.Save()
"Local entry point: $shortcutPath"
