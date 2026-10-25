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
    authDb: { rpc: async () => ({ data: [], error: null }), from: table => { assert.equal(table, "song_reactions"); return query; } },
    render() {}, openLoginModal() {}, showNotice: text => messages.push(text),
  });
  vm.runInContext(["isSignedIn", "reactionState", "refreshSongReactions", "toggleSongReaction"].map(section).join("\n"), context);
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
    updateAuthUi() {},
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
  for (const name of ["setAuthMenu", "setFabMenu", "closeAddOneModal", "closeAddManyModal", "closeEditSongModal", "closeAdminModal", "updateAuthUi"]) h.context[name] = () => {};
  vm.runInContext(section("logout"), h.context);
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
