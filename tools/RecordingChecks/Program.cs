using System.Diagnostics;
using System.Security.Cryptography;
using MusicParty;

if (args.Length != 1 && args.Length != 3) throw new ArgumentException("ffmpeg [read-only-library separate-data]");
var ffmpeg = Path.GetFullPath(args[0]);
if (!File.Exists(ffmpeg)) throw new FileNotFoundException("FFmpeg");
var manual = args.Length == 3;
var scratch = Directory.CreateTempSubdirectory("party-recording-checks-");
var folder = manual ? Path.GetFullPath(args[1]) : scratch.CreateSubdirectory("music").FullName;
var data = manual ? Path.GetFullPath(args[2]) : scratch.CreateSubdirectory("cache").FullName;
Directory.CreateDirectory(data);
try
{
    if (!manual)
    {
        // Music-like chords and percussion, encoded as FLAC and as a delayed, quieter MP3.
        MakeClip("a", 21);
        MakeClip("b", 129);
        Encode("a", "one.flac", "Signal", "anull");
        Encode("a", "two.mp3", "Signal", "adelay=634:all=1,volume=0.35");
        Encode("a", "typo.ogg", "Wrong name", "volume=0.7");
        Encode("b", "live.flac", "Signal (Live)", "anull");
        Encode("b", "silent.wav", "Silence", "volume=0");
    }
    var before = manual ? null : Hashes();
    using var index = new LibraryIndex(folder, data);
    while (index.Scanning) await Task.Delay(120);
    using var audit = new LibraryAudit(index, data, ffmpeg);
    if (!audit.Start()) throw new Exception("Expected first scan to start");
    if (audit.Start()) throw new Exception("Parallel run accepted");
    await Finish();
    var result = audit.Status;
    if (result.Phase != "done") throw new Exception(result.Error);
    Console.WriteLine($"files={result.Total} skipped={result.Skipped} reused={result.Reused} comparisons={result.Comparisons} pairs={result.Pairs.Length}");
    foreach (var kind in result.Pairs.GroupBy(p => p.Kind)) Console.WriteLine($"{kind.Key} {kind.Count()}");
    if (!manual)
    {
        foreach (var p in result.Pairs) Console.WriteLine($"{p.Kind} {p.Similarity} {p.Samples}");
        if (result.Pairs.Count(p => p.Kind == "same" && p.Samples == 2) != 1 ||
            result.Pairs.Count(p => p.Kind == "tags") != 2 || result.Pairs.Count(p=>p.Kind=="version")!=2 || result.Skipped != 1)
            throw new Exception("Expected matching, tag mismatch, different recording and silence");
        using var fresh = new LibraryAudit(index, data, ffmpeg);
        if (fresh.Status.Pairs.Length != result.Pairs.Length) throw new Exception("Restore failed");
        if (!before!.SequenceEqual(Hashes())) throw new Exception("Source changed");
    }
    for (int i=0; !audit.Start();i++) { if(i>50)throw new Exception("Stuck"); await Task.Delay(20); }
    await Finish();
    if (audit.Status.Reused < result.Total - result.Skipped) throw new Exception("Cache misses");
    Console.WriteLine($"PASS read-only comparison and reuse {audit.Status.Reused}");
    async Task Finish()
    {
        var watch = Stopwatch.StartNew();
        while (audit.Status.Phase is "reading" or "comparing")
        {
            if (watch.Elapsed.TotalMinutes > 30) throw new TimeoutException();
            await Task.Delay(100);
        }
    }
}
finally { scratch.Delete(true); }

string[] Hashes() => Directory.GetFiles(folder).OrderBy(f => f).Select(f=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(f)))).ToArray();

void MakeClip(string name, int seed)
{
    using var s = File.Create(Path.Combine(scratch.FullName,name+".pcm"));
    using var writer = new BinaryWriter(s);
    var rand = new Random(seed);
    for(int n = 0; n < 240; n++)
    {
        var f = 130 * Math.Pow(2,rand.Next(26)/12d);
        for (int i=0; i<8000; i++)
        {
            var t = i / 48000d;
            var tone = Math.Sin(2*Math.PI*f*t) + .4*Math.Sin(2*Math.PI*f*1.5*t) + .24*Math.Sin(2*Math.PI*f*3*t);
            var snare = (rand.NextDouble()-.5)*Math.Exp(-60*t);
            writer.Write((short)(12000*(tone*Math.Exp(-6*t)+snare)));
        }
    }
}

void Encode(string from,string name,string title,string filter)
{
    var start = new ProcessStartInfo(ffmpeg) { UseShellExecute=false, CreateNoWindow=true };
    foreach(var s in new[]{"-hide_banner","-v","error","-nostdin","-f","s16le","-ar","48000","-ac","1","-i",
        Path.Combine(scratch.FullName,from+".pcm"),"-af",filter,"-metadata","artist=Demo","-metadata","title="+title,"-metadata","album=Print",
        Path.Combine(folder,name)}) start.ArgumentList.Add(s);
    using var p = Process.Start(start)!;
    if(!p.WaitForExit(18000)||p.ExitCode!=0)throw new Exception("Test file encoding failed");
}
