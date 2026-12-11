// soop-proxy(Supabase Edge Function)를 Node에서 가짜 Deno·fetch로 실행해 허용 주소·오류 처리·짧은 저장을 확인한다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");

const source = fs.readFileSync(path.resolve(__dirname, "../supabase/functions/soop-proxy/index.ts"), "utf8");
const PROXY = "https://example.invalid/functions/v1/soop-proxy";
const proxied = (target) => `${PROXY}?url=${encodeURIComponent(target)}`;

function load(fetchImpl) {
  let handler = null;
  const calls = [];
  const context = vm.createContext({
    Deno: { serve: (fn) => { handler = fn; } },
    fetch: async (url, options) => { calls.push({ url: String(url), options }); return fetchImpl(url, options); },
    Response, URL, AbortSignal, Map, JSON, Date, Object,
  });
  vm.runInContext(stripTypeScriptTypes(source), context);
  assert.equal(typeof handler, "function");
  return { call: (url, method = "GET") => handler(new Request(url, { method })), calls };
}

const okJson = (body) => async () => new Response(JSON.stringify(body), { status: 200 });

test("both sites' SOOP endpoints are still allowed", async () => {
  const targets = [
    "https://chapi.sooplive.co.kr/api/jeongwazzang/station",
    "https://chapi.sooplive.co.kr/api/jeongwazzang/board/103532627?per_page=10&field=title&keyword=&type=all&order_by=reg_date&page=1",
    "https://api-channel.sooplive.com/v1.1/channel/jeongwazzang/post/123456/comment?page=1&orderBy=reg_date&cCommentNo=0&perPage=100",
    "https://chapi.sooplive.co.kr/api/beadyo97/station",
    "https://api-channel.sooplive.com/v1.1/channel/beadyo97/board?bbsNo=91491306&perPage=20&page=1",
  ];
  for (const target of targets) {
    const proxy = load(okJson({ ok: true }));
    const response = await proxy.call(proxied(target));
    assert.equal(response.status, 200, target);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(proxy.calls.length, 1);
    assert.equal(proxy.calls[0].options.redirect, "error");
  }
});

test("other hosts, paths, schemes, credentials and methods are refused without calling SOOP", async () => {
  const refused = [
    "",
    "https://evil.example/api/jeongwazzang/station",
    "http://chapi.sooplive.co.kr/api/jeongwazzang/station",
    "https://chapi.sooplive.co.kr:8443/api/jeongwazzang/station",
    "https://user:pass@chapi.sooplive.co.kr/api/jeongwazzang/station",
    "https://chapi.sooplive.co.kr/api/jeongwazzang/station/../../member/info",
    "https://chapi.sooplive.co.kr/api/jeongwazzang/member",
    "https://api-channel.sooplive.com/v1.1/channel/jeongwazzang/post/1/comment/2",
    "https://api-channel.sooplive.com/v2/anything",
    "https://chapi.sooplive.co.kr.evil.example/api/jeongwazzang/station",
    `https://chapi.sooplive.co.kr/api/jeongwazzang/station?${"a".repeat(700)}`,
  ];
  for (const target of refused) {
    const proxy = load(okJson({ ok: true }));
    const response = await proxy.call(proxied(target));
    assert.equal(response.status, 400, target);
    assert.equal(proxy.calls.length, 0, target);
  }
  const proxy = load(okJson({ ok: true }));
  const post = await proxy.call(proxied("https://chapi.sooplive.co.kr/api/jeongwazzang/station"), "POST");
  assert.equal(post.status, 405);
  assert.equal(proxy.calls.length, 0);
});

test("SOOP timeouts become a 502 the site can read, and are not cached", async () => {
  const proxy = load(async () => { throw new DOMException("timed out", "TimeoutError"); });
  const target = proxied("https://chapi.sooplive.co.kr/api/jeongwazzang/station");
  const first = await proxy.call(target);
  assert.equal(first.status, 502);
  assert.equal(first.headers.get("access-control-allow-origin"), "*");
  await proxy.call(target);
  assert.equal(proxy.calls.length, 2);
});

test("the same SOOP address is fetched once per short cache window, errors are passed through uncached", async () => {
  let count = 0;
  const proxy = load(async () => new Response(JSON.stringify({ n: ++count }), { status: 200 }));
  const target = proxied("https://chapi.sooplive.co.kr/api/jeongwazzang/station");
  assert.deepEqual(await (await proxy.call(target)).json(), { n: 1 });
  assert.deepEqual(await (await proxy.call(target)).json(), { n: 1 });
  assert.equal(proxy.calls.length, 1);

  const failing = load(async () => new Response("{\"code\":-1}", { status: 500 }));
  const response = await failing.call(target);
  assert.equal(response.status, 200, "upstream bodies keep the previous pass-through status");
  await failing.call(target);
  assert.equal(failing.calls.length, 2);
});
