# Runs only on an ephemeral GitHub Windows runner, never the user's machine.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or -not $env:RUNNER_TEMP) { throw 'Use an ephemeral GitHub runner.' }
$version = (Get-Content package.json | ConvertFrom-Json).version
$installDir = Join-Path $env:RUNNER_TEMP 'SolarSimInstalledQA'
$previousDir = Join-Path $env:RUNNER_TEMP 'SolarSimPreviousQA'
New-Item -ItemType Directory -Path $previousDir | Out-Null
gh release download v2.1.5 --repo WilkerDev1/solarsim-pro --pattern SolarSim-Pro-Setup-2.1.5.exe --dir $previousDir
if ($LASTEXITCODE -ne 0) { throw 'Could not download the known previous release.' }
function Install-QACandidate($setup, [switch]$Updated) {
  # /D= must be the last argument. --updated is what electron-updater passes on an auto-update.
  $arguments = @('/S', "/D=$installDir")
  if ($Updated) { $arguments = @('--updated') + $arguments }
  $process = Start-Process -FilePath $setup -ArgumentList $arguments -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "Installer failed: $($process.ExitCode)" }
  if (-not (Test-Path (Join-Path $installDir 'SolarSim Pro.exe'))) { throw 'Installed executable is missing.' }
}
# Shortcuts on the user's and the public desktop that launch this installation.
function Get-QAShortcuts {
  $shell = New-Object -ComObject WScript.Shell
  $exe = (Join-Path $installDir 'SolarSim Pro.exe').ToLowerInvariant()
  @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')) |
    Where-Object { $_ -and (Test-Path $_) } |
    ForEach-Object { Get-ChildItem -Path $_ -Filter '*.lnk' } |
    Where-Object { $shell.CreateShortcut($_.FullName).TargetPath.ToLowerInvariant() -eq $exe }
}
function Assert-SingleUserInstall($label) {
  $links = @(Get-QAShortcuts)
  if ($links.Count -ne 1 -or $links[0].Name -ne 'SolarSim Pro.lnk') { throw "${label}: expected one 'SolarSim Pro.lnk', found $($links.Count): $($links.Name -join ', ')" }
  $machineKeys = @(Get-ChildItem 'HKLM:\Software' -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).InstallLocation -eq $installDir })
  if ($machineKeys.Count -ne 0) { throw "${label}: unexpected per-machine installation." }
}
Install-QACandidate (Join-Path $previousDir 'SolarSim-Pro-Setup-2.1.5.exe')
Assert-SingleUserInstall 'Fresh 2.1.5 install'
$asar = Join-Path $installDir 'resources/app.asar'
$oldVersion = node -e "process.stdout.write(JSON.parse(require('@electron/asar').extractFile(process.argv[1],'package.json').toString()).version)" $asar
if ($LASTEXITCODE -ne 0 -or $oldVersion -ne '2.1.5') { throw 'Previous installed version is invalid.' }
Install-QACandidate (Join-Path (Get-Location) "release/SolarSim-Pro-Setup-$version.exe")
$newVersion = node -e "process.stdout.write(JSON.parse(require('@electron/asar').extractFile(process.argv[1],'package.json').toString()).version)" $asar
if ($LASTEXITCODE -ne 0 -or $newVersion -ne $version) { throw 'Upgrade did not install the candidate version.' }
Assert-SingleUserInstall 'Manual upgrade'
# Auto-update path: run again as electron-updater does; the shortcut stays single, and one the user deleted is not recreated.
Install-QACandidate (Join-Path (Get-Location) "release/SolarSim-Pro-Setup-$version.exe") -Updated
Assert-SingleUserInstall 'Silent --updated reinstall'
Get-QAShortcuts | Remove-Item
Install-QACandidate (Join-Path (Get-Location) "release/SolarSim-Pro-Setup-$version.exe") -Updated
if (@(Get-QAShortcuts).Count -ne 0) { throw 'Auto-update recreated a desktop shortcut the user deleted.' }
if (-not (Test-Path (Join-Path $installDir 'resources/electsun-emblem-transparent.png'))) { throw 'Packaged application icon is missing.' }
node scripts/qa/installedStart.mjs (Join-Path $installDir 'SolarSim Pro.exe')
if ($LASTEXITCODE -ne 0) { throw 'Installed executable failed to start.' }
node scripts/qa/runElectronRuntime.mjs $asar
if ($LASTEXITCODE -ne 0) { throw 'Installed ASAR runtime failed.' }
Write-Output 'PASS: NSIS installation of 2.1.5, upgrade to candidate, single per-user shortcut, --updated keeps the user''s shortcut choice, installed runtime/IPC.'
