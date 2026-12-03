# Reads the files of tools/colour-check.mjs (out/colour/) with Windows' own decoders and colour management (WIC and WCS,
# through .NET's imaging classes), which are not ours (phase C3):
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/colour-wic.ps1 [-Folder out/colour]
#
# Each PNG and TIFF must carry a profile the system reads, and its picture, converted by it to the sRGB file's at 16 bits,
# must be the 16-bit sRGB picture of the same render: within half a level of 255 for a 16-bit file with sRGB's primaries,
# and within 3 levels, 0.3 on average, for the others. Those 3 are this colour engine's own roughness in the darks of a
# saturated colour: the numbers of the profiles worked out in double precision on these same 16-bit files gave the sRGB
# picture back within 0.02 levels (2026-12-03), and LittleCMS agrees with them.
# A float TIFF is asked for its profile and its samples' format.

param([string]$Folder = 'out/colour')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore, WindowsBase
$failed = 0
$root = (Resolve-Path $Folder).Path

function Open-Frame([string]$Name) {
  $uri = New-Object System.Uri((Join-Path $root $Name))
  $options = [System.Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat -bor [System.Windows.Media.Imaging.BitmapCreateOptions]::IgnoreColorProfile
  return [System.Windows.Media.Imaging.BitmapDecoder]::Create($uri, $options, [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad).Frames[0]
}

function Get-Words($Source) {
  $wide = New-Object System.Windows.Media.Imaging.FormatConvertedBitmap($Source, [System.Windows.Media.PixelFormats]::Rgba64, $null, 0)
  $words = New-Object 'uint16[]' ($wide.PixelWidth * 4 * $wide.PixelHeight)
  $wide.CopyPixels($words, $wide.PixelWidth * 8, 0)
  return , $words
}

function Write-Check([string]$Name, [bool]$Ok, [string]$Detail) {
  if (-not $Ok) { $script:failed++ }
  Write-Output ("{0} {1} {2}" -f $(if ($Ok) { 'ok  ' } else { 'FAIL' }), $Name, $Detail)
}

$reference = Get-Words (Open-Frame 'png16-SRGB.png')
# Towards the profile of our own sRGB file, read by the system like the others.
$srgb = (Open-Frame 'png16-SRGB.png').ColorContexts[0]
foreach ($file in Get-ChildItem $root -File | Where-Object { $_.Name -match '^(png|tiff)(8|16)-' } | Sort-Object Name) {
  $frame = Open-Frame $file.Name
  $contexts = $frame.ColorContexts
  if ($null -eq $contexts -or $contexts.Count -eq 0) { Write-Check $file.Name $false 'no profile'; continue }
  # The converter takes 16 bits only with an alpha.
  $source = if ($file.Name -match '16-') { New-Object System.Windows.Media.Imaging.FormatConvertedBitmap($frame, [System.Windows.Media.PixelFormats]::Rgba64, $null, 0) } else { $frame }
  $converted = New-Object System.Windows.Media.Imaging.ColorConvertedBitmap($source, $contexts[0], $srgb, [System.Windows.Media.PixelFormats]::Rgba64)
  $words = Get-Words $converted
  $most = 0.0
  $sum = 0.0
  for ($i = 0; $i -lt $words.Length; $i++) {
    $d = [Math]::Abs([int]$words[$i] - [int]$reference[$i]) / 257
    $sum += $d
    if ($d -gt $most) { $most = $d }
  }
  $limit = if ($file.Name -match '16-(SRGB|LINEAR)') { 0.5 } else { 3 }
  Write-Check $file.Name ($most -le $limit -and $sum / $words.Length -le 0.3) ("{0}: {1:N2} levels of 255 at most, {2:N3} on average" -f $frame.Format, $most, ($sum / $words.Length))
}
foreach ($file in Get-ChildItem $root -File | Where-Object { $_.Name -like 'tiff32-*' } | Sort-Object Name) {
  $frame = Open-Frame $file.Name
  $has = $null -ne $frame.ColorContexts -and $frame.ColorContexts.Count -gt 0
  Write-Check $file.Name $has ("{0}, {1}" -f $frame.Format, $(if ($has) { 'with a profile' } else { 'no profile' }))
}
exit $(if ($failed -gt 0) { 1 } else { 0 })
