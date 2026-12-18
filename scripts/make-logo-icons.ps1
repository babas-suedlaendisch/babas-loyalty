param([string]$Logo, [string]$Root)
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($Logo)

# Ausschnitt: das rote Band mit "BaBa's" und Kochmuetze (ohne Untertitel)
$crop = New-Object System.Drawing.Rectangle(0, 235, 1024, 352)

function Save-Png($w, $h, $path, $mode) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'HighQuality'; $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'
  if ($mode -eq 'transparent') { $g.Clear([System.Drawing.Color]::Transparent) } else { $g.Clear([System.Drawing.Color]::White) }
  # Breite des Bandes: Icon = 84% (maskable-sicher), Logo = volle Breite
  $scaleW = if ($mode -eq 'wide' -or $mode -eq 'transparent') { $w } else { [int]($w * 0.84) }
  $scaleH = [int]($scaleW * $crop.Height / $crop.Width)
  if ($scaleH -gt $h) { $scaleH = $h; $scaleW = [int]($h * $crop.Width / $crop.Height) }
  $x = [int](($w - $scaleW) / 2); $y = [int](($h - $scaleH) / 2)
  $g.DrawImage($src, (New-Object System.Drawing.Rectangle($x, $y, $scaleW, $scaleH)), $crop, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  Write-Host "ok $path"
}

$pub = Join-Path $Root 'public'
$pm  = Join-Path $Root 'pass-model\babas.pass'
Save-Png 192 192 (Join-Path $pub 'icon-192.png') 'square'
Save-Png 512 512 (Join-Path $pub 'icon-512.png') 'square'
Save-Png 660 660 (Join-Path $pub 'logo.png') 'square'      # Google Wallet (quadratisch)
Save-Png 29 29 (Join-Path $pm 'icon.png') 'square'
Save-Png 58 58 (Join-Path $pm 'icon@2x.png') 'square'
Save-Png 87 87 (Join-Path $pm 'icon@3x.png') 'square'
Save-Png 160 50 (Join-Path $pm 'logo.png') 'wide'          # Apple Wallet Logo
Save-Png 320 100 (Join-Path $pm 'logo@2x.png') 'wide'
$src.Dispose()

