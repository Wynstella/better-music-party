using System.Collections.Immutable;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;

namespace MusicParty;

public sealed class UserManager : BackgroundService
{
    private const string Netease = "NeteaseCloudMusic";
    private static readonly TimeSpan GuestLifetime = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan GuestSweepInterval = TimeSpan.FromMinutes(1);
    private readonly IHttpContextAccessor _accessor;
    private readonly IDataProtector _protector;
    private readonly ILogger<UserManager> _logger;
    private readonly TimeProvider _clock;
    private readonly string _statePath;
    private readonly string? _ownerNeteaseId;
    private readonly object _stateLock = new();
    private readonly Dictionary<string, UserSession> _users = new(StringComparer.Ordinal);
    // Keep statistics separate from browser sessions and authorization.
    private readonly Dictionary<string,string> _statOwners = new();
    private void RegisterStats(string id, string? account)
    {
        if (string.IsNullOrWhiteSpace(account)) return;
        if (!_statOwners.TryAdd(id, account) && !_statOwners.ContainsValue(account))
            _statOwners.Add(Guid.NewGuid().ToString("N"), account);
    }

    public string[] ListeningIds(string id)
    {
        lock (_stateLock)
        {
            var account = GetCommittedLogin(id)?.VerifiedAccountId;
            if (string.IsNullOrWhiteSpace(account))
                return new[] { _statOwners.ContainsKey(id) ? "guest:" + id : id };
            return _statOwners.Where(x => x.Value == account).Select(x => x.Key).ToArray();
        }
    }

    // This identity is only for presenting a participant roster. Connection IDs
    // remain the identity used by room actions, chat, permissions, and playback.
    public string ListeningGroup(string id)
    {
        lock (_stateLock)
        {
            var account = GetCommittedLogin(id)?.VerifiedAccountId;
            return string.IsNullOrWhiteSpace(account) ? "guest:" + id : "netease:" + account;
        }
    }

    private TaskCompletionSource<bool>? _pendingWrite;
    private TaskCompletionSource<bool>? _activeWrite;
    private DateTimeOffset _retryAfter;

    public UserManager(IHttpContextAccessor accessor, IDataProtectionProvider protectionProvider,
        ILogger<UserManager> logger, IConfiguration configuration, TimeProvider? clock = null)
    {
        _accessor = accessor;
        _protector = protectionProvider.CreateProtector("MusicParty.UserState.v1");
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
        _ownerNeteaseId = configuration["RoomOwnerNeteaseUserId"];
        var dataPath = configuration["DataPath"] ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MusicParty");
        _statePath = Path.Combine(dataPath, "users.dat");
        LoadState();
    }

    public IDisposable UseSession(string id)
    {
        lock (_stateLock)
        {
            if (!_users.TryGetValue(id, out var session))
            {
                var displayName = id.Length == 32 ? id[..8] : id;
                session = new UserSession(new User(id, displayName, ImmutableDictionary<string, string>.Empty));
                _users.Add(id, session);
            }
            session.ActiveUses++;
            return new SessionLease(this, session);
        }
    }

    private void ReleaseSession(UserSession session)
    {
        lock (_stateLock)
        {
            session.ActiveUses--;
            session.IdleSince = _clock.GetUtcNow();
        }
    }

    public async Task<string> SignInGuestAsync()
    {
        var context = _accessor.HttpContext!;
        var id = Guid.NewGuid().ToString("N");
        var principal = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim(ClaimTypes.Name, id) }, "Cookies"));
        await context.SignInAsync("Cookies", principal, new AuthenticationProperties
        {
            IsPersistent = true,
            AllowRefresh = true,
            ExpiresUtc = _clock.GetUtcNow().AddYears(10)
        });
        context.User = principal;
        return id;
    }

    public User? FindUserById(string id)
    {
        lock (_stateLock)
            return _users.GetValueOrDefault(id)?.Profile;
    }

    public Task RenameUserByIdAsync(string id, string name) => UpdateProfileAsync(id, user => user with { Name = name });

    public Task BindMusicApiServiceAsync(string id, string service, string identifier) => UpdateProfileAsync(id, user =>
        user with { MusicApiServiceBindings = user.MusicApiServiceBindings.SetItem(service, identifier) });

    private Task UpdateProfileAsync(string id, Func<User, User> update)
    {
        lock (_stateLock)
        {
            var session = _users[id];
            var updated = update(session.Profile);
            if (updated == session.Profile)
            {
                var write = _pendingWrite ?? _activeWrite;
                return write is null ? Task.CompletedTask : RequireSaveAsync(write.Task);
            }
            session.Profile = updated;
            session.Durable = true;
            return RequireSaveAsync(QueueWrite());
        }
    }

    public async Task<bool> SaveNeteaseLoginAsync(string id, string credential, string verifiedAccountId, string? name, long generation)
    {
        Task<bool> write;
        lock (_stateLock)
        {
            var session = _users[id];
            if (generation <= session.LastQrGeneration) return false;
            session.LastQrGeneration = generation;
            RegisterStats(id, verifiedAccountId);
            session.NeteaseCredential = new PersistedCredential(id, Netease, credential, verifiedAccountId);
            session.CredentialCommitted = false;
            session.Profile = session.Profile with
            {
                MusicApiServiceBindings = session.Profile.MusicApiServiceBindings.SetItem(Netease, verifiedAccountId),
                Name = string.IsNullOrWhiteSpace(name) ? session.Profile.Name : name
            };
            session.Durable = true;
            write = QueueWrite();
        }
        await RequireSaveAsync(write);
        return true;
    }

    public Task ExpireNeteaseLoginAsync(string id, string credential)
    {
        lock (_stateLock)
        {
            var session = _users.GetValueOrDefault(id);
            if (session?.NeteaseCredential?.Value != credential) return Task.CompletedTask;
            session.NeteaseCredential = null;
            session.CredentialCommitted = false;
            return RequireSaveAsync(QueueWrite());
        }
    }

    public string? GetNeteaseCredential(string userId)
    {
        lock (_stateLock)
            return GetCommittedLogin(userId)?.Value;
    }

    public bool IsRoomOwner(string? userId)
    {
        if (string.IsNullOrEmpty(_ownerNeteaseId) || userId is null) return false;
        lock (_stateLock)
            return GetCommittedLogin(userId)?.VerifiedAccountId == _ownerNeteaseId;
    }

    private PersistedCredential? GetCommittedLogin(string userId) =>
        _users.GetValueOrDefault(userId) is { CredentialCommitted: true } session ? session.NeteaseCredential : null;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(250));
        var nextSweep = _clock.GetUtcNow() + GuestSweepInterval;
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                var now = _clock.GetUtcNow();
                if (now >= nextSweep)
                {
                    ExpireGuests(now - GuestLifetime);
                    nextSweep = now + GuestSweepInterval;
                }
                await SavePendingAsync();
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
        finally { await SavePendingAsync(force: true); }
    }

    private void ExpireGuests(DateTimeOffset idleBefore)
    {
        lock (_stateLock)
        {
            var expired = _users.Where(item => !item.Value.Durable && item.Value.ActiveUses == 0 && item.Value.IdleSince <= idleBefore)
                .Select(item => item.Key).ToArray();
            foreach (var id in expired) _users.Remove(id);
        }
    }

    private void LoadState()
    {
        try
        {
            if (!File.Exists(_statePath)) return;
            var state = JsonSerializer.Deserialize<PersistedState>(_protector.Unprotect(File.ReadAllText(_statePath)));
            if (state is null) return;
            if (state.StatOwners is not null)
                foreach (var pair in state.StatOwners) _statOwners.Add(pair.Key, pair.Value);
            var logins = state.Credentials.Where(credential => credential.Service == Netease && !string.IsNullOrEmpty(credential.Value))
                .ToDictionary(credential => credential.UserId, StringComparer.Ordinal);
            foreach (var user in state.Users)
            {
                logins.TryGetValue(user.Id, out var login);
                var defaultName = user.Id.Length == 32 ? user.Id[..8] : user.Id;
                if (login is null && user.Name == defaultName && user.MusicApiServiceBindings.Count == 0)
                {
                    QueueWrite();
                    continue;
                }
                RegisterStats(user.Id, login?.VerifiedAccountId);
                _users[user.Id] = new UserSession(user) { Durable = true, NeteaseCredential = login, CredentialCommitted = login is not null };
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not restore saved MusicParty user state.");
        }
    }

    private Task<bool> QueueWrite() => (_pendingWrite ??= new(TaskCreationOptions.RunContinuationsAsynchronously)).Task;

    private static async Task RequireSaveAsync(Task<bool> pending)
    {
        if (!await pending) throw new IOException("Could not persist MusicParty user state.");
    }

    private async Task SavePendingAsync(bool force = false)
    {
        TaskCompletionSource<bool> batch;
        PersistedState state;
        lock (_stateLock)
        {
            if (_pendingWrite is null || (!force && _clock.GetUtcNow() < _retryAfter)) return;
            batch = _pendingWrite;
            _activeWrite = batch;
            _pendingWrite = null;
            state = new PersistedState(_users.Values.Where(session => session.Durable).Select(session => session.Profile).ToArray(),
                _users.Values.Select(session => session.NeteaseCredential).OfType<PersistedCredential>().ToArray(), new(_statOwners));
        }

        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_statePath)!);
            var protectedState = _protector.Protect(JsonSerializer.Serialize(state));
            var temporaryPath = _statePath + ".tmp";
            await File.WriteAllTextAsync(temporaryPath, protectedState);
            File.Move(temporaryPath, _statePath, true);
            lock (_stateLock)
            {
                foreach (var login in state.Credentials)
                {
                    var session = _users[login.UserId];
                    if (ReferenceEquals(session.NeteaseCredential, login)) session.CredentialCommitted = true;
                }
            }
            batch.TrySetResult(true);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Could not persist MusicParty user state.");
            lock (_stateLock)
            {
                _retryAfter = _clock.GetUtcNow().AddSeconds(5);
                if (!force) QueueWrite();
            }
            batch.TrySetResult(false);
        }
        finally
        {
            lock (_stateLock) _activeWrite = null;
        }
    }

    private sealed class UserSession
    {
        public UserSession(User profile) => Profile = profile;
        public User Profile;
        public PersistedCredential? NeteaseCredential;
        public bool CredentialCommitted;
        public DateTimeOffset IdleSince;
        public int ActiveUses;
        public bool Durable;
        public long LastQrGeneration;
    }

    private sealed class SessionLease : IDisposable
    {
        private UserManager? _owner;
        private readonly UserSession _session;

        public SessionLease(UserManager owner, UserSession session) { _owner = owner; _session = session; }

        public void Dispose() => Interlocked.Exchange(ref _owner, null)?.ReleaseSession(_session);
    }

    private sealed record PersistedState(User[] Users, PersistedCredential[] Credentials, Dictionary<string,string>? StatOwners = null);
    private sealed record PersistedCredential(string UserId, string Service, string Value, string? VerifiedAccountId = null, Guid? SyncConsent = null);
    private readonly HashSet<string> _savingSync = new();

    internal (string? Account,string[] Ids) DiaryIdentity(string id)
    {
        lock(_stateLock) return (GetCommittedLogin(id)?.VerifiedAccountId,ListeningIds(id));
    }

    internal (string? Account, Guid? Consent, string? Cookie) ListeningLogin(string id)
    {
        lock (_stateLock)
        {
            var login = GetCommittedLogin(id);
            return (login?.VerifiedAccountId, _savingSync.Contains(id) ? null : login?.SyncConsent, login?.Value);
        }
    }

    public async Task<bool> SetListeningSyncAsync(string id, string account, bool enabled)
    {
        PersistedCredential original, updated;
        Task<bool> write;
        lock (_stateLock)
        {
            if (string.IsNullOrWhiteSpace(account) || GetCommittedLogin(id) is not { } login ||
                login.VerifiedAccountId != account || _savingSync.Contains(id)) return false;
            if (login.SyncConsent.HasValue == enabled) return true;
            _savingSync.Add(id);
            original = login;
            updated = login with { SyncConsent = enabled ? Guid.NewGuid() : null };
            _users[id].NeteaseCredential = updated;
            write = QueueWrite();
        }
        var saved = await write;
        lock (_stateLock)
        {
            _savingSync.Remove(id);
            if (!ReferenceEquals(GetCommittedLogin(id), updated)) return false;
            if (!saved) _users[id].NeteaseCredential = original;
            return saved;
        }
    }
}
