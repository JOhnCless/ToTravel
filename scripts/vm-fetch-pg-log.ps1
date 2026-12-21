# 从客户机取回 PostgreSQL 搭建日志（用于排查 vm-docker-postgres.ps1 失败原因）。
param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$GuestLogPath = '/tmp/totravel-pg-setup.log',
  [string]$HostOutputPath = 'D:\Code\ToTravel\tmp\totravel-pg-setup.txt'
)

$ErrorActionPreference = 'Stop'

$credential = Get-Credential -UserName 'root' -Message '请输入 CentOS 虚拟机 root 密码，仅用于取回日志文件。'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

if (Test-Path $HostOutputPath) { Remove-Item $HostOutputPath -Force }
& $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath $GuestLogPath $HostOutputPath
if ($LASTEXITCODE -ne 0) { throw "CopyFileFromGuestToHost failed with exit code $LASTEXITCODE" }

Write-Host '--- guest setup log ---'
Get-Content $HostOutputPath
