# Gera build/icon.png (512x512): controle de videogame rosa sobre um quadrado arredondado carvão.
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
$grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point $s, $s), ([System.Drawing.Color]::FromArgb(255, 44, 40, 52)), ([System.Drawing.Color]::FromArgb(255, 14, 13, 18))
$g.FillPath($grad, $bg)
# brilho suave no topo
# (o gradiente cobre a altura toda: um gradiente menor se repetiria e criaria uma faixa)
$shine = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 15), (New-Object System.Drawing.Point 0, 497), ([System.Drawing.Color]::FromArgb(40, 249, 168, 212)), ([System.Drawing.Color]::FromArgb(0, 249, 168, 212))
$g.FillPath($shine, $bg)

# corpo do controle: barra central + duas alças
$white = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 160), (New-Object System.Drawing.Point 0, 380), ([System.Drawing.Color]::FromArgb(255, 251, 191, 222)), ([System.Drawing.Color]::FromArgb(255, 236, 72, 153))
# cada peça pintada separada (somar as formas num caminho só deixava as sobreposições vazadas)
$g.FillPath($white, (RoundRect 96 168 320 150 120))
$g.FillEllipse($white, 86, 200, 150, 170)
$g.FillEllipse($white, 276, 200, 150, 170)

# sombra das peças (cor do fundo)
$dark = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 28, 24, 34))
# direcional (cruz)
$g.FillPath($dark, (RoundRect 142 226 26 74 10))
$g.FillPath($dark, (RoundRect 118 250 74 26 10))
# botões
$cols = @(@(255, 28, 24, 34), @(255, 28, 24, 34), @(255, 28, 24, 34), @(255, 28, 24, 34))
$pos = @(@(352, 222), @(380, 250), @(324, 250), @(352, 278))
for ($i = 0; $i -lt 4; $i++) {
  $b = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($cols[$i][0], $cols[$i][1], $cols[$i][2], $cols[$i][3]))
  $g.FillEllipse($b, $pos[$i][0] - 15, $pos[$i][1] - 15, 30, 30)
}
# botões do meio
$g.FillPath($dark, (RoundRect 226 214 24 12 6))
$g.FillPath($dark, (RoundRect 262 214 24 12 6))

$bmp.Save($Saida, [System.Drawing.Imaging.ImageFormat]::Png)
