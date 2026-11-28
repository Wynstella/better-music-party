using MusicPartyLauncher;

var root = Path.Combine(Path.GetTempPath(), "MusicParty-build-check-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(root);
try
{
    var required = new[] { "MusicParty.dll", "MusicParty.runtimeconfig.json", "MusicApiContract.dll", "NeteaseCloudMusicApi.dll", "QQMusicApi.dll", "BilibiliApi.dll", "ThirdParty.dll" };
    File.WriteAllText(Path.Combine(root, "MusicParty.deps.json"), """
        {"targets":{"net6.0":{"test/1":{"runtime":{"lib/net6.0/ThirdParty.dll":{}}}}}}
        """);
    foreach (var name in required) File.WriteAllText(Path.Combine(root, name), "fixture");
    BackendBuildValidation.Validate(root);
    Console.WriteLine("PASS Complete build accepted");
    foreach (var name in required)
    {
        var file = Path.Combine(root, name);
        File.Move(file, file + ".held");
        try { BackendBuildValidation.Validate(root); throw new Exception("Missing file accepted: " + name); }
        catch (InvalidOperationException ex) when (ex.Message.Contains(name)) { }
        File.Move(file + ".held", file);
    }
    Console.WriteLine("PASS Missing project and third-party dependencies rejected");
    File.WriteAllText(Path.Combine(root, "MusicApiContract.dll"), "");
    try { BackendBuildValidation.Validate(root); throw new Exception("Empty DLL accepted"); }
    catch (InvalidOperationException ex) when (ex.Message.Contains("MusicApiContract.dll")) { }
    Console.WriteLine("PASS Empty dependency rejected");
    if (args.Length > 0) { BackendBuildValidation.Validate(args[0]); Console.WriteLine("PASS Installed backend dependencies complete"); }
}
finally { Directory.Delete(root, true); }
