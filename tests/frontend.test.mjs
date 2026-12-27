import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

function verify(env) {
  const clean = { ...process.env };
  delete clean.NEXT_PUBLIC_API_BASE_URL;
  delete clean.VERCEL;
  delete clean.NEXT_PUBLIC_SITE_URL;
  return spawnSync(process.execPath, ['scripts/verify-production-env.mjs'], {
    env: { ...clean, ...env }, encoding: 'utf8',
  });
}

test('production requires API base', () => {
  assert.equal(verify({ VERCEL: '1' }).status, 1);
});

test('valid absolute API base passes', () => {
  assert.equal(
    verify({ VERCEL: '1', NEXT_PUBLIC_API_BASE_URL: 'https://api.example.test/api/v1' }).status,
    0,
  );
});

// Production builds must pin an absolute HTTPS API origin (see
// docs/AIDOLAB-DEPLOYMENT-REQUIREMENTS.md): root-relative bases are rejected.
test('relative API base is rejected in production builds', () => {
  assert.equal(
    verify({ VERCEL: '1', NEXT_PUBLIC_API_BASE_URL: '/api/v1' }).status,
    1,
  );
});

test('invalid API base is rejected', () => {
  assert.equal(verify({ NEXT_PUBLIC_API_BASE_URL: 'javascript:bad' }).status, 1);
});

test('custom site domain must be a bare HTTPS origin', () => {
  const env = { NEXT_PUBLIC_API_BASE_URL: 'https://api.example.test/api/v1' };
  assert.equal(verify({ ...env, NEXT_PUBLIC_SITE_URL: 'https://family.example.test/' }).status, 0);
  for (const site of ['http://family.example.test', 'https://family.example.test/api/v1', 'invalid']) {
    assert.equal(verify({ ...env, NEXT_PUBLIC_SITE_URL: site }).status, 1);
  }
});

test('edge API proxy forwards X-File-Name header for image uploads', () => {
  const source = readFileSync('app/api/v1/[...path]/route.ts', 'utf8');
  assert.match(source, /'x-file-name'/);
});
