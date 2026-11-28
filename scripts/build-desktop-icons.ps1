$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$destination = Join-Path (Split-Path $PSScriptRoot -Parent) 'DesktopIntegration'
New-Item -ItemType Directory -Path $destination -Force | Out-Null
foreach ($kind in @('server','audio')) {
    $frames = [Collections.Generic.List[byte[]]]::new()
    $sizes = @(16,24,32,48,64,128,256)
    foreach ($size in $sizes) {
        $bitmap = [Drawing.Bitmap]::new($size,$size)
        $g = [Drawing.Graphics]::FromImage($bitmap)
        $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.ScaleTransform($size / 256.0, $size / 256.0)
        $bg = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($(if($kind -eq 'server'){'#23765F'}else{'#3D62BF'})))
        $white = [Drawing.SolidBrush]::new([Drawing.Color]::White)
        $accent = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($(if($kind -eq 'server'){'#A1E8B9'}else{'#8FE6FF'})))
        $pen = [Drawing.Pen]::new([Drawing.Color]::White,18)
        $pen.StartCap = [Drawing.Drawing2D.LineCap]::Round
        $pen.EndCap = [Drawing.Drawing2D.LineCap]::Round
        try {
            $g.Clear([Drawing.Color]::Transparent)
            $g.FillEllipse($bg,8,8,240,240)
            if($kind -eq 'server') {
                $g.FillRectangle($white,61,66,134,38)
                $g.FillRectangle($white,61,122,134,38)
                $g.FillRectangle($white,61,178,134,18)
                $g.FillEllipse($bg,73,76,16,16)
                $g.FillEllipse($bg,73,132,16,16)
                $g.FillRectangle($accent,155,77,24,14)
                $g.FillRectangle($accent,155,133,24,14)
            } else {
                $g.DrawArc($pen,65,58,126,124,180,180)
                $g.DrawLine($pen,65,119,65,164)
                $g.DrawLine($pen,191,119,191,164)
                $g.FillRectangle($white,48,121,34,62)
                $g.FillRectangle($white,174,121,34,62)
                $g.FillRectangle($accent,109,132,12,45)
                $g.FillRectangle($accent,134,114,12,63)
                $g.FillEllipse($accent,107,184,43,13)
            }
            $memory = [IO.MemoryStream]::new()
            try { $bitmap.Save($memory,[Drawing.Imaging.ImageFormat]::Png); $frames.Add($memory.ToArray()) } finally { $memory.Dispose() }
            if($size -eq 256){ $bitmap.Save((Join-Path $destination "$kind.png"),[Drawing.Imaging.ImageFormat]::Png) }
        } finally { $pen.Dispose(); $bg.Dispose(); $white.Dispose(); $accent.Dispose(); $g.Dispose(); $bitmap.Dispose() }
    }
    $stream = [IO.File]::Create((Join-Path $destination "$kind.ico"))
    $writer = [IO.BinaryWriter]::new($stream)
    try {
        $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$sizes.Length)
        $offset = 6 + 16 * $sizes.Length
        for($i=0;$i -lt $sizes.Length;$i++) {
            $dimension = if($sizes[$i] -eq 256){0}else{$sizes[$i]}
            $writer.Write([byte]$dimension); $writer.Write([byte]$dimension)
            $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([uint16]1); $writer.Write([uint16]32)
            $writer.Write([uint32]$frames[$i].Length); $writer.Write([uint32]$offset)
            $offset += $frames[$i].Length
        }
        foreach($frame in $frames){ $writer.Write($frame) }
    } finally { $writer.Dispose(); $stream.Dispose() }
}
