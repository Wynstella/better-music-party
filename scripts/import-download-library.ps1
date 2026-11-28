param([string]$MusicPath = 'E:\Music', [string]$DataPath = "$env:LOCALAPPDATA\MusicParty", [string]$TagLibPath = "$PSScriptRoot\..\..\音乐整理器\lib\TagLibSharp.dll")
$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $TagLibPath))
$ids = [Collections.Generic.HashSet[string]]::new()
$tracks = [Collections.Generic.List[object]]::new()
function Read-CloudId([string]$comment) {
    if ($comment -notlike "163 key(Don't modify):*") { return }
    $aes = [Security.Cryptography.Aes]::Create()
    try {
        $aes.Mode = 'ECB'; $aes.Key = [byte[]](35,49,52,108,106,107,95,33,92,93,38,48,85,60,39,40)
        $bytes = [Convert]::FromBase64String($comment.Substring($comment.IndexOf(':') + 1))
        $dec = $aes.CreateDecryptor(); try { $plain = $dec.TransformFinalBlock($bytes,0,$bytes.Length) } finally { $dec.Dispose() }
        $text = [Text.Encoding]::UTF8.GetString($plain); if ($text.StartsWith('music:')) { return ($text.Substring(6) | ConvertFrom-Json).musicId }
    } catch {} finally { $aes.Dispose() }
}
function Read-NcmId([string]$path) {
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($path))
    try {
        if ([Text.Encoding]::ASCII.GetString($reader.ReadBytes(8)) -ne 'CTENFDAM') { return }
        $reader.BaseStream.Position = 10; $skip = $reader.ReadUInt32(); $reader.BaseStream.Position += $skip
        $size = $reader.ReadUInt32(); if ($size -gt 1048576) { return }
        $bytes = $reader.ReadBytes($size); for ($i=0; $i -lt $bytes.Length; $i++) { $bytes[$i] = $bytes[$i] -bxor 99 }
        return Read-CloudId ([Text.Encoding]::UTF8.GetString($bytes))
    } finally { $reader.Dispose() }
}
$count=0; $identified=0; $idfiles=0
foreach ($file in (Get-ChildItem -LiteralPath $MusicPath -Recurse -File)) {
    if ($file.Extension -notin '.mp3','.flac','.ncm','.m4a','.ogg','.opus','.wav','.aiff','.ape','.wma','.aac','.alac','.wv') { continue }
    $count++; $audio=$null; $id=$null
    try {
        if ($file.Extension -eq '.ncm') { $id=Read-NcmId $file.FullName }
        else {
            $audio=[TagLib.File]::Create($file.FullName); $tag=$audio.Tag; $id=Read-CloudId $tag.Comment
            if (!$id -and $file.Extension -eq '.flac') {
                $x=$audio.GetTag([TagLib.TagTypes]::Xiph)
                if ($x) { foreach ($field in 'NETEASE_MUSIC_ID','NETEASE_SONG_ID','NETEASE_ID','MUSIC163ID','MUSIC163_ID') { $v=$x.GetFirstField($field); if ($v -match '^[1-9]\d{0,18}$') { $id=$v;break } } }
            }
        }
        if ("$id" -match '^[1-9]\d{0,18}$') { [void]$ids.Add("$id"); $idfiles++; $identified++ }
        elseif ($audio -and $tag.Title -and $tag.Performers.Count -gt 0 -and $tag.Album) { $tracks.Add(@{name=$tag.Title;artists=@($tag.Performers);album=$tag.Album}); $identified++ }
    } catch { Write-Verbose $_ } finally { if ($audio) { $audio.Dispose() } }
}
[IO.Directory]::CreateDirectory($DataPath) | Out-Null
$target=Join-Path $DataPath 'download-import.json'; $tmp="$target.$([guid]::NewGuid()).tmp"
@{ ids=@($ids | Sort-Object); tracks=$tracks.ToArray() } | ConvertTo-Json -Depth 5 -Compress | Set-Content -Encoding utf8 $tmp
[IO.File]::Move($tmp,$target,$true)
[pscustomobject]@{Scanned=$count;Identified=$identified;WithCloudId=$idfiles;DistinctIds=$ids.Count;ByTags=$tracks.Count;Unmatched=$count-$identified}
