# 在本地 VMware 虚拟机（CentOS 7 + Docker）中创建并维护 ToTravel 本地开发 PostgreSQL 容器。
# 行为：
#   1) 容器不存在：拉取 postgis/postgis 镜像并创建 totravel-postgres（持久卷 totravel-pgdata）。
#   2) 容器已存在：仅重新启动，不重建。
#   3) server/.env 缺少 DATABASE_URL 时：生成新密码；已建容器则通过容器内本地连接（trust）重置密码后写入 .env。
# 数据库密码只在内存中生成，直接写入 server/.env（被 .gitignore 忽略），不写入口令的日志和输出。
# 说明：客户机脚本通过 CopyFileFromHostToGuest 上传后执行，避免 vmrun 长参数解析问题。
param(
  [string]$VmrunPath = 'D:\vm\vmrun.exe',
  [string]$VmxPath = 'D:\vm\ToTravel\ToTravel.vmx',
  [string]$EnvFilePath = 'D:\Code\ToTravel\server\.env',
  [string]$EnvExamplePath = 'D:\Code\ToTravel\server\.env.example',
  [string]$WorkDir = 'D:\Code\ToTravel\tmp'
)

$ErrorActionPreference = 'Stop'

$credential = Get-Credential -UserName 'root' -Message '请输入 CentOS 虚拟机 root 密码，用于在客户机内启动 PostgreSQL 容器。'
$guestUser = $credential.UserName
$guestPassword = $credential.GetNetworkCredential().Password

$containerName = 'totravel-postgres'
$pgUser = 'totravel'
$pgDb = 'totravel'
$pgHost = '192.168.150.10'
$pgPort = '5432'

$envHasUrl = $false
if (Test-Path $EnvFilePath) {
  $envHasUrl = [bool](Select-String -Path $EnvFilePath -Pattern '^DATABASE_URL=postgres://[^@]+@' -Quiet)
}

function Invoke-Vmrun([string[]]$VmrunArgs) {
  & $VmrunPath -T ws -gu $guestUser -gp $guestPassword @VmrunArgs
  if ($LASTEXITCODE -ne 0) { throw "vmrun $($VmrunArgs[0]) failed with exit code $LASTEXITCODE" }
}

# --- 探测容器是否已存在 ---
$guestProbe = @'
if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qx __CONTAINER__; then
  echo exists > /tmp/totravel-pg-probe.txt
else
  echo missing > /tmp/totravel-pg-probe.txt
fi
'@
$guestProbe = $guestProbe -replace '__CONTAINER__', $containerName
$guestProbe = $guestProbe -replace "`r`n", "`n"

$hostProbe = Join-Path $WorkDir 'totravel-pg-probe.txt'
[System.IO.File]::WriteAllText($hostProbe, $guestProbe, (New-Object System.Text.UTF8Encoding($false)))

Invoke-Vmrun @('CopyFileFromHostToGuest', $VmxPath, $hostProbe, '/tmp/totravel-pg-probe.sh')
Invoke-Vmrun @('runScriptInGuest', $VmxPath, '/bin/bash', '/tmp/totravel-pg-probe.sh')
if (Test-Path $hostProbe) { Remove-Item $hostProbe -Force }
Invoke-Vmrun @('CopyFileFromGuestToHost', $VmxPath, '/tmp/totravel-pg-probe.txt', $hostProbe)

$needsCreate = ((Get-Content $hostProbe -Raw).Trim() -ne 'exists')
$needsNewPassword = -not $envHasUrl

if ($needsNewPassword) {
  $chars = (48..57) + (65..90) + (97..122)
  $pgPassword = -join ($chars | Get-Random -Count 24 | ForEach-Object { [char]$_ })
} else {
  $pgPassword = ''
}

# --- 生成客户机搭建脚本（LF 换行） ---
$guestScript = @'
exec > /tmp/totravel-pg-setup.log 2>&1
set -e

CONTAINER='__CONTAINER__'
IMAGE='postgis/postgis:16-3.4'

echo '=== docker daemon ==='
docker version --format 'client={{.Client.Version}} server={{.Server.Version}}'

if [ '__NEEDS_CREATE__' = 'yes' ]; then
  echo '=== pulling image ==='
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    docker pull "$IMAGE"
  fi
  echo '=== creating container ==='
  docker run -d \
    --name "$CONTAINER" \
    --restart unless-stopped \
    -p __PGPORT__:5432 \
    -e POSTGRES_USER=__PGUSER__ \
    -e POSTGRES_PASSWORD='__PGPASS__' \
    -e POSTGRES_DB=__PGDB__ \
    -v totravel-pgdata:/var/lib/postgresql/data \
    "$IMAGE" >/dev/null
  echo 'container created'
else
  echo '=== starting existing container ==='
  docker start "$CONTAINER"
fi

if systemctl is-active --quiet firewalld; then
  echo '=== opening firewall port ==='
  firewall-cmd --permanent --add-port=__PGPORT__/tcp >/dev/null
  firewall-cmd --reload >/dev/null
  echo 'firewall updated'
fi

echo '=== waiting for postgres ==='
for i in $(seq 1 30); do
  if docker exec "$CONTAINER" pg_isready -U __PGUSER__ -d __PGDB__ >/dev/null 2>&1; then
    echo 'postgres ready'
    break
  fi
  if [ "$i" = '30' ]; then
    echo 'postgres did not become ready in time'
    exit 1
  fi
  sleep 2
done

if [ '__RESET_PASS__' = 'yes' ]; then
  echo '=== resetting password ==='
  docker exec "$CONTAINER" psql -U __PGUSER__ -d __PGDB__ \
    -c "ALTER USER __PGUSER__ WITH PASSWORD '__PGPASS__'"
fi

echo '=== verifying ==='
docker exec "$CONTAINER" psql -U __PGUSER__ -d __PGDB__ -tAc 'SELECT version();'
docker exec "$CONTAINER" psql -U __PGUSER__ -d __PGDB__ \
  -c 'CREATE EXTENSION IF NOT EXISTS postgis;' \
  -tAc 'SELECT PostGIS_Version();'
echo '=== container status ==='
docker ps --filter "name=$CONTAINER" --format 'name={{.Names}} status={{.Status}} ports={{.Ports}}'
echo '=== done ==='
'@
$guestScript = $guestScript -replace '__CONTAINER__', $containerName
$guestScript = $guestScript -replace '__NEEDS_CREATE__', $(if ($needsCreate) { 'yes' } else { 'no' })
$guestScript = $guestScript -replace '__RESET_PASS__', $(if ($needsNewPassword -and -not $needsCreate) { 'yes' } else { 'no' })
$guestScript = $guestScript -replace '__PGPASS__', $pgPassword
$guestScript = $guestScript -replace '__PGUSER__', $pgUser
$guestScript = $guestScript -replace '__PGDB__', $pgDb
$guestScript = $guestScript -replace '__PGPORT__', $pgPort
$guestScript = $guestScript -replace "`r`n", "`n"

$hostScript = Join-Path $WorkDir 'totravel-pg-setup.sh'
[System.IO.File]::WriteAllText($hostScript, $guestScript, (New-Object System.Text.UTF8Encoding($false)))

# --- 上传并执行 ---
Invoke-Vmrun @('CopyFileFromHostToGuest', $VmxPath, $hostScript, '/tmp/totravel-pg-setup.sh')
Invoke-Vmrun @('runScriptInGuest', $VmxPath, '/bin/bash', '/tmp/totravel-pg-setup.sh')

$hostLog = Join-Path $WorkDir 'totravel-pg-setup.txt'
if (Test-Path $hostLog) { Remove-Item $hostLog -Force }
Invoke-Vmrun @('CopyFileFromGuestToHost', $VmxPath, '/tmp/totravel-pg-setup.log', $hostLog)

Write-Host '--- guest setup log ---'
Get-Content $hostLog

# --- 写 server/.env ---
if ($needsNewPassword) {
  $example = Get-Content $EnvExamplePath -Raw
  $dbUrl = "postgres://${pgUser}:${pgPassword}@${pgHost}:${pgPort}/${pgDb}"
  $envContent = ($example -replace '(?m)^DATABASE_URL=.*$', "DATABASE_URL=$dbUrl")
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($EnvFilePath, $envContent, $utf8NoBom)
  Write-Host "Wrote DATABASE_URL to $EnvFilePath"
} else {
  Write-Host 'Kept existing DATABASE_URL in server/.env'
}

Write-Host 'PostgreSQL container setup finished.'
