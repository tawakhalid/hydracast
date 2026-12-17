import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import type { AudioApp, AudioDevice } from '@shared/studio'

/**
 * Lists the PC's output devices and captures what one of them is playing.
 *
 * Chromium can record "system audio", but only ever the default output, and a
 * streamer who routes the game, music and voice chat to separate devices needs
 * to pick which of them go out. WASAPI will loop back any output device, so -
 * as with fullscreen detection - this asks PowerShell rather than ship a
 * compiled addon for a handful of COM calls.
 *
 * It also captures a single program: Windows 10 2004 and later will loop back
 * just one process and the processes it started, which is how a streamer puts
 * Discord, Spotify or the game on a strip of its own. Such a capture is named
 * by an id the device list never holds:
 *
 * - `app:<program>.exe` - whichever copy of that program is playing sound.
 * - `window:<handle>` - the program that owns a window; Game capture's.
 *
 * In capture mode the helper writes interleaved stereo float32 to stdout at
 * the device's own rate, which it reports on stderr first as "rate=48000". A
 * device with nothing playing sends nothing at all. A program's capture ends
 * when the program does, with the reason on stderr.
 */
const SCRIPT = `param([string]$Mode = 'list', [string]$Device = '', [int]$Parent = 0)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Collections.Generic;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class HydraAudio {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(int index, out IMMDevice device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr activation, [MarshalAs(UnmanagedType.IUnknown)] out object face);
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  }
  [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public int pid; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] struct PROPVARIANT { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetAt(int index, out PROPERTYKEY key);
    [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
  }
  [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioClient {
    [PreserveSig] int Initialize(int share, int flags, long duration, long period, IntPtr format, IntPtr session);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint frames);
    [PreserveSig] int IsFormatSupported(int share, IntPtr format, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long def, out long min);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr handle);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object face);
  }
  [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioCaptureClient {
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out long position, out long qpc);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
  }
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT value);

  // ---- audio sessions: which programs have sound open, and which are playing

  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl(IntPtr session, int flags, out IntPtr control);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr session, int flags, out IntPtr volume);
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
  }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
  }
  // Only as far down the table as GetProcessId; nothing past it is called.
  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName(out IntPtr name);
    [PreserveSig] int SetDisplayName(IntPtr name, IntPtr context);
    [PreserveSig] int GetIconPath(out IntPtr path);
    [PreserveSig] int SetIconPath(IntPtr path, IntPtr context);
    [PreserveSig] int GetGroupingParam(out Guid group);
    [PreserveSig] int SetGroupingParam(IntPtr group, IntPtr context);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
    [PreserveSig] int GetSessionIdentifier(out IntPtr id);
    [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
    [PreserveSig] int GetProcessId(out uint pid);
  }

  // ---- process loopback: one program's sound

  [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IActivateAudioInterfaceAsyncOperation {
    [PreserveSig] int GetActivateResult(out int result, [MarshalAs(UnmanagedType.IUnknown)] out object face);
  }
  [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IActivateAudioInterfaceCompletionHandler {
    [PreserveSig] int ActivateCompleted(IActivateAudioInterfaceAsyncOperation operation);
  }
  // Windows calls back on a thread of its own, and refuses a handler that is not agile.
  [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAgileObject { }
  public class Activation : IActivateAudioInterfaceCompletionHandler, IAgileObject {
    public readonly ManualResetEvent Done = new ManualResetEvent(false);
    public int Result = -1;
    public object Face;
    public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation operation) {
      int hr; object face;
      int got = operation.GetActivateResult(out hr, out face);
      Result = got < 0 ? got : hr;
      Face = face;
      Done.Set();
      return 0;
    }
  }
  [DllImport("Mmdevapi.dll", ExactSpelling = true)]
  static extern int ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid iid, IntPtr parameters, IActivateAudioInterfaceCompletionHandler handler, out IActivateAudioInterfaceAsyncOperation operation);

  // ---- processes and windows

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32 {
    public uint size; public uint usage; public uint pid; public IntPtr heap; public uint module;
    public uint threads; public uint parent; public int priority; public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe;
  }
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32 entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32 entry);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern bool QueryFullProcessImageNameW(IntPtr h, uint flags, StringBuilder name, ref uint size);
  delegate bool WindowProc(IntPtr h, IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowProc proc, IntPtr param);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int index);
  [DllImport("user32.dll")] static extern int GetWindowTextLengthW(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern int GetWindowTextW(IntPtr h, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  static void Check(int hr, string what) { if (hr < 0) throw new Exception(what + " failed (0x" + hr.ToString("X8") + ")"); }

  static string NameOf(IMMDevice device) {
    IPropertyStore store;
    if (device.OpenPropertyStore(0, out store) < 0) return "";
    PROPERTYKEY key = new PROPERTYKEY();
    key.fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0");
    key.pid = 14;
    PROPVARIANT value;
    if (store.GetValue(ref key, out value) < 0) return "";
    string name = value.vt == 31 ? Marshal.PtrToStringUni(value.p) : "";
    PropVariantClear(ref value);
    return name ?? "";
  }

  // One line per active output device: id, tab, 1 when it is the default, tab, name.
  public static string List() {
    IMMDeviceEnumerator all = (IMMDeviceEnumerator)new Enumerator();
    string fallback = "";
    IMMDevice def;
    if (all.GetDefaultAudioEndpoint(0, 0, out def) >= 0 && def != null) def.GetId(out fallback);
    IMMDeviceCollection devices;
    Check(all.EnumAudioEndpoints(0, 1, out devices), "Listing output devices");
    int count; devices.GetCount(out count);
    StringBuilder text = new StringBuilder();
    for (int i = 0; i < count; i++) {
      IMMDevice device; if (devices.Item(i, out device) < 0) continue;
      string id; device.GetId(out id);
      string name = NameOf(device).Replace("\\t", " ").Replace("\\r", " ").Replace("\\n", " ");
      text.Append(id).Append("\\t").Append(id == fallback ? "1" : "0").Append("\\t").Append(name).Append("\\n");
    }
    return text.ToString();
  }

  static bool Alive(int pid) {
    if (pid <= 0) return true;
    try { return !Process.GetProcessById(pid).HasExited; } catch { return false; }
  }

  class Proc { public uint Pid; public uint Parent; public string Exe; }

  // Every process, by id. A snapshot names a process without opening it, so
  // a game running elevated or behind anti-cheat is listed like any other.
  static Dictionary<uint, Proc> Processes() {
    Dictionary<uint, Proc> all = new Dictionary<uint, Proc>();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return all;
    try {
      PROCESSENTRY32 entry = new PROCESSENTRY32();
      entry.size = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (Process32FirstW(snap, ref entry)) {
        do {
          Proc p = new Proc();
          p.Pid = entry.pid; p.Parent = entry.parent; p.Exe = entry.exe ?? "";
          all[p.Pid] = p;
        } while (Process32NextW(snap, ref entry));
      }
    } finally { CloseHandle(snap); }
    return all;
  }

  // The first of a run of processes of one program: a browser's or Discord's
  // sound is played by a child, and capturing the first takes in them all.
  static uint RootOf(Dictionary<uint, Proc> all, uint pid) {
    Proc at;
    if (!all.TryGetValue(pid, out at)) return pid;
    for (int guard = 0; guard < 64; guard++) {
      Proc up;
      if (at.Parent == 0 || at.Parent == at.Pid || !all.TryGetValue(at.Parent, out up)) break;
      if (!string.Equals(up.Exe, at.Exe, StringComparison.OrdinalIgnoreCase)) break;
      at = up;
    }
    return at.Pid;
  }

  // Process id -> 2 while it is playing, 1 when it has sound open but is quiet.
  static Dictionary<uint, int> Sessions() {
    Dictionary<uint, int> found = new Dictionary<uint, int>();
    IMMDeviceEnumerator all = (IMMDeviceEnumerator)new Enumerator();
    IMMDeviceCollection devices;
    if (all.EnumAudioEndpoints(0, 1, out devices) < 0) return found;
    int count; devices.GetCount(out count);
    Guid iid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
    for (int i = 0; i < count; i++) {
      try {
        IMMDevice device; if (devices.Item(i, out device) < 0) continue;
        object face; if (device.Activate(ref iid, 23, IntPtr.Zero, out face) < 0) continue;
        IAudioSessionEnumerator sessions;
        if (((IAudioSessionManager2)face).GetSessionEnumerator(out sessions) < 0) continue;
        int n; sessions.GetCount(out n);
        for (int j = 0; j < n; j++) {
          object raw; if (sessions.GetSession(j, out raw) < 0) continue;
          IAudioSessionControl2 control = raw as IAudioSessionControl2;
          if (control == null) continue;
          uint pid; int state;
          if (control.GetProcessId(out pid) < 0 || pid == 0) continue;
          if (control.GetState(out state) < 0) state = 0;
          int now = state == 1 ? 2 : 1;
          int was;
          found[pid] = found.TryGetValue(pid, out was) ? Math.Max(was, now) : now;
        }
      } catch { }
    }
    return found;
  }

  // The product's own name, from its version info: "Discord", not "Discord.exe".
  static string Describe(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return "";
    try {
      StringBuilder path = new StringBuilder(1024);
      uint size = 1024;
      if (!QueryFullProcessImageNameW(p, 0, path, ref size)) return "";
      FileVersionInfo v = FileVersionInfo.GetVersionInfo(path.ToString());
      return (v.FileDescription ?? "").Trim();
    } catch { return ""; } finally { CloseHandle(p); }
  }

  static string Clean(string s) {
    return (s ?? "").Replace("\\t", " ").Replace("\\r", " ").Replace("\\n", " ").Trim();
  }

  // Parts of Windows itself, which have windows or sound but nothing to stream.
  static readonly string[] Shell = {
    "explorer.exe", "applicationframehost.exe", "textinputhost.exe", "shellexperiencehost.exe",
    "searchhost.exe", "startmenuexperiencehost.exe", "systemsettings.exe", "lockapp.exe",
    "audiodg.exe", "svchost.exe", "dwm.exe", "csrss.exe", "powershell.exe", "conhost.exe"
  };

  // One line per program with a window or with sound open: program, tab,
  // 2 playing / 1 has sound open / 0 window only, tab, name.
  public static string Apps(int self) {
    Dictionary<uint, Proc> all = Processes();
    Proc me;
    string mine = all.TryGetValue((uint)self, out me) ? me.Exe : "";
    Dictionary<string, int> state = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
    Dictionary<string, uint> pids = new Dictionary<string, uint>(StringComparer.OrdinalIgnoreCase);
    Dictionary<string, string> titles = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    foreach (KeyValuePair<uint, int> s in Sessions()) {
      Proc p;
      if (!all.TryGetValue(s.Key, out p) || p.Exe.Length == 0) continue;
      int was;
      state[p.Exe] = state.TryGetValue(p.Exe, out was) ? Math.Max(was, s.Value) : s.Value;
      if (!pids.ContainsKey(p.Exe)) pids[p.Exe] = p.Pid;
    }
    WindowProc each = delegate (IntPtr h, IntPtr unused) {
      // Top-level windows on the taskbar: visible, unowned, not tool windows.
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      if ((GetWindowLongW(h, -20) & 0x80) != 0) return true;
      int length = GetWindowTextLengthW(h);
      if (length == 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      Proc p;
      if (!all.TryGetValue(pid, out p) || p.Exe.Length == 0) return true;
      if (!state.ContainsKey(p.Exe)) state[p.Exe] = 0;
      if (!pids.ContainsKey(p.Exe)) pids[p.Exe] = pid;
      if (!titles.ContainsKey(p.Exe)) {
        StringBuilder title = new StringBuilder(length + 1);
        GetWindowTextW(h, title, length + 1);
        titles[p.Exe] = title.ToString();
      }
      return true;
    };
    EnumWindows(each, IntPtr.Zero);
    GC.KeepAlive(each);

    StringBuilder text = new StringBuilder();
    foreach (KeyValuePair<string, int> app in state) {
      string exe = app.Key;
      if (string.Equals(exe, mine, StringComparison.OrdinalIgnoreCase)) continue;
      if (Array.IndexOf(Shell, exe.ToLowerInvariant()) >= 0) continue;
      string name = Describe(pids[exe]);
      string title;
      if (name.Length == 0 && titles.TryGetValue(exe, out title)) name = title;
      if (name.Length == 0) name = Path.GetFileNameWithoutExtension(exe);
      text.Append(Clean(exe)).Append("\\t").Append(app.Value).Append("\\t").Append(Clean(name)).Append("\\n");
    }
    return text.ToString();
  }

  // The copy of a program to capture: one playing sound if any is, then one
  // with sound open, then any. 0 when it is not running.
  static uint FindApp(string exe) {
    Dictionary<uint, Proc> all = Processes();
    uint quiet = 0;
    foreach (KeyValuePair<uint, int> s in Sessions()) {
      Proc p;
      if (!all.TryGetValue(s.Key, out p) || !string.Equals(p.Exe, exe, StringComparison.OrdinalIgnoreCase)) continue;
      if (s.Value == 2) return RootOf(all, p.Pid);
      if (quiet == 0) quiet = RootOf(all, p.Pid);
    }
    if (quiet != 0) return quiet;
    foreach (Proc p in all.Values) {
      if (string.Equals(p.Exe, exe, StringComparison.OrdinalIgnoreCase)) return RootOf(all, p.Pid);
    }
    return 0;
  }

  // Whether a process is still that program. Its exit is not waited on: a
  // process behind anti-cheat cannot be opened to ask.
  static bool Running(uint pid, string exe) {
    try {
      Process p = Process.GetProcessById((int)pid);
      return string.Equals(p.ProcessName + ".exe", exe, StringComparison.OrdinalIgnoreCase);
    } catch { return false; }
  }

  // An audio client that hears one process and everything it started.
  static IAudioClient ProcessClient(uint pid) {
    IntPtr args = Marshal.AllocHGlobal(12);
    IntPtr variant = Marshal.AllocHGlobal(24);
    try {
      Marshal.WriteInt32(args, 0, 1);           // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
      Marshal.WriteInt32(args, 4, (int)pid);
      Marshal.WriteInt32(args, 8, 0);           // PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
      for (int i = 0; i < 24; i += 4) Marshal.WriteInt32(variant, i, 0);
      Marshal.WriteInt16(variant, 0, 65);       // VT_BLOB
      Marshal.WriteInt32(variant, 8, 12);
      Marshal.WriteIntPtr(variant, IntPtr.Size == 8 ? 16 : 12, args);
      Guid iid = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
      Activation done = new Activation();
      IActivateAudioInterfaceAsyncOperation operation;
      int hr = ActivateAudioInterfaceAsync("VAD\\\\Process_Loopback", ref iid, variant, done, out operation);
      if (hr >= 0 && !done.Done.WaitOne(5000)) throw new Exception("Windows did not open the program's sound in time");
      GC.KeepAlive(operation);
      if (hr >= 0) hr = done.Result;
      if (hr < 0) {
        throw new Exception("Capturing one program needs Windows 10 version 2004 or newer (0x" + hr.ToString("X8") + ")");
      }
      return (IAudioClient)done.Face;
    } finally {
      Marshal.FreeHGlobal(args);
      Marshal.FreeHGlobal(variant);
    }
  }

  // Writes what a device or a program is playing to stdout as interleaved stereo float32.
  public static void Capture(string id, int parent) {
    IAudioClient client;
    IntPtr format;
    object face;
    uint target = 0;
    string program = "";
    IntPtr window = IntPtr.Zero;
    if (id.StartsWith("app:")) {
      program = id.Substring(4);
      target = FindApp(program);
      if (target == 0) throw new Exception(Path.GetFileNameWithoutExtension(program) + " is not running - waiting for it");
    } else if (id.StartsWith("window:")) {
      window = new IntPtr(long.Parse(id.Substring(7)));
      if (IsWindow(window)) GetWindowThreadProcessId(window, out target);
      if (target == 0) throw new Exception("The game has closed");
    }
    bool process = target != 0;
    if (process) {
      client = ProcessClient(target);
      // A program has no format of its own to ask for; Windows converts to this.
      format = Marshal.AllocHGlobal(18);
      Marshal.WriteInt16(format, 0, 3);         // WAVE_FORMAT_IEEE_FLOAT
      Marshal.WriteInt16(format, 2, 2);
      Marshal.WriteInt32(format, 4, 48000);
      Marshal.WriteInt32(format, 8, 48000 * 8);
      Marshal.WriteInt16(format, 12, 8);
      Marshal.WriteInt16(format, 14, 32);
      Marshal.WriteInt16(format, 16, 0);
    } else {
      IMMDeviceEnumerator all = (IMMDeviceEnumerator)new Enumerator();
      IMMDevice device;
      if (string.IsNullOrEmpty(id)) Check(all.GetDefaultAudioEndpoint(0, 0, out device), "Finding the default output");
      else Check(all.GetDevice(id, out device), "Finding the output device");
      Guid iid = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
      Check(device.Activate(ref iid, 23, IntPtr.Zero, out face), "Opening the output device");
      client = (IAudioClient)face;
      Check(client.GetMixFormat(out format), "Reading the device format");
    }
    int tag = (ushort)Marshal.ReadInt16(format, 0);
    int channels = (ushort)Marshal.ReadInt16(format, 2);
    int rate = Marshal.ReadInt32(format, 4);
    int bits = (ushort)Marshal.ReadInt16(format, 14);
    if (tag == 0xFFFE) tag = Marshal.ReadInt32(format, 24);
    bool isFloat = tag == 3 && bits == 32;
    if (!isFloat && !(tag == 1 && (bits == 16 || bits == 32))) throw new Exception("Unsupported device format");
    // A program's capture is only ever event-driven, and converts to the
    // format asked for (LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM).
    int streamFlags = process ? unchecked((int)0x80060000) : 0x00020000;
    Check(client.Initialize(0, streamFlags, 2000000, 0, format, IntPtr.Zero), "Starting loopback capture");
    AutoResetEvent ready = new AutoResetEvent(false);
    if (process) Check(client.SetEventHandle(ready.SafeWaitHandle.DangerousGetHandle()), "Starting loopback capture");
    Guid cid = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
    Check(client.GetService(ref cid, out face), "Opening the capture stream");
    IAudioCaptureClient capture = (IAudioCaptureClient)face;
    Check(client.Start(), "Starting the device");
    Stopwatch since = Stopwatch.StartNew();
    long looked = 0;

    Console.Error.WriteLine("rate=" + rate);
    Console.Error.Flush();
    Stream output = Console.OpenStandardOutput();
    int width = bits / 8 * channels;
    byte[] raw = new byte[0];
    float[] samples = new float[0];
    byte[] bytes = new byte[0];
    while (true) {
      // Nothing is written while the device is silent, so a closed pipe
      // would go unnoticed; look for the owner once a second instead. A
      // program's capture also ends with the program, to be opened again on
      // the copy that replaces it.
      if (since.ElapsedMilliseconds - looked >= 1000) {
        looked = since.ElapsedMilliseconds;
        if (!Alive(parent)) return;
        if (window != IntPtr.Zero && !IsWindow(window)) throw new Exception("The game has closed");
        if (program.Length > 0 && !Running(target, program)) {
          throw new Exception(Path.GetFileNameWithoutExtension(program) + " has closed - waiting for it");
        }
      }
      uint next;
      Check(capture.GetNextPacketSize(out next), "Reading from the device");
      if (next == 0) {
        if (process) ready.WaitOne(20);
        else Thread.Sleep(5);
        continue;
      }
      IntPtr data; uint frames; uint flags; long position; long qpc;
      Check(capture.GetBuffer(out data, out frames, out flags, out position, out qpc), "Reading from the device");
      int n = (int)frames;
      if (samples.Length < n * 2) { samples = new float[n * 2]; bytes = new byte[n * 8]; }
      if ((flags & 2) != 0) {
        Array.Clear(samples, 0, n * 2);
      } else {
        if (raw.Length < n * width) raw = new byte[n * width];
        Marshal.Copy(data, raw, 0, n * width);
        int step = bits / 8;
        for (int i = 0; i < n; i++) {
          for (int c = 0; c < 2; c++) {
            int at = i * width + (c < channels ? c : 0) * step;
            float v;
            if (isFloat) v = BitConverter.ToSingle(raw, at);
            else if (bits == 16) v = BitConverter.ToInt16(raw, at) / 32768f;
            else v = BitConverter.ToInt32(raw, at) / 2147483648f;
            samples[i * 2 + c] = v;
          }
        }
      }
      capture.ReleaseBuffer(frames);
      Buffer.BlockCopy(samples, 0, bytes, 0, n * 8);
      output.Write(bytes, 0, n * 8);
      output.Flush();
    }
  }
}
"@
if ($Mode -eq 'list') {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::Out.Write([HydraAudio]::List())
  [Console]::Out.Flush()
} elseif ($Mode -eq 'apps') {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::Out.Write([HydraAudio]::Apps($Parent))
  [Console]::Out.Flush()
} else {
  [HydraAudio]::Capture($Device, $Parent)
}
`

/** Bytes in one stereo float32 frame. */
const FRAME = 8

/**
 * What the helper may be asked to capture: an output device by its Windows
 * id (or "" for the default), a program, or the owner of a window. Anything
 * else is refused before it reaches PowerShell's command line.
 */
export function isCaptureId(id: string): boolean {
  if (id.startsWith('app:')) return /^app:[^\\/:*?"<>|\r\n\t]+\.exe$/i.test(id)
  if (id.startsWith('window:')) return /^window:\d{1,20}$/.test(id)
  return !id.startsWith('-') && !/[\r\n"]/.test(id)
}

/** The helper's `apps` output, playing first, then by name. */
export function parseApps(out: string): AudioApp[] {
  const seen = new Set<string>()
  return out
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter((parts) => parts.length >= 3 && /\.exe$/i.test(parts[0]))
    .map(([exe, state, name]) => ({
      exe,
      name: name.trim() || exe.replace(/\.exe$/i, ''),
      state: (Number(state) === 2 ? 2 : Number(state) === 1 ? 1 : 0) as AudioApp['state']
    }))
    .filter((app) => {
      const key = app.exe.toLowerCase()
      return seen.has(key) ? false : (seen.add(key), true)
    })
    .sort((a, b) => b.state - a.state || a.name.localeCompare(b.name))
}

type Log = (level: 'info' | 'warn' | 'error', message: string) => void

/** The first line of what PowerShell printed, without its own preamble. */
function reason(stderr: string, code: number | null): string {
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('rate='))
  const told = line?.match(/:\s*"(.+)"\s*$/)?.[1] ?? line
  return told || `the audio helper exited (${code})`
}

export class OutputCapture {
  private procs = new Map<string, ChildProcessWithoutNullStreams>()
  private script: string | null = null

  constructor(
    /** Stereo float32 frames from one device, as they arrive. */
    private onData: (deviceId: string, data: Buffer) => void,
    /** A capture that had started has stopped by itself. */
    private onEnd: (deviceId: string, detail: string) => void,
    private log: Log
  ) {}

  /** Run from a file: the script is too long for a command line. */
  private run(args: string[]): ChildProcessWithoutNullStreams {
    if (!this.script) {
      this.script = path.join(mkdtempSync(path.join(tmpdir(), 'hydracast-')), 'audio.ps1')
      writeFileSync(this.script, SCRIPT, 'utf-8')
    }
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', this.script, ...args],
      { windowsHide: true }
    )
    proc.stdin.on('error', () => undefined)
    proc.stdin.end()
    return proc
  }

  /** Every output device that is plugged in and enabled, the default first. */
  list(): Promise<AudioDevice[]> {
    if (process.platform !== 'win32') return Promise.resolve([])
    return new Promise((resolve) => {
      let out = ''
      let err = ''
      const proc = this.run(['list'])
      proc.stdout.setEncoding('utf-8')
      proc.stdout.on('data', (chunk: string) => (out += chunk))
      proc.stderr.setEncoding('utf-8')
      proc.stderr.on('data', (chunk: string) => (err += chunk))
      proc.on('error', (e) => {
        this.log('warn', `Output devices could not be listed (${e.message})`)
        resolve([])
      })
      proc.on('close', (code) => {
        if (code !== 0) this.log('warn', `Output devices could not be listed (${reason(err, code)})`)
        const devices = out
          .split(/\r?\n/)
          .map((line) => line.split('\t'))
          .filter((parts) => parts.length >= 3 && parts[0])
          .map(([id, isDefault, name]) => ({ id, name: name || 'Output device', isDefault }))
          .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
        resolve(devices.map(({ id, name }) => ({ id, name })))
      })
    })
  }

  /**
   * Programs that could be put on the mixer: those with sound open, the ones
   * playing right now first, then those with a window. Hydracast and the parts
   * of Windows itself are left out.
   */
  listApps(): Promise<AudioApp[]> {
    if (process.platform !== 'win32') return Promise.resolve([])
    return new Promise((resolve) => {
      let out = ''
      let err = ''
      const proc = this.run(['apps', '-Parent', String(process.pid)])
      proc.stdout.setEncoding('utf-8')
      proc.stdout.on('data', (chunk: string) => (out += chunk))
      proc.stderr.setEncoding('utf-8')
      proc.stderr.on('data', (chunk: string) => (err += chunk))
      proc.on('error', (e) => {
        this.log('warn', `Applications could not be listed (${e.message})`)
        resolve([])
      })
      proc.on('close', (code) => {
        if (code !== 0) this.log('warn', `Applications could not be listed (${reason(err, code)})`)
        resolve(parseApps(out))
      })
    })
  }

  /**
   * Starts capturing a device, or a program by `app:` or `window:` id.
   * Resolves with its sample rate once it is running.
   */
  open(deviceId: string): Promise<number> {
    this.close(deviceId)
    if (process.platform !== 'win32') {
      return Promise.reject(new Error('Choosing an output device needs Windows'))
    }
    if (!isCaptureId(deviceId)) return Promise.reject(new Error('This is not something that can be captured'))
    return new Promise((resolve, reject) => {
      const proc = this.run(['capture', deviceId, String(process.pid)])
      this.procs.set(deviceId, proc)
      let stderr = ''
      let started = false
      let rest: Buffer = Buffer.alloc(0)

      proc.stderr.setEncoding('utf-8')
      proc.stderr.on('data', (chunk: string) => {
        stderr += chunk
        const rate = started ? null : /rate=(\d+)/.exec(stderr)
        if (rate) {
          started = true
          resolve(Number(rate[1]))
        }
      })
      proc.stdout.on('data', (chunk: Buffer) => {
        if (this.procs.get(deviceId) !== proc) return
        // A pipe splits where it likes; only whole frames are passed on.
        const data = rest.length ? Buffer.concat([rest, chunk]) : chunk
        const whole = data.length - (data.length % FRAME)
        rest = data.subarray(whole)
        if (whole) this.onData(deviceId, data.subarray(0, whole))
      })

      const ended = (detail: string): void => {
        if (this.procs.get(deviceId) !== proc) return
        this.procs.delete(deviceId)
        if (started) this.onEnd(deviceId, detail)
        else reject(new Error(detail))
      }
      proc.on('error', (err) => ended(err.message))
      proc.on('close', (code) => ended(reason(stderr, code)))
    })
  }

  close(deviceId: string): void {
    const proc = this.procs.get(deviceId)
    if (!proc) return
    this.procs.delete(deviceId)
    proc.kill()
  }

  stop(): void {
    for (const deviceId of [...this.procs.keys()]) this.close(deviceId)
  }
}
