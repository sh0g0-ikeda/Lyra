import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';

const publicOrigin = process.env.ORIHIME_PUBLIC_ORIGIN ?? 'https://orihime.lyra-editor.com';
const url = new URL(publicOrigin);
if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('ORIHIME_PUBLIC_ORIGIN must be an HTTPS origin');
// These are public OAuth identifiers, never credentials. Orihime uses its own
// browser client so the released Mobile client's policy remains unchanged.
const env = {
  ...process.env,
  VITE_ORIHIME: 'true',
  VITE_DEV_AUTH_BYPASS: 'false',
  VITE_ORIHIME_QR_ENABLED: process.env.ORIHIME_QR_ENABLED ?? 'true',
  VITE_API_BASE_URL: process.env.ORIHIME_API_BASE_URL ?? '',
  VITE_COGNITO_DOMAIN: 'https://ap-northeast-1wizlzlgmm.auth.ap-northeast-1.amazoncognito.com',
  VITE_COGNITO_CLIENT_ID: '3m70i21ohh9nfg00oo36g2albl',
  VITE_COGNITO_REDIRECT_URI: `${url.origin}/auth/callback`,
  VITE_COGNITO_LOGOUT_URI: url.origin,
  VITE_COGNITO_SCOPES: 'openid email',
  VITE_COGNITO_API_TOKEN_USE: 'id',
  VITE_TRUSTED_EXPORT_HOST_SUFFIXES: process.env.ORIHIME_EXPORT_HOSTS ?? 'lyra-prod-images-452284481392.s3.ap-northeast-1.amazonaws.com,lyra-prod-images-452284481392.s3.amazonaws.com',
  VITE_IOS_STORE_URL: 'https://apps.apple.com/jp/app/lyra-mobile/id6797564060',
  VITE_ANDROID_STORE_URL: 'https://play.google.com/store/apps/details?id=com.lyra.mobile',
  LYRA_STRICT_WEB_PRODUCTION_CONFIG: 'true',
};
const vite = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
const result = spawnSync(process.execPath, [vite, 'build', '--outDir', 'dist-orihime'], { cwd: resolve(fileURLToPath(new URL('..', import.meta.url))), env, stdio: 'inherit' });
if (result.status === 0) {
  const htmlPath = fileURLToPath(new URL('../dist-orihime/index.html', import.meta.url));
  let html = readFileSync(htmlPath, 'utf8');
  html = html.replace(/<title>.*?<\/title>/u, '<title>Lyra Orihime | 4ページの漫画制作体験</title>')
    .replace(/https:\/\/app\.lyra-editor\.com\//gu, `${url.origin}/`)
    .replace(/<meta name="robots"[^>]*>/u, '<meta name="robots" content="noindex, nofollow" />')
    .replace(/<meta name="color-scheme"[^>]*>/u, '<meta name="color-scheme" content="light" />')
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/u, '');
  writeFileSync(htmlPath, html);
}
process.exit(result.status ?? 1);
