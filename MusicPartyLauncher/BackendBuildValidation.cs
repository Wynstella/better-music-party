using System.Text.Json;

namespace MusicPartyLauncher;

internal static class BackendBuildValidation
{
    public static void Validate(string directory)
    {
        var required = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "MusicParty.dll", "MusicParty.runtimeconfig.json", "MusicParty.deps.json",
            "MusicApiContract.dll", "NeteaseCloudMusicApi.dll", "QQMusicApi.dll", "BilibiliApi.dll"
        };
        var manifest = Path.Combine(directory, "MusicParty.deps.json");
        if (File.Exists(manifest))
        {
            using var json = JsonDocument.Parse(File.ReadAllText(manifest));
            foreach (var target in json.RootElement.GetProperty("targets").EnumerateObject())
            foreach (var library in target.Value.EnumerateObject())
            {
                if (!library.Value.TryGetProperty("runtime", out var runtime)) continue;
                foreach (var file in runtime.EnumerateObject())
                {
                    var name = Path.GetFileName(file.Name);
                    if (name != "_._") required.Add(name);
                }
            }
        }
        var missing = required.Where(name => !File.Exists(Path.Combine(directory, name))
            || new FileInfo(Path.Combine(directory, name)).Length == 0).ToArray();
        if (missing.Length > 0)
            throw new InvalidOperationException("后端构建不完整，缺少文件：" + string.Join("、", missing)
                + "。请重新打包完整后端；现有版本未被替换。");
    }
}
