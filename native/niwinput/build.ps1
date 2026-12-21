# Compila o Niw Input (DLL em 64 e 32 bits + testador) com o Visual Studio Build Tools.
# Saída: resources/niwinput/x64/niwinput.dll, resources/niwinput/x86/niwinput.dll, resources/niwinput/niwinput-teste.exe
$ErrorActionPreference = 'Stop'
$aqui = Split-Path -Parent $MyInvocation.MyCommand.Path
$raiz = Resolve-Path "$aqui\..\.."
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'Visual Studio Build Tools (C++) não encontrado' }
$vcvars = "$vs\VC\Auxiliary\Build\vcvarsall.bat"
$obj = Join-Path $env:TEMP 'niwinput-build'
# camada Vulkan do overlay (niwvk.dll): precisa dos cabeçalhos do Vulkan SDK; os shaders (vk/*.h) ficam no git
$vkSdk = $env:VULKAN_SDK
if ($vkSdk -and (Test-Path "$vkSdk\Bin\glslangValidator.exe")) {
  Push-Location "$aqui\vk"
  & "$vkSdk\Bin\glslangValidator.exe" -V --vn niwvk_vs -o contador_vs.h contador.vert | Out-Null
  & "$vkSdk\Bin\glslangValidator.exe" -V --vn niwvk_fs -o contador_fs.h contador.frag | Out-Null
  Pop-Location
}
# shaders da rede neural do Niw Escala: compilados uma vez aqui (compilar ao abrir levava vários segundos)
$fxc = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\fxc.exe" -ErrorAction SilentlyContinue | Sort-Object FullName | Select-Object -Last 1
if ($fxc) {
  $esc = Resolve-Path "$aqui\..\niwescala"; $partes = @()
  foreach ($v in @(@('CS_F0', 3, 16, 1, 0), @('CS_FM', 16, 16, 0, 0), @('CS_FU', 16, 12, 0, 1), @('CS_L0', 3, 8, 1, 0), @('CS_LM', 8, 8, 0, 0), @('CS_LU', 8, 12, 0, 1), @('CS_M0', 3, 24, 1, 0), @('CS_MM', 24, 24, 0, 0), @('CS_MU', 24, 12, 0, 1))) {
    $tmp = Join-Path $env:TEMP "niw-$($v[0]).h"
    & $fxc.FullName /nologo /T cs_5_0 /E cs /O3 /D "CIN=$($v[1])" /D "COUT=$($v[2])" /D "PRIMEIRA=$($v[3])" /D "ULTIMA=$($v[4])" /Vn $v[0] /Fh $tmp "$esc\rede.hlsl" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "fxc falhou ($($v[0]))" }
    $partes += Get-Content $tmp -Raw
  }
  [IO.File]::WriteAllText("$esc\rede_cs.h", "// Gerado pelo build.ps1 (fxc) a partir de rede.hlsl; não editar à mão`r`n" + ($partes -join "`r`n"))
  # geração de quadros (quadros.hlsl): um shader por etapa; @(nome, entrada, perfil, macros)
  $partes = @()
  foreach ($v in @(@('Q_LUMA0', 'luma0', 'cs_5_0', @()), @('Q_LUMAN', 'lumaN', 'cs_5_0', @()), @('Q_GROSSO', 'grosso', 'cs_5_0', @('JANELA=1')),
                   @('Q_FINO', 'fino', 'cs_5_0', @('JANELA=2', 'SUB=0')), @('Q_FINO0', 'fino', 'cs_5_0', @('JANELA=2', 'SUB=1')),
                   @('Q_MEDIANA', 'mediana', 'cs_5_0', @()), @('Q_CUSTO', 'custoMed', 'cs_5_0', @()), @('Q_VS', 'vs', 'vs_5_0', @()), @('Q_PS', 'ps', 'ps_5_0', @()))) {
    $tmp = Join-Path $env:TEMP "niw-$($v[0]).h"
    $args_ = @('/nologo', '/T', $v[2], '/E', $v[1], '/O3', '/Vn', $v[0], '/Fh', $tmp)
    foreach ($m in $v[3]) { $args_ += @('/D', $m) }
    & $fxc.FullName @args_ "$esc\quadros.hlsl" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "fxc falhou ($($v[0]))" }
    $partes += Get-Content $tmp -Raw
  }
  [IO.File]::WriteAllText("$esc\quadros_cs.h", "// Gerado pelo build.ps1 (fxc) a partir de quadros.hlsl; não editar à mão`r`n" + ($partes -join "`r`n"))
}
foreach ($arq in 'x64', 'x86') {
  $saida = Join-Path $raiz "resources\niwinput\$arq"
  New-Item -ItemType Directory -Force $saida, "$obj\$arq" | Out-Null
  $cmd = "`"$vcvars`" $arq >nul && cd /d `"$obj\$arq`" && cl /nologo /O2 /W3 /MT /LD /utf-8 /DNDEBUG `"$aqui\niwinput.c`" /Fe:`"$saida\niwinput.dll`" /link /DEF:`"$aqui\niwinput.def`" hid.lib setupapi.lib user32.lib kernel32.lib gdi32.lib dxguid.lib opengl32.lib advapi32.lib delayimp.lib /DELAYLOAD:opengl32.dll && cl /nologo /O2 /MT /utf-8 /DUNICODE /D_UNICODE `"$aqui\iniciar.c`" /Fe:`"$saida\niwinput-iniciar.exe`" /link psapi.lib"
  if ($vkSdk) { $cmd += " && cl /nologo /O2 /W3 /MT /LD /utf-8 /DNDEBUG /I`"$vkSdk\Include`" `"$aqui\niwvk.c`" /Fe:`"$saida\niwvk.dll`" /link /DEF:`"$aqui\niwvk.def`" user32.lib gdi32.lib" }
  if ($arq -eq 'x64') { $cmd += " && cl /nologo /O2 /MT /utf-8 `"$aqui\teste.c`" /Fe:`"$raiz\resources\niwinput\niwinput-teste.exe`"" }
  # Niw Escala (upscale com IA): só 64 bits, roda fora do jogo
  if ($arq -eq 'x64') { $cmd += " && cl /nologo /O2 /MT /EHsc /utf-8 /std:c++20 `"$aqui\..\niwescala\niwescala.cpp`" /Fe:`"$saida\niwescala.exe`"" }
  # testes do Niw Escala (qualidade da geração de quadros e "jogo" de teste): ficam em native/niwescala/saida/, fora do pacote
  if ($arq -eq 'x64') {
    $ts = Join-Path $aqui '..\niwescala\saida'; New-Item -ItemType Directory -Force $ts | Out-Null; $ts = (Resolve-Path $ts).Path
    $cmd += " && cl /nologo /O2 /MT /EHsc /utf-8 /std:c++20 `"$aqui\..\niwescala\teste_quadros.cpp`" /Fe:`"$ts\niwescala-teste-quadros.exe`" && cl /nologo /O2 /MT /EHsc /utf-8 `"$aqui\..\niwescala\teste_jogo.cpp`" /Fe:`"$ts\niwescala-teste-jogo.exe`""
  }
  cmd /c $cmd
  if ($LASTEXITCODE -ne 0) { throw "falhou ao compilar ($arq)" }
  Copy-Item "$aqui\niwvk.json" $saida -Force
  Remove-Item "$saida\niwinput.lib", "$saida\niwinput.exp", "$saida\niwvk.lib", "$saida\niwvk.exp" -ErrorAction SilentlyContinue
}
Get-ChildItem "$raiz\resources\niwinput" -Recurse -File | Select-Object FullName, Length
