namespace MusicParty.MusicApi;

public interface IMusicApi
{
    string ServiceName { get; }
    Task<bool> TrySetCredentialAsync(string cred);
    Task<Music> GetMusicByIdAsync(string id, CancellationToken cancellationToken = default);
    Task<IEnumerable<Music>> SearchMusicByNameAsync(string name);
    Task<PlayableMusic> GetPlayableMusicAsync(Music music, CancellationToken cancellationToken = default);
    Task<IEnumerable<MusicServiceUser>> SearchUserAsync(string keyword);
    Task<IEnumerable<PlayList>> GetUserPlayListAsync(string userIdentifier);
    Task<IEnumerable<Music>> GetMusicsByPlaylistAsync(string id, int offset = 0);
}
