# Run in the DesktopBench scratch directory with the local Windows GNU toolchain.
$ErrorActionPreference='Stop'
$src=$PSScriptRoot
$base=(Get-Location).Path
$env:CARGO_HOME="$base/cargo"
$env:CARGO_TARGET_DIR="$base/target"
$env:PATH="$base/compiler/bin;$base/mingw/bin;$env:PATH"
$env:RUSTFLAGS='-C link-self-contained=yes'
function Assert-BenchStep { if($LASTEXITCODE -ne 0){throw "Build failed ($LASTEXITCODE)"} }
New-Item -Force -ItemType Directory extralib,ui | Out-Null
Copy-Item mingw/x86_64-w64-mingw32/lib/libktmw32.a extralib
clang++ "$src/shader.cpp" -static -ld3dcompiler_47 -o extralib/fxc.exe
Assert-BenchStep
$env:GPUI_FXC_PATH="$base/extralib/fxc.exe"
cargo fetch --locked --manifest-path "$src/gpui/Cargo.toml" --target x86_64-pc-windows-gnu
Assert-BenchStep
$gp=Get-Item cargo/registry/src/*/gpui-0.2.2 | Select-Object -First 1
Push-Location $gp.FullName
try { windres resources/windows/gpui.rc -O coff -o "$base/extralib/manifest.o";Assert-BenchStep } finally { Pop-Location }
cargo rustc --locked --release --manifest-path "$src/gpui/Cargo.toml" -j 12 -- -L "native=$base/extralib" -C linker=rust-lld -C linker-flavor=ld.lld -C link-arg=-m -C link-arg=i386pep -C "link-arg=$base/extralib/manifest.o"
Assert-BenchStep
node "$src/art.cjs"
Assert-BenchStep
Copy-Item "$src/../../music-party/public/fonts/ShipporiMincho-Bold.ttf" title.ttf
Copy-Item art?.png,haze.png,mist.png,title.ttf,"$src/studio/index.html" ui
dotnet build "$src/studio/Studio.csproj" -c Release -o ./studio
Assert-BenchStep
dotnet build "$src/../RoomIntegration/RoomIntegration.csproj" -c Release -o ./room
Assert-BenchStep
