// Makes a throwaway self-signed certificate for the fake test sites, so no private key is kept in
// the repository. The apps accept it because the tests start them with --ignore-certificate-errors.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export function makeCert(dir) {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error(`Couldn't make a test certificate with openssl: ${r.error?.message || r.stderr}`);
  return { key: readFileSync(key), cert: readFileSync(cert) };
}
