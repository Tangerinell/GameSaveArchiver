$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
$env:PATH = "$cargoBin;$env:PATH"

Push-Location $repoRoot
try {
    npm run tauri build -- --no-bundle
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri release build failed with exit code $LASTEXITCODE"
    }

    $config = Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
    $version = $config.version
    $executable = "src-tauri\target\release\gamesave_archiver.exe"
    if (-not (Test-Path -LiteralPath $executable)) {
        throw "Release executable was not created: $executable"
    }

    $outputDirectory = "portable-release"
    $packageDirectory = Join-Path $outputDirectory "GameSaveArchiver"
    New-Item -ItemType Directory -Path $packageDirectory -Force | Out-Null
    Copy-Item -LiteralPath $executable -Destination (Join-Path $packageDirectory "GameSaveArchiver.exe") -Force

    $baseName = "GameSaveArchiver_${version}_x64_portable"
    $existingPackages = Get-ChildItem -LiteralPath $outputDirectory -File -Filter "$baseName*.zip" -ErrorAction SilentlyContinue
    if ($existingPackages) {
        $revisions = $existingPackages | ForEach-Object {
            if ($_.BaseName -match "_r([0-9]+)$") { [int]$Matches[1] }
            else { 1 }
        }
        $revision = [Math]::Max(2, (($revisions | Measure-Object -Maximum).Maximum + 1))
        $zipPath = Join-Path $outputDirectory "${baseName}_r$revision.zip"
    }
    else {
        $zipPath = Join-Path $outputDirectory "$baseName.zip"
    }
    Compress-Archive -Path (Join-Path $packageDirectory "GameSaveArchiver.exe") `
        -DestinationPath $zipPath -CompressionLevel Optimal -Force

    Write-Output "Portable package created: $((Resolve-Path -LiteralPath $zipPath).Path)"
}
finally {
    Pop-Location
}
