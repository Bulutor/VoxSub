import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const env = { ...process.env, VOXSUB_DEV_URL: 'http://127.0.0.1:5173' };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ['.', '--no-sandbox'], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env,
});
child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error(err);
  process.exit(1);
});
