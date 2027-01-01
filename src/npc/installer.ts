// Generated for explicit execution by the client owner. This is never run by SWG Tools.
// Keep the script ASCII for Windows PowerShell 5.1. Preserve the original config bytes.
export function installer(treName: string) {
  if (!/^studio_[a-z0-9_]{1,40}\.tre$/.test(treName)) throw Error('Invalid TRE name.')
  return String.raw`[CmdletBinding(SupportsShouldProcess=$true)]
param([Parameter(Mandatory=$true)][string]$ClientFolder, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath $ClientFolder -Force).FullName
$tre = '${treName}'
$source = Join-Path $PSScriptRoot $tre
$target = Join-Path $root $tre
$user = Join-Path $root 'user.cfg'
$backup = Join-Path $root ('user.cfg.' + $tre + '.bak')
$client = Join-Path $root 'client.cfg'
$live = Join-Path $root 'precu_live.cfg'
foreach ($path in @($user,$source,$client,$live)) {
  if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing $path" }
  if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing linked file $path" }
}
$newline = [Environment]::NewLine
$lines = @('', ('# SWG Tools ' + $tre), '[SharedFile]', ('searchTree_00_49=' + $tre), '')
$suffix = [Text.Encoding]::ASCII.GetBytes(($lines -join $newline))
if ($Remove) {
  foreach ($path in @($backup,$target)) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf) -or ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Missing or unsafe backup or TRE.' }
  }
  if (![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($source), [IO.File]::ReadAllBytes($target))) { throw 'The installed TRE changed. Review it manually.' }
  [byte[]]$expected = [IO.File]::ReadAllBytes($backup) + $suffix
  if (![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($user), $expected)) { throw 'user.cfg changed after installation. Remove only the NPC lines and TRE manually.' }
  if ($PSCmdlet.ShouldProcess($root, "Restore user.cfg and remove $tre")) {
    [IO.File]::Copy($backup, $user, $true)
    Remove-Item -LiteralPath $target
    Remove-Item -LiteralPath $backup
  }
  return
}
if ((Test-Path -LiteralPath $backup) -or (Test-Path -LiteralPath $target)) { throw 'TRE or backup exists. Nothing was replaced.' }
$cfg = [IO.File]::ReadAllText($client)
$base = [IO.File]::ReadAllText($live)
$local = [IO.File]::ReadAllText($user)
if ($cfg -notmatch '(?im)^\s*\.include\s+"precu_live\.cfg"' -or $cfg -notmatch '(?im)^\s*\.include\s+"user\.cfg"' -or
    $base -notmatch '(?im)^\s*maxSearchPriority\s*=\s*50\s*$' -or $local -match '(?im)^\s*maxSearchPriority\s*=') {
  throw 'Unsupported client config. See README.txt.'
}
if (($cfg + $newline + $base + $newline + $local) -match '(?im)^\s*(search(Tree|Path|TOC)_00_49\s*=|# SWG (?:Tools|Studio) )') { throw 'Priority 49 is in use. Check existing patches.' }
if ([IO.File]::ReadAllBytes($user) -contains 0) { throw 'Use manual installation for a UTF-16 config.' }
if ($PSCmdlet.ShouldProcess($root, "Back up user.cfg and install $tre")) {
  $stage = Join-Path $root ([IO.Path]::GetRandomFileName())
  $original = [IO.File]::ReadAllBytes($user)
  $stream = [IO.File]::Open($stage, [IO.FileMode]::CreateNew)
  try {
    try {
      $stream.Write($original, 0, $original.Length)
      $stream.Write($suffix, 0, $suffix.Length)
    } finally { $stream.Dispose() }
    [IO.File]::Copy($source, $target)
    try {
      if (![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($user), $original)) { throw 'user.cfg changed while installing. Try again.' }
      [IO.File]::Replace($stage, $user, $backup)
    } catch {
      Remove-Item -LiteralPath $target
      throw
    }
  } finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage }
  }
  Write-Output "Installed $tre. Keep the original ZIP and user.cfg backup for removal."
}
`
}
