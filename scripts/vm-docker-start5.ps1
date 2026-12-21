param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$WorkDir = 'D:\Code\ToTravel'
)

$ErrorActionPreference = 'Stop'

$tmpDir = Join-Path $WorkDir 'tmp'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$logPath = Join-Path $tmpDir 'vm-docker-start5-run.log'
$hostOutputPath = Join-Path $tmpDir 'totravel-docker-start5.txt'
$guestSetupPath = Join-Path $tmpDir 'totravel-start5.sh'

$credential = Get-Credential -UserName 'root' -Message 'Enter the CentOS ROOT password (verify registry mirror and container run).'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

$guestSetup = @'
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/root/bin:/sbin:/bin
exec > /tmp/totravel-docker-start5.txt 2>&1
set -x

systemctl is-active docker
cat /etc/docker/daemon.json
docker info 2>/dev/null | grep -A5 -i 'registry mirror' || echo NO_MIRROR_IN_INFO
echo '--- direct mirror pull test ---'
docker pull docker.m.daocloud.io/library/hello-world
echo "direct pull exit=$?"
echo '--- run it ---'
docker run --rm docker.m.daocloud.io/library/hello-world
echo '--- retry standard hello-world via configured mirror ---'
docker run --rm hello-world || true
echo '--- recent docker journal ---'
journalctl -u docker -n 20 --no-pager --since '-5 min'
echo START5_DONE
exit 0
'@

$guestSetup = $guestSetup -replace "`r`n", "`n"
[System.IO.File]::WriteAllText($guestSetupPath, $guestSetup)

function Invoke-Vmrun {
  param([string[]]$VmrunArgs)
  & $VmrunPath @VmrunArgs
  if ($LASTEXITCODE -ne 0) {
    $redacted = ($VmrunArgs -join ' ') -replace [regex]::Escape("-gp $guestPassword"), '-gp ***'
    throw "vmrun failed ($LASTEXITCODE): $redacted"
  }
}

function Copy-GuestOutput {
  try {
    if (Test-Path $hostOutputPath) { Remove-Item $hostOutputPath -Force }
    & $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/totravel-docker-start5.txt' $hostOutputPath
  } catch { }
}

try {
  Start-Transcript -Path $logPath -Force | Out-Null
  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$guestSetupPath,'/tmp/totravel-start5.sh')
  $runner = 'bash /tmp/totravel-start5.sh'
  try {
    Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'runScriptInGuest',$VmxPath,'/bin/bash',$runner)
  } finally {
    Copy-GuestOutput
  }
  Copy-GuestOutput
  Write-Host "Guest report written to $hostOutputPath"
}
finally {
  Stop-Transcript | Out-Null
}
