using Microsoft.AspNetCore.SignalR;
using MusicParty.Hub;
using MusicParty.MusicApi;

namespace MusicParty;

public record RoomEvent(string Id, long Sequence, string Kind, string UserId, string Name,
    DateTimeOffset SentAt, string? Content, string? SongId, string? SongName,
    string? SongCoverUrl = null, string[]? SongArtists = null, int Reactions=0);

public class RoomTimeline
{
    private readonly IHubContext<MusicHub> _hub;
    private readonly UserManager _users;
    private readonly object _gate = new();
    private readonly Queue<RoomEvent> _events = new();
    private long _sequence;
    private readonly Dictionary<string,HashSet<string>> reacted=new();
    public async Task React(string id,string user)
    {
        RoomEvent updated;
        lock(_gate)
        {
            var all=_events.ToArray();
            int i=Array.FindIndex(all,e=>e.Id==id&&e.Kind=="chat");if(i<0)return;
            if(!reacted.TryGetValue(id,out var people))reacted[id]=people=new();
            if(!people.Add(user))people.Remove(user);
            updated=all[i]=all[i] with {Reactions=people.Count};
            _events.Clear();foreach(var e in all)_events.Enqueue(e);
        }
        await _hub.Clients.All.SendAsync("RoomEvent",updated);
    }

    public RoomTimeline(IHubContext<MusicHub> hub, UserManager users) { _hub = hub; _users = users; }

    public RoomEvent[] Snapshot() { lock (_gate) return _events.ToArray(); }

    public async Task Publish(string kind, string userId, string? content = null, Music? song = null,
        CancellationToken cancellationToken = default)
    {
        RoomEvent entry;
        lock (_gate)
        {
            entry = new RoomEvent(Guid.NewGuid().ToString("N"), ++_sequence, kind, userId,
                _users.FindUserById(userId)?.Name ?? "访客", DateTimeOffset.UtcNow,
                content, song?.Id, song?.Name,
                kind == "order" ? song?.CoverUrl : null,
                kind == "order" ? song?.Artists : null);
            if (kind != "order")
            {
                _events.Enqueue(entry);
                while (_events.Count > 100) reacted.Remove(_events.Dequeue().Id);
            }
        }
        await _hub.Clients.All.SendAsync("RoomEvent", entry, cancellationToken);
    }
}
