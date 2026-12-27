param([switch]$Release)
$ErrorActionPreference='Stop'
$base=Split-Path -Parent $PSScriptRoot
$echo=Join-Path $base '.agent\solo69\echo'
$sp=Join-Path $base 'MusicParty\tools\StudioPlayer'
$bench=Join-Path $base '.agent\mp-desktop-bench'
Set-Location $echo
$env:CARGO_HOME=Join-Path $bench 'cargo'
$env:PATH="$(Join-Path $bench 'compiler\bin');$(Join-Path $bench 'mingw\bin');$env:PATH"
$env:RUSTFLAGS='-C link-self-contained=yes'
$env:GPUI_FXC_PATH=Join-Path $base '.agent\solo69\fxc.exe'
Copy-Item "$sp\echo\*" 'crates\mp-echo\' -Force
$args=@('rustc','-j','7','-p','mp-echo','--','-L',"native=$(Join-Path $bench 'extralib')",'-C','linker=rust-lld','-C','linker-flavor=ld.lld','-C','link-arg=--delayload=twilight-audio-engine.dll','-C',"link-arg=$(Join-Path $bench 'mingw\x86_64-w64-mingw32\lib\libdelayimp.a')",'-C','link-arg=-m','-C','link-arg=i386pep')
if($Release){$args[0]='rustc';$args=@('rustc','--release','-p','mp-echo','--','-L',"native=$(Join-Path $bench 'extralib')",'-C','linker=rust-lld','-C','linker-flavor=ld.lld','-C','link-arg=-m','-C','link-arg=i386pep')}
& cargo @args
if($LASTEXITCODE){throw 'Echo 编译失败'}
$target=if($Release){'release'}else{'debug'}
Copy-Item "target\$target\mp-echo.exe" (Join-Path $base 'MP-Solo-Next\音趴-Echo.exe') -Force
Write-Host "已输出 MP-Solo-Next\音趴-Echo.exe ($target)"
