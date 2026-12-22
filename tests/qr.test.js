const test = require('node:test');
const assert = require('node:assert');
const QRCode = require('qrcode');

test('QR generation produces a PNG data URL', async () => {
  const url = await QRCode.toDataURL('https://calm-river-4821.trycloudflare.com', {
    width: 360, margin: 2, color: { dark: '#10151b', light: '#ffffff' }
  });
  assert.ok(url.startsWith('data:image/png;base64,'));
  assert.ok(url.length > 500);
});
