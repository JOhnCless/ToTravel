param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$WorkDir = 'D:\Code\ToTravel'
)

$ErrorActionPreference = 'Stop'

$tmpDir = Join-Path $WorkDir 'tmp'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$logPath = Join-Path $tmpDir 'vm-docker-start2-run.log'
$hostOutputPath = Join-Path $tmpDir 'totravel-docker-start2.txt'
$guestSetupPath = Join-Path $tmpDir 'totravel-start2.sh'

$credential = Get-Credential -UserName 'root' -Message 'Enter the CentOS ROOT password (reset docker.socket and start Docker).'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

$guestSetup = @'
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/root/bin:/sbin:/bin
exec > /tmp/totravel-docker-start2.txt 2>&1
set -x

systemctl reset-failed
systemctl status docker.socket containerd.service -l --no-pager
echo '--- socket journal ---'
journalctl -u docker.socket -n 20 --no-pager

echo '--- cleanup stale socket and restart ---'
systemctl stop docker.socket docker.service containerd.service
rm -f /var/run/docker.sock /var/run/docker/containerd/containerd.sock
systemctl start containerd.service
systemctl is-active containerd.service
systemctl start docker.socket
systemctl is-active docker.socket
systemctl start docker.service
systemctl is-active docker.service

if [ "$(systemctl is-active docker.service)" != "active" ]; then
  echo '--- manual dockerd output ---'
  timeout 15 dockerd > /tmp/dockerd-manual.log 2>&1
  tail -40 /tmp/dockerd-manual.log
fi

echo '--- verify ---'
systemctl is-active docker
docker --version
docker run --rm hello-world
docker compose version
echo START2_DONE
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
    & $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/totravel-docker-start2.txt' $hostOutputPath
  } catch { }
}

try {
  Start-Transcript -Path $logPath -Force | Out-Null
  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$guestSetupPath,'/tmp/totravel-start2.sh')
  $runner = 'bash /tmp/totravel-start2.sh'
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
