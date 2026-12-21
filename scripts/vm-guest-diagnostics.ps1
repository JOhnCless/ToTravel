param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$HostOutputPath = 'D:\Code\ToTravel\tmp\vm-diagnostics.txt'
)

$ErrorActionPreference = 'Stop'

New-Item -ItemType Directory -Force -Path (Split-Path $HostOutputPath) | Out-Null
$logPath = 'D:\Code\ToTravel\tmp\vm-diagnostics-run.log'
Start-Transcript -Path $logPath -Force | Out-Null

$credential = Get-Credential -UserName 'ayan' -Message 'Enter the CentOS user password for read-only network diagnostics.'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

$guestScript = @'
exec > /tmp/vm-diagnostics.txt 2>&1
set -x
echo '=== identity ==='
whoami
id
echo '=== os ==='
cat /etc/centos-release
echo '=== devices ==='
nmcli -t -f DEVICE,TYPE,STATE,CONNECTION dev status
echo '=== connections ==='
nmcli -t -f NAME,UUID,TYPE,DEVICE con show
echo '=== ens33 ==='
ip -4 addr show ens33
echo '=== routes ==='
ip route
echo '=== vmware nat gateway ==='
ping -c 2 -W 2 192.168.150.1
echo '=== public dns ==='
ping -c 2 -W 2 223.5.5.5
exit 0
'@

& $VmrunPath -T ws -gu $guestUser -gp $guestPassword runScriptInGuest $VmxPath /bin/bash $guestScript
if ($LASTEXITCODE -ne 0) {
  throw "runScriptInGuest failed with exit code $LASTEXITCODE"
}

if (Test-Path $HostOutputPath) {
  Remove-Item $HostOutputPath -Force
}

& $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/vm-diagnostics.txt' $HostOutputPath
if ($LASTEXITCODE -ne 0) {
  throw "CopyFileFromGuestToHost failed with exit code $LASTEXITCODE"
}

Write-Host "Diagnostics written to $HostOutputPath"
Stop-Transcript | Out-Null
