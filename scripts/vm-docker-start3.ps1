param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$WorkDir = 'D:\Code\ToTravel'
)

$ErrorActionPreference = 'Stop'

$tmpDir = Join-Path $WorkDir 'tmp'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$logPath = Join-Path $tmpDir 'vm-docker-start3-run.log'
$hostOutputPath = Join-Path $tmpDir 'totravel-docker-start3.txt'
$guestSetupPath = Join-Path $tmpDir 'totravel-start3.sh'

$credential = Get-Credential -UserName 'root' -Message 'Enter the CentOS ROOT password (load SELinux policy for Docker and start it).'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

$guestSetup = @'
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/root/bin:/sbin:/bin
exec > /tmp/totravel-docker-start3.txt 2>&1
set -x

echo '--- container selinux policy before ---'
semodule -l 2>/dev/null | grep -i container || echo NO_CONTAINER_POLICY
rpm -q container-selinux

echo '--- reinstall container-selinux only ---'
yum reinstall -y container-selinux
echo "reinstall exit=$?"

semodule -l 2>/dev/null | grep -i container || echo STILL_NO_CONTAINER_POLICY

echo '--- retry socket + docker ---'
systemctl reset-failed
restorecon -R /run 2>/dev/null
systemctl restart containerd
systemctl start docker.socket
systemctl is-active docker.socket
systemctl start docker
systemctl is-active docker

if [ "$(systemctl is-active docker)" != "active" ]; then
  echo '--- fallback: permissive selinux (dev VM) ---'
  getenforce
  setenforce 0
  sed -i 's/^SELINUX=enforcing/SELINUX=permissive/' /etc/selinux/config
  systemctl reset-failed
  systemctl start docker.socket
  systemctl start docker
  systemctl is-active docker
fi

echo '--- verify ---'
systemctl is-active docker
docker --version
docker run --rm hello-world
docker compose version

echo '--- package duplicate cleanup (best effort) ---'
yum remove -y lvm2-libs.i686 || true
package-cleanup --cleandupes -y || true
rpm -qa | grep -E '^lvm2|^device-mapper-' | sort

echo START3_DONE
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
    & $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/totravel-docker-start3.txt' $hostOutputPath
  } catch { }
}

try {
  Start-Transcript -Path $logPath -Force | Out-Null
  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$guestSetupPath,'/tmp/totravel-start3.sh')
  $runner = 'bash /tmp/totravel-start3.sh'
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
