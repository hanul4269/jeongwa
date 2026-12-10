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

function reactionHarness() {
  const response = deferred(), started = deferred(), messages = [];
  const query = {
    select() { return this; }, eq() { return this; }, delete() { return this; }, upsert() { return this; }, maybeSingle() { return this; },
    then(yes, no) { started.resolve(); return response.promise.then(yes, no); },
  };
  const context = vm.createContext({
    authUser: fakeUser("test-a"), authUserGeneration: 0, songReactionsLoadGeneration: 0,
    likeCountsBySong: new Map(), myReactionsBySong: new Map(), pendingReactionSongs: new Set(), songReactionsReady: true,
    authDb: { rpc: async () => ({ data: {}, error: null }), from: table => { assert.equal(table, "song_reactions"); return query; } },
    baseSongs: [{ id: 1 }, { id: 2 }],
    render() {}, openLoginModal() {}, showNotice: text => messages.push(text),
  });
  vm.runInContext(["isSignedIn", "reactionState", "fetchLikeCounts", "reactionSaveErrorMessage", "refreshSongReactions", "toggleSongReaction"].map(section).join("\n"), context);
  const changeUser = user => {
    context.authUser = user; ++context.authUserGeneration; ++context.songReactionsLoadGeneration;
    context.myReactionsBySong.clear(); context.pendingReactionSongs.clear();
  };
  return { context, response, started, messages, changeUser };
}

test("a private read cannot repopulate reactions after logout", async () => {
  const h = reactionHarness(), pending = h.context.refreshSongReactions();
  await h.started.promise;
  h.changeUser(null);
  h.response.resolve({ data: [{ song_id: "[테스트용]-song", liked: true, favorited: true }], error: null });
  assert.equal(await pending, false);
  assert.equal(h.context.myReactionsBySong.size, 0);
});

test("a previous account's private read cannot overwrite a new account's state", async () => {
  const h = reactionHarness(), pending = h.context.refreshSongReactions();
  await h.started.promise;
  h.changeUser(fakeUser("test-b"));
  h.context.myReactionsBySong.set("[테스트용]-b", { liked: false, favorited: true });
  h.response.resolve({ data: [{ song_id: "[테스트용]-a", liked: true, favorited: true }], error: null });
  assert.equal(await pending, false);
  assert.deepEqual([...h.context.myReactionsBySong.keys()], ["[테스트용]-b"]);
});

test("reactions cannot be changed while the current account's private state is still loading", async () => {
  const h = reactionHarness(), pending = h.context.refreshSongReactions();
  await h.started.promise;
  assert.equal(h.context.songReactionsReady, null);
  await h.context.toggleSongReaction("[테스트용]-song", "favorite");
  assert.equal(h.context.pendingReactionSongs.size, 0);
  assert.equal(h.context.myReactionsBySong.size, 0);
  assert.match(h.messages[0], /정보를 확인하고/);
  h.response.resolve({ data: [{ song_id: "[테스트용]-song", liked: true, favorited: true }], error: null });
  assert.equal(await pending, true);
  assert.equal(h.context.songReactionsReady, true);
  assert.equal(h.context.myReactionsBySong.get("[테스트용]-song").favorited, true);
});

test("an account change blocks reaction writes while the editor lookup is still pending", async () => {
  const h = reactionHarness(), editors = deferred();
  Object.assign(h.context, {
    refreshEditorEmails: () => editors.promise, canEdit: () => false,
    refreshSharedSongData: async () => true, refreshSharedUpEvents: async () => true,
    updateAuthUi() {}, closeEditingUi() {},
  });
  vm.runInContext(["clean", "normalizeEmail", "applyAuthSession"].map(section).join("\n"), h.context);
  const applying = h.context.applyAuthSession({ user: fakeUser("test-b") });
  assert.equal(h.context.authUser.id, "test-b");
  assert.equal(h.context.songReactionsReady, null);
  await h.context.toggleSongReaction("[테스트용]-song", "favorite");
  assert.equal(h.context.pendingReactionSongs.size, 0);
  assert.match(h.messages[0], /정보를 확인하고/);
  editors.resolve();
  await h.started.promise;
  assert.equal(h.context.songReactionsReady, null);
  h.response.resolve({ data: [{ song_id: "[테스트용]-song", liked: false, favorited: true }], error: null });
  await applying;
  assert.equal(h.context.songReactionsReady, true);
  assert.equal(h.context.myReactionsBySong.get("[테스트용]-song").favorited, true);
});

test("logout blocks reaction writes immediately while SDK sign-out is pending", async () => {
  const h = reactionHarness(), signout = deferred();
  h.context.authDb.auth = { signOut: () => signout.promise };
  h.context.state = { favoritesOnly: true };
  for (const name of ["setAuthMenu", "setFabMenu", "closeEditingUi", "updateAuthUi"]) h.context[name] = () => {};
  vm.runInContext(["signOutSafely", "logout"].map(section).join("\n"), h.context);
  const signingOut = h.context.logout();
  assert.equal(h.context.songReactionsReady, null);
  await h.context.toggleSongReaction("[테스트용]-song", "favorite");
  assert.equal(h.context.pendingReactionSongs.size, 0);
  assert.match(h.messages[0], /정보를 확인하고/);
  signout.resolve({ error: null });
  await signingOut;
  assert.equal(h.context.authUser, null);
});

test("a late mutation failure cannot restore a logged-out account's favorites", async () => {
  const h = reactionHarness();
  h.context.myReactionsBySong.set("[테스트용]-song", { liked: true, favorited: true });
  const pending = h.context.toggleSongReaction("[테스트용]-song", "like");
  await h.started.promise;
  h.changeUser(null);
  h.response.resolve({ error: { message: "[테스트용] 권한이 변경됨" } });
  await pending;
  assert.equal(h.context.myReactionsBySong.size, 0);
  assert.equal(h.messages.length, 0);
});

test("an old mutation completion cannot clear the next account's pending operation", async () => {
  const h = reactionHarness();
  const pending = h.context.toggleSongReaction("[테스트용]-song", "favorite");
  await h.started.promise;
  h.changeUser(fakeUser("test-b"));
  h.context.pendingReactionSongs.add("[테스트용]-song");
  h.context.myReactionsBySong.set("[테스트용]-song", { liked: false, favorited: true });
  h.response.resolve({ error: null });
  await pending;
  assert(h.context.pendingReactionSongs.has("[테스트용]-song"));
  assert.equal(h.context.myReactionsBySong.get("[테스트용]-song").favorited, true);
});

test("zero-row reaction deletion preserves the visible reaction and reports uncertainty", async () => {
  const h = reactionHarness();
  h.context.myReactionsBySong.set("[테스트용]-song", { liked: true, favorited: false });
  h.context.likeCountsBySong.set("[테스트용]-song", 2);
  const pending = h.context.toggleSongReaction("[테스트용]-song", "like");
  await h.started.promise;
  h.response.resolve({ data: null, error: null });
  await pending;
  assert.equal(h.context.myReactionsBySong.get("[테스트용]-song").liked, true);
  assert.equal(h.context.likeCountsBySong.get("[테스트용]-song"), 2);
  assert.equal(h.context.pendingReactionSongs.size, 0);
  assert.match(h.messages[0], /저장 결과를 확인하지 못/);
});

test("a rejected reaction request clears pending state and restores the prior value", async () => {
  const h = reactionHarness();
  const pending = h.context.toggleSongReaction("[테스트용]-song", "favorite");
  await h.started.promise;
  h.response.reject(new Error("[테스트용] 연결 끊김"));
  await pending;
  assert.equal(h.context.pendingReactionSongs.size, 0);
  assert.equal(h.context.myReactionsBySong.get("[테스트용]-song").favorited, false);
  assert.match(h.messages[0], /연결 끊김/);
});

test("a matching reaction delete response commits the visible removal", async () => {
  const h = reactionHarness();
  h.context.myReactionsBySong.set("[테스트용]-song", { liked: true, favorited: false });
  const pending = h.context.toggleSongReaction("[테스트용]-song", "like");
  await h.started.promise;
  h.response.resolve({ data: { user_id: "test-a", song_id: "[테스트용]-song" }, error: null });
  await pending;
  assert.equal(h.context.myReactionsBySong.size, 0);
  assert.equal(h.messages.length, 0);
});

function deletionHarness(result) {
  const nodes = new Map();
  const query = { delete() { return this; }, eq() { return this; }, select() { return this; }, maybeSingle: async () => result };
  const context = vm.createContext({
    URL, Map, console, authDb: { from: () => query },
    customSongs: [{ id: "[테스트용]-song", custom: true }], editedSongsById: { "[테스트용]-song": { title: "[테스트용] 수정" } },
    upEvents: [{ id: "[테스트용]-event", title: "[테스트용] 이벤트" }], editorEmails: ["test-editor@example.invalid"],
    ownerEmail: "test-owner@example.invalid", upEventSaving: false, upRankingCache: new Map(), upRankingGeneration: 0,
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
  const h = reactionHarness();
  h.context.authDb.auth = { signOut: async () => ({ error: { message: "[테스트용] 연결 끊김" } }) };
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
  const h = reactionHarness(), editors = deferred();
  let closed = 0;
  Object.assign(h.context, {
    refreshEditorEmails: () => editors.promise, canEdit: () => false,
    refreshSharedSongData: async () => true, refreshSharedUpEvents: async () => true,
    updateAuthUi() {}, closeEditingUi() { closed += 1; },
  });
  vm.runInContext(["clean", "normalizeEmail", "applyAuthSession"].map(section).join("\n"), h.context);
  const applying = h.context.applyAuthSession({ user: fakeUser("test-b") });
  assert.equal(closed, 1);
  editors.resolve();
  await h.started.promise;
  h.response.resolve({ data: [], error: null });
  await applying;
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
    itunesSearch: () => { searched.resolve(); return search.promise; },
    bestCoverMatch: (_song, results) => results[0] || null,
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
  vm.runInContext(section("itunesSearch"), context);
  const results = await context.itunesSearch({ title: "[테스트용] 곡", artist: "[테스트용] 가수", category: "J-POP" });
  assert.equal(results.length, 1);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /^https:\/\/itunes\.apple\.com\/search\?/);
  assert.doesNotMatch(requests[0].url, /callback=/);
  assert.equal(requests[0].options.credentials, "omit");
  assert.doesNotMatch(source, /createElement\("script"\)/);
});

function likeCountHarness(rpcImpl) {
  const calls = [];
  const context = vm.createContext({
    baseSongs: [{ id: 1 }, { id: 2 }, { id: 385 }],
    authDb: { rpc: async (name, params) => { calls.push({ name, params }); return rpcImpl(name, params); } },
  });
  vm.runInContext(section("fetchLikeCounts"), context);
  return { context, calls };
}
const plain = value => JSON.parse(JSON.stringify(value));

test("like counts use the bounded map with the base song list", async () => {
  const h = likeCountHarness(() => ({ data: { "1": 3, "custom-1730000000000-0-abc123": 1 }, error: null }));
  const { counts, error } = await h.context.fetchLikeCounts();
  assert.equal(error, null);
  assert.deepEqual(plain(counts), [["1", 3], ["custom-1730000000000-0-abc123", 1]]);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].name, "jeongwa_song_like_count_map");
  assert.deepEqual([...h.calls[0].params.p_base_song_ids], ["1", "2", "385"]);
});

test("like counts fall back to the existing function until the new one is installed", async () => {
  const h = likeCountHarness(name => name === "jeongwa_song_like_count_map"
    ? { data: null, error: { code: "PGRST202", message: "[테스트용] 함수 없음" } }
    : { data: [{ song_id: "2", like_count: 4 }], error: null });
  const { counts, error } = await h.context.fetchLikeCounts();
  assert.equal(error, null);
  assert.deepEqual(plain(counts), [["2", 4]]);
  assert.deepEqual(h.calls.map(call => call.name), ["jeongwa_song_like_count_map", "jeongwa_song_like_counts"]);
});

test("other like count errors are reported instead of silently falling back", async () => {
  const h = likeCountHarness(() => ({ data: null, error: { code: "500", message: "[테스트용] 서버 오류" } }));
  const { counts, error } = await h.context.fetchLikeCounts();
  assert.deepEqual(plain(counts), []);
  assert.equal(error.code, "500");
  assert.equal(h.calls.length, 1);
});

test("a rejected song reaction shows a Korean explanation", async () => {
  const h = reactionHarness();
  const pending = h.context.toggleSongReaction("[테스트용]-song", "like");
  await h.started.promise;
  h.response.resolve({ error: { code: "23514", message: "new row violates check constraint" } });
  await pending;
  assert.match(h.messages.at(-1), /이 곡에는 좋아요·즐겨찾기를 저장할 수 없어요/);
  assert.doesNotMatch(h.messages.at(-1), /violates/);
});
