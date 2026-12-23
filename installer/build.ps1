# Builds Archbeam-Setup-<version>.exe: the custom installer UI with the
# app payload zip embedded as a manifest resource.
#
#   powershell -File installer/build.ps1 -Version 1.1.0 `
#       -PayloadZip payload.zip -Output Archbeam-Setup-1.1.0.exe
#
# Uses the inbox .NET Framework compiler (csc.exe) — no SDK, no NuGet,
# nothing to install on the runner or on user machines.

param(
    [Parameter(Mandatory = $true)][string]$Version,
    [Parameter(Mandatory = $true)][string]$PayloadZip,
    [Parameter(Mandatory = $true)][string]$Output
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$work = Join-Path ([IO.Path]::GetTempPath()) ("archbeam-setup-build-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null

try {
    if (-not (Test-Path $PayloadZip)) { throw "Payload zip not found: $PayloadZip" }
    $payloadSize = (Get-Item $PayloadZip).Length
    if ($payloadSize -lt 10MB) { throw "Payload zip suspiciously small: $payloadSize bytes" }

    # ---- version info (assembly attributes + BuildInfo class) ----
    $parts = $Version -split '\.'
    while ($parts.Count -lt 4) { $parts += '0' }
    $assemblyVersion = ($parts[0..3] -join '.')
    $buildInfo = @"
using System.Reflection;
[assembly: AssemblyTitle("Archbeam Setup")]
[assembly: AssemblyProduct("Archbeam")]
[assembly: AssemblyCompany("Vineet Singh")]
[assembly: AssemblyCopyright("Copyright (c) Vineet Singh")]
[assembly: AssemblyVersion("$assemblyVersion")]
[assembly: AssemblyFileVersion("$assemblyVersion")]
namespace ArchbeamSetup
{
    internal static class BuildInfo
    {
        public const string Version = "$Version";
    }
}
"@
    $buildInfoPath = Join-Path $work 'BuildInfo.cs'
    Set-Content -Path $buildInfoPath -Value $buildInfo -Encoding UTF8

    # ---- icon: arch logo drawn to PNG, wrapped as a PNG-in-ICO ----
    Add-Type -AssemblyName System.Drawing
    $size = 256
    $bmp = New-Object Drawing.Bitmap($size, $size)
    $g = [Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([Drawing.Color]::FromArgb(0x0A, 0x0D, 0x10))
    $amber = [Drawing.Color]::FromArgb(0xF2, 0xA3, 0x3C)
    $green = [Drawing.Color]::FromArgb(0x41, 0xD9, 0x8D)
    $pen = New-Object Drawing.Pen($amber, 26)
    $pen.StartCap = [Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [Drawing.Drawing2D.LineCap]::Round
    $path = New-Object Drawing.Drawing2D.GraphicsPath
    $path.AddArc(43, 30, 170, 170, 180, 180)
    $path.AddLine(213, 115, 213, 226)
    $path.AddLine(43, 226, 43, 115)
    $g.DrawPath($pen, $path)
    $brush = New-Object Drawing.SolidBrush($green)
    $g.FillEllipse($brush, 108, 178, 40, 40)
    $g.Dispose()

    $pngStream = New-Object IO.MemoryStream
    $bmp.Save($pngStream, [Drawing.Imaging.ImageFormat]::Png)
    $pngBytes = $pngStream.ToArray()
    $bmp.Dispose()

    $iconPath = Join-Path $work 'archbeam.ico'
    $fs = [IO.File]::Create($iconPath)
    $bw = New-Object IO.BinaryWriter($fs)
    $bw.Write([uint16]0)          # reserved
    $bw.Write([uint16]1)          # type: icon
    $bw.Write([uint16]1)          # image count
    $bw.Write([byte]0)            # width 256
    $bw.Write([byte]0)            # height 256
    $bw.Write([byte]0)            # palette
    $bw.Write([byte]0)            # reserved
    $bw.Write([uint16]1)          # planes
    $bw.Write([uint16]32)         # bits per pixel
    $bw.Write([uint32]$pngBytes.Length)
    $bw.Write([uint32]22)         # offset of PNG data
    $bw.Write($pngBytes)
    $bw.Flush()
    $fs.Close()

    # ---- compile ----
    $cscCandidates = @(
        "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
        "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
    )
    $csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $csc) { throw 'csc.exe (.NET Framework) not found on this machine.' }

    $outFull = [IO.Path]::GetFullPath($Output)
    $payloadFull = [IO.Path]::GetFullPath($PayloadZip)

    & $csc /nologo /target:winexe /platform:anycpu /optimize+ `
        "/out:$outFull" `
        "/win32icon:$iconPath" `
        "/resource:$payloadFull,ArchbeamPayload.zip" `
        /reference:System.dll `
        /reference:System.Core.dll `
        /reference:System.Drawing.dll `
        /reference:System.Windows.Forms.dll `
        /reference:System.IO.Compression.dll `
        (Join-Path $root 'ArchbeamSetup.cs') `
        (Join-Path $root 'SetupForm.cs') `
        $buildInfoPath
    if ($LASTEXITCODE -ne 0) { throw "csc.exe failed with exit code $LASTEXITCODE" }

    $setupSize = (Get-Item $outFull).Length
    if ($setupSize -lt $payloadSize) {
        throw "Setup exe ($setupSize bytes) is smaller than its payload ($payloadSize bytes) — embedding failed."
    }
    Write-Host "Built $outFull ($([Math]::Round($setupSize / 1MB, 1)) MB, payload $([Math]::Round($payloadSize / 1MB, 1)) MB)"
}
finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
