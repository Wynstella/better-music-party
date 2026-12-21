using Microsoft.AspNetCore.SignalR;
using MusicParty.Hub;

namespace MusicParty;

public sealed class RoomMaintenance : BackgroundService
{
    private readonly MusicBroadcaster _room;
    private readonly IHubContext<MusicHub> _hub;
    private readonly ListeningTotals _totals;
    private readonly ILogger<RoomMaintenance> _logger;

    private readonly ListeningReports? _reports;
    public RoomMaintenance(MusicBroadcaster room, IHubContext<MusicHub> hub, ListeningTotals totals, ILogger<RoomMaintenance> logger, ListeningReports? reports = null)
    { _reports = reports; _room = room; _hub = hub; _totals = totals; _logger = logger; }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        long lastRevision = 0;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                SaveTotals(false);
                try
                {
                    var state = await _room.MaintainPlaybackHistory();
                    if (state.Revision == lastRevision) continue;
                    if (state.Entries.Length == 0)
                        await _hub.Clients.All.SendAsync("PlaybackHistoryChanged", state, stoppingToken);
                    lastRevision = state.Revision;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                { _logger.LogWarning("Playback history maintenance failed."); }
            }
        }
        finally { SaveTotals(); }
    }

    private void SaveTotals(bool force=true)
    {
        try { _totals.Save(); _reports?.Save(force); }
        catch (IOException) { _logger.LogWarning("Could not save listening totals."); }
        catch (UnauthorizedAccessException) { _logger.LogWarning("Could not save listening totals."); }
    }
}
