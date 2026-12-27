# Local development build. Reuses the isolated compiler and assets of DesktopBench.
param([string]$Bench="D:\codex\.agent\mp-desktop-bench",[string]$Output="D:\codex\MP-Solo")
$ErrorActionPreference="Stop"
$project=$PSScriptRoot
$pack=Join-Path $project '../../MusicPartyLauncher/beta-3.1'
$env:CARGO_HOME="$Bench/cargo"
$env:CARGO_TARGET_DIR="$Bench/target"
$env:PATH="$Bench/compiler/bin;$Bench/mingw/bin;$env:PATH"
$env:RUSTFLAGS="-C link-self-contained=yes"
$env:GPUI_FXC_PATH="$Bench/compiler/bin/fxc.exe"
function Assert-SoloBuild { if($LASTEXITCODE -ne 0){throw "Build step failed ($LASTEXITCODE)"} }
if (Get-Process mp-solo -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq (Join-Path $Output "mp-solo.exe")}) {throw "Close MP Solo before replacing its executable."}
New-Item -Type Directory -Force -Path $Output | Out-Null
if (!(Test-Path "$Bench/SoloDisplay.ttf")) {
    py -3 "$project/display_font.py" $Bench
    Assert-SoloBuild
}
node "$project/web_assets.cjs" $Output
Assert-SoloBuild
py -3 "$project/glass_backend.py" $Bench
Assert-SoloBuild
Copy-Item "$Bench/mingw/x86_64-w64-mingw32/lib/libdwmapi.a" "$Bench/extralib/" -Force
cargo rustc --release --offline --locked --manifest-path "$project/Cargo.toml" -- -L "native=$Bench/extralib" -C linker=rust-lld -C linker-flavor=ld.lld -C link-arg=-m -C link-arg=i386pep -C "link-arg=$Bench/extralib/manifest.o"
Assert-SoloBuild
$nodeFile = Join-Path $Output 'node.exe'
if (!(Test-Path -LiteralPath $nodeFile) -or ((Get-FileHash -LiteralPath $nodeFile).Hash -ne (Get-FileHash -LiteralPath "$pack/runtime/node.exe").Hash)) {
    Copy-Item -LiteralPath "$pack/runtime/node.exe" -Destination $Output
}
Copy-Item "$Bench/target/release/mp-solo.exe","$Bench/title.ttf","$project/../../music-party/public/fonts/OutfitVF.ttf","$project/../../music-party/public/fonts/NotoSansSC-VF.ttf","$project/../../music-party/public/fonts/NotoSerifSC-VF.ttf","$Bench/SoloDisplay.ttf","$project/../../music-party/public/fonts/OFL.txt","$Bench/haze.png","$Bench/art0.png","$Bench/fixture.flac","$env:LOCALAPPDATA/BetterMusicParty/Audio/mpv/mpv.exe","$project/engine.py","$project/timing.py","$project/desktop.py","$project/listener.py","$project/room.py","$project/features.py","$project/catalog.py","$project/journal.py","$project/effects.py","$pack/runtime/ffmpeg.exe","$project/cloud.cjs","$project/measure.py","$project/verify.py","$project/verify_diary.py","$project/verify_effects.py","$project/verify_archive.py","$project/verify_solo.py","$project/verify_room.py","$project/checks.py","$project/LICENSE-GPUI","$project/LICENSE-Twilight-Echo.txt" -Destination $Output
Copy-Item "$project/*.py" -Destination $Output -Force
if(!(Test-Path "$Output/lib/mutagen")){
py -3 -m pip install --target "$Output/lib" mutagen==1.48.1 Pillow==13.0.0 psutil==7.2.2 --disable-pip-version-check
Assert-SoloBuild
}
robocopy "$pack/netease" "$Output/netease" /E /NJH /NJS /NDL /NFL /NP
if($LASTEXITCODE -ge 8){throw "Cannot copy provider"}

