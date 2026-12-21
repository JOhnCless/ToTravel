param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$WorkDir = 'D:\Code\ToTravel'
)

$ErrorActionPreference = 'Stop'

$tmpDir = Join-Path $WorkDir 'tmp'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$logPath = Join-Path $tmpDir 'vm-fix-docker-run.log'
$hostOutputPath = Join-Path $tmpDir 'totravel-docker-fix.txt'
$guestSetupPath = Join-Path $tmpDir 'totravel-fix.sh'

$credential = Get-Credential -UserName 'root' -Message 'Enter the CentOS ROOT password (repair rpm scriptlets and start Docker).'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

# Guest fix script. Keep LF line endings; no CRLF.
$guestSetup = @'
# vmrun provides a minimal environment: rpm scriptlets failed with 127 before.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/root/bin:/sbin:/bin
exec > /tmp/totravel-docker-fix.txt 2>&1
set -x

# re-run the rpm scriptlets that failed with exit 127 during the first install
yum reinstall -y container-selinux containerd.io docker-ce docker-ce-cli docker-buildx-plugin docker-compose-plugin fuse3-libs fuse-overlayfs slirp4netns device-mapper-persistent-data lvm2 || {
  echo YUM_REINSTALL_FAILED
}

systemctl daemon-reload
systemctl enable --now containerd
systemctl is-active containerd
systemctl enable --now docker
systemctl is-active docker

docker --version
docker run --rm hello-world
docker compose version

echo FIX_DONE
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
    & $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/totravel-docker-fix.txt' $hostOutputPath
  } catch { }
}

try {
  Start-Transcript -Path $logPath -Force | Out-Null

  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$guestSetupPath,'/tmp/totravel-fix.sh')

  $runner = 'bash /tmp/totravel-fix.sh'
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
