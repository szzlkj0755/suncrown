// 通过 Chrome DevTools Protocol 连接服务器上的游戏页面
// 用法: node cdp.mjs "<javascript表达式>"
const expr = process.argv[2] || 'document.body.innerText';

const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find(x => x.type === 'page' && x.url.includes('suncrown'));
if (!page) { console.error('NO_PAGE'); process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
};
await new Promise(r => ws.onopen = r);
function send(method, params = {}) {
  return new Promise(resolve => {
    const myId = ++id;
    pending.set(myId, resolve);
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
}
const result = await send('Runtime.evaluate', {
  expression: expr,
  returnByValue: true,
  awaitPromise: true,
  userGesture: true
});
if (result.result?.exceptionDetails) {
  console.log('EXCEPTION:', JSON.stringify(result.result.exceptionDetails.exception?.description || result.result.exceptionDetails.text));
} else {
  console.log(JSON.stringify(result.result?.result?.value ?? result.result, null, 2));
}
ws.close();
