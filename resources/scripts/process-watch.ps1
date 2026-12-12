# Vigia de processos: a cada N segundos imprime "id|nome|caminho" de cada processo, separados por TAB,
# seguido de uma linha "@@FIM". Fica aberto enquanto o launcher estiver rodando.
param([int]$Intervalo = 5)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
while ($true) {
  $linhas = foreach ($p in [System.Diagnostics.Process]::GetProcesses()) {
    $caminho = ''
    try { $caminho = $p.MainModule.FileName } catch { }
    "$($p.Id)|$($p.ProcessName)|$caminho"
  }
  [Console]::Out.WriteLine(($linhas -join "`t"))
  [Console]::Out.WriteLine('@@FIM')
  [Console]::Out.Flush()
  Start-Sleep -Seconds $Intervalo
}
