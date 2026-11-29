import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptDirectory, '../..');
const webRequire = createRequire(resolve(repositoryRoot, 'apps/web/package.json'));
const rootRequire = createRequire(resolve(repositoryRoot, 'package.json'));
const { build } = webRequire('esbuild');
const { strToU8, zipSync } = rootRequire('fflate');

const entryPoint = resolve(scriptDirectory, 'lambda.ts');
const artifactDirectory = resolve(repositoryRoot, 'artifacts/orihime-receipts');
const bundledModule = resolve(artifactDirectory, 'lambda.mjs');
const zipPath = resolve(artifactDirectory, 'lambda.zip');
const digestPath = resolve(artifactDirectory, 'SHA256SUMS');

if (!existsSync(entryPoint)) {
  throw new Error(`Receipt relay entry point is missing: ${relative(repositoryRoot, entryPoint)}`);
}

mkdirSync(artifactDirectory, { recursive: true });

await build({
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  bundle: true,
  entryPoints: [entryPoint],
  format: 'esm',
  outfile: bundledModule,
  platform: 'node',
  sourcemap: false,
  target: 'node22',
});

const bundle = readFileSync(bundledModule);
const archive = zipSync({ 'lambda.mjs': strToU8(bundle.toString('utf8')) }, { level: 9 });
writeFileSync(zipPath, archive);

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
writeFileSync(
  digestPath,
  `${sha256(bundle)}  lambda.mjs\n${sha256(archive)}  lambda.zip\n`,
  'utf8',
);

process.stdout.write(`${relative(repositoryRoot, zipPath)}\n${relative(repositoryRoot, digestPath)}\n`);
