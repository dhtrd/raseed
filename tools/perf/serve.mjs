// خادم ثابت محلي بضغط gzip مثل GitHub Pages، تحت /raseed/ مع رجوع SPA إلى 404.html (لأداة القياس فقط).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";

const root = path.resolve(process.argv[2] ?? "dist-perf");
const port = Number(process.argv[3] ?? 4180);
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
};

http
  .createServer((q, s) => {
    const p = decodeURIComponent(new URL(q.url ?? "/", "http://x").pathname).replace(/^\/raseed/, "");
    let f = path.join(root, p);
    // لا خروج من المجلد، والمسار غير الموجود يعود إلى صفحة التطبيق
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory())
      f = path.join(root, p === "/" || p === "" ? "index.html" : "404.html");
    s.writeHead(200, {
      "content-type": types[path.extname(f)] ?? "application/octet-stream",
      "content-encoding": "gzip",
      "cache-control": "max-age=600",
    });
    s.end(zlib.gzipSync(fs.readFileSync(f)));
  })
  .listen(port, "127.0.0.1");
