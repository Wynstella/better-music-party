using System.Collections.Immutable;

namespace MusicParty;

public record User(string Id, string Name, ImmutableDictionary<string, string> MusicApiServiceBindings);
