# 桌面宿主复测说明

在独立工作目录运行。使用 Windows x64、150% 缩放和 240 Hz 屏幕，需有 .NET 10、Windows GNU Rust 工具链、Node、Python 和 psutil。脚本默认使用本机 BetterMusicParty 音频助手安装目录里的 mpv，以及项目内 beta-3.1/web 与其配套 runtime。仅可用于隔离测试，网关使用虚拟房主，勿对外转发端口。

1. 将本目录绝对路径赋给 PowerShell 变量 $src。用 dotnet restore 恢复 dotnet/MpWeb.csproj，cargo fetch --locked 恢复 tauri/Cargo.toml。设置好本地工具链 PATH、CARGO_HOME、RUSTUP_HOME。
2. 运行 rebuild.ps1，每次在新的 rebuild-* 目录下创建产物。切换到该产物目录，用 dotnet build "$src/../RoomIntegration/RoomIntegration.csproj" -c Release -o ./room 构建测试服务。确认 target/release 同时有 WebView2Loader.dll。GNU 工具链最后链接 Tauri 时指定 rust-lld，避免本机默认链接结果启动失败。
3. 生成测试音频，启动网关，等待 room-ready 200。在同一目录的另一终端运行测试。若有旧 results.jsonl，请先归档。保持屏幕和窗口可见，勿手动干预。三组穿插执行，清理用户配置会改变首轮启动数据。

```powershell
ffmpeg -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=45" -ac 2 fixture.flac
node "$src/gateway.cjs"
# 另一终端
py -3 "$src/run.py" tauri:full cs:full rust:small cs:small tauri:small cs:full tauri:full tauri:small rust:small cs:small tauri:full cs:full cs:small tauri:small rust:small
py -3 -X utf8 "$src/summarize.py"
Invoke-RestMethod http://127.0.0.1:33671/finish
Start-Sleep -Seconds 2
py -3 "$src/offline.py"
```

轻量组的 HTML 由网关分发，原生组通过相同地址回报时间。两组网页均使用独立的 WebView2 用户目录。在 150% 以外的缩放下，需先调整两个宿主的客户区尺寸并同步修改汇总脚本的视口检查。全量编译需要单独计时，不与运行采样并行。
