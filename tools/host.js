// 本地 CDN：把 _cache/gamehost/ 当游戏 CDN 目录供给无头 Chrome（app.js 里 window.CDN 指向这里）
// 用法：node tools/host.js [--port 8796]；或 require 后 start(port)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '_cache', 'gamehost');
const SAVE = path.join(__dirname, '..', '_cache', 'save.json');

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/save.json') {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    return res.end(fs.existsSync(SAVE) ? fs.readFileSync(SAVE) : '{}');
  }
  const rel = url === '/' ? '/min.html' : url;
  const file = path.join(ROOT, rel.replace(/^\/+/, ''));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    return res.end('not found');
  }
  res.setHeader('content-type', MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
  res.setHeader('cache-control', 'no-store');
  res.end(fs.readFileSync(file));
});

let started = null;
function start(port = 8796) {
  if (server.listening) return Promise.resolve(server);   // 幂等：重建裁判时会再调一次
  if (started) return started;
  started = new Promise((res, rej) => {
    const onErr = e => { started = null; rej(e); };
    server.once('error', onErr);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onErr);
      console.log('gamehost CDN: http://127.0.0.1:' + port + '/');
      res(server);
    });
  });
  return started;
}

module.exports = { start, ROOT };

if (require.main === module) {
  const i = process.argv.indexOf('--port');
  start(i >= 0 ? +process.argv[i + 1] : 8796);
}
