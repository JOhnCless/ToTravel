import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const executable = fileURLToPath(new URL('../.local/seaweedfs/weed.exe', import.meta.url));
const dataDirectory = fileURLToPath(new URL('../.local/seaweedfs-data', import.meta.url));
const config = fileURLToPath(new URL('../.local/seaweedfs-s3.json', import.meta.url));
const logDirectory = fileURLToPath(new URL('../.local/logs', import.meta.url));
const pidFile = fileURLToPath(new URL('../.local/seaweedfs.pid', import.meta.url));

try {
  const response = await fetch('http://127.0.0.1:8333/status', {
    signal: AbortSignal.timeout(1000),
  });
  if (response.ok) {
    console.log('本机 SeaweedFS 已在运行');
    process.exit(0);
  }
} catch {
  // 尚未启动时继续。
}

await mkdir(dataDirectory, { recursive: true });
await mkdir(logDirectory, { recursive: true });
await readFile(config);
const output = openSync(
  fileURLToPath(new URL('../.local/logs/seaweedfs.out.log', import.meta.url)),
  'a',
);
const errors = openSync(
  fileURLToPath(new URL('../.local/logs/seaweedfs.err.log', import.meta.url)),
  'a',
);
const child = spawn(
  executable,
  [
    'server',
    `-dir=${dataDirectory}`,
    '-ip=127.0.0.1',
    '-ip.bind=127.0.0.1',
    '-master.volumeSizeLimitMB=1024',
    '-master.volumePreallocate=false',
    '-master.telemetry=false',
    '-volume.max=10',
    '-filer',
    '-s3',
    `-s3.config=${config}`,
    '-s3.port.iceberg=0',
    '-s3.port.lance=0',
  ],
  { cwd: root, detached: true, stdio: ['ignore', output, errors], windowsHide: true },
);
await writeFile(pidFile, `${child.pid}\n`, { encoding: 'utf8', mode: 0o600 });
child.unref();
closeSync(output);
closeSync(errors);

let ready = false;
for (let attempt = 0; attempt < 90; attempt += 1) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (child.exitCode !== null) throw new Error(`SeaweedFS 启动失败，退出码 ${child.exitCode}`);
  try {
    const response = await fetch('http://127.0.0.1:8333/status', {
      signal: AbortSignal.timeout(1000),
    });
    if (response.status < 500) {
      ready = true;
      break;
    }
  } catch {
    // 服务尚在启动。
  }
}
if (!ready) throw new Error('SeaweedFS 健康检查超时');
console.log(`本机 SeaweedFS 启动成功，PID=${child.pid}`);
