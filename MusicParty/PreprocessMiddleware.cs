using Microsoft.AspNetCore.Authorization;

namespace MusicParty;

[AttributeUsage(AttributeTargets.Method)]
internal sealed class IssueGuestIdentityAttribute : Attribute { }

public class PreprocessMiddleware
{
    private readonly RequestDelegate _next;
    private readonly UserManager _userManager;

    public PreprocessMiddleware(RequestDelegate next, UserManager userManager)
    {
        _next = next;
        _userManager = userManager;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        var endpoint = context.GetEndpoint();
        var id = context.User.Identity is { IsAuthenticated: true } identity ? identity.Name : null;
        if (string.IsNullOrEmpty(id) && endpoint?.Metadata.GetMetadata<IssueGuestIdentityAttribute>() is not null)
            id = await _userManager.SignInGuestAsync();

        using var session = !string.IsNullOrEmpty(id) && endpoint?.Metadata.GetMetadata<IAuthorizeData>() is not null
            ? _userManager.UseSession(id) : null;
        await _next(context);
    }
}

public static class PreprocessMiddlewareExtension
{
    public static IApplicationBuilder UsePreprocess(this IApplicationBuilder builder) =>
        builder.UseMiddleware<PreprocessMiddleware>();
}
