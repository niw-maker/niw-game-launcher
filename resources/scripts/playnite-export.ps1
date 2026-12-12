# Lê (somente leitura) a biblioteca do Playnite e imprime JSON.
# Copia os .db para uma pasta temporária antes de abrir: o original nunca é tocado.
param(
  [Parameter(Mandatory = $true)][string]$PlayniteDir,
  [Parameter(Mandatory = $true)][string]$OutFile
)
$ErrorActionPreference = 'Stop'
$tmp = Join-Path $env:TEMP ("niwgl-playnite-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Add-Type -Path (Join-Path $PlayniteDir 'LiteDB.dll')
  function Read-Collection([string]$name) {
    $src = Join-Path $PlayniteDir "library\$name.db"
    if (-not (Test-Path $src)) { return @() }
    $dst = Join-Path $tmp "$name.db"
    Copy-Item $src $dst
    $db = New-Object LiteDB.LiteDatabase("Filename=$dst;Mode=ReadOnly")
    try {
      $first = @($db.GetCollectionNames())[0]
      $coll = $db.GetCollection($first)
      $list = @()
      foreach ($d in $coll.FindAll()) { $list += ,$d }
      return ,$list
    } finally { $db.Dispose() }
  }
  function Get-Str($doc, [string]$key) {
    if ($doc.ContainsKey($key) -and -not $doc[$key].IsNull) { return $doc[$key].AsString }
    return $null
  }
  $statuses = @{}
  foreach ($s in (Read-Collection 'completionstatuses')) { $statuses[$s['_id'].AsGuid.ToString()] = $s['Name'].AsString }
  $sources = @{}
  foreach ($s in (Read-Collection 'sources')) { $sources[$s['_id'].AsGuid.ToString()] = $s['Name'].AsString }

  $games = @()
  foreach ($g in (Read-Collection 'games')) {
    $id = $g['_id'].AsGuid.ToString()
    $action = $null
    if ($g.ContainsKey('GameActions') -and $g['GameActions'].IsArray) {
      foreach ($a in $g['GameActions'].AsArray) {
        $doc = $a.AsDocument
        if ($doc.ContainsKey('IsPlayAction') -and $doc['IsPlayAction'].AsBoolean) {
          $action = @{ type = $doc['Type'].AsInt32; path = (Get-Str $doc 'Path'); arguments = (Get-Str $doc 'Arguments'); workingDir = (Get-Str $doc 'WorkingDir') }
          break
        }
      }
    }
    $statusId = $null
    if ($g.ContainsKey('CompletionStatusId') -and -not $g['CompletionStatusId'].IsNull) { $statusId = $g['CompletionStatusId'].AsGuid.ToString() }
    $sourceId = $null
    if ($g.ContainsKey('SourceId') -and -not $g['SourceId'].IsNull) { $sourceId = $g['SourceId'].AsGuid.ToString() }
    $lastActivity = $null
    if ($g.ContainsKey('LastActivity') -and -not $g['LastActivity'].IsNull) { $lastActivity = $g['LastActivity'].AsDateTime.ToUniversalTime().ToString('o') }
    $games += [ordered]@{
      id = $id
      name = (Get-Str $g 'Name')
      gameId = (Get-Str $g 'GameId')
      pluginId = $(if ($g.ContainsKey('PluginId')) { $g['PluginId'].AsGuid.ToString() } else { $null })
      source = $(if ($sourceId) { $sources[$sourceId] } else { $null })
      installDirectory = (Get-Str $g 'InstallDirectory')
      isInstalled = $(if ($g.ContainsKey('IsInstalled')) { $g['IsInstalled'].AsBoolean } else { $false })
      playtime = $(if ($g.ContainsKey('Playtime')) { [int64]$g['Playtime'].AsInt64 } else { 0 })
      playCount = $(if ($g.ContainsKey('PlayCount')) { [int64]$g['PlayCount'].AsInt64 } else { 0 })
      favorite = $(if ($g.ContainsKey('Favorite')) { $g['Favorite'].AsBoolean } else { $false })
      hidden = $(if ($g.ContainsKey('Hidden')) { $g['Hidden'].AsBoolean } else { $false })
      completionStatus = $(if ($statusId) { $statuses[$statusId] } else { $null })
      lastActivity = $lastActivity
      coverImage = (Get-Str $g 'CoverImage')
      backgroundImage = (Get-Str $g 'BackgroundImage')
      description = (Get-Str $g 'Description')
      action = $action
    }
  }
  $json = ConvertTo-Json -InputObject @($games) -Depth 6 -Compress
  [System.IO.File]::WriteAllText($OutFile, $json, (New-Object System.Text.UTF8Encoding($false)))
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
