import assert from 'node:assert/strict';
import { preview } from 'vite';

// Exercise the actual prebuilt Worker in workerd. Never change routes or live traffic.
const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
try {
  const { port } = server.httpServer.address();
  const origin = 'http://127.0.0.1:' + port;
  for (const path of ['/', '/login', '/register', '/tree', '/admin', '/dashboard', '/onboarding']) {
    const response = await fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    const html = await response.text();
    assert.match(html, /<html[^>]+lang="mn"/);
    if (path === '/') {
      assert.match(html, /heritage-home/);
      const scripts = [...html.matchAll(/src="(\/_next\/static\/[^"]+\.js)"/g)];
      assert.ok(scripts.length > 0);
      for (const [, src] of scripts) {
        const asset = await fetch(origin + src);
        assert.equal(asset.status, 200, src);
        assert.match(asset.headers.get('content-type'), /javascript/);
        await asset.arrayBuffer();
      }
    }
    console.log('Preview OK', path);
  }
  const photo = await fetch(origin + '/family-example.webp');
  assert.equal(photo.headers.get('content-type'), 'image/webp');
  assert.ok((await photo.arrayBuffer()).byteLength > 1000);
} finally {
  await server.close();
}
