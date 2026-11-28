import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const child = spawn(process.execPath, [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url)), ...process.argv.slice(2)], {
  env: { ...process.env, VITE_ORIHIME: 'true' }, stdio: 'inherit',
});
child.on('exit', code => process.exit(code ?? 1));
