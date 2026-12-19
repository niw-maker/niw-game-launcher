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
foreach ($arq in 'x64', 'x86') {
  $saida = Join-Path $raiz "resources\niwinput\$arq"
  New-Item -ItemType Directory -Force $saida, "$obj\$arq" | Out-Null
  $cmd = "`"$vcvars`" $arq >nul && cd /d `"$obj\$arq`" && cl /nologo /O2 /W3 /MT /LD /utf-8 /DNDEBUG `"$aqui\niwinput.c`" /Fe:`"$saida\niwinput.dll`" /link /DEF:`"$aqui\niwinput.def`" hid.lib setupapi.lib user32.lib kernel32.lib gdi32.lib dxguid.lib opengl32.lib delayimp.lib /DELAYLOAD:opengl32.dll && cl /nologo /O2 /MT /utf-8 /DUNICODE /D_UNICODE `"$aqui\iniciar.c`" /Fe:`"$saida\niwinput-iniciar.exe`""
  if ($arq -eq 'x64') { $cmd += " && cl /nologo /O2 /MT /utf-8 `"$aqui\teste.c`" /Fe:`"$raiz\resources\niwinput\niwinput-teste.exe`"" }
  cmd /c $cmd
  if ($LASTEXITCODE -ne 0) { throw "falhou ao compilar ($arq)" }
  Remove-Item "$saida\niwinput.lib", "$saida\niwinput.exp" -ErrorAction SilentlyContinue
}
Get-ChildItem "$raiz\resources\niwinput" -Recurse -File | Select-Object FullName, Length
