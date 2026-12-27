# Run in a scratch folder containing the offline Cargo/NuGet caches.
$ErrorActionPreference='Stop'
$src=$PSScriptRoot
$out=Join-Path (Get-Location) ('rebuild-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out | Out-Null
function Measure-BuildTime($label,[scriptblock]$action) {
    $watch=[Diagnostics.Stopwatch]::StartNew()
    & $action *> "$out/$label.log"
    if ($LASTEXITCODE -ne 0) {throw "Check $out/$label.log"}
    "$label $($watch.Elapsed.TotalSeconds) s"
}
Measure-BuildTime native { rustc -C link-self-contained=yes -O "$src/native.rs" -o "$out/native.exe" }
Measure-BuildTime cs { dotnet build "$src/dotnet/MpWeb.csproj" -c Release --no-restore -t:Rebuild -o "$out/webcs" }
$env:CARGO_TARGET_DIR="$out/target"
$env:RUSTFLAGS='-C link-self-contained=yes'
Measure-BuildTime tauri { cargo rustc --release --offline --locked -j 9 --manifest-path "$src/tauri/Cargo.toml" -- -C linker=rust-lld -C linker-flavor=ld.lld -C link-arg=-m -C link-arg=i386pep }

