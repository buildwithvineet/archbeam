'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { httpsGetJson } = require('../src/updater');

test('httpsGetJson follows 301 redirect to JSON (repo rename)', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/repos/old/name/releases/latest') {
      res.writeHead(301, { Location: '/repositories/123/releases/latest' });
      res.end();
    } else if (req.url === '/repositories/123/releases/latest') {
      assert.equal(req.headers.accept, 'application/vnd.github+json');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tag_name: 'v1.2.1' }));
    } else {
      res.writeHead(404); res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const data = await httpsGetJson(
      `http://127.0.0.1:${port}/repos/old/name/releases/latest`
    );
    assert.equal(data.tag_name, 'v1.2.1');
  } finally {
    server.close();
  }
});

test('httpsGetJson gives up after too many redirects', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(302, { Location: '/loop' });
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    await assert.rejects(
      httpsGetJson(`http://127.0.0.1:${port}/loop`),
      /Too many redirects/
    );
  } finally {
    server.close();
  }
});
