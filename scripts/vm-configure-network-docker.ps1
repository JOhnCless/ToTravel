param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$WorkDir = 'D:\Code\ToTravel'
)

$ErrorActionPreference = 'Stop'

$tmpDir = Join-Path $WorkDir 'tmp'
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$logPath = Join-Path $tmpDir 'vm-configure-network-docker-run.log'
$hostOutputPath = Join-Path $tmpDir 'totravel-network-docker.txt'
$pwHostPath = Join-Path $tmpDir '.guestpw'
$guestSetupPath = Join-Path $tmpDir 'totravel-setup.sh'

$credential = Get-Credential -UserName 'root' -Message 'Enter the CentOS ROOT password (ayan has no sudo; setup runs as root and grants ayan sudo).'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

# Stage the sudo password as a host file and push it into the guest,
# so the password never appears in command lines or transcripts.
if (Test-Path $pwHostPath) { Remove-Item $pwHostPath -Force }
[System.IO.File]::WriteAllText($pwHostPath, $guestPassword)

# Guest setup script. Keep LF line endings; no CRLF.
$guestSetup = @'
exec > /tmp/totravel-network-docker.txt 2>&1

# --- sudo auth (no xtrace here: password must not be logged) ---
chmod 600 /tmp/.totravel_pw
PW=$(cat /tmp/.totravel_pw)
echo "$PW" | sudo -S -k -v
if ! sudo -n true 2>/dev/null; then
  echo SUDO_FAILED
  echo '--- groups ---'
  groups
  echo '--- sudo -l ---'
  echo "$PW" | sudo -S -k -l 2>&1 | head -5
  rm -f /tmp/.totravel_pw
  exit 10
fi
rm -f /tmp/.totravel_pw
echo SUDO_OK

# grant ayan sudo for future sessions (no-op if already in wheel)
id ayan && usermod -aG wheel ayan && echo AYAN_WHEEL_OK || echo AYAN_WHEEL_FAILED

set -x

# --- static network on ens33 ---
sudo -n nmcli con mod ens33 ipv4.method manual ipv4.addresses 192.168.150.10/24 ipv4.gateway 192.168.150.2 ipv4.dns '223.5.5.5 8.8.8.8' ipv6.method ignore
sudo -n nmcli con up ens33
ip -4 addr show ens33
ip route

ping -c 2 -W 2 192.168.150.1 && echo HOST_OK || echo HOST_FAIL
ping -c 2 -W 2 192.168.150.2 && echo GW_OK || echo GW_FAIL
ping -c 2 -W 2 223.5.5.5 && echo DNSIP_OK || echo DNSIP_FAIL
curl -sI --max-time 10 https://mirrors.aliyun.com | head -1 || echo CURL_FAIL

if ! ping -c 1 -W 2 192.168.150.2 >/dev/null 2>&1; then
  echo GATEWAY_UNREACHABLE_ABORT
  exit 20
fi

# --- fix CentOS 7 base repos (EOL): prefer aliyun centos, fallback vault ---
BASEURL=''
if curl -sfI --max-time 10 https://mirrors.aliyun.com/centos/7/os/x86_64/repodata/repomd.xml >/dev/null 2>&1; then
  BASEURL='https://mirrors.aliyun.com/centos'
elif curl -sfI --max-time 10 https://mirrors.aliyun.com/centos-vault/7.9.2009/os/x86_64/repodata/repomd.xml >/dev/null 2>&1; then
  BASEURL='https://mirrors.aliyun.com/centos-vault/7.9.2009'
else
  echo BASE_REPO_UNREACHABLE
  exit 30
fi
echo "BASEURL=$BASEURL"

sudo -n mkdir -p /root/repo-backup
for f in /etc/yum.repos.d/CentOS-*.repo; do
  [ -e "$f" ] && sudo -n mv "$f" /root/repo-backup/
done

sudo -n tee /etc/yum.repos.d/CentOS-Base.repo > /dev/null <<EOF
[base]
name=CentOS-7 - Base
baseurl=$BASEURL/7/os/\$basearch
gpgcheck=1
gpgkey=$BASEURL/7/os/\$basearch/RPM-GPG-KEY-CentOS-7

[updates]
name=CentOS-7 - Updates
baseurl=$BASEURL/7/updates/\$basearch
gpgcheck=1
gpgkey=$BASEURL/7/os/\$basearch/RPM-GPG-KEY-CentOS-7

[extras]
name=CentOS-7 - Extras
baseurl=$BASEURL/7/extras/\$basearch
gpgcheck=1
gpgkey=$BASEURL/7/os/\$basearch/RPM-GPG-KEY-CentOS-7
EOF

# --- docker ce (aliyun mirror) ---
sudo -n yum install -y yum-utils device-mapper-persistent-data lvm2
sudo -n yum-config-manager --add-repo https://mirrors.aliyun.com/docker-ce/linux/centos/docker-ce.repo
sudo -n sed -i 's+download.docker.com+mirrors.aliyun.com/docker-ce+' /etc/yum.repos.d/docker-ce.repo
sudo -n yum makecache fast
sudo -n yum install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin || {
  echo RETRY_WITH_CONTAINERD_1_6_18
  sudo -n yum install -y containerd.io-1.6.18
  sudo -n yum install -y docker-ce docker-ce-cli docker-buildx-plugin docker-compose-plugin
}

# --- enable and verify ---
sudo -n systemctl enable --now docker
sudo -n systemctl is-active docker
sudo -n docker --version
sudo -n docker run --rm hello-world
sudo -n docker compose version || true

echo ALL_DONE
exit 0
'@

# Write with LF only
$guestSetup = $guestSetup -replace "`r`n", "`n"
[System.IO.File]::WriteAllText($guestSetupPath, $guestSetup)

function Invoke-Vmrun {
  param([string[]]$VmrunArgs)
  & $VmrunPath @VmrunArgs
  if ($LASTEXITCODE -ne 0) {
    $redacted = $VmrunArgs -join ' '
    $redacted = $redacted -replace [regex]::Escape("-gp $guestPassword"), '-gp ***'
    throw "vmrun failed ($LASTEXITCODE): $redacted"
  }
}

function Copy-GuestOutput {
  try {
    if (Test-Path $hostOutputPath) { Remove-Item $hostOutputPath -Force }
    & $VmrunPath -T ws -gu $guestUser -gp $guestPassword CopyFileFromGuestToHost $VmxPath '/tmp/totravel-network-docker.txt' $hostOutputPath
  } catch { }
}

try {
  Start-Transcript -Path $logPath -Force | Out-Null

  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$pwHostPath,'/tmp/.totravel_pw')
  Invoke-Vmrun @('-T','ws','-gu',$guestUser,'-gp',$guestPassword,'CopyFileFromHostToGuest',$VmxPath,$guestSetupPath,'/tmp/totravel-setup.sh')

  # Simple one-liner avoids all PowerShell native-argument quoting issues.
  $runner = 'bash /tmp/totravel-setup.sh'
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
  if (Test-Path $pwHostPath) { Remove-Item $pwHostPath -Force }
}
