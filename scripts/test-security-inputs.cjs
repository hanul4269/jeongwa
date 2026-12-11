const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const safety = require("../marble-roulette/roulette-input-safety.js");
const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "marble-roulette/index.html"), "utf8");

test("ordinary and weighted entries preserve their exact engine inputs", () => {
  for (const names of [[], ["[테스트용] 생선"], ["[테스트용] A/2*3", "[테스트용] B*2"], ["[테스트용]*500"]]) {
    assert.equal(safety.validateNames(names), names);
  }
});

test("untrusted counts, aggregate sizes, names and weights cannot reach engine allocation", () => {
  const invalid = [
    ["[테스트용]*10000000000"], ["[테스트용]*" + "9".repeat(400)],
    ["[테스트용]*501"], ["[테스트용]*250", "[테스트용] B*251"],
    Array(501).fill("[테스트용]"), ["[테스트용]/" + "9".repeat(400)],
    ["[테스트용]/100001"], ["[테스트용]/0"], ["[테스트용]*0"],
    ["/2"], ["*2"], ["[테스트용]".repeat(40)], [null], {},
  ];
  let resetsOrAllocations = 0;
  const engine = { setMarbles() { resetsOrAllocations++; }, getCount: () => 0 };
  safety.install(engine);
  for (const names of invalid) assert.throws(() => engine.setMarbles(names));
  assert.equal(resetsOrAllocations, 0);
  const normal = ["[테스트용] A/2*3", "[테스트용] B*2"];
  engine.setMarbles(normal);
  assert.equal(resetsOrAllocations, 1);
});

test("installation is idempotent and preserves the original receiver and return value", () => {
  const engine = { value: 12, setMarbles(names) { assert.equal(this, engine); return this.value + names.length; } };
  safety.install(engine);
  const wrapped = engine.setMarbles;
  safety.install(engine);
  assert.equal(engine.setMarbles, wrapped);
  assert.equal(engine.setMarbles(["[테스트용]"]), 13);
});

test("game UI rejects a malicious shared-link input, disables Start and can recover", () => {
  const input = { value: "[테스트용]*10000000000", setCustomValidity(value) { this.validity = value; } };
  const status = { textContent: "" };
  const source = html.slice(html.indexOf("function getNames()"), html.indexOf("function setWinnerRank("));
  const calls = [], storage = [];
  const roulette = { setMarbles: names => calls.push(names), getCount: () => 4 };
  safety.install(roulette);
  const context = vm.createContext({
    document: { querySelector: selector => selector === "#in_names" ? input : status },
    RouletteInputSafety: safety, window: { roulette }, localStorage: { setItem: (...args) => storage.push(args) },
    ready: true, winnerType: "first", setWinnerRank() {},
  });
  vm.runInContext(source, context);
  assert.equal(context.getReady(), false);
  assert.equal(context.ready, false);
  assert.equal(calls.length, 0);
  assert.equal(storage.length, 0);
  assert.match(status.textContent, /중복 수/);
  assert.equal(input.validity, status.textContent);
  input.value = "[테스트용] A,[테스트용] B*3";
  context.getReady();
  assert.equal(context.ready, true);
  assert.equal(calls.length, 1);
  assert.equal(storage.length, 1);
  assert.equal(status.textContent, "");
  assert.equal(input.validity, "");
});

test("input length is checked before tokenizing and saved invalid lists stay blocked", () => {
  const source = html.slice(html.indexOf("function getNames()"), html.indexOf("function setWinnerRank("));
  const input = { value: "[테스트용]".repeat(10000), setCustomValidity(value) { this.validity = value; } };
  const status = { textContent: "" };
  const context = vm.createContext({ document: { querySelector: selector => selector === "#in_names" ? input : status }, RouletteInputSafety: safety, ready: true });
  vm.runInContext(source, context);
  context.getNames = () => assert.fail("oversized raw input must be rejected before splitting");
  assert.equal(context.validRouletteInput(), false);
  assert.equal(context.ready, false);
  assert.match(status.textContent, /너무 길/);
});

test("game loads its guard before engine setup and reports input errors accessibly", () => {
  assert(html.indexOf('src="roulette-input-safety.js') < html.indexOf("type=module"));
  assert.match(html, /RouletteInputSafety\.install\(window\.roulette\)/);
  assert.match(html, /id="roulette-input-status" role="status"/);
  assert.match(html, /id=in_names maxlength=50000 aria-describedby="roulette-input-status"/);
  assert.match(html, /addEventListener\("blur",\(\)=>\{if\(!validRouletteInput\(\)\)return/);
  assert.match(html, /n=Object\.create\(null\)/);
  assert.match(fs.readFileSync(path.join(root, "index.html"), "utf8"), /data-src="games\.html\?v=20261211-speed"/);
  assert.match(fs.readFileSync(path.join(root, "games.html"), "utf8"), /data-src="marble-roulette\/index\.html\?v=20261211-speed"/);
});

test("executable CDN imports require pinned versions, SHA-384 integrity and anonymous CORS", () => {
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const scripts = [...index.matchAll(/<script\b[^>]*src="(https:\/\/[^"]+)"[^>]*>/g)];
  assert.equal(scripts.length, 1);
  for (const [tag, url] of scripts) {
    assert.match(url, /@\d+\.\d+\.\d+\//);
    assert.match(tag, /integrity="sha384-[A-Za-z0-9+/]{64}"/);
    assert.match(tag, /crossorigin="anonymous"/);
  }
});

test("external stylesheets are pinned to a release and verified with SHA-384 integrity", () => {
  const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sheets = [...index.matchAll(/<link\b[^>]*href="(https:\/\/[^"]+)"[^>]*>/g)].filter(([tag]) => /rel="stylesheet"/.test(tag));
  assert.equal(sheets.length, 1);
  for (const [tag, url] of sheets) {
    assert.match(url, /@v?\d+\.\d+\.\d+\//);
    assert.match(tag, /integrity="sha384-[A-Za-z0-9+/]{64}"/);
    assert.match(tag, /crossorigin="anonymous"/);
  }
});

const pages = ["index.html", "games.html", "marble-roulette/index.html", "privacy.html"];
const readPage = page => fs.readFileSync(path.join(root, page), "utf8");
const cspOf = page => {
  const match = readPage(page).match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert(match, `${page}에 CSP가 없습니다.`);
  return Object.fromEntries(match[1].split(";").map(part => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
};

test("every page declares a CSP before any script or stylesheet loads", () => {
  for (const page of pages) {
    const text = readPage(page);
    const meta = text.indexOf('http-equiv="Content-Security-Policy"');
    const firstResource = Math.min(...["<script", "<link rel=stylesheet", '<link rel="stylesheet"', "<link href="].map(tag => text.indexOf(tag)).filter(index => index >= 0));
    assert(meta >= 0 && meta < firstResource, page);
    const csp = cspOf(page);
    assert.deepEqual(csp["object-src"], ["'none'"], page);
    assert.deepEqual(csp["base-uri"], ["'self'"], page);
    assert(csp["default-src"].includes("'self'"), page);
    for (const unsafe of ["'unsafe-inline'", "'unsafe-eval'", "*", "https:", "http:"]) {
      assert(!csp["script-src"].includes(unsafe), `${page} script-src: ${unsafe}`);
    }
    assert(!(csp["style-src"] || []).includes("'unsafe-inline'"), page);
  }
});

test("pages keep no inline handlers or style attributes that the CSP would block", () => {
  for (const page of pages) {
    const text = readPage(page);
    assert.doesNotMatch(text, /\son[a-z]+\s*=/i, page);
    assert.doesNotMatch(text, /\sstyle\s*=/i, page);
  }
});

test("index CSP allows exactly the pinned CDN scripts and fonts it loads", () => {
  const index = readPage("index.html");
  const csp = cspOf("index.html");
  for (const [, url] of index.matchAll(/<script\b[^>]*src="(https:\/\/[^"]+)"/g)) {
    assert(csp["script-src"].some(source => source.endsWith("/") && url.startsWith(source)), url);
  }
  for (const [, url] of index.matchAll(/<link\b[^>]*href="(https:\/\/[^"]+\.css)"/g)) {
    assert(csp["style-src"].some(source => source.endsWith("/") && url.startsWith(source)), url);
  }
  const script = fs.readFileSync(path.join(root, "script.js"), "utf8");
  const supabaseUrl = script.match(/const SUPABASE_URL = "([^"]+)"/)[1];
  for (const origin of [supabaseUrl, "https://itunes.apple.com"]) {
    assert(csp["connect-src"].includes(origin), origin);
  }
  // SOOP 프록시는 이 사이트 Supabase의 soop-proxy 함수 하나만 쓴다(옛 Deno 프록시는 2027년 4월 종료).
  const proxyUrls = [
    script.match(/const SOOP_PROXY_URL = "([^"]+)"/)[1],
    fs.readFileSync(path.join(root, "broadcast-status.js"), "utf8").match(/const PROXY_URL = "([^"]+)"/)[1],
    fs.readFileSync(path.join(root, "soop-notices.js"), "utf8").match(/const PROXY_URL = "([^"]+)"/)[1],
  ];
  assert.deepEqual(proxyUrls, Array(3).fill(`${supabaseUrl}/functions/v1/soop-proxy`));
  assert(!csp["connect-src"].some(source => source.includes("deno.net")), "옛 Deno 프록시가 CSP에 남아 있습니다.");
});

test("roulette inline scripts match the hashes its CSP allows", () => {
  const text = readPage("marble-roulette/index.html");
  const allowed = cspOf("marble-roulette/index.html")["script-src"];
  const inline = [...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter(([, attrs]) => !/\bsrc=/.test(attrs));
  assert.equal(inline.length, 3);
  for (const [, , body] of inline) {
    const hash = `'sha256-${require("node:crypto").createHash("sha256").update(body, "utf8").digest("base64")}'`;
    assert(allowed.includes(hash), `핀볼 페이지의 인라인 스크립트가 바뀌었습니다. CSP 해시를 ${hash}로 갱신하세요.`);
  }
  assert.equal(allowed.filter(source => source.startsWith("'sha256-")).length, inline.length);
});

test("every song ID the site can create passes the database song ID rule", () => {
  const sql = fs.readFileSync(path.join(root, "supabase-song-reactions-hardening.sql"), "utf8");
  const rule = new RegExp(sql.match(/check \(song_id ~ '([^']+)'\)/)[1]);
  const context = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(path.join(root, "songs-data.js"), "utf8"), context);
  const baseIds = context.window.JEONGWA_SONGS.map(song => String(song.id));
  assert(baseIds.length > 300);
  const script = fs.readFileSync(path.join(root, "script.js"), "utf8");
  const templates = [...script.matchAll(/`(custom-\$\{[^`]+)`/g)].map(match => match[1]);
  assert(templates.length >= 2, "곡 번호를 만드는 코드를 찾지 못했습니다.");
  const generated = templates.map(template => template
    .replace(/\$\{Date\.now\(\)\}|\$\{now\}/g, String(Date.now()))
    .replace(/\$\{index\}/g, "12")
    .replace(/\$\{Math\.random\(\)\.toString\(36\)\.slice\(2(?:, 8)?\)\}/g, Math.random().toString(36).slice(2)));
  for (const id of [...baseIds, ...generated]) {
    assert.doesNotMatch(id, /\$\{/, `확인하지 못한 곡 번호 형식: ${id}`);
    assert.match(id, rule, `DB 규칙과 맞지 않는 곡 번호: ${id}`);
  }
  for (const bad of ["x".repeat(200), "1234567", "custom-<b>", ""]) assert.doesNotMatch(bad, rule);
});
