// Verification tools may inspect source files, but must not send telemetry.
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import dgram from 'node:dgram';

process.env.DO_NOT_TRACK = '1';
process.env.OTEL_SDK_DISABLED = 'true';
process.env.NO_UPDATE_NOTIFIER = '1';
const deny = () => { throw new Error('Network access is disabled during offline verification.'); };
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const path = typeof args[0] === 'string' ? args[0] : args[0]?.path;
  if (typeof path === 'string' && (path.startsWith('\\\\.\\pipe\\') || path.startsWith('/'))) return originalConnect.apply(this, args);
  return deny();
};
tls.connect = deny;
http.request = http.get = https.request = https.get = deny;
dgram.Socket.prototype.connect = dgram.Socket.prototype.send = deny;
for (const target of [dns, dns.promises]) {
  for (const key of Object.keys(target)) {
    if (key.startsWith('resolve') || key.startsWith('lookup')) target[key] = deny;
  }
}
globalThis.fetch = async () => deny();
globalThis.WebSocket = class { constructor() { deny(); } };
