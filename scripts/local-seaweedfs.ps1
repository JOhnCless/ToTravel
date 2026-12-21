param(
  [ValidateSet('setup', 'start', 'stop', 'status')]
  [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$weed = Join-Path $root '.local/seaweedfs/weed.exe'
$dataDir = Join-Path $root '.local/seaweedfs-data'
$logDir = Join-Path $root '.local/logs'
$stdoutLog = Join-Path $logDir 'seaweedfs.out.log'
$stderrLog = Join-Path $logDir 'seaweedfs.err.log'
$pidFile = Join-Path $root '.local/seaweedfs.pid'
$configFile = Join-Path $root '.local/seaweedfs-s3.json'
$envFile = Join-Path $root 'server/.env'
$envExample = Join-Path $root 'server/.env.example'
$endpoint = 'http://127.0.0.1:8333'
$bucket = 'totravel-local'
$ports = 8333, 9333, 8888, 8080
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

function Assert-SeaweedFs {
  if (-not (Test-Path $weed)) {
    throw "SeaweedFS 未安装到 $weed"
  }
}

function New-HexSecret([int]$byteLength) {
  $bytes = [byte[]]::new($byteLength)
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  return ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}

function Initialize-LocalConfig {
  if (-not (Test-Path $configFile)) {
    $config = @{
      identities = @(@{
        name = 'totravel-local-development'
        credentials = @(@{
          accessKey = New-HexSecret 20
          secretKey = New-HexSecret 32
        })
        actions = @(
          "Admin:$bucket",
          "Read:$bucket",
          "Write:$bucket",
          "List:$bucket",
          "Tagging:$bucket"
        )
      })
    }
    $json = $config | ConvertTo-Json -Depth 8
    [System.IO.File]::WriteAllText($configFile, $json, $utf8NoBom)
    Write-Output 'LOCAL_S3_CONFIG_CREATED=True'
  }

  $config = Get-Content $configFile -Raw | ConvertFrom-Json
  $credential = $config.identities[0].credentials[0]
  $content = if (Test-Path $envFile) {
    Get-Content $envFile -Raw
  } else {
    Get-Content $envExample -Raw
  }
  $values = [ordered]@{
    OBJECT_STORAGE_PROVIDER = 'seaweedfs'
    OBJECT_STORAGE_ENDPOINT = $endpoint
    OBJECT_STORAGE_REGION = 'us-east-1'
    OBJECT_STORAGE_BUCKET = $bucket
    OBJECT_STORAGE_ACCESS_KEY_ID = $credential.accessKey
    OBJECT_STORAGE_ACCESS_KEY_SECRET = $credential.secretKey
  }
  foreach ($entry in $values.GetEnumerator()) {
    $pattern = "(?m)^$($entry.Key)=.*$"
    if ($content -match $pattern) {
      $content = $content -replace $pattern, "$($entry.Key)=$($entry.Value)"
    } else {
      $content = $content.TrimEnd() + "`n$($entry.Key)=$($entry.Value)`n"
    }
  }
  [System.IO.File]::WriteAllText($envFile, $content, $utf8NoBom)
  Write-Output 'LOCAL_S3_ENV_WRITTEN=True'
}

function Get-RecordedProcess {
  if (-not (Test-Path $pidFile)) {
    return $null
  }
  $processIdText = (Get-Content $pidFile -Raw).Trim()
  $processId = 0
  if (-not [int]::TryParse($processIdText, [ref]$processId)) {
    return $null
  }
  $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
  if ($null -eq $process) {
    return $null
  }
  if ($process.Path -ne $weed) {
    throw "PID 文件指向其他程序，拒绝管理该进程: $processId"
  }
  return $process
}

function Start-LocalSeaweedFs {
  $existing = Get-RecordedProcess
  if ($null -ne $existing) {
    Write-Output "LOCAL_SEAWEEDFS_RUNNING=True PID=$($existing.Id)"
    return
  }
  if (-not (Test-Path $configFile)) {
    throw '本机 S3 配置尚未生成，请先执行 -Action setup'
  }
  foreach ($port in $ports) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
      throw "端口 $port 已被占用，未启动 SeaweedFS"
    }
  }

  New-Item -ItemType Directory -Force -Path $dataDir, $logDir | Out-Null
  $arguments = @(
    'server',
    "-dir=$dataDir",
    '-ip=127.0.0.1',
    '-ip.bind=127.0.0.1',
    '-master.volumeSizeLimitMB=1024',
    '-master.volumePreallocate=false',
    '-master.telemetry=false',
    '-volume.max=10',
    '-filer',
    '-s3',
    "-s3.config=$configFile",
    '-s3.port.iceberg=0',
    '-s3.port.lance=0'
  )
  $process = Start-Process -FilePath $weed `
    -ArgumentList $arguments `
    -WorkingDirectory $root `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutLog `
    -RedirectStandardError $stderrLog `
    -PassThru
  [System.IO.File]::WriteAllText($pidFile, "$($process.Id)`n", $utf8NoBom)

  $ready = $false
  for ($attempt = 0; $attempt -lt 90; $attempt++) {
    Start-Sleep -Milliseconds 500
    $process.Refresh()
    if ($process.HasExited) {
      throw "SeaweedFS 启动失败，请查看 $stderrLog"
    }
    $response = $null
    try {
      $response = Invoke-WebRequest -Uri "$endpoint/status" `
        -SkipHttpErrorCheck -TimeoutSec 2
    } catch {
      # 服务尚未就绪时继续轮询；进程退出会在上方单独报错。
    }
    if ($null -ne $response -and $response.StatusCode -lt 500) {
      try {
        $clusterResponse = Invoke-WebRequest -Uri 'http://127.0.0.1:9333/cluster/status' `
          -SkipHttpErrorCheck -TimeoutSec 2
        $cluster = $clusterResponse.Content | ConvertFrom-Json
        $volumeResponse = Invoke-WebRequest -Uri 'http://127.0.0.1:9333/vol/status' `
          -SkipHttpErrorCheck -TimeoutSec 2
        $volumeStatus = $volumeResponse.Content | ConvertFrom-Json
        $hasWritableVolume = $false
        foreach ($dataCenter in $volumeStatus.Volumes.DataCenters.PSObject.Properties.Value) {
          foreach ($rack in $dataCenter.PSObject.Properties.Value) {
            foreach ($volumeServer in $rack.PSObject.Properties.Value) {
              if (@($volumeServer | Where-Object { -not $_.ReadOnly }).Count -gt 0) {
                $hasWritableVolume = $true
              }
            }
          }
        }
        if ($cluster.IsLeader -and $cluster.Leader -and $hasWritableVolume) {
          # volume 心跳之后，filer lock ring 还需要短暂同步。
          Start-Sleep -Seconds 3
          $ready = $true
          break
        }
      } catch {
        # S3 端口可能早于 master 选主完成，继续等待。
      }
    }
  }
  if (-not $ready) {
    Stop-Process -Id $process.Id -ErrorAction SilentlyContinue
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    throw "SeaweedFS 未在预期时间内就绪，请查看 $stderrLog"
  }
  Write-Output "LOCAL_SEAWEEDFS_RUNNING=True PID=$($process.Id)"
  Write-Output "LOCAL_S3_ENDPOINT=$endpoint"
}

function Stop-LocalSeaweedFs {
  $process = Get-RecordedProcess
  if ($null -eq $process) {
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    Write-Output 'LOCAL_SEAWEEDFS_RUNNING=False'
    return
  }
  Stop-Process -Id $process.Id
  Wait-Process -Id $process.Id -Timeout 10 -ErrorAction SilentlyContinue
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  Write-Output 'LOCAL_SEAWEEDFS_RUNNING=False'
}

Assert-SeaweedFs
switch ($Action) {
  'setup' {
    Initialize-LocalConfig
    Start-LocalSeaweedFs
  }
  'start' {
    Start-LocalSeaweedFs
  }
  'stop' {
    Stop-LocalSeaweedFs
  }
  'status' {
    $process = Get-RecordedProcess
    if ($null -eq $process) {
      Write-Output 'LOCAL_SEAWEEDFS_RUNNING=False'
    } else {
      Write-Output "LOCAL_SEAWEEDFS_RUNNING=True PID=$($process.Id)"
      Write-Output "LOCAL_S3_ENDPOINT=$endpoint"
    }
  }
}
