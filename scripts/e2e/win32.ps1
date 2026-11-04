# Native observations and input for the end-to-end tests. Prints JSON.
# These go through the OS, so they check what Windows sees, not what the app reports.
param(
  [Parameter(Mandatory)][string]$Action,
  [string]$Path = "",
  [int]$ProcessId = 0,
  [int]$X = 0,
  [int]$Y = 0,
  [int]$ToX = 0,
  [int]$ToY = 0
)
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class W {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string c, string t);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc c, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  public static List<string> Children(IntPtr parent) {
    var found = new List<string>();
    EnumChildWindows(parent, (h, l) => {
      var s = new StringBuilder(256); GetClassNameW(h, s, 256);
      RECT r; GetWindowRect(h, out r);
      found.Add(s + " parent=" + GetParent(h) + " self=" + h + " vis=" + IsWindowVisible(h) + " " + r.L + "," + r.T + " " + (r.R - r.L) + "x" + (r.B - r.T));
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static List<IntPtr> ByTitle(uint pid, string title) {
    var found = new List<IntPtr>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      var s = new StringBuilder(256); GetWindowTextW(h, s, 256);
      if (p == pid && s.ToString() == title) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[W]::SetProcessDPIAware() | Out-Null

function Window-Info {
  $h = [W]::ByTitle([uint32]$ProcessId, 'SIDEPLAY') | Select-Object -First 1
  if (-not $h) { return @{ found = $false } }
  $r = New-Object W+RECT
  [W]::GetWindowRect($h, [ref]$r) | Out-Null
  $ex = [W]::GetWindowLongW($h, -20)
  $fg = [W]::GetForegroundWindow()
  return @{
    found = $true; handle = [int64]$h; visible = [W]::IsWindowVisible($h)
    x = $r.L; y = $r.T; w = $r.R - $r.L; h = $r.B - $r.T
    topmost = [bool]($ex -band 0x8); toolwindow = [bool]($ex -band 0x80)
    foreground = ($fg -eq $h); foregroundHandle = [int64]$fg
  }
}

switch ($Action) {
  'window' { Window-Info | ConvertTo-Json -Compress }
  'screens' {
    [System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
      @{ name = $_.DeviceName; primary = $_.Primary
         work = @{ x = $_.WorkingArea.X; y = $_.WorkingArea.Y; w = $_.WorkingArea.Width; h = $_.WorkingArea.Height }
         bounds = @{ x = $_.Bounds.X; y = $_.Bounds.Y; w = $_.Bounds.Width; h = $_.Bounds.Height } }
    } | ConvertTo-Json -Compress -AsArray -Depth 4
  }
  'hotkey' {
    # Ctrl+Shift+Space
    foreach ($vk in 0x11, 0x10, 0x20) { [W]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero) }
    Start-Sleep -Milliseconds 40
    foreach ($vk in 0x20, 0x10, 0x11) { [W]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero) }
    '{"sent":true}'
  }
  'screenshot' {
    $i = Window-Info
    $bmp = New-Object System.Drawing.Bitmap($i.w, $i.h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($i.x, $i.y, 0, 0, $bmp.Size)
    $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    '{"saved":true}'
  }
  'children' {
    $i = Window-Info
    [W]::Children([IntPtr]$i.handle) | ConvertTo-Json -Compress -AsArray
  }
  'click' {
    [W]::SetCursorPos($X, $Y) | Out-Null
    Start-Sleep -Milliseconds 120
    [W]::mouse_event(0x2, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [W]::mouse_event(0x4, 0, 0, 0, [UIntPtr]::Zero)
    '{"clicked":true}'
  }
  'minimize' { $i = Window-Info; [W]::ShowWindow([IntPtr]$i.handle, 6) | Out-Null; '{"minimized":true}' }
  'restore' { $i = Window-Info; [W]::ShowWindow([IntPtr]$i.handle, 9) | Out-Null; '{"restored":true}' }
  'fullscreen-shot' {
    # The whole primary screen, for overlays that aren't the main window.
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size)
    $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    '{"saved":true}'
  }
  'overlay' {
    $h = [W]::ByTitle([uint32]$ProcessId, 'SIDEPLAY AFTERGLOW') | Select-Object -First 1
    if (-not $h) { '{"found":false}'; break }
    $r = New-Object W+RECT
    [W]::GetWindowRect($h, [ref]$r) | Out-Null
    $ex = [W]::GetWindowLongW($h, -20)
    @{ found = $true; visible = [W]::IsWindowVisible($h); x = $r.L; y = $r.T; w = $r.R - $r.L; h = $r.B - $r.T; topmost = [bool]($ex -band 0x8); foreground = ([W]::GetForegroundWindow() -eq $h) } | ConvertTo-Json -Compress
  }
  'key' {
    # Presses one virtual key, such as Escape (0x1B).
    [W]::keybd_event([byte]$X, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 30
    [W]::keybd_event([byte]$X, 0, 2, [UIntPtr]::Zero)
    '{"pressed":true}'
  }
  'move' { [W]::SetCursorPos($X, $Y) | Out-Null; '{"moved":true}' }
  'blur' {
    # Gives focus to the taskbar, standing in for the user clicking another app.
    $tray = [W]::FindWindowW('Shell_TrayWnd', $null)
    [W]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [W]::SetForegroundWindow($tray) | Out-Null
    [W]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    '{"blurred":true}'
  }
  'drag' {
    [W]::SetCursorPos($X, $Y) | Out-Null
    Start-Sleep -Milliseconds 120
    [W]::mouse_event(0x2, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 120
    foreach ($s in 1..12) {
      [W]::SetCursorPos($X + ($ToX - $X) * $s / 12, $Y + ($ToY - $Y) * $s / 12) | Out-Null
      Start-Sleep -Milliseconds 25
    }
    Start-Sleep -Milliseconds 120
    [W]::mouse_event(0x4, 0, 0, 0, [UIntPtr]::Zero)
    '{"dragged":true}'
  }
  'memory' {
    # Sums the whole tree: the app plus every WebView2 process it spawned.
    $all = Get-CimInstance Win32_Process
    $tree = @{ $ProcessId = $true }
    do {
      $added = $false
      foreach ($p in $all) {
        if ($tree.ContainsKey([int]$p.ParentProcessId) -and -not $tree.ContainsKey([int]$p.ProcessId)) {
          $tree[[int]$p.ProcessId] = $true; $added = $true
        }
      }
    } while ($added)
    $procs = foreach ($id in $tree.Keys) { Get-Process -Id $id -ErrorAction SilentlyContinue }
    $procs = @($procs | Where-Object { $_ })
    $cpu = ($procs | Measure-Object -Property CPU -Sum).Sum
    @{
      processes = $procs.Count
      workingSetMB = [math]::Round(($procs | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB, 1)
      privateMB = [math]::Round(($procs | Measure-Object -Property PrivateMemorySize64 -Sum).Sum / 1MB, 1)
      appWorkingSetMB = [math]::Round((Get-Process -Id $ProcessId).WorkingSet64 / 1MB, 1)
      cpuSeconds = [math]::Round($cpu, 2)
      logicalCpus = [Environment]::ProcessorCount
    } | ConvertTo-Json -Compress
  }
  default { throw "unknown action $Action" }
}
