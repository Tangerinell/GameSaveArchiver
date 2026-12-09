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
    $executable = "src-tauri\target\release\savebackup_timer.exe"
    if (-not (Test-Path -LiteralPath $executable)) {
        throw "Release executable was not created: $executable"
    }

    $outputDirectory = "portable-release"
    $packageDirectory = Join-Path $outputDirectory "SaveBackupTimer"
    New-Item -ItemType Directory -Path $packageDirectory -Force | Out-Null
    Copy-Item -LiteralPath $executable -Destination (Join-Path $packageDirectory "SaveBackupTimer.exe") -Force

    $portableReadme = @"
SaveBackup Timer $version - Portable Windows application

Extract SaveBackupTimer.exe and README.txt into a writable folder, then run SaveBackupTimer.exe.

Settings and archive history are saved in the data folder beside SaveBackupTimer.exe. Keep this folder with the executable when moving the app.

If you enable startup at sign-in, keep the app in the same location. After moving the app, turn startup off and on again in the app.

Windows requires the Microsoft Edge WebView2 Runtime.
"@
    Set-Content -LiteralPath (Join-Path $packageDirectory "README.txt") -Value $portableReadme -Encoding utf8

    $baseName = "SaveBackupTimer_${version}_x64_portable"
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
    Compress-Archive -Path @(
        (Join-Path $packageDirectory "SaveBackupTimer.exe"),
        (Join-Path $packageDirectory "README.txt")
    ) -DestinationPath $zipPath -CompressionLevel Optimal -Force

    Write-Output "Portable package created: $((Resolve-Path -LiteralPath $zipPath).Path)"
}
finally {
    Pop-Location
}
