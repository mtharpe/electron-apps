<#
.SYNOPSIS
  Build & install the standalone web apps on Windows.

.DESCRIPTION
  Reads services.conf (shared with build.sh and build-linux.sh), packages each chosen app
  with castlabs' Widevine-enabled Electron fork, installs under
  %LOCALAPPDATA%\Programs\electron-apps\<slug>\ (no admin required), and creates Start Menu
  shortcuts stamped with the app's AppUserModelId so Windows Toast notifications and
  taskbar grouping work properly.

.EXAMPLE
  .\build-win.ps1                   # interactive menu (all if non-interactive)
  .\build-win.ps1 gmail messenger   # subset by short key, slug, or display name
  .\build-win.ps1 -All              # build everything without prompting
  .\build-win.ps1 -List             # show available apps
  .\build-win.ps1 -Uninstall keep   # remove installed app(s), preserving logins
#>
# Non-switch parameters bind positionally in declaration order unless disabled here, which
# would put the first app name into $Arch and the second into $InstallRoot.
[CmdletBinding(PositionalBinding = $false)]
param(
  [switch]$All,
  [switch]$List,
  [switch]$Uninstall,
  [string]$Arch = '',
  [string]$InstallRoot = '',
  [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
  [string[]]$Names = @()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

if (-not $InstallRoot) {
  $InstallRoot = Join-Path $env:LOCALAPPDATA 'Programs\electron-apps'
}
$StartMenuDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Electron Apps'

if (-not $Arch) {
  $procArch = ($env:PROCESSOR_ARCHITECTURE + '').ToLowerInvariant()
  switch -Regex ($procArch) {
    'arm64' { $Arch = 'arm64' }
    'amd64|x86_64|x64' { $Arch = 'x64' }
    default { $Arch = 'x64' }
  }
} else {
  switch ($Arch.ToLowerInvariant()) {
    'x86_64' { $Arch = 'x64' }
    'amd64'  { $Arch = 'x64' }
    'aarch64' { $Arch = 'arm64' }
    'x64'    { $Arch = 'x64' }
    'arm64'  { $Arch = 'arm64' }
    default  { throw "Unsupported Arch=$Arch (supported: x64, arm64)" }
  }
}

function Get-Slug([string]$Name) {
  $norm = $Name.Normalize([Text.NormalizationForm]::FormD)
  $ascii = [regex]::Replace($norm, '\p{Mn}', '').ToLowerInvariant()
  return ([regex]::Replace($ascii, '[^a-z0-9]+', '-')).Trim('-')
}

function Parse-ServicesConf {
  $confPath = Join-Path $RootDir 'services.conf'
  $lines = Get-Content -LiteralPath $confPath -Encoding UTF8
  $inArray = $false
  $entries = @()
  foreach ($raw in $lines) {
    $line = $raw.Trim()
    if (-not $inArray) {
      if ($line -match '^SERVICES=\(') { $inArray = $true }
      continue
    }
    if ($line -eq ')') { break }
    if (-not $line -or $line.StartsWith('#')) { continue }
    if ($line -match '^"(.+)"$') {
      $parts = $Matches[1].Split('|')
      $get = { param($i) if ($i -lt $parts.Length) { $parts[$i] } else { '' } }
      $name = & $get 0
      $entries += [pscustomobject]@{
        Name       = $name
        Slug       = Get-Slug $name
        Icon       = & $get 1
        Url        = & $get 2
        BundleId   = & $get 3
        Categories = & $get 4
        Related    = & $get 5
        Drm        = (& $get 6) -eq '1'
        Paths      = & $get 7
        Handlers   = & $get 8
        Single     = (& $get 9) -eq '1'
        Live       = (& $get 10) -eq '1'
      }
    }
  }
  return $entries
}

$Services = Parse-ServicesConf

if ($List) {
  Write-Host 'Available apps:'
  Write-Host ''
  foreach ($s in $Services) {
    Write-Host ("  {0,-12} {1,-18} {2}" -f $s.Icon, $s.Slug, $s.Url)
  }
  Write-Host ''
  Write-Host 'Name any of them by short key, slug, or full name — e.g. "keep", "google-keep", "Google Keep".'
  exit 0
}

function Resolve-One([string]$Want) {
  $w = $Want.Trim().ToLowerInvariant()
  foreach ($s in $Services) {
    if ($w -eq $s.Icon.ToLowerInvariant() -or $w -eq $s.Slug -or $w -eq $s.Name.ToLowerInvariant()) {
      return $s
    }
  }
  throw "Unknown app: $Want (run with -List to see available names)"
}

function Select-Services {
  if ($All) { return $Services }
  if ($Names.Count -gt 0) {
    $picked = @()
    $seen = @{}
    foreach ($n in $Names) {
      $s = Resolve-One $n
      if (-not $seen.ContainsKey($s.Slug)) {
        $seen[$s.Slug] = $true
        $picked += $s
      }
    }
    return $picked
  }
  if ($Uninstall) { return $Services }
  if (-not [Environment]::UserInteractive) { return $Services }

  Write-Host 'Which apps do you want to install?'
  Write-Host ''
  for ($i = 0; $i -lt $Services.Count; $i++) {
    Write-Host ("  {0,2}) {1}" -f ($i + 1), $Services[$i].Name)
  }
  Write-Host ''
  $reply = Read-Host 'Numbers ("1,3"), names ("gmail, keep"), or press Enter for all'
  if (-not $reply -or $reply.Trim().ToLowerInvariant() -eq 'all') { return $Services }
  $picked = @()
  $seen = @{}
  foreach ($tok in $reply.Split(',')) {
    $t = $tok.Trim()
    if (-not $t) { continue }
    $s = if ($t -match '^\d+$') {
      $idx = [int]$t
      if ($idx -lt 1 -or $idx -gt $Services.Count) { throw "No app number $t — pick between 1 and $($Services.Count)." }
      $Services[$idx - 1]
    } else {
      Resolve-One $t
    }
    if (-not $seen.ContainsKey($s.Slug)) {
      $seen[$s.Slug] = $true
      $picked += $s
    }
  }
  if ($picked.Count -eq 0) { throw 'No apps selected — nothing to do.' }
  return $picked
}

$Selected = @(Select-Services)

if ($Uninstall) {
  foreach ($s in $Selected) {
    Write-Host "==> Removing $($s.Name)"
    $appDir = Join-Path $InstallRoot $s.Slug
    if (Test-Path -LiteralPath $appDir) { Remove-Item -LiteralPath $appDir -Recurse -Force }
    $lnk = Join-Path $StartMenuDir "$($s.Name).lnk"
    if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force }
    # Remove per-user protocol handler registration if present.
    if ($s.Handlers) {
      $aumid = if ($s.BundleId) { $s.BundleId } else { "com.electron-apps.$($s.Slug)" }
      foreach ($part in $s.Handlers.Split(',')) {
        if ($part -match '^\s*([A-Za-z][A-Za-z0-9+.-]*)\s*=') {
          $scheme = $Matches[1].ToLowerInvariant()
          $progId = "$aumid.$scheme"
          Remove-Item -LiteralPath "HKCU:\Software\Classes\$progId" -Recurse -Force -ErrorAction SilentlyContinue
        }
      }
      Remove-Item -LiteralPath "HKCU:\Software\ElectronApps\$($s.Slug)" -Recurse -Force -ErrorAction SilentlyContinue
      Remove-ItemProperty -LiteralPath 'HKCU:\Software\RegisteredApplications' -Name $s.Name -ErrorAction SilentlyContinue
    }
  }
  Write-Host '==> Uninstalled. Per-account logins in %APPDATA%\<App Name> were left in place.'
  exit 0
}

# Prerequisite check: Node >= 22.12.0 + npm.
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw 'node (>= 22.12.0) is required. Install from https://nodejs.org' }
$nodeVer = (& node -p 'process.versions.node').Trim()
$cleanVer = ($nodeVer -split '-')[0]
if ([version]$cleanVer -lt [version]'22.12.0') {
  throw "node $nodeVer is older than the 22.12.0 the build needs. Install a current Node from https://nodejs.org"
}

if (-not (Test-Path -LiteralPath (Join-Path $RootDir 'node_modules'))) {
  Write-Host '==> Installing build dependencies (electron + packager)...'
  & npm install
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
}

# Read castlabs Electron version pin from package.json.
$pkg = Get-Content -LiteralPath (Join-Path $RootDir 'package.json') -Raw | ConvertFrom-Json
$pin = '' + $pkg.devDependencies.electron
if ($pin -notmatch '^github:castlabs/electron-releases#v([^+]+)\+wvcus$') {
  throw "package.json must pin electron to castlabs fork; found: $pin"
}
$ElectronVer = $Matches[1]
$ZipName = "electron-v${ElectronVer}+wvcus-win32-${Arch}.zip"
$ZipDir = if ($env:ELECTRON_ZIP_DIR) { $env:ELECTRON_ZIP_DIR } else { Join-Path $env:LOCALAPPDATA 'electron-apps\cache' }
New-Item -ItemType Directory -Path $ZipDir -Force | Out-Null
$StagedZip = Join-Path $ZipDir $ZipName
$ChecksumsPath = Join-Path $RootDir 'node_modules\electron\checksums.json'

function Test-ElectronZip([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path) -or (Get-Item -LiteralPath $Path).Length -le 0) { return $false }
  if (Test-Path -LiteralPath $ChecksumsPath) {
    $sums = Get-Content -LiteralPath $ChecksumsPath -Raw | ConvertFrom-Json
    $expected = $sums.$ZipName
    if (-not $expected) { return $false }
    $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected.ToLowerInvariant()) { return $false }
  }
  return $true
}

if ((Test-Path -LiteralPath $StagedZip) -and -not (Test-ElectronZip $StagedZip)) {
  Write-Host '    cached Electron archive failed verification — discarding it'
  Remove-Item -LiteralPath $StagedZip -Force
}
if (-not (Test-Path -LiteralPath $StagedZip)) {
  $mirror = if ($env:ELECTRON_MIRROR) { $env:ELECTRON_MIRROR.TrimEnd('/') } else { 'https://github.com/castlabs/electron-releases/releases/download' }
  $url = if ($env:ELECTRON_ZIP_URL) { $env:ELECTRON_ZIP_URL } else { "$mirror/v${ElectronVer}+wvcus/$ZipName" }
  Write-Host "==> Downloading Electron ${ElectronVer}+wvcus (win32-$Arch)"
  $tmpZip = Join-Path $ZipDir ".dl.$PID.zip"
  try {
    Invoke-WebRequest -Uri $url -OutFile $tmpZip -UseBasicParsing
    if (-not (Test-ElectronZip $tmpZip)) { throw 'downloaded archive failed checksum verification' }
    Move-Item -LiteralPath $tmpZip -Destination $StagedZip -Force
  } finally {
    if (Test-Path -LiteralPath $tmpZip) { Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue }
  }
}

# Build a minimal PNG-wrapped .ico file (supported natively since Windows Vista) using Node,
# avoiding any ImageMagick/Python requirement on Windows.
function Convert-PngToIco([string]$PngPath, [string]$IcoPath) {
  # Run from a temp .js file rather than `node -e`: Windows PowerShell 5.1 does not escape
  # embedded double quotes when composing a native command line, so a single-quoted program
  # containing `"` reaches node mangled.
  $js = @'
const fs = require("fs");
const png = fs.readFileSync(process.argv[2]);
if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) process.exit(1);
const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
const hdr = Buffer.alloc(22);
hdr.writeUInt16LE(0, 0);    // reserved
hdr.writeUInt16LE(1, 2);    // type: ICO
hdr.writeUInt16LE(1, 4);    // image count
hdr[6] = w >= 256 ? 0 : w;
hdr[7] = h >= 256 ? 0 : h;
hdr[8] = 0;                 // color palette
hdr[9] = 0;
hdr.writeUInt16LE(1, 10);   // planes
hdr.writeUInt16LE(32, 12);  // bpp
hdr.writeUInt32LE(png.length, 14);
hdr.writeUInt32LE(22, 18);  // offset
fs.writeFileSync(process.argv[3], Buffer.concat([hdr, png]));
'@
  $jsPath = Join-Path ([System.IO.Path]::GetTempPath()) ("electron-apps-ico-" + [Guid]::NewGuid().ToString('N') + ".js")
  $code = 1
  try {
    [System.IO.File]::WriteAllText($jsPath, $js, [System.Text.UTF8Encoding]::new($false))
    & node $jsPath $PngPath $IcoPath
    $code = $LASTEXITCODE
  } finally {
    Remove-Item -LiteralPath $jsPath -Force -ErrorAction SilentlyContinue
  }
  if ($code -ne 0) { throw "Failed to convert $PngPath to .ico" }
}

# Stamp a Start Menu shortcut (.lnk) with System.AppUserModel.ID so Windows Toast
# notifications and taskbar grouping associate with this packaged app.
function New-AppShortcut([string]$LnkPath, [string]$ExePath, [string]$WorkDir, [string]$AppUserModelId) {
  New-Item -ItemType Directory -Path (Split-Path -Parent $LnkPath) -Force | Out-Null
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($LnkPath)
  $sc.TargetPath = $ExePath
  $sc.WorkingDirectory = $WorkDir
  $sc.IconLocation = "$ExePath,0"
  $sc.Save()

  # Set PKEY_AppUserModel_ID ({9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, 5) on the .lnk.
  $code = @'
using System;
using System.Runtime.InteropServices;
public static class LnkAppId {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit)]
  struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr pwszVal; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
    int Commit();
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHGetPropertyStoreFromParsingName(string pszPath, IntPtr pbc, int flags, ref Guid iid, out IPropertyStore store);
  public static void Set(string lnkPath, string appId) {
    Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    IPropertyStore store;
    int hr = SHGetPropertyStoreFromParsingName(lnkPath, IntPtr.Zero, 2, ref iid, out store);
    if (hr != 0 || store == null) return;
    PROPERTYKEY key = new PROPERTYKEY { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    PROPVARIANT pv = new PROPVARIANT { vt = 31, pwszVal = Marshal.StringToCoTaskMemUni(appId) };
    try {
      store.SetValue(ref key, ref pv);
      store.Commit();
    } finally {
      Marshal.FreeCoTaskMem(pv.pwszVal);
      Marshal.ReleaseComObject(store);
    }
  }
}
'@
  if (-not ('LnkAppId' -as [type])) { Add-Type -TypeDefinition $code }
  [LnkAppId]::Set($LnkPath, $AppUserModelId)
}

$IgnoreFlags = @(
  '--ignore=/build',
  '--ignore=/icons',
  '--ignore=\.sh$',
  '--ignore=\.ps1$',
  '--ignore=\.md$',
  '--ignore=^/docs($|/)',
  '--ignore=^/services\.conf$',
  '--ignore=^/\.build-lock($|/)',
  '--ignore=^/\.circleci($|/)',
  '--ignore=^/\.remember($|/)',
  '--ignore=^/\.claude($|/)',
  '--ignore=^/CLAUDE-SECURITY-[^/]*($|/)',
  '--ignore=^/\.superpowers($|/)',
  '--ignore=^/test($|/)',
  '--ignore=^/\.gitignore$',
  '--ignore=^/package-lock\.json$',
  '--ignore=^/node_modules/\.package-lock\.json$'
)

$BuildLock = Join-Path $RootDir '.build-lock'
if (Test-Path -LiteralPath $BuildLock) {
  throw "Another build is running (or stale $BuildLock exists). Remove it if no build is active."
}
New-Item -ItemType Directory -Path $BuildLock | Out-Null
$BuildDir = Join-Path $RootDir 'build'
$ConfigFile = Join-Path $RootDir 'app-config.json'

try {
  if (Test-Path -LiteralPath $BuildDir) { Remove-Item -LiteralPath $BuildDir -Recurse -Force }
  New-Item -ItemType Directory -Path $BuildDir -Force | Out-Null
  New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null

  foreach ($s in $Selected) {
    Write-Host "==> Building $($s.Name)"
    $png = Join-Path $RootDir "icons\png\$($s.Icon).png"
    if (-not (Test-Path -LiteralPath $png)) { throw "Missing $png" }
    $ico = Join-Path $BuildDir "$($s.Slug).ico"
    Convert-PngToIco $png $ico

    $cfgObj = [ordered]@{
      name     = $s.Name
      url      = $s.Url
      slug     = $s.Slug
      bundleId = $s.BundleId
      related  = $s.Related
      drm      = $s.Drm
      paths    = $s.Paths
      handlers = $s.Handlers
      single   = $s.Single
      live     = $s.Live
    }
    # Write UTF-8 without a BOM explicitly: Windows PowerShell 5.1's `-Encoding UTF8` emits
    # one, and Node's JSON.parse (lib/config.js) rejects it.
    $cfgJson = $cfgObj | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($ConfigFile, $cfgJson, [System.Text.UTF8Encoding]::new($false))

    & npx electron-packager . $s.Name --platform=win32 --arch=$Arch `
      --executable-name=$($s.Slug) --icon=$ico --app-version=1.0.0 `
      --electron-zip-dir=$ZipDir @IgnoreFlags `
      --out=$BuildDir --overwrite | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "electron-packager failed for $($s.Name)" }

    $staged = Join-Path $BuildDir "$($s.Name)-win32-$Arch"
    Copy-Item -LiteralPath $png -Destination (Join-Path $staged 'resources\app-icon.png') -Force

    $dest = Join-Path $InstallRoot $s.Slug
    $stageDest = Join-Path $InstallRoot ".$($s.Slug).new"
    $oldDest = Join-Path $InstallRoot ".$($s.Slug).old"
    if (Test-Path -LiteralPath $stageDest) { Remove-Item -LiteralPath $stageDest -Recurse -Force }
    Copy-Item -LiteralPath $staged -Destination $stageDest -Recurse -Force
    if (Test-Path -LiteralPath $oldDest) { Remove-Item -LiteralPath $oldDest -Recurse -Force }
    if (Test-Path -LiteralPath $dest) { Move-Item -LiteralPath $dest -Destination $oldDest -Force }
    Move-Item -LiteralPath $stageDest -Destination $dest -Force
    if (Test-Path -LiteralPath $oldDest) { Remove-Item -LiteralPath $oldDest -Recurse -Force }

    $exePath = Join-Path $dest "$($s.Slug).exe"
    $aumid = if ($s.BundleId) { $s.BundleId } else { "com.electron-apps.$($s.Slug)" }
    New-AppShortcut (Join-Path $StartMenuDir "$($s.Name).lnk") $exePath $dest $aumid

    # Register declared URL scheme handlers under HKCU so Windows lists this app as a candidate.
    if ($s.Handlers) {
      $capRoot = "HKCU:\Software\ElectronApps\$($s.Slug)\Capabilities"
      New-Item -Path "$capRoot\URLAssociations" -Force | Out-Null
      # ApplicationDescription is required for the app to appear under Settings > Default apps.
      Set-ItemProperty -LiteralPath $capRoot -Name 'ApplicationName' -Value $s.Name
      Set-ItemProperty -LiteralPath $capRoot -Name 'ApplicationDescription' -Value "$($s.Name) web app"
      New-Item -Path 'HKCU:\Software\RegisteredApplications' -Force | Out-Null
      Set-ItemProperty -LiteralPath 'HKCU:\Software\RegisteredApplications' -Name $s.Name -Value "Software\ElectronApps\$($s.Slug)\Capabilities"
      foreach ($part in $s.Handlers.Split(',')) {
        if ($part -match '^\s*([A-Za-z][A-Za-z0-9+.-]*)\s*=') {
          $scheme = $Matches[1].ToLowerInvariant()
          $progId = "$aumid.$scheme"
          $progKey = "HKCU:\Software\Classes\$progId"
          $cmdKey = "$progKey\shell\open\command"
          New-Item -Path $cmdKey -Force | Out-Null
          Set-ItemProperty -LiteralPath $progKey -Name '(default)' -Value "$($s.Name) ($scheme)"
          # Without `URL Protocol` Windows does not treat the ProgID as a protocol handler.
          Set-ItemProperty -LiteralPath $progKey -Name 'URL Protocol' -Value ''
          Set-ItemProperty -LiteralPath $cmdKey -Name '(default)' -Value "`"$exePath`" `"%1`""
          Set-ItemProperty -LiteralPath "$capRoot\URLAssociations" -Name $scheme -Value $progId
        }
      }
    }

    Write-Host "    installed: $exePath"
  }
} finally {
  if (Test-Path -LiteralPath $BuildDir) { Remove-Item -LiteralPath $BuildDir -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $ConfigFile) { Remove-Item -LiteralPath $ConfigFile -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $BuildLock) { Remove-Item -LiteralPath $BuildLock -Recurse -Force -ErrorAction SilentlyContinue }
}

Write-Host '==> Done. Launch from the Start Menu (Electron Apps).'
