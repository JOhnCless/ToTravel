param(
  [ValidateSet('setup', 'start', 'stop', 'status')]
  [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pgHome = Join-Path $root '.local/postgres/pgsql'
$pgBin = Join-Path $pgHome 'bin'
$dataDir = Join-Path $root '.local/postgres-data'
$logDir = Join-Path $root '.local/logs'
$logFile = Join-Path $logDir 'postgres.log'
$envFile = Join-Path $root 'server/.env'
$envExample = Join-Path $root 'server/.env.example'
$database = 'totravel'
$user = 'totravel'
$hostName = '127.0.0.1'
$port = 5432

function Assert-PortablePostgres {
  if (-not (Test-Path (Join-Path $pgBin 'pg_ctl.exe'))) {
    throw "便携 PostgreSQL 未安装到 $pgHome"
  }
}

function Test-Initialized {
  return Test-Path (Join-Path $dataDir 'PG_VERSION')
}

function Start-LocalPostgres {
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  & (Join-Path $pgBin 'pg_ctl.exe') -D $dataDir status *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Output 'LOCAL_POSTGRES_RUNNING=True'
    return
  }
  & (Join-Path $pgBin 'pg_ctl.exe') -D $dataDir -l $logFile -w start
  if ($LASTEXITCODE -ne 0) {
    throw "PostgreSQL 启动失败，请查看 $logFile"
  }
  Write-Output 'LOCAL_POSTGRES_RUNNING=True'
}

function Initialize-LocalPostgres {
  if (Test-Initialized) {
    return
  }
  New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
  $bytes = [byte[]]::new(24)
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $password = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
  $passwordFile = Join-Path $root 'tmp/local-postgres-init-password.txt'
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $passwordFile) | Out-Null
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  try {
    [System.IO.File]::WriteAllText($passwordFile, $password, $utf8NoBom)
    & (Join-Path $pgBin 'initdb.exe') `
      -D $dataDir `
      -U $user `
      --pwfile=$passwordFile `
      --auth-local=trust `
      --auth-host=scram-sha-256 `
      --encoding=UTF8 `
      --locale=C `
      --data-checksums
    if ($LASTEXITCODE -ne 0) {
      throw 'initdb 初始化失败'
    }
  }
  finally {
    if (Test-Path $passwordFile) {
      Remove-Item $passwordFile -Force
    }
  }

  Add-Content -Path (Join-Path $dataDir 'postgresql.conf') -Value @(
    '',
    '# ToTravel local development only',
    "listen_addresses = '127.0.0.1'",
    "port = $port"
  ) -Encoding utf8

  $example = if (Test-Path $envFile) {
    Get-Content $envFile -Raw
  } else {
    Get-Content $envExample -Raw
  }
  $databaseUrl = "postgres://${user}:${password}@${hostName}:${port}/${database}"
  if ($example -match '(?m)^DATABASE_URL=') {
    $envContent = $example -replace '(?m)^DATABASE_URL=.*$', "DATABASE_URL=$databaseUrl"
  } else {
    $envContent = $example.TrimEnd() + "`n`nDATABASE_URL=$databaseUrl`n"
  }
  [System.IO.File]::WriteAllText($envFile, $envContent, $utf8NoBom)
  Write-Output 'LOCAL_DATABASE_URL_WRITTEN=True'
}

function Initialize-Database {
  $env:PGPASSWORD = ''
  $urlLine = Get-Content $envFile | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
  if (-not $urlLine) {
    throw 'server/.env 缺少 DATABASE_URL'
  }
  $uri = [System.Uri]($urlLine -replace '^DATABASE_URL=', '')
  $userInfo = $uri.UserInfo.Split(':', 2)
  $env:PGPASSWORD = [System.Uri]::UnescapeDataString($userInfo[1])
  $exists = & (Join-Path $pgBin 'psql.exe') `
    -h $hostName -p $port -U $user -d postgres -tAc `
    "SELECT 1 FROM pg_database WHERE datname = '$database'"
  if ($LASTEXITCODE -ne 0) {
    throw '数据库列表查询失败'
  }
  if (($exists | Out-String).Trim() -ne '1') {
    & (Join-Path $pgBin 'createdb.exe') -h $hostName -p $port -U $user $database
    if ($LASTEXITCODE -ne 0) {
      throw "创建数据库 $database 失败"
    }
    Write-Output 'LOCAL_DATABASE_CREATED=True'
  }
}

Assert-PortablePostgres
switch ($Action) {
  'setup' {
    Initialize-LocalPostgres
    Start-LocalPostgres
    Initialize-Database
    Write-Output "LOCAL_POSTGRES_READY=$hostName`:$port/$database"
  }
  'start' {
    if (-not (Test-Initialized)) {
      throw '数据库尚未初始化，请先执行 -Action setup'
    }
    Start-LocalPostgres
  }
  'stop' {
    if (Test-Initialized) {
      & (Join-Path $pgBin 'pg_ctl.exe') -D $dataDir -m fast -w stop
      if ($LASTEXITCODE -ne 0) {
        throw 'PostgreSQL 停止失败'
      }
      Write-Output 'LOCAL_POSTGRES_RUNNING=False'
    }
  }
  'status' {
    if (-not (Test-Initialized)) {
      Write-Output 'LOCAL_POSTGRES_INITIALIZED=False'
      exit 0
    }
    & (Join-Path $pgBin 'pg_ctl.exe') -D $dataDir status
  }
}
