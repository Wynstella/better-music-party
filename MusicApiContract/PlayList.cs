namespace MusicParty.MusicApi;

public record PlayList(string Id, string Name, string? CoverUrl = null, int TrackCount = 0);