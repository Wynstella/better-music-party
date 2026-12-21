using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace MusicParty.Audio;

// Core Audio exposes endpoint gain independently of mpv's per-player software gain.
internal sealed record EndpointState([property:System.Text.Json.Serialization.JsonIgnore] string Device,
    string Name, double Percent, bool Muted, bool Hardware, uint Step, uint Steps)
{
    public string Key => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
        System.Text.Encoding.UTF8.GetBytes(Device)))[..20];
    public bool Adjustable => Hardware && Steps > 1 && Name.Equals("DC04U", StringComparison.OrdinalIgnoreCase);
}

internal static class EndpointVolume
{
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDevices
    {
        void EnumAudioEndpoints(int flow, int mask, out nint unused);
        void GetDefaultAudioEndpoint(int flow, int role, out IEndpoint device);
        void GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IEndpoint device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IEndpoint
    {
        void Activate(ref Guid iid, uint context, nint arguments, [MarshalAs(UnmanagedType.IUnknown)] out object result);
        void OpenPropertyStore(int mode, out nint properties);
        void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetState(out uint state);
    }
    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IGain
    {
        void RegisterControlChangeNotify(nint callback);
        void UnregisterControlChangeNotify(nint callback);
        void GetChannelCount(out uint channels);
        void SetMasterVolumeLevel(float db, ref Guid context);
        void SetMasterVolumeLevelScalar(float value, ref Guid context);
        void GetMasterVolumeLevel(out float db);
        void GetMasterVolumeLevelScalar(out float value);
        void SetChannelVolumeLevel(uint channel, float db, ref Guid context);
        void SetChannelVolumeLevelScalar(uint channel, float value, ref Guid context);
        void GetChannelVolumeLevel(uint channel, out float db);
        void GetChannelVolumeLevelScalar(uint channel, out float value);
        void SetMute([MarshalAs(UnmanagedType.Bool)] bool muted, ref Guid context);
        void GetMute([MarshalAs(UnmanagedType.Bool)] out bool muted);
        void GetVolumeStepInfo(out uint step, out uint steps);
        void VolumeStepUp(ref Guid context);
        void VolumeStepDown(ref Guid context);
        void QueryHardwareSupport(out uint flags);
        void GetVolumeRange(out float minimum, out float maximum, out float increment);
    }

    private const string Prefix = "{0.0.0.00000000}.";
    internal static EndpointState? Read(string device) => Access(device, (id, name, volume) => Snapshot(id, name, volume));

    private static EndpointState Snapshot(string id, string name, IGain volume)
    {
        volume.GetMasterVolumeLevelScalar(out float value);
        volume.GetMute(out var muted);
        volume.QueryHardwareSupport(out var flags);
        volume.GetVolumeStepInfo(out var step, out var steps);
        return new(id, name, Math.Round(value * 100, 1), muted, (flags & 1) != 0, step, steps);
    }

    internal static bool CanStep(EndpointState current, string? key, uint? expected, int direction) =>
        current.Adjustable && current.Key == key && current.Step == expected && !current.Muted &&
        (direction == 1 ? current.Step + 1 < current.Steps : direction == -1 && current.Step > 0);

    // Never write an absolute value, restore saved gain or unmute on connect.
    internal static EndpointState? Step(string device, string? key, uint? expected, int direction) =>
        Access(device, (id, name, volume) =>
        {
            var current = Snapshot(id, name, volume);
            if (!CanStep(current, key, expected, direction)) return null;
            var context = new Guid("9011b435-72b0-4d41-8b22-48a559e115fa");
            if (direction == 1) volume.VolumeStepUp(ref context);
            else volume.VolumeStepDown(ref context);
            return Snapshot(id, name, volume);
        });

    internal static string? Normalize(string? device)
    {
        if (device == "auto") return device;
        if (device == null) return null;
        if (device.StartsWith("wasapi/", StringComparison.Ordinal)) device = device[7..];
        if (device.StartsWith(Prefix, StringComparison.Ordinal)) device = device[Prefix.Length..];
        return Guid.TryParse(device, out var guid) ? Prefix + guid.ToString("B") : null;
    }

    private static EndpointState? Access(string device, Func<string,string,IGain,EndpointState?> operation)
    {
        var id = Normalize(device);
        if (id == null || !OperatingSystem.IsWindows()) return null;
        IDevices? devices = null;
        IEndpoint? endpoint = null;
        object? gain = null;
        try
        {
            var type = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"))!;
            devices = (IDevices)Activator.CreateInstance(type)!;
            if (id == "auto") devices.GetDefaultAudioEndpoint(0, 1, out endpoint);
            else devices.GetDevice(id, out endpoint);
            endpoint.GetState(out var state);
            if ((state & 1) == 0) return null;
            endpoint.GetId(out var actual);
            if (!actual.StartsWith(Prefix, StringComparison.Ordinal) || !Guid.TryParse(actual[Prefix.Length..], out var guid)) return null;
            using var properties = Registry.LocalMachine.OpenSubKey(
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render\" + guid.ToString("B") + @"\Properties");
            string name = properties?.GetValue("{b3f8fa53-0004-438e-9003-51a46e139bfc},6") as string
                ?? properties?.GetValue("{a45c254e-df1c-4efd-8020-67d146a850e0},14") as string ?? "Windows 音频输出";
            var iid = typeof(IGain).GUID;
            endpoint.Activate(ref iid, 23, 0, out gain);
            return operation(actual, name, (IGain)gain);
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or IOException or UnauthorizedAccessException
            or ArgumentException or System.Security.SecurityException or InvalidOperationException) { return null; }
        finally
        {
            if (gain != null) Marshal.ReleaseComObject(gain);
            if (endpoint != null) Marshal.ReleaseComObject(endpoint);
            if (devices != null) Marshal.ReleaseComObject(devices);
        }
    }
}
