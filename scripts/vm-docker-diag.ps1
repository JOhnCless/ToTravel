param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$WorkDir = 'D:\Code\ToTravel'
)

$ErrorActionPreference = 'Stop'

$tmpDir = Join-Path $WorkDir 'tmp'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$logPath = Join-Path $tmpDir 'vm-docker-diag-run.log'
$hostOutputPath = Join-Path $tmpDir 'totravel-docker-diag.txt'
$guestSetupPath = Join-Path $tmpDir 'totravel-diag.sh'

$credential = Get-Credential -UserName 'root' -Message 'Enter the CentOS ROOT password (collect Docker failure diagnostics).'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

$guestSetup = @'
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/root/bin:/sbin:/bin
exec > /tmp/totravel-docker-diag.txt 2>&1
set -x

getenforce
systemctl status docker -l --no-pager
echo '--- journal docker ---'
journalctl -u docker.service -n 80 --no-pager
echo '--- retry start ---'
systemctl restart docker
sleep 3
systemctl is-active docker
journalctl -u docker.service -n 40 --no-pager --since '-2 min'
echo '--- env ---'
ls -la /var/lib/docker
iptables -L -n | head -20
cat /etc/docker/daemon.json 2>/dev/null
echo '--- dup packages ---'
rpm -qa | grep -E '^lvm2|^device-mapper' | sort
echo '--- selinux ---'
getenforce
ls -Z /var/run/docker.sock 2>/dev/null

echo DIAG_DONE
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
    & $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/totravel-docker-diag.txt' $hostOutputPath
  } catch { }
}

try {
  Start-Transcript -Path $logPath -Force | Out-Null
  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$guestSetupPath,'/tmp/totravel-diag.sh')
  $runner = 'bash /tmp/totravel-diag.sh'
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
