import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import type { AudioDevice } from '@shared/studio'

/**
 * Lists the PC's output devices and captures what one of them is playing.
 *
 * Chromium can record "system audio", but only ever the default output, and a
 * streamer who routes the game, music and voice chat to separate devices needs
 * to pick which of them go out. WASAPI will loop back any output device, so -
 * as with fullscreen detection - this asks PowerShell rather than ship a
 * compiled addon for a handful of COM calls.
 *
 * In capture mode the helper writes interleaved stereo float32 to stdout at
 * the device's own rate, which it reports on stderr first as "rate=48000". A
 * device with nothing playing sends nothing at all.
 */
const SCRIPT = `param([string]$Mode = 'list', [string]$Device = '', [int]$Parent = 0)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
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

  // Writes what a device is playing to stdout as interleaved stereo float32.
  public static void Capture(string id, int parent) {
    IMMDeviceEnumerator all = (IMMDeviceEnumerator)new Enumerator();
    IMMDevice device;
    if (string.IsNullOrEmpty(id)) Check(all.GetDefaultAudioEndpoint(0, 0, out device), "Finding the default output");
    else Check(all.GetDevice(id, out device), "Finding the output device");
    Guid iid = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
    object face;
    Check(device.Activate(ref iid, 23, IntPtr.Zero, out face), "Opening the output device");
    IAudioClient client = (IAudioClient)face;
    IntPtr format;
    Check(client.GetMixFormat(out format), "Reading the device format");
    int tag = (ushort)Marshal.ReadInt16(format, 0);
    int channels = (ushort)Marshal.ReadInt16(format, 2);
    int rate = Marshal.ReadInt32(format, 4);
    int bits = (ushort)Marshal.ReadInt16(format, 14);
    if (tag == 0xFFFE) tag = Marshal.ReadInt32(format, 24);
    bool isFloat = tag == 3 && bits == 32;
    if (!isFloat && !(tag == 1 && (bits == 16 || bits == 32))) throw new Exception("Unsupported device format");
    Check(client.Initialize(0, 0x00020000, 2000000, 0, format, IntPtr.Zero), "Starting loopback capture");
    Guid cid = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
    Check(client.GetService(ref cid, out face), "Opening the capture stream");
    IAudioCaptureClient capture = (IAudioCaptureClient)face;
    Check(client.Start(), "Starting the device");

    Console.Error.WriteLine("rate=" + rate);
    Console.Error.Flush();
    Stream output = Console.OpenStandardOutput();
    int width = bits / 8 * channels;
    byte[] raw = new byte[0];
    float[] samples = new float[0];
    byte[] bytes = new byte[0];
    int idle = 0;
    while (true) {
      uint next;
      Check(capture.GetNextPacketSize(out next), "Reading from the device");
      if (next == 0) {
        Thread.Sleep(5);
        // Nothing is written while the device is silent, so a closed pipe
        // would go unnoticed; look for the owner once a second instead.
        if (++idle % 200 == 0 && !Alive(parent)) return;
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
} else {
  [HydraAudio]::Capture($Device, $Parent)
}
`

/** Bytes in one stereo float32 frame. */
const FRAME = 8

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
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, ...args],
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

  /** Starts capturing a device. Resolves with its sample rate once it is running. */
  open(deviceId: string): Promise<number> {
    this.close(deviceId)
    if (process.platform !== 'win32') {
      return Promise.reject(new Error('Choosing an output device needs Windows'))
    }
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
