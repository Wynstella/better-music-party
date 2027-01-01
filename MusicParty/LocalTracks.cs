using System.Buffers;
using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;

namespace MusicParty;

public sealed class LocalTracks : IMusicApi
{
    public const string Name = "LocalAudio";
    public const int MaxUploadMb = 300;
    public const long MaxUploadBytes = MaxUploadMb * 1024L * 1024;
    private const long StorageLimit = 2L * 1024 * 1024 * 1024;
    private const int MaxStoredTracks = 512;
    internal const int MaxLyricLength = 32_000;
    private static readonly Dictionary<string, string> Formats = new(StringComparer.Ordinal)
    {
        [".mp3"] = "audio/mpeg",
        [".flac"] = "audio/flac",
        [".wav"] = "audio/wav",
        [".m4a"] = "audio/mp4",
        [".ogg"] = "audio/ogg",
        [".opus"] = "audio/ogg"
    };

    private readonly string _root;
    private readonly NeteaseCloudMusicApi? _netease;
    private readonly ILogger<LocalTracks> _logger;
    private readonly SemaphoreSlim _upload = new(1, 1);

    public LocalTracks(string dataPath, NeteaseCloudMusicApi? netease, ILogger<LocalTracks> logger)
    {
        _root = Path.GetFullPath(Path.Combine(dataPath, "local-tracks"));
        _netease = netease;
        _logger = logger;
    }

    public string ServiceName => Name;
    public sealed record StoredTrack(Music Music, string Extension, string? CoverType, long Duration,
        string Lyrics, string TranslatedLyrics, string WordLyrics, string RomanLyrics = "");

    public async Task<bool> TryEnqueueAsync(Stream body, string filename, string? lyrics, string userId, MusicBroadcaster room,
        CancellationToken cancellationToken, LibraryIndex.Track? indexed=null,LyricCare.Candidate? rich=null, Music? matchedSong=null)
    {
        var extension = Path.GetExtension(filename).ToLowerInvariant();
        if (!Formats.ContainsKey(extension))
            throw new InvalidDataException("请选择 MP3、FLAC、WAV、M4A、OGG 或 Opus 音频。");
        if (!_upload.Wait(0)) return false;
        var id = Guid.NewGuid().ToString("N");
        var folder = Folder(id);
        var queued = false;
        try
        {
            Directory.CreateDirectory(folder);
            var audio = Path.Combine(folder, "audio" + extension);
            await using (var output = new FileStream(audio, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                bufferSize: 64 * 1024, useAsync: true))
                await CopyAudioAsync(body, output, cancellationToken);

            var entry = await ReadTagsAsync(audio, filename, id, extension, cancellationToken);
            if(indexed!=null)entry=entry with{Music=entry.Music with{Name=indexed.Name,Artists=indexed.Artists,Album=indexed.Album}};
            if (matchedSong is not null)
            {
                entry = entry with
                {
                    Music = entry.Music with
                    {
                        Name = matchedSong.Name,
                        Artists = matchedSong.Artists,
                        Album = matchedSong.Album.Length > 0 ? matchedSong.Album : entry.Music.Album,
                        CoverUrl = matchedSong.CoverUrl ?? entry.Music.CoverUrl,
                        ArtistRefs = matchedSong.ArtistRefs,
                        AlbumId = matchedSong.AlbumId,
                        MatchedNeteaseId = matchedSong.Id,
                    }
                };
            }
            if (indexed?.Extra is {} extra)
            {
                if (entry.CoverType is null && extra.ArtFile is {} art && File.Exists(art))
                {
                    var bytes = await File.ReadAllBytesAsync(art,cancellationToken);
                    if(bytes.Length is > 8 and <= 3145728)
                    {
                        await File.WriteAllBytesAsync(Path.Combine(folder,"cover"),bytes,cancellationToken);
                        entry=entry with { CoverType=bytes[0]==137?"image/png":"image/jpeg",
                            Music=entry.Music with { CoverUrl=$"/api/local-tracks/{id}/cover" } };
                    }
                }
                if (lyrics is null && string.IsNullOrWhiteSpace(entry.Lyrics) && extra.Text is {} text)
                    entry=entry with { Lyrics=LimitLyrics(text.Original), TranslatedLyrics=LimitLyrics(text.Translated),
                        WordLyrics=LimitLyrics(text.WordByWord), RomanLyrics=LimitLyrics(text.Roman) };
            }
            if(rich!=null)entry=entry with{Lyrics=LimitLyrics(rich.Original),TranslatedLyrics=LimitLyrics(rich.Translated),RomanLyrics=LimitLyrics(rich.Roman),WordLyrics=LimitLyrics(rich.WordByWord)};
            else if (lyrics is not null) entry=entry with { Lyrics=lyrics };
            else if (indexed==null)
                entry=await MatchCatalogAsync(entry,cancellationToken);
            await using (var stream = System.IO.File.Create(Path.Combine(folder, "track.json")))
                await JsonSerializer.SerializeAsync(stream, entry, cancellationToken: cancellationToken);
            ReclaimSpace(id, room.LocalTrackIdsInUse());
            await room.EnqueueMusic(_ => Task.FromResult(entry.Music with { DurationMs = entry.Duration }), Name, userId, cancellationToken, indexed?.Id);
            queued = true;
            return true;
        }
        finally
        {
            if (!queued) TryDelete(folder);
            _upload.Release();
        }
    }

    private static async Task CopyAudioAsync(Stream input, Stream output, CancellationToken cancellationToken)
    {
        var buffer = ArrayPool<byte>.Shared.Rent(64 * 1024);
        long length = 0;
        try
        {
            int read;
            while ((read = await input.ReadAsync(buffer.AsMemory(), cancellationToken)) != 0)
            {
                length += read;
                if (length > MaxUploadBytes) throw new BadHttpRequestException("Audio file is too large.", 413);
                await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
            }
            if (length == 0) throw new InvalidDataException("音频文件为空。");
        }
        finally { ArrayPool<byte>.Shared.Return(buffer); }
    }

    private async Task<StoredTrack> ReadTagsAsync(string audio, string filename, string id, string extension,
        CancellationToken cancellationToken)
    {
        using var tagged = OpenTags(audio);
        var properties = tagged.Properties;
        if (properties is null || (properties.MediaTypes & TagLib.MediaTypes.Audio) == 0
            || (properties.MediaTypes & TagLib.MediaTypes.Video) != 0 || properties.Duration <= TimeSpan.Zero)
            throw new InvalidDataException("无法读取音频或播放时长，请检查文件格式。");

        var tag = tagged.Tag;
        var title = CleanTag(tag.Title, 200);
        var performers = tag.Performers.Any(artist => !string.IsNullOrWhiteSpace(artist)) ? tag.Performers : tag.AlbumArtists;
        var artists = performers.Select(artist => CleanTag(artist, 100)).Where(artist => artist.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase).Take(12).ToArray();
        var waveInfo = extension == ".wav" ? tagged.GetTag(TagLib.TagTypes.RiffInfo, false) as TagLib.Riff.InfoTag : null;
        var album = CleanTag(tag.Album ?? waveInfo?.GetValuesAsStrings("IPRD").FirstOrDefault(), 200);
        var coverType = await SaveCoverAsync(tag.Pictures, id, cancellationToken);
        var music = new Music(id, title.Length > 0 ? title : CleanTag(Path.GetFileNameWithoutExtension(filename), 200), artists,
            coverType is null ? null : $"/api/local-tracks/{id}/cover") { Album = album };
        return new StoredTrack(music, extension, coverType, DurationMilliseconds(tagged, audio),
            LimitLyrics(tag.Lyrics), "", "");
    }

    private static long DurationMilliseconds(TagLib.File tag, string path)
    {
        var duration = (long)tag.Properties.Duration.TotalMilliseconds;
        if (tag is not TagLib.Mpeg.AudioFile || tag.InvariantStartPosition < 0) return duration;
        var mpeg = tag.Properties.Codecs.OfType<TagLib.Mpeg.AudioHeader>().FirstOrDefault();
        if (mpeg.AudioLayer != 3 || mpeg.AudioSampleRate <= 0 || mpeg.XingHeader.TotalFrames > 0
            || mpeg.VBRIHeader.TotalFrames > 0) return duration;

        // Some constant-bitrate MP3 encoders write an Info header instead of Xing.
        // Use its frame count when available, since estimating from the first frame's bitrate can drift.
        using var stream = System.IO.File.OpenRead(path);
        stream.Position = tag.InvariantStartPosition + TagLib.Mpeg.XingHeader.XingHeaderOffset(mpeg.Version, mpeg.ChannelMode);
        Span<byte> header = stackalloc byte[12];
        if (stream.ReadAtLeast(header, header.Length, throwOnEndOfStream: false) != header.Length
            || !header[..4].SequenceEqual(Encoding.ASCII.GetBytes("Info")) || (header[7] & 1) == 0)
            return duration;
        var frames = BinaryPrimitives.ReadUInt32BigEndian(header[8..]);
        var samplesPerFrame = mpeg.Version == TagLib.Mpeg.Version.Version1 ? 1152 : 576;
        var exactDuration = (long)frames * samplesPerFrame * 1000 / mpeg.AudioSampleRate;
        return exactDuration > 0 && Math.Abs(exactDuration - duration) <= Math.Max(1500L, duration / 4)
            ? exactDuration : duration;
    }

    private static TagLib.File OpenTags(string audio)
    {
        try { return TagLib.File.Create(audio); }
        catch (Exception ex) when (ex is TagLib.CorruptFileException or TagLib.UnsupportedFormatException
            or ArgumentException or OverflowException or EndOfStreamException or IndexOutOfRangeException)
        { throw new InvalidDataException("无法读取音频，请检查文件是否损坏。"); }
    }

    private async Task<string?> SaveCoverAsync(TagLib.IPicture[] pictures, string id, CancellationToken cancellationToken)
    {
        foreach (var picture in pictures.OrderBy(picture => picture.Type != TagLib.PictureType.FrontCover))
        {
            if (picture.Data.Count is < 8 or > 3 * 1024 * 1024) continue;
            var bytes = picture.Data.Data;
            string? type = bytes.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) ? "image/png"
                : bytes[0] == 255 && bytes[1] == 216 && bytes[2] == 255 ? "image/jpeg" : null;
            if (type is null) continue;
            await System.IO.File.WriteAllBytesAsync(Path.Combine(Folder(id), "cover"), bytes, cancellationToken);
            return type;
        }
        return null;
    }

    private async Task<StoredTrack> MatchCatalogAsync(StoredTrack entry, CancellationToken cancellationToken)
    {
        var original = entry.Music;
        if (_netease is null || original.Name.Length == 0 || original.Artists.Length == 0) return entry;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(3));
        var token = timeout.Token;
        try
        {
            var keyword = CleanTag($"{original.Name} {original.Artists[0]}", 180);
            var (songs, _) = await _netease.SearchSongsAsync(keyword, 0, token);
            var title = MatchKey(original.Name);
            var artists = original.Artists.Select(MatchKey).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var artistAliases = artists.Select(WithoutOfficialSuffix).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var album = MatchKey(original.Album);
            var candidates = songs.Where(song => song.Duration > 0 && title.Equals(MatchKey(song.Name), StringComparison.OrdinalIgnoreCase))
                .Select(song => (Song: song, SameAlbum: album.Length > 0 && album.Equals(MatchKey(song.Album), StringComparison.OrdinalIgnoreCase),
                    Delta: Math.Abs(song.Duration - entry.Duration)))
                .Where(candidate => candidate.Delta <= (candidate.SameAlbum ? 5000 : 2000)
                    && candidate.Song.Artists.Select(MatchKey).Any(artist => artists.Contains(artist)
                        || (candidate.SameAlbum && artistAliases.Contains(WithoutOfficialSuffix(artist)))))
                .DistinctBy(candidate => candidate.Song.Id)
                .OrderByDescending(candidate => candidate.SameAlbum).ThenBy(candidate => candidate.Delta).Take(2).ToArray();
            if (candidates.Length == 0 || (candidates.Length == 2
                && candidates[0].SameAlbum == candidates[1].SameAlbum && candidates[1].Delta - candidates[0].Delta < 500))
                return entry;

            var match = candidates[0].Song;
            entry = entry with { Music = original with
            {
                // A confirmed catalog match is the source of truth for
                // playback metadata. The audio file itself remains local.
                CoverUrl = match.CoverUrl ?? original.CoverUrl,
                Artists = match.Artists.Length > 0 ? match.Artists : original.Artists,
                ArtistRefs = match.ArtistRefs,
                AlbumId = match.AlbumId,
                Album = CleanTag(match.Album, 200),
                MatchedNeteaseId = match.Id
            } };
            var lyrics = await _netease.GetLyricsAsync(match.Id, token);
            return entry with
            {
                Lyrics = lyrics.Original.Length > 0 ? LimitLyrics(lyrics.Original) : entry.Lyrics,
                TranslatedLyrics = LimitLyrics(lyrics.Translated),
                RomanLyrics = LimitLyrics(lyrics.Roman),
                WordLyrics = LimitLyrics(lyrics.WordByWord)
            };
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested
            && ex is OperationCanceledException or HttpRequestException or JsonException or InvalidOperationException or ArgumentException)
        {
            return entry;
        }
    }

    private void ReclaimSpace(string newId, HashSet<string> inUse)
    {
        var folders = new DirectoryInfo(_root).EnumerateDirectories()
            .Where(folder => Guid.TryParseExact(folder.Name, "N", out _) && !folder.Attributes.HasFlag(FileAttributes.ReparsePoint))
            .Select(folder => (Folder: folder, Bytes: folder.EnumerateFiles().Sum(file => file.Length)))
            .OrderBy(entry => entry.Folder.CreationTimeUtc).ToArray();
        var used = folders.Sum(entry => entry.Bytes);
        var count = folders.Length;
        foreach (var entry in folders)
        {
            if (used <= StorageLimit && count <= MaxStoredTracks) return;
            if (entry.Folder.Name == newId || inUse.Contains(entry.Folder.Name) || !TryDelete(entry.Folder.FullName)) continue;
            used -= entry.Bytes;
            count--;
        }
        if (used > StorageLimit || count > MaxStoredTracks)
            throw new InvalidDataException("房间的本地歌曲空间已满，请等部分歌曲播放完再试。");
    }

    private bool TryDelete(string folder)
    {
        if (!Directory.Exists(folder)) return true;
        try { Directory.Delete(folder, recursive: true); return true; }
        catch (IOException) { _logger.LogWarning("Could not remove a local track from room storage."); }
        catch (UnauthorizedAccessException) { _logger.LogWarning("Could not remove a local track from room storage."); }
        return false;
    }

    private string Folder(string id) => Guid.TryParseExact(id, "N", out var guid)
        ? Path.Combine(_root, guid.ToString("N")) : throw new FileNotFoundException();
    private static string CleanTag(string? s, int length) =>
        string.Concat((s ?? "").Take(length).Select(c => char.IsControl(c) ? ' ' : c)).Trim();
    private static string LimitLyrics(string? lyrics) => (lyrics ?? "")[..Math.Min(lyrics?.Length ?? 0, MaxLyricLength)];
    private static string MatchKey(string text) => string.Join(" ", text.Normalize(NormalizationForm.FormKC)
        .Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
    private static string WithoutOfficialSuffix(string artist) =>
        artist.Length > "Official".Length && artist.EndsWith("Official", StringComparison.OrdinalIgnoreCase)
            ? artist[..^"Official".Length].TrimEnd() : artist;

    public async Task<StoredTrack> ReadAsync(string id, CancellationToken cancellationToken)
    {
        await using var stream = System.IO.File.OpenRead(Path.Combine(Folder(id), "track.json"));
        return await JsonSerializer.DeserializeAsync<StoredTrack>(stream, cancellationToken: cancellationToken)
            ?? throw new FileNotFoundException();
    }

    public (Stream Stream, string ContentType) OpenMedia(StoredTrack entry, bool cover)
    {
        var type = cover ? entry.CoverType : Formats.GetValueOrDefault(entry.Extension);
        if (type is null) throw new FileNotFoundException();
        var file = Path.Combine(Folder(entry.Music.Id), cover ? "cover" : "audio" + entry.Extension);
        return (new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete,
            bufferSize: 64 * 1024, useAsync: true), type);
    }

    private static string PlaybackUrl(string id, string playbackId) => $"/api/local-tracks/{id}/audio/{playbackId}";

    public async Task<Music> GetMusicByIdAsync(string id, CancellationToken cancellationToken = default) =>
        (await ReadAsync(id, cancellationToken)).Music;

    public async Task<PlayableMusic> GetPlayableMusicAsync(Music music, CancellationToken cancellationToken = default)
    {
        var entry = await ReadAsync(music.Id, cancellationToken);
        var playback = new PlayableMusic(entry.Music)
        {
            Length = entry.Duration,
            Lyrics = entry.Lyrics,
            TranslatedLyrics = entry.TranslatedLyrics,
            WordLyrics = entry.WordLyrics,
            RomanLyrics = entry.RomanLyrics ?? "",
            ServiceName = Name,
            Quality = "local"
        };
        return playback with { Url = PlaybackUrl(music.Id, playback.PlaybackId) };
    }

    Task<bool> IMusicApi.TrySetCredentialAsync(string credential) => throw new NotSupportedException();
    Task<IEnumerable<Music>> IMusicApi.SearchMusicByNameAsync(string name) => throw new NotSupportedException();
    Task<IEnumerable<MusicServiceUser>> IMusicApi.SearchUserAsync(string keyword) => throw new NotSupportedException();
    Task<IEnumerable<PlayList>> IMusicApi.GetUserPlayListAsync(string userIdentifier) => throw new NotSupportedException();
    Task<IEnumerable<Music>> IMusicApi.GetMusicsByPlaylistAsync(string id, int offset) => throw new NotSupportedException();
}
