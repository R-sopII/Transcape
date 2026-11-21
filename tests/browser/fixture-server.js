import { createServer } from "node:http";

const stylesheet = `
*{box-sizing:border-box}body{margin:0;background:#f2f5f9;color:#24394d;font-family:system-ui,sans-serif;padding:44px}
main{max-width:980px;margin:auto}header{margin-bottom:28px}h1{font-size:34px;margin:5px 0 12px}p{line-height:1.8;color:#60738a}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:22px}.card{background:white;border:1px solid #dce4ee;border-radius:15px;padding:24px}
img{width:100%;height:180px;object-fit:cover;border-radius:10px}button{background:#376fae;color:white;border:0;border-radius:7px;padding:11px 18px;cursor:pointer}
input{padding:9px;border:1px solid #bbc8d8;border-radius:7px}iframe{border:1px solid #dbe2eb;background:white;border-radius:8px;width:100%;height:180px}
.badge{color:#367a67;font-size:12px}.dynamic{padding:12px;margin-top:14px;background:#e7f2ec}
`;
const script = `
document.querySelector('#counter')?.addEventListener('click', event => { event.target.textContent = 'Clicked'; });
document.querySelector('#add')?.addEventListener('click', () => { const node = document.createElement('div'); node.className='dynamic'; node.textContent='Dynamically added content'; document.querySelector('main').append(node); });
`;
const artwork = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 250"><rect width="500" height="250" fill="#dce9f4"/><circle cx="370" cy="65" r="42" fill="#e6c690"/><path d="M0 220 130 55 270 220Z" fill="#709b9d"/><path d="M170 250 330 75 500 250Z" fill="#3f728c"/></svg>`;
function html(pathname) {
  if (pathname === "/frame" || pathname === "/inner-frame") {
    return `<!doctype html><html><body style="font-family:system-ui;margin:14px"><h3>Embedded content</h3><p>Only the outer page is faded.</p>${pathname === "/frame" ? '<iframe src="/inner-frame" width="220" height="50"></iframe>' : ''}</body></html>`;
  }
  const ownStyle = pathname === "/site-opacity" ? ' style="opacity:0.73 !important; color: rgb(20, 30, 40);"' : "";
  return `<!doctype html><html lang="en"${ownStyle}><head><meta charset="utf-8"><title>Page opacity fixture</title><link rel="stylesheet" href="/fixture.css"><script defer src="/fixture.js"></script></head><body><main><header><span class="badge">PAGE OPACITY / BROWSER TEST</span><h1>One page. Its own atmosphere.</h1><p>Text, images and embedded content fade together. Other tabs keep their own settings.</p></header><div class="grid"><section class="card"><img src="/art.svg" alt="A geometric mountain landscape"><h2>Content stays interactive</h2><p>This page is used to verify a real Manifest V3 extension.</p><button id="counter">Click me</button> <button id="add">Add content</button></section><section class="card"><h2>Forms & embedded pages</h2><p><label>Your note <input id="note" placeholder="Still editable"></label></p><iframe src="/frame" title="Embedded test frame"></iframe></section></div></main></body></html>`;
}
export async function startFixtureServer() {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    response.setHeader("Cache-Control", "no-store");
    if (pathname === "/fixture.css") { response.setHeader("Content-Type", "text/css"); response.end(stylesheet); }
    else if (pathname === "/fixture.js") { response.setHeader("Content-Type", "text/javascript"); response.end(script); }
    else if (pathname === "/art.svg") { response.setHeader("Content-Type", "image/svg+xml"); response.end(artwork); }
    else if (pathname === "/non-html") { response.setHeader("Content-Type", "application/json"); response.end('{"type":"non-html fixture"}'); }
    else {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      if (pathname === "/csp") response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; frame-src 'self'");
      response.end(html(pathname));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}