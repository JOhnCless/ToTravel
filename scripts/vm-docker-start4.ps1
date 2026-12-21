param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$WorkDir = 'D:\Code\ToTravel'
)

$ErrorActionPreference = 'Stop'

$tmpDir = Join-Path $WorkDir 'tmp'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$logPath = Join-Path $tmpDir 'vm-docker-start4-run.log'
$hostOutputPath = Join-Path $tmpDir 'totravel-docker-start4.txt'
$guestSetupPath = Join-Path $tmpDir 'totravel-start4.sh'

$credential = Get-Credential -UserName 'root' -Message 'Enter the CentOS ROOT password (create docker group and start Docker).'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

$guestSetup = @'
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/root/bin:/sbin:/bin
exec > /tmp/totravel-docker-start4.txt 2>&1
set -x

echo '--- create docker group (missing because rpm scriptlet failed earlier) ---'
getent group docker || groupadd docker
getent group docker
usermod -aG docker ayan
id ayan

echo '--- try enforcing selinux first ---'
setenforce 1
getenforce
systemctl reset-failed
systemctl restart containerd
systemctl start docker
systemctl is-active docker

if [ "$(systemctl is-active docker)" != "active" ]; then
  echo '--- enforcing failed, fall back to permissive ---'
  setenforce 0
  sed -i 's/^SELINUX=enforcing/SELINUX=permissive/' /etc/selinux/config
  systemctl reset-failed
  systemctl start docker
  systemctl is-active docker
fi

echo '--- verify ---'
systemctl is-enabled docker
systemctl is-active docker
docker --version
docker compose version

echo '--- hello-world (with mirror fallback) ---'
if ! docker run --rm hello-world; then
  echo '--- direct pull failed, add registry mirror and retry ---'
  mkdir -p /etc/docker
  printf '{\n  "registry-mirrors": ["https://docker.m.daocloud.io"]\n}\n' > /etc/docker/daemon.json
  systemctl restart docker
  docker run --rm hello-world
fi

getenforce
echo START4_DONE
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
    & $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/totravel-docker-start4.txt' $hostOutputPath
  } catch { }
}

try {
  Start-Transcript -Path $logPath -Force | Out-Null
  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$guestSetupPath,'/tmp/totravel-start4.sh')
  $runner = 'bash /tmp/totravel-start4.sh'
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
