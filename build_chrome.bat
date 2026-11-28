@echo off
setlocal
cd /d "%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop'; " ^
  "Add-Type -AssemblyName System.IO.Compression.FileSystem; " ^
  "$src = (Get-Location).Path; " ^
  "$distRoot = Join-Path $src 'dist'; " ^
  "$stage = Join-Path $distRoot 'chrome'; " ^
  "if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }; " ^
  "New-Item -ItemType Directory -Path $stage -Force | Out-Null; " ^
  "$excludeDirs = @('.git', '.github', '.vscode', 'dist', 'build', 'node_modules', 'screenshots'); " ^
  "$excludeExts = @('.bat', '.ps1', '.py', '.zip', '.xpi', '.md', '.log'); " ^
  "$excludeFiles = @('.gitignore', '.DS_Store', 'Thumbs.db'); " ^
  "Get-ChildItem -Path $src -Recurse -File | ForEach-Object { " ^
  "  $rel = $_.FullName.Substring($src.Length + 1); " ^
  "  $parts = $rel.Split('\'); " ^
  "  if ($parts.Length -gt 1 -and ($excludeDirs -contains $parts[0])) { return }; " ^
  "  if ($excludeFiles -contains $_.Name) { return }; " ^
  "  if ($excludeExts -contains $_.Extension.ToLower()) { return }; " ^
  "  $dest = Join-Path $stage $rel; " ^
  "  New-Item -ItemType Directory -Path (Split-Path $dest -Parent) -Force | Out-Null; " ^
  "  Copy-Item $_.FullName -Destination $dest -Force; " ^
  "}; " ^
  "$manifestPath = Join-Path $stage 'manifest.json'; " ^
  "$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json; " ^
  "if ($manifest.PSObject.Properties['browser_specific_settings']) { " ^
  "  $manifest.PSObject.Properties.Remove('browser_specific_settings'); " ^
  "}; " ^
  "if ($manifest.background -and $manifest.background.PSObject.Properties['scripts']) { " ^
  "  $sw = $manifest.background.scripts[0]; " ^
  "  $manifest.background.PSObject.Properties.Remove('scripts'); " ^
  "  if (-not $manifest.background.PSObject.Properties['service_worker']) { " ^
  "    $manifest.background | Add-Member -NotePropertyName 'service_worker' -NotePropertyValue $sw; " ^
  "  }; " ^
  "}; " ^
  "$utf8NoBom = New-Object System.Text.UTF8Encoding($false); " ^
  "[System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 10), $utf8NoBom); " ^
  "$ver = $manifest.version; " ^
  "$zipPath = Join-Path $distRoot ('BAN-Wreckfest2-Admin-Tool-chrome-v' + $ver + '.zip'); " ^
  "if (Test-Path $zipPath) { Remove-Item $zipPath -Force }; " ^
  "$zip = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create'); " ^
  "Get-ChildItem -Path $stage -Recurse -File | ForEach-Object { " ^
  "  $entryName = $_.FullName.Substring($stage.Length + 1).Replace('\', '/'); " ^
  "  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName, 'Optimal') | Out-Null; " ^
  "}; " ^
  "$zip.Dispose(); " ^
  "Write-Host ('Chrome build ready: ' + $zipPath) -ForegroundColor Green;"

if %errorlevel% neq 0 (
  echo Chrome build failed!
  pause
  exit /b 1
)
pause