const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.resolve(__dirname, "../script.js"), "utf8");
const section = name => {
  const start = source.search(new RegExp("^(?:async )?function " + name + "\\(", "m"));
  assert(start >= 0, name);
  const next = source.slice(start + 1).search(/^(?:async )?function /m);
  return next < 0 ? source.slice(start) : source.slice(start, start + next + 1);
};
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const fakeUser = id => ({ id, email: id + "@example.invalid" });

// 좋아요·즐겨찾기는 로그인 없이 이 브라우저에만 저장한다. 하네스에는 서버(authDb)가 없어서 서버를 부르면 실패한다.
function reactionHarness(stored = null) {
  const storage = new Map(stored === null ? [] : [["jeongwa-songbook-reactions", stored]]);
  const messages = [];
  let renders = 0;
  const context = vm.createContext({
    reactionsStorageKey: "jeongwa-songbook-reactions",
    localStorage: { getItem: key => (storage.has(key) ? storage.get(key) : null), setItem: (key, value) => { storage.set(key, String(value)); } },
    authUser: null, authUserGeneration: 0, myReactionsBySong: new Map(), reactionsStorageWritable: true,
    editorEmails: [], upEvents: [], state: { favoritesOnly: false },
    render() { renders += 1; }, openLoginModal() {}, closeLoginModal() {}, showNotice: text => messages.push(text),
  });
  vm.runInContext(["isSignedIn", "reactionState", "loadLocalReactions", "saveLocalReactions", "toggleSongReaction"].map(section).join("\n"), context);
  context.loadLocalReactions();
  return { context, storage, messages, renders: () => renders };
}
const storedReactions = h => JSON.parse(h.storage.get("jeongwa-songbook-reactions"));

test("likes and favorites are saved in this browser without logging in", () => {
  const h = reactionHarness();
  h.context.toggleSongReaction("[테스트용]-a", "favorite");
  h.context.toggleSongReaction("[테스트용]-b", "like");
  assert.deepEqual(storedReactions(h), { liked: ["[테스트용]-b"], favorited: ["[테스트용]-a"] });
  assert.equal(h.renders(), 2);
  assert.equal(h.messages.length, 0);
  const reopened = reactionHarness(h.storage.get("jeongwa-songbook-reactions"));
  assert.equal(reopened.context.reactionState("[테스트용]-a").favorited, true);
  assert.equal(reopened.context.reactionState("[테스트용]-b").liked, true);
});

test("turning both reactions off removes the song from browser storage", () => {
  const h = reactionHarness(JSON.stringify({ liked: ["[테스트용]-a"], favorited: ["[테스트용]-a"] }));
  h.context.toggleSongReaction("[테스트용]-a", "like");
  h.context.toggleSongReaction("[테스트용]-a", "favorite");
  assert.deepEqual(storedReactions(h), { liked: [], favorited: [] });
  assert.equal(h.context.myReactionsBySong.size, 0);
});

test("broken browser storage starts empty and a blocked save is explained", () => {
  const h = reactionHarness("[테스트용] 깨진 값");
  assert.equal(h.context.myReactionsBySong.size, 0);
  h.context.localStorage.setItem = () => { throw new Error("[테스트용] 저장 불가"); };
  h.context.toggleSongReaction("[테스트용]-a", "favorite");
  assert.equal(h.context.reactionState("[테스트용]-a").favorited, true, "the choice still shows for this visit");
  assert.match(h.messages[0], /이 브라우저에 저장하지 못했어요/);
});

test("a choice saved by another tab survives this tab's next click", () => {
  const h = reactionHarness();
  h.context.toggleSongReaction("[테스트용]-a", "favorite");
  // 먼저 열려 있던 다른 탭이 같은 저장소에 곡 b를 즐겨찾기했다.
  h.storage.set("jeongwa-songbook-reactions", JSON.stringify({ liked: [], favorited: ["[테스트용]-a", "[테스트용]-b"] }));
  h.context.toggleSongReaction("[테스트용]-c", "like");
  assert.deepEqual(storedReactions(h), { liked: ["[테스트용]-c"], favorited: ["[테스트용]-a", "[테스트용]-b"] });
});

test("when saving is blocked, earlier choices of this visit are not wiped by the next click", () => {
  const h = reactionHarness();
  h.context.localStorage.setItem = () => { throw new Error("[테스트용] 저장 불가"); };
  h.context.toggleSongReaction("[테스트용]-a", "favorite");
  h.context.toggleSongReaction("[테스트용]-b", "like");
  assert.equal(h.context.reactionState("[테스트용]-a").favorited, true);
  assert.equal(h.context.reactionState("[테스트용]-b").liked, true);
});

test("another tab's change shows here without reloading, other keys are ignored", () => {
  const h = reactionHarness();
  vm.runInContext(section("onReactionsStorageChange"), h.context);
  h.storage.set("jeongwa-songbook-reactions", JSON.stringify({ liked: ["[테스트용]-a"], favorited: [] }));
  h.context.onReactionsStorageChange({ key: "jeongwa-songbook-reactions" });
  assert.equal(h.context.reactionState("[테스트용]-a").liked, true);
  assert.equal(h.renders(), 1);
  h.context.onReactionsStorageChange({ key: "[테스트용]-다른-키" });
  assert.equal(h.renders(), 1);
});

test("unknown reaction types and empty song ids change nothing", () => {
  const h = reactionHarness();
  h.context.toggleSongReaction("", "favorite");
  h.context.toggleSongReaction("[테스트용]-a", "[테스트용]");
  assert.equal(h.context.myReactionsBySong.size, 0);
  assert.equal(h.storage.size, 0);
});

// 예전에 시청자로 로그인해 둔 계정 정리: 서버 기록을 브라우저로 옮기고 지운 뒤 로그아웃한다.
function retireHarness({ owner = { data: false, error: null }, editor = { data: false, error: null }, rows = [], storageFails = false } = {}) {
  const h = reactionHarness();
  const calls = [];
  let loggedOut = 0;
  if (storageFails) h.context.localStorage.setItem = () => { throw new Error("[테스트용] 저장 불가"); };
  h.context.authUser = fakeUser("test-a");
  h.context.authDb = {
    rpc: async name => { calls.push(["rpc", name]); return name === "jeongwa_is_owner" ? owner : editor; },
    from: table => {
      let op = "select";
      return {
        select() { op = "select"; return this; },
        delete() { op = "delete"; return this; },
        eq: async (column, value) => { calls.push([op, table, column, value]); return op === "select" ? { data: rows, error: null } : { error: null }; },
      };
    },
  };
  h.context.logout = async () => { loggedOut += 1; h.context.authUser = null; h.context.authUserGeneration += 1; };
  vm.runInContext(section("retireViewerSession"), h.context);
  return { ...h, calls, loggedOut: () => loggedOut };
}

test("an old viewer login moves its server favorites into this browser, deletes them and signs out", async () => {
  const h = retireHarness({ rows: [
    { song_id: "[테스트용]-a", liked: true, favorited: false },
    { song_id: "[테스트용]-b", liked: false, favorited: true },
  ] });
  assert.equal(await h.context.retireViewerSession(), true);
  assert.deepEqual(storedReactions(h), { liked: ["[테스트용]-a"], favorited: ["[테스트용]-b"] });
  assert.deepEqual(h.calls.filter(call => call[0] === "delete"), [["delete", "song_reactions", "user_id", "test-a"]]);
  assert.equal(h.loggedOut(), 1);
  assert.match(h.messages.at(-1), /로그인은 편집자 전용/);
});

test("an editor or the owner is never signed out by the viewer clean-up", async () => {
  for (const flags of [{ editor: { data: true, error: null } }, { owner: { data: true, error: null } }]) {
    const h = retireHarness(flags);
    assert.equal(await h.context.retireViewerSession(), false);
    assert.equal(h.loggedOut(), 0);
    assert.equal(h.calls.filter(call => call[0] !== "rpc").length, 0);
  }
});

test("a failed editor check signs nobody out", async () => {
  const h = retireHarness({ editor: { data: null, error: { message: "[테스트용] 연결 끊김" } } });
  assert.equal(await h.context.retireViewerSession(), false);
  assert.equal(h.loggedOut(), 0);
});

test("the server copy is kept when this browser cannot store it", async () => {
  const h = retireHarness({ storageFails: true, rows: [{ song_id: "[테스트용]-a", liked: true, favorited: true }] });
  assert.equal(await h.context.retireViewerSession(), true);
  assert.equal(h.calls.filter(call => call[0] === "delete").length, 0);
  assert.equal(h.loggedOut(), 1);
});

function deletionHarness(result) {
  const nodes = new Map();
  const query = { delete() { return this; }, eq() { return this; }, select() { return this; }, maybeSingle: async () => result };
  const context = vm.createContext({
    URL, Map, console, authDb: { from: () => query },
    customSongs: [{ id: "[테스트용]-song", custom: true }], editedSongsById: { "[테스트용]-song": { title: "[테스트용] 수정" } },
    upEvents: [{ id: "[테스트용]-event", title: "[테스트용] 이벤트" }], editorEmails: ["test-editor@example.invalid"],
    ownerSignedIn: true, authUser: { id: "test-owner", email: "test-owner@example.invalid" }, upEventSaving: false, upRankingCache: new Map(), upRankingGeneration: 0,
    state: { category: "전체" }, ALL_CATEGORY: "전체", window: { confirm: () => true },
    $: key => { if (!nodes.has(key)) nodes.set(key, { value: "", textContent: "" }); return nodes.get(key); },
    findSongById: () => ({ id: "[테스트용]-song", custom: true }),
    canEdit: () => true, canManageEditors: () => true,
    refreshSongs() {}, render() {}, updateRandomCount() {}, renderUpEvents() {}, updateUpRankingButton() {},
    clearUpEventForm() {}, renderEditorList() {}, updateAuthUi() {},
  });
  vm.runInContext(["clean", "normalizeEmail", "songChangeId", "deleteCustomSong", "resetEditedSong", "deleteUpEvent", "removeEditorEmail"].map(section).join("\n"), context);
  return { context, nodes };
}

for (const response of [null, { id: "[테스트용]-wrong", email: "wrong@example.invalid" }]) {
  test(`zero/mismatched delete results preserve local songs, events and editor permissions (${response ? "mismatch" : "zero"})`, async () => {
    const h = deletionHarness({ data: response, error: null });
    assert.equal(await h.context.deleteCustomSong("[테스트용]-song"), false);
    assert.equal(await h.context.resetEditedSong("[테스트용]-song"), false);
    assert.equal(await h.context.deleteUpEvent("[테스트용]-event"), false);
    assert.equal(await h.context.removeEditorEmail("test-editor@example.invalid"), false);
    assert.equal(h.context.customSongs.length, 1);
    assert(h.context.editedSongsById["[테스트용]-song"]);
    assert.equal(h.context.upEvents.length, 1);
    assert.equal(h.context.editorEmails.length, 1);
  });
}

test("only matching delete results remove the intended fake record", async () => {
  for (const [method, input, data, remaining] of [
    ["deleteCustomSong", "[테스트용]-song", { id: "[테스트용]-song" }, h => h.customSongs.length],
    ["resetEditedSong", "[테스트용]-song", { id: "base:[테스트용]-song" }, h => Object.keys(h.editedSongsById).length],
    ["deleteUpEvent", "[테스트용]-event", { id: "[테스트용]-event" }, h => h.upEvents.length],
    ["removeEditorEmail", "test-editor@example.invalid", { email: "test-editor@example.invalid" }, h => h.editorEmails.length],
  ]) {
    const h = deletionHarness({ data, error: null });
    await h.context[method](input);
    assert.equal(remaining(h.context), 0, method);
  }
});

function importer() {
  const context = vm.createContext({ URL, categories: ["K-POP", "J-POP", "POP/OST", "숙제곡"] });
  vm.runInContext(["normalize", "clean", "normalizeUrl", "splitBulkLine", "isBulkHeader", "bulkColumnKey", "positionalBulkValues", "songFromBulkLine", "parseBulkSongs"].map(section).join("\n"), context);
  return context;
}

test("headerless short, legacy and modern column layouts preserve lyrics, tags and skill", () => {
  const parse = cols => importer().parseBulkSongs(cols.join("\t"), "K-POP")[0];
  const title = "[테스트용] 곡", artist = "[테스트용] 가수", cover = "https://example.invalid/cover", inst = "https://example.invalid/inst", clip = "https://example.invalid/clip", lyrics = "https://example.invalid/lyrics";
  assert.equal(parse([title, artist]).title, title);
  for (const [cols, expected] of [
    [[title, artist, inst, clip, "3", "[테스트용] 메모"], { instUrl: inst, jeongwaClipUrl: clip, skillLevel: "3", memo: "[테스트용] 메모", coverUrl: "", lyricsUrl: "", tags: "" }],
    [[title, artist, inst, clip, "3", "발라드", "[테스트용] 메모"], { tags: "발라드", skillLevel: "3", coverUrl: "" }],
    [[title, artist, cover, inst, clip, "3", "[테스트용] 메모"], { coverUrl: cover, skillLevel: "3", lyricsUrl: "" }],
    [[title, artist, cover, inst, clip, "3", "발라드", "[테스트용] 메모"], { coverUrl: cover, skillLevel: "3", tags: "발라드", lyricsUrl: "" }],
    [[title, artist, cover, inst, clip, lyrics, "3", "[테스트용] 메모"], { coverUrl: cover, skillLevel: "3", tags: "", lyricsUrl: lyrics }],
    [["J-POP", title, artist, cover, inst, clip, lyrics, "3", "발라드", "[테스트용] 메모"], { category: "J-POP", coverUrl: cover, instUrl: inst, jeongwaClipUrl: clip, lyricsUrl: lyrics, skillLevel: "3", tags: "발라드" }],
  ]) {
    const record = parse(cols);
    for (const [key, value] of Object.entries(expected)) assert.equal(record[key], value, `${key}: ${cols.join("|")}`);
  }
});

test("ambiguous or malformed positional columns are rejected rather than silently reassigned", () => {
  const parse = cols => importer().parseBulkSongs(cols.join("\t"), "K-POP");
  for (const cols of [
    ["[테스트용] 곡", "[테스트용] 가수", "", "", "", "4", "메모"],
    ["[테스트용] 곡", "[테스트용] 가수", "javascript:alert(1)", "", "3", "메모"],
    ["[테스트용] 곡", "[테스트용] 가수", "", "", "99", "메모"],
    Array.from({ length: 10 }, () => "[테스트용]"),
  ]) assert.throws(() => parse(cols), /열을 구분/);
});

test("an explicit header supports reordered fields without losing the lyrics URL", () => {
  const rows = importer().parseBulkSongs("제목\t가수\t가사 링크\t숙련도\n[테스트용] 곡\t[테스트용] 가수\thttps://example.invalid/lyrics\t4", "J-POP");
  assert.equal(rows[0].lyricsUrl, "https://example.invalid/lyrics");
  assert.equal(rows[0].skillLevel, "4");
});

test("bulk parse errors are shown in the form without attempting a database write", async () => {
  let handler, writes = 0;
  const status = { textContent: "" }, input = { value: "[테스트용] 입력" };
  const context = vm.createContext({
    $: selector => selector === "#add-many-form" ? { addEventListener: (_type, callback) => { handler = callback; } }
      : selector === "#many-status" ? status : input,
    parseBulkSongs() { throw new Error("[테스트용] 열 확인 필요"); },
    addCustomSongs() { writes++; },
  });
  const start = source.indexOf('$("#add-many-form").addEventListener("submit"');
  const end = source.indexOf('$("#edit-song-form").addEventListener', start);
  vm.runInContext(source.slice(start, end), context);
  await handler({ preventDefault() {} });
  assert.equal(writes, 0);
  assert.equal(input.value, "[테스트용] 입력");
  assert.match(status.textContent, /추가하지 못했습니다.*열 확인 필요/);
});

function signOutHarness(signOut) {
  const stored = new Map([
    ["sb-test-auth-token", "[테스트용] 세션"],
    ["sb-test-auth-token-code-verifier", "[테스트용] 확인값"],
    ["sb-test-auth-token-user", "[테스트용] 사용자"],
    ["jeongwa-songbook-view-mode", "album"],
  ]);
  const warnings = [];
  const context = vm.createContext({
    authDb: { auth: { storageKey: "sb-test-auth-token", signOut } },
    window: { localStorage: { removeItem: key => stored.delete(key) } },
    console: { warn: (...args) => warnings.push(args.join(" ")) },
  });
  vm.runInContext(["clearStoredAuthSession", "signOutSafely"].map(section).join("\n"), context);
  return { context, stored, warnings };
}

test("a failed sign-out still removes this browser's stored login", async () => {
  const h = signOutHarness(async () => ({ error: { message: "[테스트용] 연결 끊김" } }));
  assert.equal(await h.context.signOutSafely(), false);
  assert.deepEqual([...h.stored.keys()], ["jeongwa-songbook-view-mode"]);
  assert.match(h.warnings[0], /로그인 정보를 직접 지웁니다/);
});

test("a thrown sign-out still removes this browser's stored login", async () => {
  const h = signOutHarness(async () => { throw new Error("[테스트용] 잠금 시간 초과"); });
  assert.equal(await h.context.signOutSafely(), false);
  assert.deepEqual([...h.stored.keys()], ["jeongwa-songbook-view-mode"]);
});

test("a successful sign-out leaves storage to the SDK and raises no warning", async () => {
  const h = signOutHarness(async () => ({ error: null }));
  assert.equal(await h.context.signOutSafely(), true);
  assert.equal(h.stored.size, 4);
  assert.equal(h.warnings.length, 0);
});

test("logout tells the user when other devices could not be signed out", async () => {
  const h = reactionHarness(JSON.stringify({ liked: [], favorited: ["[테스트용]-a"] }));
  h.context.authUser = fakeUser("test-a");
  h.context.authDb = { auth: { signOut: async () => ({ error: { message: "[테스트용] 연결 끊김" } }) } };
  h.context.state = { favoritesOnly: true };
  h.context.signOutSafely = async () => false;
  let closed = 0;
  h.context.closeEditingUi = () => { closed += 1; };
  for (const name of ["setAuthMenu", "setFabMenu", "updateAuthUi"]) h.context[name] = () => {};
  vm.runInContext(section("logout"), h.context);
  await h.context.logout();
  assert.equal(closed, 1);
  assert.equal(h.context.authUser, null);
  assert.match(h.messages.at(-1), /다른 기기의 로그아웃은 확인하지 못했어요/);
  assert.equal(h.context.reactionState("[테스트용]-a").favorited, true, "browser favorites stay after logout");
  assert.equal(h.context.state.favoritesOnly, true);
});

test("closing editing screens also empties the previous account's editor list", () => {
  const list = { children: ["[테스트용] a", "[테스트용] b"], replaceChildren() { this.children = []; } };
  const status = { textContent: "[테스트용] 추가되었습니다." };
  const closed = [];
  const context = vm.createContext({
    $: selector => ({ "#editor-list": list, "#editor-status": status })[selector] || null,
  });
  for (const name of ["closeAddOneModal", "closeAddManyModal", "closeEditSongModal", "closeAdminModal", "closeCoverFillModal"]) context[name] = () => closed.push(name);
  vm.runInContext(section("closeEditingUi"), context);
  context.closeEditingUi();
  assert.equal(closed.length, 5);
  assert.deepEqual(list.children, []);
  assert.equal(status.textContent, "");
});

test("an account change closes editing screens before any lookup finishes", async () => {
  const h = reactionHarness(JSON.stringify({ liked: [], favorited: ["[테스트용]-a"] }));
  const editors = deferred();
  let closed = 0, retired = 0;
  Object.assign(h.context, {
    refreshEditorEmails: () => editors.promise, canEdit: () => false,
    retireViewerSession: async () => { retired += 1; return false; },
    refreshSharedSongData: async () => true, refreshSharedUpEvents: async () => true,
    updateAuthUi() {}, closeEditingUi() { closed += 1; },
  });
  vm.runInContext(["clean", "normalizeEmail", "applyAuthSession"].map(section).join("\n"), h.context);
  const applying = h.context.applyAuthSession({ user: fakeUser("test-b") });
  assert.equal(closed, 1);
  editors.resolve();
  await applying;
  assert.equal(retired, 1, "a signed-in non-editor goes through the viewer clean-up");
  assert.equal(h.context.reactionState("[테스트용]-a").favorited, true, "an account change keeps browser favorites");
  const refreshing = h.context.applyAuthSession({ user: fakeUser("test-b") });
  assert.equal(closed, 1, "same-account token refresh keeps open editing screens");
  await refreshing;
});

function coverFillHarness() {
  const search = deferred(), searched = deferred(), saved = [];
  const elements = new Map(["#cover-fill-progress", "#cover-fill-status", "#start-cover-fill", "#stop-cover-fill", "#cover-fill-scope"].map(id => [id, { value: 0, max: 0, textContent: "", disabled: false }]));
  const context = vm.createContext({
    $: selector => elements.get(selector),
    authUser: fakeUser("test-a"), authUserGeneration: 0, coverFillRunning: false, coverFillCancelled: false, songCoverColumnReady: true,
    coverFillCandidates: () => [{ id: "[테스트용]-1", title: "[테스트용] 곡", artist: "[테스트용] 가수" }],
    findCoverMatch: async () => { searched.resolve(); return (await search.promise)[0] || null; },
    itunesArtwork: url => url,
    persistSongCover: async (song, coverUrl) => { saved.push([song.id, coverUrl]); },
    canEdit: () => true, refreshSongs() {}, render() {}, wait: async () => {},
    console: { warn() {} },
  });
  vm.runInContext(section("startCoverFill"), context);
  return { context, search, searched, saved, status: elements.get("#cover-fill-status") };
}

test("cover auto-fill stops saving once the account that started it signs out", async () => {
  const h = coverFillHarness(), running = h.context.startCoverFill();
  await h.searched.promise;
  h.context.authUser = null; ++h.context.authUserGeneration;
  h.search.resolve([{ artworkUrl100: "https://example.invalid/[테스트용].jpg" }]);
  await running;
  assert.deepEqual(h.saved, []);
  assert.match(h.status.textContent, /^중지됨/);
  assert.equal(h.context.coverFillRunning, false);
});

test("cover auto-fill stops saving when another account takes over", async () => {
  const h = coverFillHarness(), running = h.context.startCoverFill();
  await h.searched.promise;
  h.context.authUser = fakeUser("test-b"); ++h.context.authUserGeneration;
  h.search.resolve([{ artworkUrl100: "https://example.invalid/[테스트용].jpg" }]);
  await running;
  assert.deepEqual(h.saved, []);
});

test("cover auto-fill still saves for the same signed-in editor", async () => {
  const h = coverFillHarness(), running = h.context.startCoverFill();
  await h.searched.promise;
  h.search.resolve([{ artworkUrl100: "https://example.invalid/[테스트용].jpg" }]);
  await running;
  assert.deepEqual(h.saved, [["[테스트용]-1", "https://example.invalid/[테스트용].jpg"]]);
  assert.match(h.status.textContent, /^완료/);
});

test("Apple cover search reads JSON without injecting a script or sending cookies", async () => {
  const requests = [];
  const context = vm.createContext({
    URLSearchParams, AbortController,
    window: { setTimeout: () => 1, clearTimeout() {} },
    fetch: async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({ results: [{ trackName: "[테스트용]" }] }) }; },
    itunesCountryFor: () => "JP",
  });
  vm.runInContext(section("itunesRequest") + section("itunesSearch"), context);
  const results = await context.itunesSearch({ title: "[테스트용] 곡", artist: "[테스트용] 가수", category: "J-POP" });
  assert.equal(results.length, 1);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /^https:\/\/itunes\.apple\.com\/search\?/);
  assert.doesNotMatch(requests[0].url, /callback=/);
  assert.equal(requests[0].options.credentials, "omit");
  assert.doesNotMatch(source, /createElement\("script"\)/);
});

// 한국 스토어 검색이 비면 미국 스토어 결과를 한국 스토어 번호 조회로 한국어 이름과 맞춰 본다.
function coverMatchHarness(storeResults) {
  const requests = [];
  const context = vm.createContext({
    URLSearchParams, AbortController,
    window: { setTimeout: () => 1, clearTimeout() {} },
    wait: async () => {},
    fetch: async (url, options) => {
      requests.push({ url, options });
      const parsed = new URL(url);
      const key = parsed.pathname === "/lookup" ? "lookup" : parsed.searchParams.get("country");
      return { ok: true, json: async () => ({ results: storeResults[key] || [] }) };
    },
  });
  vm.runInContext(["normalize", "catalogText", "tokenSimilarity", "catalogVariants", "directTextSimilarity", "textSimilarity", "itunesCountryFor", "itunesRequest", "itunesSearch", "withKoreanStoreNames", "findCoverMatch", "bestCoverMatch"].map(section).join("\n"), context);
  return { context, requests };
}

const usStoreResults = [
  { trackId: 11, trackName: "Breath (Live)", artistName: "[테스트용] Singer", collectionName: "Live", artworkUrl100: "https://example.invalid/live.jpg" },
  { trackId: 12, trackName: "Breath", artistName: "[테스트용] Singer", collectionName: "Album", artworkUrl100: "https://example.invalid/original.jpg" },
  { trackId: 13, trackName: "Love Poem", artistName: "[테스트용] Other", collectionName: "Album", artworkUrl100: "https://example.invalid/other.jpg" },
];
const krLookupResults = [
  { trackId: 11, trackName: "숨 (Live)", artistName: "가수" },
  { trackId: 12, trackName: "숨", artistName: "가수" },
  { trackId: 13, trackName: "Love poem", artistName: "다른 가수" },
];

test("K-POP cover search falls back to the US store and matches Korean names", async () => {
  const h = coverMatchHarness({ KR: [], US: usStoreResults, lookup: krLookupResults });
  const match = await h.context.findCoverMatch({ title: "숨", artist: "가수", category: "K-POP" });
  assert.equal(match?.artworkUrl100, "https://example.invalid/original.jpg", "original version is preferred over live");
  assert.deepEqual(h.requests.map(({ url }) => new URL(url).pathname + " " + (new URL(url).searchParams.get("country") || "")), ["/search KR", "/search US", "/lookup KR"]);
  assert.equal(new URL(h.requests[2].url).searchParams.get("id"), "11,12,13");
  h.requests.forEach(({ options }) => assert.equal(options.credentials, "omit"));
});

test("K-POP cover search skips a song whose title or artist does not match", async () => {
  const h = coverMatchHarness({ KR: [], US: usStoreResults, lookup: krLookupResults });
  assert.equal(await h.context.findCoverMatch({ title: "숨", artist: "엉뚱한사람", category: "K-POP" }), null);
  assert.equal(await h.context.findCoverMatch({ title: "없는 노래", artist: "가수", category: "K-POP" }), null);
  assert.equal(await h.context.findCoverMatch({ title: "Brea", artist: "가수", category: "K-POP" }), null, "a word cut short is not the same title");
});

test("J-POP and POP cover search stays in its own store", async () => {
  const h = coverMatchHarness({ JP: [], US: usStoreResults, lookup: krLookupResults });
  assert.equal(await h.context.findCoverMatch({ title: "숨", artist: "가수", category: "J-POP" }), null);
  assert.equal(h.requests.length, 1);
});

test("the site code does not carry the owner's email address", () => {
  assert.doesNotMatch(source, /@gmail\.com/i);
  assert.doesNotMatch(source, /OWNER_EMAIL|ownerEmail/);
  assert.match(section("canManageEditors"), /ownerSignedIn/);
});

function ownerCheckHarness({ owner, editors = [] }) {
  const context = vm.createContext({
    console: { warn() {} }, Promise, window: {},
    authUser: fakeUser("test-a"), authUserGeneration: 0, editorEmails: [], ownerSignedIn: false,
    authDb: {
      from: () => ({ select() { return this; }, order: async () => ({ data: editors.map(email => ({ email })), error: null }) }),
      rpc: name => {
        assert.equal(name, "jeongwa_is_owner");
        if (owner instanceof Error) throw owner;
        return Promise.resolve(owner);
      },
    },
  });
  vm.runInContext(["clean", "normalizeEmail", "isValidEmail", "uniqueEmails", "isSignedIn", "canEdit", "canManageEditors", "refreshEditorEmails"].map(section).join("\n"), context);
  return context;
}

test("only the server's owner answer gives owner rights", async () => {
  const owner = ownerCheckHarness({ owner: { data: true, error: null } });
  await owner.refreshEditorEmails();
  assert.equal(owner.ownerSignedIn, true);
  assert.equal(owner.canEdit(), true, "the owner can edit without being on the editor list");
  assert.equal(owner.canManageEditors(), true);

  for (const answer of [{ data: false, error: null }, { data: null, error: { message: "[테스트용] 실패" } }, new Error("[테스트용] 연결 끊김")]) {
    const h = ownerCheckHarness({ owner: answer });
    await h.refreshEditorEmails();
    assert.equal(h.ownerSignedIn, false);
    assert.equal(h.canEdit(), false);
    assert.equal(h.canManageEditors(), false);
  }

  const editor = ownerCheckHarness({ owner: { data: false, error: null }, editors: ["test-a@example.invalid"] });
  await editor.refreshEditorEmails();
  assert.equal(editor.canEdit(), true, "a listed editor can still edit");
  assert.equal(editor.canManageEditors(), false, "a listed editor cannot manage editors");
});

test("an owner answer for a previous account is ignored", async () => {
  const h = ownerCheckHarness({ owner: { data: true, error: null } });
  const checking = h.refreshEditorEmails();
  h.authUserGeneration += 1;
  h.authUser = fakeUser("test-b");
  await checking;
  assert.equal(h.ownerSignedIn, false);
});
