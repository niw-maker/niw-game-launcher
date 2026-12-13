# Gera build/icon.png (512x512): controle de videogame branco sobre um quadrado arredondado roxo→ciano.
# Uso: powershell -ExecutionPolicy Bypass -File scripts/gerar-icone.ps1 build/icon.png
param([string]$Saida = 'build/icon.png')
Add-Type -AssemblyName System.Drawing
$s = 512
$bmp = New-Object System.Drawing.Bitmap $s, $s
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([System.Drawing.Color]::Transparent)

function RoundRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddArc($x, $y, $r, $r, 180, 90); $p.AddArc($x + $w - $r, $y, $r, $r, 270, 90)
  $p.AddArc($x + $w - $r, $y + $h - $r, $r, $r, 0, 90); $p.AddArc($x, $y + $h - $r, $r, $r, 90, 90)
  $p.CloseFigure(); return $p
}

# fundo
$bg = RoundRect 16 16 480 480 140
$grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $s, $s), ([System.Drawing.Color]::FromArgb(255, 124, 92, 255)), ([System.Drawing.Color]::FromArgb(255, 34, 211, 238))
$g.FillPath($grad, $bg)
# brilho suave no topo
# (o gradiente cobre a altura toda: um gradiente menor se repetiria e criaria uma faixa)
$shine = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 15), (New-Object System.Drawing.Point 0, 497), ([System.Drawing.Color]::FromArgb(70, 255, 255, 255)), ([System.Drawing.Color]::FromArgb(0, 255, 255, 255))
$g.FillPath($shine, $bg)

# corpo do controle: barra central + duas alças
$white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
# cada peça pintada separada (somar as formas num caminho só deixava as sobreposições vazadas)
$g.FillPath($white, (RoundRect 96 168 320 150 120))
$g.FillEllipse($white, 86, 200, 150, 170)
$g.FillEllipse($white, 276, 200, 150, 170)

# sombra das peças (cor do fundo)
$dark = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 60, 52, 140))
# direcional (cruz)
$g.FillPath($dark, (RoundRect 142 226 26 74 10))
$g.FillPath($dark, (RoundRect 118 250 74 26 10))
# botões
$cols = @(@(255, 239, 68, 68), @(255, 34, 197, 94), @(255, 59, 130, 246), @(255, 245, 158, 11))
$pos = @(@(352, 222), @(380, 250), @(324, 250), @(352, 278))
for ($i = 0; $i -lt 4; $i++) {
  $b = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($cols[$i][0], $cols[$i][1], $cols[$i][2], $cols[$i][3]))
  $g.FillEllipse($b, $pos[$i][0] - 15, $pos[$i][1] - 15, 30, 30)
}
# botões do meio
$g.FillPath($dark, (RoundRect 226 214 24 12 6))
$g.FillPath($dark, (RoundRect 262 214 24 12 6))

$bmp.Save($Saida, [System.Drawing.Imaging.ImageFormat]::Png)
