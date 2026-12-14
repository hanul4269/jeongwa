const baseSongs = Array.isArray(window.JEONGWA_SONGS) ? window.JEONGWA_SONGS : [];
const storageKey = "jeongwa-songbook-added-songs";
const editsStorageKey = "jeongwa-songbook-edited-songs";
const upEventsStorageKey = "jeongwa-songbook-up-events";
const viewModeStorageKey = "jeongwa-songbook-view-mode";
// 좋아요·즐겨찾기는 이 브라우저에만 저장한다(서버로 보내지 않는다).
const reactionsStorageKey = "jeongwa-songbook-reactions";
const SUPABASE_URL = "https://ftdptxblxijbmgkbqnnh.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_3_tpgX3yEvfGrGvFdhRUzA_qQuemlEh";
const SOOP_PROXY_URL = "https://ftdptxblxijbmgkbqnnh.supabase.co/functions/v1/soop-proxy";
const UP_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const ALL_CATEGORY = "전체";
const categories = ["K-POP", "J-POP", "POP/OST", "숙제곡"];
const songCollator = new Intl.Collator("ko", {
  numeric: true,
  sensitivity: "base",
});
const categoryLabels = {
  "전체": "전체",
  "K-POP": "K-POP",
  "J-POP": "J-POP",
  "POP/OST": "POP/OST",
  "숙제곡": "숙제곡",
};
const mobileSongViewQuery = window.matchMedia("(max-width: 820px)");
const modalReturnFocus = new Map();
const modalFocusableSelector = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const state = {
  category: ALL_CATEGORY,
  query: "",
  viewMode: loadViewMode(),
  favoritesOnly: false,
  selectedTags: [],
};

let legacyCustomSongs = loadCustomSongs();
let legacyEditedSongsById = loadEditedSongs();
let legacyUpEvents = loadUpEvents();
let customSongs = [...legacyCustomSongs];
let editedSongsById = { ...legacyEditedSongsById };
let songs = mergeSongs();
let authUser = null;
let authUserGeneration = 0;
let editorEmails = [];
// 소유자인지는 Supabase의 jeongwa_is_owner()로만 확인한다. 소유자 이메일은 사이트 코드에 적지 않는다.
let ownerSignedIn = false;
let upEvents = [...legacyUpEvents];
let activeUpEventId = null;
let upRankingRefreshTimer = null;
let upStartupHandled = false;
let upEventSaving = false;
let upEventsLoadGeneration = 0;
let upRankingGeneration = 0;
const upRankingCache = new Map();
let activeAdminTab = "editors";
let legacyMigrationPromise = null;
let songCoverColumnReady = null;
let songTagsColumnReady = null;
let songLyricsColumnReady = null;
let sharedSongDataReady = false;
// 곡 목록은 로그인 여부와 관계없이 같은 공개 데이터라, 방금 받은 목록은 로그인 상태를 반영할 때 다시 받지 않는다.
let sharedSongDataLoadedAt = 0;
// 검색어를 빠르게 입력하는 동안에는 곡 목록을 매번 다시 그리지 않고, 입력이 잠깐 멈추면 한 번 그린다.
const SEARCH_RENDER_DELAY_MS = 120;
let searchRenderTimer = 0;
let initialSongbookDataReady = false;
let coverFillCancelled = false;
let coverFillRunning = false;
const myReactionsBySong = new Map();
// 브라우저 저장이 막혀 있으면 이번 방문의 선택은 메모리에만 있다. 그때는 저장소를 다시 읽어 덮어쓰지 않는다.
let reactionsStorageWritable = true;

const authDb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    detectSessionInUrl: false,
    flowType: "pkce",
    persistSession: true,
    autoRefreshToken: true,
  },
});

const $ = (selector) => document.querySelector(selector);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalize(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function clean(value) {
  return String(value ?? "").trim();
}

function initialSearchText(value) {
  const initials = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
  return normalize(value)
    .replace(/[가-힣]/g, (character) => initials[Math.floor((character.charCodeAt(0) - 0xac00) / 588)])
    // NFKC는 입력한 ㄱ 같은 호환 자모를 ᄀ 같은 초성 자모로 바꾼다.
    .replace(/[\u1100-\u1112]/g, (character) => initials[character.charCodeAt(0) - 0x1100])
    .replace(/\s+/g, "");
}

function normalizeEmail(value) {
  return clean(value).toLowerCase();
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(value));
}

function uniqueEmails(values) {
  return [...new Set(values.map(normalizeEmail).filter(isValidEmail))];
}

function loadViewMode() {
  try {
    return localStorage.getItem(viewModeStorageKey) === "album" ? "album" : "list";
  } catch {
    return "list";
  }
}

function isSignedIn() {
  return Boolean(authUser?.email);
}

function canEdit() {
  return isSignedIn() && (ownerSignedIn || editorEmails.includes(normalizeEmail(authUser.email)));
}

// Calendar uses the existing authenticated client and editor permissions.
window.jeongwaCalendarAccess = Object.freeze({
  canEdit,
  fromEvents: () => authDb.from("calendar_events"),
  rpc: (name, params) => authDb.rpc(name, params),
});

function canManageEditors() {
  return isSignedIn() && ownerSignedIn;
}

function displayNameFromEmail(email) {
  return normalizeEmail(email).split("@")[0] || "계정";
}

function loadUpEvents() {
  try {
    const parsed = JSON.parse(localStorage.getItem(upEventsStorageKey) || "[]");
    return Array.isArray(parsed) ? parsed.map(normalizeUpEvent).filter((event) => event.title) : [];
  } catch {
    return [];
  }
}

function loadCustomSongs() {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) || "[]");
    return Array.isArray(parsed)
      ? parsed.map((song) => normalizeSongRecord({ ...song, custom: true })).filter((song) => song.title)
      : [];
  } catch {
    return [];
  }
}

function loadEditedSongs() {
  try {
    const parsed = JSON.parse(localStorage.getItem(editsStorageKey) || "{}");
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") return {};

    return Object.fromEntries(
      Object.entries(parsed)
        .map(([id, song]) => {
          const normalized = normalizeSongRecord({ ...song, id, edited: true });
          return normalized.title ? [String(id), normalized] : null;
        })
        .filter(Boolean),
    );
  } catch {
    return {};
  }
}

function applyStoredEdit(song) {
  const normalized = normalizeSongRecord(song);
  const edit = editedSongsById[String(normalized.id)];
  if (!edit) return normalized;

  return normalizeSongRecord({
    ...normalized,
    ...edit,
    id: normalized.id,
    custom: normalized.custom,
    edited: true,
  });
}

function compareCatalogText(left, right) {
  const leftText = clean(left);
  const rightText = clean(right);
  if (!leftText && !rightText) return 0;
  if (!leftText) return 1;
  if (!rightText) return -1;
  return songCollator.compare(leftText, rightText);
}

function compareSongs(left, right) {
  return categories.indexOf(left.category) - categories.indexOf(right.category)
    || compareCatalogText(left.artist, right.artist)
    || compareCatalogText(left.title, right.title)
    || songCollator.compare(String(left.id), String(right.id));
}

function mergeSongs() {
  return [
    ...baseSongs.map(applyStoredEdit),
    ...customSongs.map(normalizeSongRecord),
  ].sort(compareSongs);
}

function refreshSongs() {
  songs = mergeSongs();
}

function normalizeUrl(value) {
  let text = clean(value);
  if (!text) return "";
  if (/^(youtu\.be|www\.|youtube\.com)/i.test(text)) text = `https://${text}`;

  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function itunesArtwork(value, size) {
  const normalizedUrl = normalizeUrl(value);
  const artworkSize = Number.parseInt(size, 10);
  if (!normalizedUrl || !Number.isFinite(artworkSize) || artworkSize <= 0) return normalizedUrl;

  const url = new URL(normalizedUrl);
  if (!/(^|\.)mzstatic\.com$/i.test(url.hostname)) return normalizedUrl;

  const replacement = `${artworkSize}x${artworkSize}bb`;
  const pathname = url.pathname.replace(
    /\/\d+x\d+b[bf](?:-[^/.]+)?(?=(\.(?:jpe?g|png|webp|avif)$)|\/)/i,
    (match, fileExtension) => `/${replacement}${fileExtension && artworkSize <= 128 ? "-50" : ""}`,
  );
  if (pathname === url.pathname) return normalizedUrl;

  url.pathname = pathname;
  return url.href;
}

function normalizeSkill(value) {
  const number = Number.parseInt(clean(value).replace(/[^\d]/g, ""), 10);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(5, number));
}

function normalizeCategory(value, fallback = "K-POP") {
  const text = clean(value);
  return categories.includes(text) ? text : fallback;
}

function normalizeTags(value) {
  const values = Array.isArray(value)
    ? value
    : clean(value).split(/[,/\n]/);
  const seen = new Set();
  return values
    .map((tag) => clean(tag).replace(/^#+/, ""))
    .filter((tag) => {
      const key = normalize(tag);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);
}

function normalizeSongRecord(song) {
  return {
    id: song.id ?? `custom-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    category: normalizeCategory(song.category, "K-POP"),
    title: clean(song.title),
    artist: clean(song.artist),
    coverUrl: normalizeUrl(song.coverUrl ?? song.cover_url),
    instUrl: normalizeUrl(song.instUrl),
    jeongwaClipUrl: normalizeUrl(song.jeongwaClipUrl),
    lyricsUrl: normalizeUrl(song.lyricsUrl ?? song.lyrics_url),
    skillLevel: normalizeSkill(song.skillLevel),
    tags: normalizeTags(song.tags),
    memo: clean(song.memo ?? song.note),
    custom: Boolean(song.custom),
    edited: Boolean(song.edited),
  };
}

function normalizeUpEvent(event) {
  const sortOrder = Number.parseInt(event.sortOrder ?? event.sort_order, 10);

  return {
    id: String(event.id ?? `up-${Date.now()}-${Math.random().toString(36).slice(2)}`),
    tabName: clean(event.tabName ?? event.tab_name) || "UP 이벤트",
    title: clean(event.title),
    soopUrl: normalizeUrl(event.soopUrl ?? event.soop_url),
    sortOrder: Number.isFinite(sortOrder) ? Math.max(0, sortOrder) : 0,
    isActive: event.isActive ?? event.is_active ?? true,
    showOnStartup: event.showOnStartup ?? event.show_on_startup ?? false,
  };
}

function hasLegacyData() {
  return legacyCustomSongs.length > 0
    || Object.keys(legacyEditedSongsById).length > 0
    || legacyUpEvents.length > 0;
}

function clearLegacyData() {
  legacyCustomSongs = [];
  legacyEditedSongsById = {};
  legacyUpEvents = [];
  localStorage.removeItem(storageKey);
  localStorage.removeItem(editsStorageKey);
  localStorage.removeItem(upEventsStorageKey);
}

function songChangeId(songId) {
  return `base:${String(songId)}`;
}

function songToChangeRow(song, recordType) {
  const normalized = normalizeSongRecord(song);
  const isOverride = recordType === "override";
  const row = {
    id: isOverride ? songChangeId(normalized.id) : String(normalized.id),
    record_type: recordType,
    source_song_id: isOverride ? String(normalized.id) : null,
    category: normalized.category,
    title: normalized.title,
    artist: normalized.artist,
    inst_url: normalized.instUrl,
    jeongwa_clip_url: normalized.jeongwaClipUrl,
    skill_level: normalized.skillLevel,
    memo: normalized.memo,
    updated_at: new Date().toISOString(),
    updated_by: authUser?.id || null,
  };

  if (songCoverColumnReady !== false) row.cover_url = normalized.coverUrl;
  if (songTagsColumnReady !== false) row.tags = normalized.tags;
  if (songLyricsColumnReady !== false) row.lyrics_url = normalized.lyricsUrl;
  return row;
}

function songFromChangeRow(row) {
  const custom = row.record_type === "custom";
  return normalizeSongRecord({
    id: custom ? row.id : row.source_song_id,
    category: row.category,
    title: row.title,
    artist: row.artist,
    coverUrl: row.cover_url,
    instUrl: row.inst_url,
    jeongwaClipUrl: row.jeongwa_clip_url,
    lyricsUrl: row.lyrics_url,
    skillLevel: row.skill_level,
    tags: row.tags,
    memo: row.memo,
    custom,
    edited: !custom,
  });
}

function upEventToRow(event) {
  const normalized = normalizeUpEvent(event);
  return {
    id: String(normalized.id),
    tab_name: normalized.tabName,
    title: normalized.title,
    soop_url: normalized.soopUrl,
    sort_order: normalized.sortOrder,
    is_active: Boolean(normalized.isActive),
    show_on_startup: Boolean(normalized.showOnStartup),
    updated_at: new Date().toISOString(),
    updated_by: authUser?.id || null,
  };
}

function upEventFromRow(row) {
  return normalizeUpEvent({
    id: row.id,
    tabName: row.tab_name,
    title: row.title,
    soopUrl: row.soop_url,
    sortOrder: row.sort_order,
    isActive: row.is_active,
    showOnStartup: row.show_on_startup,
  });
}

async function refreshSharedSongData(options = {}) {
  const reuseRecentMs = Number(options.reuseRecentMs) || 0;
  if (reuseRecentMs > 0 && sharedSongDataReady && Date.now() - sharedSongDataLoadedAt < reuseRecentMs) return true;
  const requiredColumns = ["id", "record_type", "source_song_id", "category", "title", "artist", "inst_url", "jeongwa_clip_url", "skill_level", "memo", "created_at"];
  let data = null;
  let error = null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const columns = [...requiredColumns];
    if (songCoverColumnReady !== false) columns.push("cover_url");
    if (songTagsColumnReady !== false) columns.push("tags");
    if (songLyricsColumnReady !== false) columns.push("lyrics_url");

    ({ data, error } = await authDb
      .from("song_changes")
      .select(columns.join(", "))
      .order("created_at", { ascending: true }));

    if (!error) {
      if (columns.includes("cover_url")) songCoverColumnReady = true;
      if (columns.includes("tags")) songTagsColumnReady = true;
      if (columns.includes("lyrics_url")) songLyricsColumnReady = true;
      break;
    }

    let retry = false;
    if (/cover_url/i.test(error.message || "") && songCoverColumnReady !== false) {
      songCoverColumnReady = false;
      retry = true;
    }
    if (/\btags?\b/i.test(error.message || "") && songTagsColumnReady !== false) {
      songTagsColumnReady = false;
      retry = true;
    }
    if (/lyrics_url/i.test(error.message || "") && songLyricsColumnReady !== false) {
      songLyricsColumnReady = false;
      retry = true;
    }
    if (!retry) break;
  }

  if (error) {
    console.warn("공유 노래 데이터를 불러오지 못했습니다.", error.message);
    return false;
  }

  const remoteCustomSongs = [];
  const remoteEditedSongs = {};

  (data || []).forEach((row) => {
    const song = songFromChangeRow(row);
    if (song.custom) {
      remoteCustomSongs.push(song);
    } else {
      remoteEditedSongs[String(song.id)] = song;
    }
  });

  const customIds = new Set(remoteCustomSongs.map((song) => String(song.id)));
  customSongs = [
    ...remoteCustomSongs,
    ...legacyCustomSongs.filter((song) => !customIds.has(String(song.id))),
  ];
  editedSongsById = { ...remoteEditedSongs };
  Object.entries(legacyEditedSongsById).forEach(([id, song]) => {
    if (!editedSongsById[id]) editedSongsById[id] = song;
  });

  sharedSongDataReady = true;
  sharedSongDataLoadedAt = Date.now();
  refreshSongs();
  render();
  updateRandomCount();
  return true;
}

async function refreshSharedUpEvents() {
  if (upEventSaving) return false;
  const generation = ++upEventsLoadGeneration;
  const { data, error } = await authDb
    .from("up_events")
    .select("id, tab_name, title, soop_url, sort_order, is_active, show_on_startup, updated_at")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (generation !== upEventsLoadGeneration || upEventSaving) return false;
  if (error) {
    console.warn("공유 UP 이벤트를 불러오지 못했습니다.", error.message);
    upEvents = [];
    updateUpRankingButton();
    return false;
  }

  upEvents = (data || []).map(upEventFromRow);
  updateUpRankingButton();
  renderUpEvents();
  maybeOpenStartupUpRanking();
  return true;
}

async function migrateLegacyData() {
  if (!canEdit() || !hasLegacyData()) return true;
  if (legacyMigrationPromise) return legacyMigrationPromise;

  legacyMigrationPromise = (async () => {
    const songRows = [
      ...legacyCustomSongs.map((song) => songToChangeRow(song, "custom")),
      ...Object.values(legacyEditedSongsById).map((song) => songToChangeRow(song, "override")),
    ];
    if (songRows.length) {
      const { error } = await authDb
        .from("song_changes")
        .upsert(songRows, { onConflict: "id", ignoreDuplicates: true });
      if (error) throw error;
    }

    clearLegacyData();
    return true;
  })().catch((error) => {
    console.warn("기존 브라우저 데이터를 옮기지 못했습니다.", error.message);
    return false;
  }).finally(() => {
    legacyMigrationPromise = null;
  });

  return legacyMigrationPromise;
}

function categoryClass(category) {
  if (category === "J-POP") return "cat-jpop";
  if (category === "POP/OST") return "cat-pop";
  if (category === "숙제곡") return "cat-homework";
  return "cat-kpop";
}

function categoryBadge(category) {
  return `<span class="category-badge ${categoryClass(category)}">${escapeHtml(categoryLabels[category] || category)}</span>`;
}

function memoText(song) {
  return String(song.memo ?? song.note ?? "").trim();
}

function coverMarkup(song, variant = "thumb") {
  const url = itunesArtwork(song.coverUrl, 128);
  const label = `${song.title || "노래"} 앨범 커버`;
  return `
    <span class="song-cover song-cover-${escapeHtml(variant)}${url ? " has-image" : ""}">
      <span class="song-cover-placeholder" aria-hidden="true">♪</span>
      ${url ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(label)}" loading="lazy" data-cover-image>` : ""}
    </span>
  `;
}

function bindCoverImageErrors(root = document) {
  root.querySelectorAll("img[data-cover-image]").forEach((image) => {
    image.addEventListener("error", () => {
      image.hidden = true;
      image.closest(".song-cover")?.classList.remove("has-image");
    }, { once: true });
  });
}

function reactionState(songId) {
  return myReactionsBySong.get(String(songId)) || { liked: false, favorited: false };
}

function reactionMarkup(song) {
  const songId = String(song.id);
  const reaction = reactionState(songId);
  return `
    <div class="song-reactions" aria-label="${escapeHtml(song.title)} 반응">
      <button class="song-reaction-btn like${reaction.liked ? " active" : ""}" type="button" data-song-reaction="like" data-reaction-song-id="${escapeHtml(songId)}" aria-label="좋아요${reaction.liked ? " 취소" : ""}" title="좋아요 (이 브라우저에만 저장)" aria-pressed="${reaction.liked}">
        <i data-lucide="heart" aria-hidden="true"></i>
      </button>
      <button class="song-reaction-btn favorite${reaction.favorited ? " active" : ""}" type="button" data-song-reaction="favorite" data-reaction-song-id="${escapeHtml(songId)}" aria-label="즐겨찾기${reaction.favorited ? " 해제" : ""}" title="즐겨찾기 (이 브라우저에만 저장)" aria-pressed="${reaction.favorited}">
        <i data-lucide="star" aria-hidden="true"></i>
      </button>
    </div>
  `;
}

function showNotice(message) {
  let notice = $("#site-toast");
  if (!notice) {
    notice = document.createElement("div");
    notice.id = "site-toast";
    notice.className = "site-toast";
    notice.setAttribute("role", "status");
    document.body.append(notice);
  }

  notice.textContent = message;
  notice.classList.add("visible");
  window.clearTimeout(showNotice.timer);
  showNotice.timer = window.setTimeout(() => notice.classList.remove("visible"), 2600);
}

function linkButton(url, label) {
  const href = normalizeUrl(url);
  if (!href) return '<span class="muted">-</span>';
  return `<a class="link-pill" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
}

function skillValue(song) {
  const level = Number.parseInt(song.skillLevel ?? song.skill ?? 0, 10);
  if (!Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(5, level));
}

function skillFish(song) {
  const level = skillValue(song);
  if (!level) return '<span class="muted">-</span>';

  const filled = "🐟".repeat(level);
  const empty = "🐟".repeat(5 - level);
  return `
    <span class="fish-rating" aria-label="숙련도 ${level}/5">
      <span>${filled}</span><span class="fish-empty">${empty}</span>
    </span>
  `;
}

function tagsMarkup(song) {
  const tags = normalizeTags(song.tags);
  if (!tags.length) return "";
  return `<div class="song-tags" aria-label="태그">${tags.map((tag) => `<span class="song-tag">#${escapeHtml(tag)}</span>`).join("")}</div>`;
}

function categoryCount(category) {
  if (category === ALL_CATEGORY) return songs.length;
  return songs.filter((song) => song.category === category).length;
}

function availableTagCounts() {
  const counts = new Map();
  songs
    .filter((song) => state.category === ALL_CATEGORY || song.category === state.category)
    .forEach((song) => normalizeTags(song.tags).forEach((tag) => {
      const key = normalize(tag);
      const current = counts.get(key) || { label: tag, count: 0 };
      current.count += 1;
      counts.set(key, current);
    }));
  return [...counts.entries()]
    .map(([key, value]) => ({ key, ...value }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "ko"));
}

function syncSelectedTags(availableTags = availableTagCounts()) {
  const available = new Set(availableTags.map((tag) => tag.key));
  state.selectedTags = state.selectedTags.filter((tag) => available.has(normalize(tag)));
}

function renderTagFilter(availableTags = availableTagCounts()) {
  const wrap = $("#tag-filter");
  const list = $("#tag-filter-list");
  wrap.hidden = availableTags.length === 0;
  if (!availableTags.length) {
    list.innerHTML = "";
    return;
  }

  const selected = new Set(state.selectedTags.map(normalize));
  list.innerHTML = `
    <button class="tag-filter-chip${selected.size ? "" : " active"}" type="button" data-filter-tag="" aria-pressed="${!selected.size}">전체</button>
    ${availableTags.map((tag) => `
      <button class="tag-filter-chip${selected.has(tag.key) ? " active" : ""}" type="button" data-filter-tag="${escapeHtml(tag.label)}" aria-pressed="${selected.has(tag.key)}">
        #${escapeHtml(tag.label)} <span>${tag.count.toLocaleString("ko-KR")}</span>
      </button>
    `).join("")}
  `;
}

function matchesQuery(song, query) {
  if (!query) return true;
  const haystack = normalize([
    song.title,
    song.artist,
    memoText(song),
    song.instUrl,
    song.jeongwaClipUrl,
    song.lyricsUrl,
    song.category,
    normalizeTags(song.tags).join(" "),
  ].join(" "));
  if (haystack.includes(query)) return true;
  if (!/^[\u1100-\u1112\s]+$/.test(query)) return false;
  const initials = initialSearchText(query);
  return [song.title, song.artist].some((value) => initialSearchText(value).includes(initials));
}

function filteredSongs() {
  const query = normalize(state.query);
  return songs.filter((song) => (
    (state.category === ALL_CATEGORY || song.category === state.category)
    && matchesQuery(song, query)
    && state.selectedTags.every((selectedTag) => normalizeTags(song.tags).some((tag) => normalize(tag) === normalize(selectedTag)))
    && (!state.favoritesOnly || reactionState(song.id).favorited)
  ));
}

function renderTabs() {
  const tabs = $("#category-tabs");
  tabs.innerHTML = [ALL_CATEGORY, ...categories].map((category) => {
    const active = category === state.category ? " active" : "";
    return `
      <button class="tab${active}" type="button" data-category="${escapeHtml(category)}">
        <span>${escapeHtml(categoryLabels[category])}</span>
        <span class="tab-count">${categoryCount(category).toLocaleString("ko-KR")}</span>
      </button>
    `;
  }).join("");

  tabs.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => {
      state.category = button.dataset.category;
      syncSelectedTags();
      render();
      updateRandomCount();
    });
  });
}

function populateCategorySelects() {
  document.querySelectorAll("#one-category, #many-category, #edit-category").forEach((select) => {
    select.innerHTML = categories.map((category) => (
      `<option value="${escapeHtml(category)}">${escapeHtml(categoryLabels[category])}</option>`
    )).join("");
    select.value = categories.includes(state.category) ? state.category : categories[0];
  });
}

function renderTable(items) {
  const body = $("#song-table-body");
  const editable = canEdit();
  body.innerHTML = items.map((song) => `
    <tr class="song-row${editable ? " editable-row" : ""}" data-song-id="${escapeHtml(song.id)}"${editable ? ` tabindex="0" aria-label="${escapeHtml(song.title)} 수정"` : ""}>
      <td>${categoryBadge(song.category)}</td>
      <td>${coverMarkup(song)}</td>
      <td>
        <div class="song-title-cell">
          <span>${escapeHtml(song.title)}</span>
          ${tagsMarkup(song)}
          ${reactionMarkup(song)}
        </div>
      </td>
      <td>${escapeHtml(song.artist || "")}</td>
      <td>${linkButton(song.instUrl, "Inst")}</td>
      <td>${linkButton(song.jeongwaClipUrl, "클립")}</td>
      <td>${linkButton(song.lyricsUrl, "가사")}</td>
      <td class="skill-cell">${skillFish(song)}</td>
      <td class="${memoText(song) ? "memo" : "muted"}">${memoText(song) ? escapeHtml(memoText(song)) : "-"}</td>
    </tr>
  `).join("");
}

function renderCards(items) {
  const list = $("#song-card-list");
  const editable = canEdit();
  list.innerHTML = items.map((song) => `
    <article class="song-card${editable ? " editable-card" : ""}" data-song-id="${escapeHtml(song.id)}"${editable ? ` tabindex="0" aria-label="${escapeHtml(song.title)} 수정"` : ""}>
      <div class="song-card-layout">
        ${coverMarkup(song, "mobile")}
        <div class="song-card-body">
          <div class="song-card-top">
            ${categoryBadge(song.category)}
            ${reactionMarkup(song)}
          </div>
          <div class="song-card-title">${escapeHtml(song.title)}</div>
          <div class="song-card-artist">${escapeHtml(song.artist || "")}</div>
          ${tagsMarkup(song)}
        </div>
      </div>
      <div class="song-card-meta">
        <span>Inst ${linkButton(song.instUrl, "열기")}</span>
        <span>정와클립 ${linkButton(song.jeongwaClipUrl, "열기")}</span>
        <span>가사 ${linkButton(song.lyricsUrl, "열기")}</span>
        <span>숙련도 ${skillFish(song)}</span>
      </div>
      ${memoText(song) ? `<div class="song-card-memo">${escapeHtml(memoText(song))}</div>` : ""}
    </article>
  `).join("");
}

function renderAlbumGrid(items) {
  const grid = $("#album-grid");
  const editable = canEdit();
  grid.innerHTML = items.map((song) => `
    <article class="album-card${editable ? " editable-card" : ""}" data-song-id="${escapeHtml(song.id)}"${editable ? ` tabindex="0" aria-label="${escapeHtml(song.title)} 수정"` : ""}>
      ${coverMarkup(song, "album")}
      <div class="album-card-copy">
        <div class="album-card-badges">
          ${categoryBadge(song.category)}
          ${skillValue(song) ? skillFish(song) : ""}
        </div>
        <h3>${escapeHtml(song.title)}</h3>
        <p>${escapeHtml(song.artist || "아티스트 미등록")}</p>
        ${tagsMarkup(song)}
        ${reactionMarkup(song)}
        <div class="album-card-links">
          ${song.instUrl ? linkButton(song.instUrl, "Inst") : ""}
          ${song.jeongwaClipUrl ? linkButton(song.jeongwaClipUrl, "클립") : ""}
          ${song.lyricsUrl ? linkButton(song.lyricsUrl, "가사") : ""}
        </div>
        ${memoText(song) ? `<div class="album-card-memo">${escapeHtml(memoText(song))}</div>` : ""}
      </div>
    </article>
  `).join("");
}

function renderViewToggle() {
  document.querySelectorAll("[data-view-mode]").forEach((button) => {
    const active = button.dataset.viewMode === state.viewMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $("#favorite-filter").classList.toggle("active", state.favoritesOnly);
  $("#favorite-filter").setAttribute("aria-pressed", String(state.favoritesOnly));
}

function renderSummary(items) {
  const label = categoryLabels[state.category];
  const total = categoryCount(state.category);
  const isFiltered = normalize(state.query).length > 0 || state.favoritesOnly || state.selectedTags.length > 0;
  const resultLabel = state.favoritesOnly ? "즐겨찾기" : state.selectedTags.length ? "필터 결과" : "검색 결과";
  $("#result-summary").textContent = isFiltered
    ? `${label} ${resultLabel} ${items.length.toLocaleString("ko-KR")}곡 / 전체 ${total.toLocaleString("ko-KR")}곡`
    : `${label} ${total.toLocaleString("ko-KR")}곡`;
}

function render() {
  const availableTags = availableTagCounts();
  // A restored filter can belong to a shared song that has not loaded yet.
  if (sharedSongDataReady) syncSelectedTags(availableTags);
  renderTabs();
  renderTagFilter(availableTags);
  const items = filteredSongs();
  renderSummary(items);
  renderViewToggle();
  $("#empty-state").hidden = items.length !== 0;
  const albumMode = state.viewMode === "album";
  const mobileListMode = mobileSongViewQuery.matches && !albumMode;
  const tableMode = !mobileSongViewQuery.matches && !albumMode;

  $("#table-wrap").hidden = items.length === 0 || !tableMode;
  $("#song-card-list").hidden = items.length === 0 || !mobileListMode;
  $("#album-grid").hidden = items.length === 0 || !albumMode;

  if (items.length === 0) {
    $("#song-table-body").innerHTML = "";
    $("#song-card-list").innerHTML = "";
    $("#album-grid").innerHTML = "";
  } else if (albumMode) {
    $("#song-table-body").innerHTML = "";
    $("#song-card-list").innerHTML = "";
    renderAlbumGrid(items);
  } else if (mobileListMode) {
    $("#song-table-body").innerHTML = "";
    $("#album-grid").innerHTML = "";
    renderCards(items);
  } else {
    $("#song-card-list").innerHTML = "";
    $("#album-grid").innerHTML = "";
    renderTable(items);
  }

  $("#clear-search").classList.toggle("visible", state.query.trim().length > 0);
  bindCoverImageErrors($(".songbook"));
  window.lucide?.createIcons();
  window.dispatchEvent(new CustomEvent("jeongwa:songbook-change", {
    detail: { state: songbookSnapshot(), count: songs.length },
  }));
}

function songbookSnapshot() {
  return { ...state, selectedTags: [...state.selectedTags] };
}

function applySongbookState(value) {
  const saved = window.JeongwaSongbookSession.songbook(value);
  Object.assign(state, saved);
  $("#song-search").value = state.query;
  render();
  updateRandomCount();
}

// HOME delegates to the existing collection, search, random draw and dialogs.
window.jeongwaSongbook = {
  getState: songbookSnapshot,
  applyState: applySongbookState,
  count: () => songs.length,
  isReady: () => initialSongbookDataReady,
  search(query) {
    applySongbookState({ ...state, query, category: ALL_CATEGORY, selectedTags: [], favoritesOnly: false });
  },
  openRandom() {
    const all = document.querySelector('input[name="random-scope"][value="all"]');
    if (all) all.checked = true;
    openRandomModal();
  },
  openGuide: openGuideModal,
  openUpdates: openPatchNotesModal,
};

function visibleModal() {
  return [...document.querySelectorAll(".modal-backdrop:not([hidden])")].at(-1) || null;
}

function focusableModalElements(modal) {
  return [...modal.querySelectorAll(modalFocusableSelector)].filter((element) => (
    !element.hidden && element.getClientRects().length > 0
  ));
}

function syncModalPageState() {
  document.body.classList.toggle("modal-open", Boolean(visibleModal()));
}

function openModal(id) {
  const modal = $(id);
  if (!modal) return;
  if (document.activeElement instanceof HTMLElement) {
    modalReturnFocus.set(id, document.activeElement);
  }
  modal.hidden = false;
  syncModalPageState();
  focusableModalElements(modal)[0]?.focus();
}

function closeModal(id) {
  const modal = $(id);
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  syncModalPageState();

  const returnTarget = modalReturnFocus.get(id);
  modalReturnFocus.delete(id);
  if (returnTarget?.isConnected) returnTarget.focus();
}

let patchNotesPromise = null;
const PATCH_SEEN_KEY = "jeongwa-patch-notes-seen";

function loadPatchNotes() {
  if (!patchNotesPromise) {
    patchNotesPromise = fetch("patch-notes.json", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error(`패치노트 로드 실패 (${response.status})`);
        return response.json();
      })
      .then((data) => {
        if (!data || !Array.isArray(data.notes)) throw new Error("patch-notes.json 형식이 올바르지 않습니다.");
        const notes = data.notes
          .filter((note) => note && note.date && note.tag && Array.isArray(note.items))
          .map((note) => ({
            date: String(note.date),
            tag: String(note.tag),
            items: note.items.filter(Boolean).map(String),
          }))
          .filter((note) => note.items.length);
        return {
          rangeLabel: data.rangeLabel || "최근 주요 변경점",
          updatedAt: data.updatedAt || notes[0]?.date || "",
          revision: String(data.revision || data.updatedAt || notes[0]?.date || ""),
          notes,
        };
      })
      .finally(() => {
        // 완료된 응답은 재사용하지 않고, 동시에 진행 중인 요청만 공유한다.
        patchNotesPromise = null;
      });
  }
  return patchNotesPromise;
}

function readPatchSeen() {
  try {
    return localStorage.getItem(PATCH_SEEN_KEY) || "";
  } catch (error) {
    return "";
  }
}

function writePatchSeen(value) {
  try {
    localStorage.setItem(PATCH_SEEN_KEY, value);
  } catch (error) {
    /* 저장소를 쓸 수 없어도 패치노트는 정상 동작한다. */
  }
}

async function refreshPatchNewDot() {
  const dot = $("#patch-new-dot");
  if (!dot) return;
  try {
    const data = await loadPatchNotes();
    dot.hidden = !data.revision || data.revision === readPatchSeen();
  } catch (error) {
    dot.hidden = true;
  }
}

function renderPatchNotes(data) {
  const basis = data.updatedAt ? `기준: ${data.updatedAt}` : "";
  $("#patch-notes-meta").innerHTML = `<span>${escapeHtml(data.rangeLabel)}</span><span>${escapeHtml(basis)}</span>`;
  $("#patch-notes-board").innerHTML = data.notes.length
    ? data.notes.map((note) => `
        <article class="patch-note-day">
          <div class="patch-note-head">
            <span class="patch-note-date">${escapeHtml(note.date)}</span>
            <span class="patch-note-tag">${escapeHtml(note.tag)}</span>
          </div>
          <ul class="patch-note-list">
            ${note.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
          </ul>
        </article>
      `).join("")
    : '<div class="patch-note-status">등록된 패치노트가 없습니다.</div>';
}

async function openPatchNotesModal() {
  openModal("#patch-notes-modal");
  const board = $("#patch-notes-board");
  $("#patch-notes-meta").textContent = "";
  board.innerHTML = '<div class="patch-note-status">사이트 업데이트를 불러오는 중...</div>';
  try {
    const data = await loadPatchNotes();
    renderPatchNotes(data);
    if ($("#patch-notes-modal").hidden) return;
    if (data.revision) writePatchSeen(data.revision);
    $("#patch-new-dot").hidden = true;
  } catch (error) {
    console.error("patchNotes:", error);
    board.innerHTML = '<div class="patch-note-status">사이트 업데이트를 불러오지 못했습니다.</div>';
  }
}

function closePatchNotesModal() {
  closeModal("#patch-notes-modal");
}

function openGuideModal() {
  openModal("#guide-modal");
}

function closeGuideModal() {
  closeModal("#guide-modal");
}

function setAuthMenu(open) {
  const menu = $("#auth-menu");
  const button = $("#auth-button");
  menu.hidden = !open;
  button.classList.toggle("active", open);
  button.setAttribute("aria-expanded", String(open));
}

function openLoginModal() {
  setAuthMenu(false);
  $("#login-status").textContent = "";
  openModal("#login-modal");
  $("#google-login-button").focus();
}

function closeLoginModal() {
  closeModal("#login-modal");
}

function authRedirectTo() {
  if (location.protocol === "file:") return "";
  const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  if (localHosts.has(location.hostname)) return `${location.protocol}//${location.host}/`;
  return "https://jeongwa.com/";
}

async function signInWithGoogle() {
  const status = $("#login-status");
  const button = $("#google-login-button");

  if (location.protocol === "file:") {
    status.textContent = "로컬 로그인은 http://localhost:4000에서 이용해주세요.";
    return;
  }

  status.textContent = "Google 로그인 페이지로 이동하는 중입니다.";
  button.disabled = true;
  window.jeongwaNavigation?.prepareLogin();
  let data;
  let error;
  try {
    ({ data, error } = await authDb.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: authRedirectTo(),
        skipBrowserRedirect: true,
        queryParams: { prompt: "select_account" },
      },
    }));
  } catch (failure) {
    error = failure;
  }

  if (error) {
    window.jeongwaNavigation?.cancelLogin();
    status.textContent = `로그인 준비에 실패했습니다: ${error.message}`;
    button.disabled = false;
    return;
  }

  if (data?.url) {
    window.location.assign(data.url);
    return;
  }

  status.textContent = "로그인 주소를 만들지 못했습니다. 잠시 후 다시 시도해주세요.";
  window.jeongwaNavigation?.cancelLogin();
  button.disabled = false;
}

// 편집 권한이 사라지거나 계정이 바뀌면 이전 계정으로 열어 둔 편집 화면과 편집자 목록을 남기지 않는다.
function closeEditingUi() {
  closeAddOneModal();
  closeAddManyModal();
  closeEditSongModal();
  closeAdminModal();
  closeCoverFillModal();
  const editorList = $("#editor-list");
  if (editorList) editorList.replaceChildren();
  const editorStatus = $("#editor-status");
  if (editorStatus) editorStatus.textContent = "";
}

function clearStoredAuthSession() {
  const key = authDb.auth?.storageKey;
  if (!key) return;
  try {
    [key, `${key}-code-verifier`, `${key}-user`].forEach((item) => window.localStorage.removeItem(item));
  } catch {
    /* 저장소를 쓸 수 없으면 이 브라우저에 남은 로그인 정보도 없다. */
  }
}

// 로그아웃 요청이 실패해도 이 브라우저에는 로그인 정보가 남지 않게 한다.
async function signOutSafely() {
  let error = null;
  try {
    ({ error } = await authDb.auth.signOut());
  } catch (failure) {
    error = failure;
  }
  if (!error) return true;
  console.warn("로그아웃 요청이 완전히 처리되지 않아 이 브라우저의 로그인 정보를 직접 지웁니다.", error?.message || error);
  clearStoredAuthSession();
  return false;
}

async function logout() {
  ++authUserGeneration;
  closeEditingUi();
  const signedOutEverywhere = await signOutSafely();
  authUser = null;
  editorEmails = [];
  ownerSignedIn = false;
  upEvents = [];
  setAuthMenu(false);
  setFabMenu(false);
  updateAuthUi();
  render();
  if (!signedOutEverywhere) {
    showNotice("이 브라우저에서는 로그아웃했어요. 연결 문제로 다른 기기의 로그아웃은 확인하지 못했어요.");
  }
}

async function refreshEditorEmails() {
  const generation = authUserGeneration;
  const userId = authUser?.id || null;
  if (!isSignedIn()) {
    editorEmails = [];
    ownerSignedIn = false;
    return;
  }

  const [{ data, error }, owner] = await Promise.all([
    authDb
      .from("editors")
      .select("email")
      .order("email", { ascending: true }),
    Promise.resolve()
      .then(() => authDb.rpc("jeongwa_is_owner"))
      .catch((ownerError) => ({ data: null, error: ownerError })),
  ]);

  if (generation !== authUserGeneration || userId !== (authUser?.id || null)) return;
  ownerSignedIn = !owner?.error && owner?.data === true;
  if (owner?.error) console.warn("소유자 확인을 하지 못했습니다.", owner.error.message || owner.error);
  if (error) {
    console.warn("편집자 목록을 불러오지 못했습니다.", error.message);
    editorEmails = [];
    return;
  }

  editorEmails = uniqueEmails((data || []).map((row) => row.email));
}

// 좋아요·즐겨찾기는 로그인 없이 이 브라우저에만 저장한다. 서버로 보내지 않는다.
function loadLocalReactions() {
  myReactionsBySong.clear();
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(reactionsStorageKey) || "{}") || {};
  } catch {
    stored = {};
  }
  const liked = new Set(Array.isArray(stored.liked) ? stored.liked.map(String) : []);
  const favorited = new Set(Array.isArray(stored.favorited) ? stored.favorited.map(String) : []);
  new Set([...liked, ...favorited]).forEach((songId) => {
    if (songId) myReactionsBySong.set(songId, { liked: liked.has(songId), favorited: favorited.has(songId) });
  });
}

function saveLocalReactions() {
  const liked = [];
  const favorited = [];
  myReactionsBySong.forEach((reaction, songId) => {
    if (reaction.liked) liked.push(songId);
    if (reaction.favorited) favorited.push(songId);
  });
  try {
    localStorage.setItem(reactionsStorageKey, JSON.stringify({ liked, favorited }));
    reactionsStorageWritable = true;
    return true;
  } catch {
    reactionsStorageWritable = false;
    return false;
  }
}

// 다른 탭에서 좋아요·즐겨찾기를 바꾸면 이 탭 화면에도 바로 반영한다.
function onReactionsStorageChange(event) {
  if (event.key !== reactionsStorageKey && event.key !== null) return;
  loadLocalReactions();
  render();
}

function toggleSongReaction(songId, type) {
  const id = String(songId ?? "");
  if (!id || (type !== "like" && type !== "favorite")) return;
  // 탭을 여러 개 열어 둔 경우 다른 탭이 저장한 목록을 덮어쓰지 않도록, 누르기 직전에 다시 읽는다.
  if (reactionsStorageWritable) loadLocalReactions();
  const before = reactionState(id);
  const after = {
    liked: type === "like" ? !before.liked : before.liked,
    favorited: type === "favorite" ? !before.favorited : before.favorited,
  };
  if (after.liked || after.favorited) myReactionsBySong.set(id, after);
  else myReactionsBySong.delete(id);
  if (!saveLocalReactions()) {
    showNotice("이 브라우저에 저장하지 못했어요. 시크릿 창에서는 창을 닫으면 사라질 수 있어요.");
  }
  render();
}

// 예전에는 시청자도 Google로 로그인해 좋아요·즐겨찾기를 서버에 저장했다. 이제 로그인은 편집자 전용이다.
// 편집자가 아닌 계정이 로그인돼 있으면 서버에 있던 기록을 이 브라우저로 옮기고, 서버 기록을 지운 뒤 로그아웃한다.
// 편집자 여부를 확인하지 못하면 아무것도 하지 않는다(편집자를 잘못 로그아웃시키지 않기 위해).
async function retireViewerSession() {
  const generation = authUserGeneration;
  const userId = authUser?.id || null;
  if (!userId) return false;
  let owner;
  let editor;
  try {
    [owner, editor] = await Promise.all([authDb.rpc("jeongwa_is_owner"), authDb.rpc("jeongwa_is_editor")]);
  } catch {
    return false;
  }
  if (generation !== authUserGeneration || userId !== (authUser?.id || null)) return false;
  if (owner?.error || editor?.error || owner?.data !== false || editor?.data !== false) return false;

  try {
    const { data, error } = await authDb
      .from("song_reactions")
      .select("song_id, liked, favorited")
      .eq("user_id", userId);
    if (!error && Array.isArray(data) && data.length) {
      if (reactionsStorageWritable) loadLocalReactions();
      data.forEach((row) => {
        const id = String(row.song_id ?? "");
        if (!id) return;
        const current = reactionState(id);
        const merged = {
          liked: current.liked || Boolean(row.liked),
          favorited: current.favorited || Boolean(row.favorited),
        };
        if (merged.liked || merged.favorited) myReactionsBySong.set(id, merged);
      });
      // 이 브라우저에 옮겨 담은 뒤에만 서버 기록을 지운다.
      if (saveLocalReactions()) {
        await authDb.from("song_reactions").delete().eq("user_id", userId);
      }
    }
  } catch {
    /* 예전 기록을 옮기지 못해도 로그아웃은 계속한다. 서버에 남은 기록은 관리자가 정리한다. */
  }
  if (generation !== authUserGeneration || userId !== (authUser?.id || null)) return false;
  await logout();
  closeLoginModal();
  showNotice("로그인은 편집자 전용이에요. 좋아요·즐겨찾기는 로그인 없이 이 브라우저에 저장돼요.");
  return true;
}

async function applyAuthSession(session) {
  if ((session?.user?.id || null) !== (authUser?.id || null)) {
    ++authUserGeneration;
    editorEmails = [];
    ownerSignedIn = false;
    closeEditingUi();
  }
  const generation = authUserGeneration;
  authUser = session?.user
    ? {
        id: session.user.id,
        email: normalizeEmail(session.user.email),
        name: clean(session.user.user_metadata?.full_name || session.user.user_metadata?.name),
        avatarUrl: clean(session.user.user_metadata?.avatar_url),
      }
    : null;

  await refreshEditorEmails();
  if (generation !== authUserGeneration) return;
  if (isSignedIn() && !canEdit() && await retireViewerSession()) return;
  if (generation !== authUserGeneration) return;
  // 시작할 때 막 받은 곡 목록(30초 이내)은 다시 받지 않는다.
  const songDataOptions = { reuseRecentMs: 30 * 1000 };
  if (canEdit()) {
    // 이 브라우저에 남은 예전 곡 기록을 옮겼다면 방금 받은 목록 대신 새 목록을 받는다.
    const migratingLegacyData = hasLegacyData();
    await migrateLegacyData();
    if (generation !== authUserGeneration) return;
    await Promise.all([refreshSharedSongData(migratingLegacyData ? {} : songDataOptions), refreshSharedUpEvents()]);
  } else {
    await Promise.all([refreshSharedSongData(songDataOptions), refreshSharedUpEvents()]);
  }
  if (generation !== authUserGeneration) return;
  updateAuthUi();
  render();
}

async function initAuth() {
  authDb.auth.onAuthStateChange((event, session) => {
    // 첫 로그인 상태는 아래에서 직접 한 번 반영한다. 같은 곡·이벤트 정보를 시작할 때 두 번 받지 않는다.
    if (event === "INITIAL_SESSION") return;
    window.setTimeout(() => applyAuthSession(session), 0);
  });

  const currentUrl = new URL(window.location.href);
  const authErrorCode = currentUrl.searchParams.get("error") || "";
  const authErrorDetail = currentUrl.searchParams.get("error_description") || "";
  if (authErrorCode || authErrorDetail) {
    window.jeongwaNavigation?.finishLogin(false);
    currentUrl.searchParams.delete("error");
    currentUrl.searchParams.delete("error_code");
    currentUrl.searchParams.delete("error_description");
    history.replaceState(history.state, document.title, currentUrl.pathname + currentUrl.search + currentUrl.hash);
    openLoginModal();
    // 주소에 붙은 문장을 그대로 보여 주면 누구나 가짜 안내문을 띄우는 링크를 만들 수 있다. 정해진 문구만 보여 준다.
    if (authErrorDetail) console.warn("로그인 오류 상세:", authErrorDetail.slice(0, 300));
    $("#login-status").textContent = authErrorCode === "access_denied"
      ? "로그인이 취소되었거나 허용되지 않았습니다. 로그인은 등록된 편집자 계정만 할 수 있어요."
      : `로그인에 실패했습니다. 등록된 편집자 계정인지 확인한 뒤 다시 시도해주세요.${/^[a-z_]{1,40}$/.test(authErrorCode) ? ` (${authErrorCode})` : ""}`;
  }

  const authCode = currentUrl.searchParams.get("code");
  if (authCode) {
    let data;
    let error;
    try {
      ({ data, error } = await authDb.auth.exchangeCodeForSession(authCode));
    } catch (failure) {
      error = failure;
    }
    currentUrl.searchParams.delete("code");
    currentUrl.searchParams.delete("state");
    history.replaceState(history.state, document.title, currentUrl.pathname + currentUrl.search + currentUrl.hash);

    if (error || !data?.session) {
      window.jeongwaNavigation?.finishLogin(false);
      openLoginModal();
      $("#login-status").textContent = `로그인 처리에 실패했습니다: ${error?.message || "로그인 세션을 확인하지 못했습니다."}`;
    } else {
      await applyAuthSession(data.session);
      closeLoginModal();
      window.jeongwaNavigation?.finishLogin(true);
      return;
    }
  }

  const { data, error } = await authDb.auth.getSession();
  if (error) console.warn("로그인 상태를 확인하지 못했습니다.", error.message);
  await applyAuthSession(data?.session || null);
}

function updateAuthUi() {
  const signedIn = isSignedIn();
  const editable = canEdit();
  const label = $("#auth-label");
  const button = $("#auth-button");
  const menuUser = $("#auth-menu-user");
  const adminButton = $("#open-admin-settings");
  const fabWrap = $("#add-fab-wrap");

  document.body.classList.toggle("edit-mode", editable);
  button.classList.toggle("signed-in", signedIn && editable);
  button.classList.toggle("viewer", signedIn && !editable);
  label.textContent = signedIn ? (authUser.name || displayNameFromEmail(authUser.email)) : "로그인";
  menuUser.textContent = signedIn ? authUser.email : "";
  adminButton.hidden = !editable;
  fabWrap.hidden = !editable;

  if (!signedIn) {
    setAuthMenu(false);
  }
  window.dispatchEvent(new CustomEvent("jeongwa:auth-change", { detail: { canEdit: editable } }));
}

function ensureEditMode() {
  if (canEdit()) return true;
  if (!isSignedIn()) openLoginModal();
  return false;
}

function openAdminModal() {
  if (!ensureEditMode()) return;
  setAuthMenu(false);
  renderAdmin();
  openModal("#admin-modal");
}

function closeAdminModal() {
  closeModal("#admin-modal");
}

function setAdminTab(tab) {
  activeAdminTab = tab;
  document.querySelectorAll("[data-admin-tab]").forEach((button) => {
    const active = button.dataset.adminTab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });

  document.querySelectorAll("[data-admin-panel]").forEach((panel) => {
    const active = panel.dataset.adminPanel === tab;
    panel.classList.toggle("active", active);
    panel.hidden = !active;
  });
}

function renderAdmin() {
  setAdminTab(activeAdminTab);
  $("#editor-form").hidden = !canManageEditors();
  renderEditorList();
  renderUpEvents();
}

function renderEditorList() {
  const list = $("#editor-list");
  // 소유자 줄은 소유자 본인에게만 자기 주소로 보이고, 다른 편집자에게는 "소유자 계정"으로만 보인다.
  const ownerLabel = ownerSignedIn ? normalizeEmail(authUser?.email) : "";
  const rows = [
    { label: ownerLabel || "소유자 계정", owner: true },
    ...editorEmails.filter((email) => email !== ownerLabel).map((email) => ({ label: email, owner: false })),
  ];

  list.innerHTML = rows.map(({ label: email, owner }) => {
    return `
      <div class="editor-item">
        <div>
          <div class="editor-email">${escapeHtml(email)}</div>
          ${owner ? '<span class="role-badge">소유자</span>' : '<span class="role-badge">편집자</span>'}
        </div>
        ${canManageEditors() && !owner
          ? `<button class="admin-mini-btn" type="button" data-remove-editor="${escapeHtml(email)}">삭제</button>`
          : ""}
      </div>
    `;
  }).join("");
}

async function addEditorEmail(email) {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) {
    $("#editor-status").textContent = "이메일 형식을 확인해주세요.";
    return;
  }

  if (!canManageEditors()) {
    $("#editor-status").textContent = "소유자만 편집자를 관리할 수 있습니다.";
    return;
  }

  const { error } = await authDb
    .from("editors")
    .upsert({ email: normalized, created_by: authUser.id }, { onConflict: "email" });

  if (error) {
    $("#editor-status").textContent = `추가하지 못했습니다: ${error.message}`;
    return;
  }

  editorEmails = uniqueEmails([...editorEmails, normalized]);
  $("#editor-email").value = "";
  $("#editor-status").textContent = "추가되었습니다.";
  renderEditorList();
  updateAuthUi();
  render();
}

async function removeEditorEmail(email) {
  const normalized = normalizeEmail(email);
  if (ownerSignedIn && normalized === normalizeEmail(authUser?.email)) return;

  if (!canManageEditors()) {
    $("#editor-status").textContent = "소유자만 편집자를 관리할 수 있습니다.";
    return;
  }

  if (!window.confirm(`'${normalized}' 편집자 권한을 삭제할까요?`)) return false;

  const { data, error } = await authDb
    .from("editors")
    .delete()
    .eq("email", normalized)
    .select("email")
    .maybeSingle();

  if (error) {
    $("#editor-status").textContent = `삭제하지 못했습니다: ${error.message}`;
    return;
  }
  if (!data || normalizeEmail(data.email) !== normalized) {
    $("#editor-status").textContent = "삭제 결과를 확인하지 못했습니다. 권한과 현재 목록을 다시 확인해주세요.";
    return false;
  }

  editorEmails = editorEmails.filter((editorEmail) => editorEmail !== normalized);
  $("#editor-status").textContent = "삭제되었습니다.";
  renderEditorList();
  updateAuthUi();
  render();
}

function activeUpEvents() {
  return upEvents.filter((event) => event.isActive && parseSoopPostUrl(event.soopUrl));
}

function updateUpRankingButton() {
  const button = $("#open-up-ranking");
  const activeEvents = activeUpEvents();
  button.hidden = activeEvents.length === 0;
  if (!activeEvents.some((event) => event.id === activeUpEventId)) {
    activeUpEventId = activeEvents[0]?.id || null;
  }
}

function parseSoopPostUrl(value) {
  const normalized = normalizeUrl(value);
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const host = url.hostname.toLowerCase();
    const allowed = host === "sooplive.com"
      || host.endsWith(".sooplive.com")
      || host === "sooplive.co.kr"
      || host.endsWith(".sooplive.co.kr")
      || host === "afreecatv.com"
      || host.endsWith(".afreecatv.com");
    if (!allowed) return null;

    const match = url.pathname.match(/\/(?:station\/)?([\w-]+)\/post\/(\d+)/i);
    if (!match) return null;
    const highlightMatch = url.hash.match(/^#comment(?:_noti)?(\d+)$/i);
    return {
      bjId: match[1],
      postNo: match[2],
      highlightReplyNo: highlightMatch?.[1] || "",
      baseUrl: `${url.origin}${url.pathname}`,
      originalUrl: normalized,
    };
  } catch {
    return null;
  }
}

function renderUpEvents() {
  const list = $("#up-event-list");
  if (!upEvents.length) {
    list.innerHTML = '<p class="admin-empty">등록된 UP 이벤트가 없습니다.</p>';
    return;
  }

  list.innerHTML = upEvents.map((event) => `
    <article class="up-event-card">
      <div class="up-event-head">
        <div>
          <div class="up-event-tab-name">${escapeHtml(event.tabName)}</div>
          <h3 class="up-event-title">${escapeHtml(event.title)}</h3>
          <a class="up-event-url" href="${escapeHtml(event.soopUrl)}" target="_blank" rel="noopener noreferrer">SOOP 게시글 보기</a>
        </div>
        <span class="up-status">${event.isActive ? "활성" : "비활성"}</span>
      </div>
      <div class="up-event-meta">표시 순서 ${event.sortOrder}${event.showOnStartup ? " · 접속 시 먼저 표시" : ""}</div>
      <div class="up-event-actions">
        <button class="admin-mini-btn" type="button" data-edit-up-event="${escapeHtml(event.id)}">수정</button>
        <button class="admin-mini-btn" type="button" data-delete-up-event="${escapeHtml(event.id)}">삭제</button>
      </div>
    </article>
  `).join("");
}

function upEventFromForm(form) {
  const data = new FormData(form);
  return normalizeUpEvent({
    id: data.get("id") || undefined,
    tabName: data.get("tabName"),
    title: data.get("title"),
    soopUrl: data.get("soopUrl"),
    sortOrder: data.get("sortOrder"),
    isActive: data.get("isActive") === "on",
    showOnStartup: data.get("showOnStartup") === "on",
  });
}

function updateUpEventFormMode() {
  const editing = Boolean($("#up-event-id").value);
  $("#up-event-form-title").textContent = editing ? "UP 이벤트 수정" : "새 UP 이벤트";
  $("#save-up-event").textContent = editing ? "변경사항 저장" : "이벤트 추가";
  $("#clear-up-event-form").textContent = editing ? "수정 취소" : "새 이벤트";
}

function clearUpEventForm() {
  if (upEventSaving) return;
  $("#up-event-form").reset();
  $("#up-event-id").value = "";
  $("#up-event-active").checked = true;
  $("#up-event-startup").checked = false;
  $("#up-event-order").value = String(upEvents.length);
  $("#up-event-status").textContent = "";
  updateUpEventFormMode();
}

function editUpEvent(eventId) {
  if (!canEdit() || upEventSaving) return;
  const event = upEvents.find((item) => String(item.id) === String(eventId));
  if (!event) return;

  $("#up-event-id").value = event.id;
  $("#up-event-tab-name").value = event.tabName;
  $("#up-event-title").value = event.title;
  $("#up-event-soop-url").value = event.soopUrl;
  $("#up-event-order").value = String(event.sortOrder);
  $("#up-event-active").checked = event.isActive;
  $("#up-event-startup").checked = event.showOnStartup;
  $("#up-event-status").textContent = "내용을 수정한 뒤 변경사항 저장을 눌러주세요.";
  updateUpEventFormMode();
  $("#up-event-title").focus();
}

async function saveUpEvent(form) {
  if (upEventSaving) return false;
  if (!canEdit()) {
    $("#up-event-status").textContent = "UP 이벤트 편집 권한이 필요합니다.";
    return false;
  }
  const fields = new FormData(form);
  const editingId = clean(fields.get("id"));
  if (editingId && !upEvents.some((item) => String(item.id) === editingId)) {
    $("#up-event-status").textContent = "수정할 이벤트를 찾지 못했습니다. 목록을 다시 확인해주세요.";
    return false;
  }
  if (!clean(fields.get("tabName")) || !clean(fields.get("title"))) {
    $("#up-event-status").textContent = "탭 이름과 제목을 입력해주세요.";
    return false;
  }
  const sortOrder = Number(fields.get("sortOrder"));
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 2147483647) {
    $("#up-event-status").textContent = "표시 순서는 0 이상의 정수로 입력해주세요.";
    return false;
  }
  const event = upEventFromForm(form);
  if (!parseSoopPostUrl(event.soopUrl)) {
    $("#up-event-status").textContent = "올바른 SOOP 게시글 또는 댓글 URL을 입력해주세요.";
    return false;
  }

  const controls = [...$("#admin-panel-up").querySelectorAll("input, button")];
  const disabled = controls.map((control) => control.disabled);
  upEventSaving = true;
  ++upEventsLoadGeneration;
  controls.forEach((control) => { control.disabled = true; });
  $("#up-event-status").textContent = "저장 중입니다...";
  let saved = false;
  try {
    const row = upEventToRow(event);
    const query = editingId
      ? authDb.from("up_events").update(row).eq("id", editingId)
      : authDb.from("up_events").insert(row);
    const { data, error } = await query.select("id").single();
    if (error) {
      $("#up-event-status").textContent = "저장하지 못했습니다: " + error.message;
      return false;
    }
    if (!data || String(data.id) !== String(event.id)) {
      $("#up-event-status").textContent = "저장 결과를 확인하지 못했습니다. 권한과 이벤트 상태를 확인해주세요.";
      return false;
    }
    const exists = upEvents.some((item) => String(item.id) === String(event.id));
    upEvents = exists
      ? upEvents.map((item) => (String(item.id) === String(event.id) ? event : item))
      : [...upEvents, event];
    upEvents.sort((a, b) => a.sortOrder - b.sortOrder);
    upRankingCache.delete(String(event.id));
    ++upRankingGeneration;
    saved = true;
  } catch {
    $("#up-event-status").textContent = "저장하지 못했습니다. 연결 상태를 확인하고 다시 시도해주세요.";
    return false;
  } finally {
    upEventSaving = false;
    controls.forEach((control, index) => { control.disabled = disabled[index]; });
  }
  if (saved) {
    clearUpEventForm();
    $("#up-event-status").textContent = editingId ? "UP 이벤트를 수정했습니다." : "UP 이벤트를 추가했습니다.";
    renderUpEvents();
    updateUpRankingButton();
    if (!$("#up-ranking-modal").hidden) refreshUpRanking();
  }
  return saved;
}

async function deleteUpEvent(eventId) {
  if (!canEdit() || upEventSaving) return false;
  const event = upEvents.find((item) => String(item.id) === String(eventId));
  if (!event) return false;
  if (!window.confirm(`'${event.title}' UP 이벤트를 삭제할까요?`)) return false;

  const { data, error } = await authDb
    .from("up_events")
    .delete()
    .eq("id", String(eventId))
    .select("id")
    .maybeSingle();

  if (error) {
    $("#up-event-status").textContent = `삭제하지 못했습니다: ${error.message}`;
    return false;
  }
  if (!data || String(data.id) !== String(eventId)) {
    $("#up-event-status").textContent = "삭제 결과를 확인하지 못했습니다. 권한과 현재 목록을 다시 확인해주세요.";
    return false;
  }

  upEvents = upEvents.filter((event) => String(event.id) !== String(eventId));
  if ($("#up-event-id").value === String(eventId)) clearUpEventForm();
  upRankingCache.delete(String(eventId));
  ++upRankingGeneration;
  renderUpEvents();
  updateUpRankingButton();
  return true;
}

function upRankingEvent() {
  return activeUpEvents().find((event) => event.id === activeUpEventId) || activeUpEvents()[0] || null;
}

function renderUpRankingTabs() {
  const events = activeUpEvents();
  $("#up-ranking-tabs").innerHTML = events.map((event) => `
    <button class="up-ranking-tab${event.id === activeUpEventId ? " active" : ""}" type="button" role="tab" aria-selected="${event.id === activeUpEventId}" data-up-ranking-event="${escapeHtml(event.id)}">
      ${escapeHtml(event.tabName)}
    </button>
  `).join("");
}

function renderUpRankingEvent(event) {
  $("#up-ranking-highlight").innerHTML = "";
  if (!event) {
    $("#up-ranking-event").innerHTML = "";
    $("#up-ranking-list").innerHTML = '<p class="admin-empty">진행 중인 UP 이벤트가 없습니다.</p>';
    return;
  }

  const parsed = parseSoopPostUrl(event.soopUrl);
  const originalLink = parsed?.highlightReplyNo
    ? `<a class="secondary-btn compact-link" href="${escapeHtml(parsed.baseUrl)}" target="_blank" rel="noopener noreferrer">원문 보기</a>`
    : "";
  $("#up-ranking-event").innerHTML = `
    <div>
      <h3>${escapeHtml(event.title)}</h3>
      <p>댓글의 좋아요 수를 기준으로 자동 집계됩니다.</p>
    </div>
    <div class="up-ranking-actions">
      <a class="draw-btn compact-link" href="${escapeHtml(event.soopUrl)}" target="_blank" rel="noopener noreferrer">UP하러 가기</a>
      ${originalLink}
    </div>
  `;
}

function rankingCommentUrl(event, replyNo) {
  const parsed = parseSoopPostUrl(event.soopUrl);
  if (!parsed) return event.soopUrl;
  return replyNo ? `${parsed.baseUrl}#comment_noti${replyNo}` : parsed.baseUrl;
}

function renderUpRankingList(event, ranking, updatedAt) {
  const parsed = parseSoopPostUrl(event?.soopUrl);
  if (!event || !ranking?.length) {
    $("#up-ranking-list").innerHTML = '<p class="admin-empty">등록된 댓글이 없거나 순위를 불러오지 못했습니다.</p>';
    $("#up-ranking-updated").textContent = "랭킹 데이터가 없습니다.";
    return;
  }

  const highlightedReply = parsed?.highlightReplyNo || "";
  const ordered = ranking.map((entry) => ({
    ...entry,
    highlighted: Boolean(highlightedReply && String(entry.replyNo) === highlightedReply),
  }));
  const highlighted = ordered.find((entry) => entry.highlighted);
  $("#up-ranking-highlight").innerHTML = highlighted
    ? `<button class="up-highlight-summary" type="button" data-up-highlight-jump>
        <span class="up-highlight-label">하이라이트 댓글 · 순위로 이동 ↓</span>
        <span class="up-highlight-person">
          ${highlighted.profileUrl
            ? `<img class="up-highlight-profile" src="${escapeHtml(highlighted.profileUrl)}" alt="">`
            : '<span class="up-highlight-profile up-rank-profile-fallback" aria-hidden="true">UP</span>'}
          <span class="up-highlight-info">
            <strong>현재 ${highlighted.rank}위</strong>
            <span class="up-highlight-detail">${escapeHtml(highlighted.name || highlighted.userId || "-")} · ${highlighted.likeCount.toLocaleString("ko-KR")} UP</span>
          </span>
        </span>
      </button>`
    : highlightedReply
      ? '<p class="up-highlight-missing" role="status">하이라이트 댓글을 현재 랭킹에서 찾지 못했습니다.</p>'
      : "";

  $("#up-ranking-list").innerHTML = ordered.map((entry) => `
    <a id="up-rank-${escapeHtml(String(entry.replyNo))}" class="up-rank-item${entry.highlighted ? " highlighted" : ""}" href="${escapeHtml(rankingCommentUrl(event, entry.replyNo))}" target="_blank" rel="noopener noreferrer">
      <span class="up-rank-number">${entry.rank}</span>
      ${entry.profileUrl
        ? `<img class="up-rank-profile" src="${escapeHtml(entry.profileUrl)}" alt="" loading="lazy">`
        : '<span class="up-rank-profile-fallback" aria-hidden="true">UP</span>'}
      <span class="up-rank-person">
        <strong>${escapeHtml(entry.name || entry.userId || "-")}${entry.highlighted ? '<span class="up-highlight-badge">하이라이트</span>' : ""}</strong>
        <small>@${escapeHtml(entry.userId || "-")} · ${escapeHtml(entry.timestamp || "")}</small>
      </span>
      <span class="up-rank-likes">${entry.likeCount.toLocaleString("ko-KR")} UP</span>
    </a>
  `).join("");
  $("#up-ranking-updated").textContent = `마지막 업데이트 ${new Date(updatedAt).toLocaleString("ko-KR")}`;
}

async function fetchSoopRanking(event, force = false) {
  const parsed = parseSoopPostUrl(event.soopUrl);
  if (!parsed) throw new Error("SOOP 게시글 URL을 확인해주세요.");

  const postKey = parsed.bjId + "/" + parsed.postNo;
  const cached = upRankingCache.get(String(event.id));
  if (!force && cached?.postKey === postKey && Date.now() - cached.savedAt < 2 * 60 * 1000) return cached;

  const items = [];
  let page = 1;
  let lastPage = 1;
  do {
    const target = `https://api-channel.sooplive.com/v1.1/channel/${encodeURIComponent(parsed.bjId)}/post/${encodeURIComponent(parsed.postNo)}/comment?page=${page}&orderBy=reg_date&cCommentNo=0&perPage=100`;
    const response = await fetch(`${SOOP_PROXY_URL}?url=${encodeURIComponent(target)}`, {
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`SOOP 응답 오류 (${response.status})`);

    const payload = await response.json();
    (payload.data || []).forEach((comment) => {
      if (!comment.pCommentNo) return;
      items.push({
        userId: clean(comment.userId),
        name: clean(comment.userNick),
        profileUrl: normalizeUrl(comment.profileImage),
        timestamp: clean(comment.regDate),
        likeCount: Math.max(0, Number.parseInt(comment.likeCnt, 10) || 0),
        replyNo: clean(comment.pCommentNo),
      });
    });
    lastPage = Math.min(100, Number.parseInt(payload.meta?.lastPage, 10) || 1);
    page += 1;
  } while (page <= lastPage);

  items.sort((a, b) => b.likeCount - a.likeCount || a.timestamp.localeCompare(b.timestamp));
  items.forEach((item, index) => { item.rank = index + 1; });
  const result = { ranking: items, postKey, updatedAt: new Date().toISOString(), savedAt: Date.now() };
  const current = upEvents.find((item) => String(item.id) === String(event.id));
  const currentPost = parseSoopPostUrl(current?.soopUrl);
  if (current?.isActive && currentPost && currentPost.bjId + "/" + currentPost.postNo === postKey) {
    upRankingCache.set(String(event.id), result);
  }
  return result;
}

async function refreshUpRanking(force = false) {
  const generation = ++upRankingGeneration;
  const event = upRankingEvent();
  renderUpRankingTabs();
  renderUpRankingEvent(event);
  if (!event) { $("#up-ranking-updated").textContent = ""; return; }

  $("#up-ranking-list").innerHTML = '<p class="admin-empty">좋아요 순위를 불러오는 중입니다.</p>';
  $("#up-ranking-updated").textContent = "SOOP 게시글을 확인하고 있습니다.";
  try {
    const result = await fetchSoopRanking(event, force);
    if (generation !== upRankingGeneration) return;
    renderUpRankingList(event, result.ranking, result.updatedAt);
  } catch (error) {
    if (generation !== upRankingGeneration) return;
    $("#up-ranking-list").innerHTML = `<p class="admin-empty">${escapeHtml(error.message)}</p>`;
    $("#up-ranking-updated").textContent = "랭킹을 불러오지 못했습니다.";
  }
}

function openUpRankingModal(options = {}) {
  const events = activeUpEvents();
  if (!events.length) return;
  activeUpEventId = options.eventId || activeUpEventId || events[0].id;
  openModal("#up-ranking-modal");
  refreshUpRanking(Boolean(options.force));
  window.clearInterval(upRankingRefreshTimer);
  upRankingRefreshTimer = window.setInterval(() => refreshUpRanking(true), UP_REFRESH_INTERVAL_MS);
}

function closeUpRankingModal() {
  ++upRankingGeneration;
  window.clearInterval(upRankingRefreshTimer);
  upRankingRefreshTimer = null;
  closeModal("#up-ranking-modal");
}

function maybeOpenStartupUpRanking() {
  if (upStartupHandled) return;
  upStartupHandled = true;
  const events = activeUpEvents();
  const startupEvent = events.find((event) => event.showOnStartup) || events[0];
  if (!startupEvent) return;
  window.setTimeout(() => openUpRankingModal({ eventId: startupEvent.id }), 250);
}

function ratingInputForPicker(picker) {
  return document.getElementById(picker.dataset.ratingFor);
}

function renderRatingPicker(picker) {
  const input = ratingInputForPicker(picker);
  const value = normalizeSkill(input?.value);

  picker.querySelectorAll(".skill-pick").forEach((button) => {
    const level = normalizeSkill(button.dataset.level);
    const active = level <= value;
    button.classList.toggle("active", active);
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(active && level === value));
  });
}

function setRatingValue(inputId, value) {
  const input = document.getElementById(inputId);
  if (!input) return;

  input.value = String(normalizeSkill(value));
  document.querySelectorAll(`.skill-picker[data-rating-for="${inputId}"]`).forEach(renderRatingPicker);
}

function bindRatingPickers() {
  document.querySelectorAll(".skill-picker").forEach((picker) => {
    renderRatingPicker(picker);
    picker.addEventListener("click", (event) => {
      const button = event.target.closest(".skill-pick");
      if (!button) return;

      const input = ratingInputForPicker(picker);
      const current = normalizeSkill(input?.value);
      const next = normalizeSkill(button.dataset.level);
      setRatingValue(input.id, current === next ? 0 : next);
    });
  });
}

function setFabMenu(open) {
  const menu = $("#add-fab-menu");
  const button = $("#add-fab");
  menu.hidden = !open;
  button.classList.toggle("open", open);
  button.setAttribute("aria-expanded", String(open));
}

function toggleFabMenu() {
  setFabMenu($("#add-fab-menu").hidden);
}

function currentRandomPool() {
  const scope = document.querySelector('input[name="random-scope"]:checked')?.value || "current";
  const excludeHomework = $("#exclude-homework").checked;
  let pool = scope === "all" ? [...songs] : filteredSongs();

  if (excludeHomework) {
    pool = pool.filter((song) => song.category !== "숙제곡");
  }

  return pool;
}

function updateRandomCount() {
  const pool = currentRandomPool();
  $("#random-count").textContent = `조건에 맞는 곡 ${pool.length.toLocaleString("ko-KR")}곡`;
}

function renderRandomResult(song) {
  $("#random-result").innerHTML = `
    <span class="picked-category">${categoryBadge(song.category)}</span>
    <h3>${escapeHtml(song.title)}</h3>
    <p>${escapeHtml(song.artist || "")}</p>
    ${tagsMarkup(song)}
    <div class="picked-meta">
      <span>Inst ${linkButton(song.instUrl, "열기")}</span>
      <span>정와클립 ${linkButton(song.jeongwaClipUrl, "열기")}</span>
      <span>가사 ${linkButton(song.lyricsUrl, "열기")}</span>
      <span>숙련도 ${skillFish(song)}</span>
    </div>
    ${memoText(song) ? `<div class="picked-note">${escapeHtml(memoText(song))}</div>` : ""}
  `;
}

function drawRandom() {
  const pool = currentRandomPool();
  if (!pool.length) {
    $("#random-result").innerHTML = '<span class="result-placeholder">조건에 맞는 곡이 없습니다.</span>';
    return;
  }

  const result = $("#random-result");
  const button = $("#draw-random");
  let ticks = 0;
  button.disabled = true;
  button.textContent = "뽑는 중";

  const timer = setInterval(() => {
    const sample = pool[Math.floor(Math.random() * pool.length)];
    renderRandomResult(sample);
    ticks += 1;

    if (ticks >= 12) {
      clearInterval(timer);
      const finalSong = pool[Math.floor(Math.random() * pool.length)];
      renderRandomResult(finalSong);
      result.animate(
        [
          { transform: "scale(0.98)", opacity: 0.78 },
          { transform: "scale(1)", opacity: 1 },
        ],
        { duration: 180, easing: "ease-out" },
      );
      button.disabled = false;
      button.textContent = "다시 뽑기";
    }
  }, 60);
}

function openRandomModal() {
  openModal("#random-modal");
  updateRandomCount();
  $("#draw-random").focus();
}

function closeRandomModal() {
  closeModal("#random-modal");
}

function updateCoverPreview(inputId, previewId, value) {
  const input = $(inputId);
  const preview = $(previewId);
  const url = itunesArtwork(value ?? input?.value, 300);
  if (!preview) return;

  preview.innerHTML = url
    ? `<span class="cover-preview-image song-cover has-image"><span class="song-cover-placeholder" aria-hidden="true">♪</span><img src="${escapeHtml(url)}" alt="커버 미리보기" data-cover-image></span>`
    : "";
  preview.classList.toggle("visible", Boolean(url));
  bindCoverImageErrors(preview);
}

function openAddOneModal() {
  if (!ensureEditMode()) return;
  setFabMenu(false);
  populateCategorySelects();
  const formCategory = categories.includes(state.category) ? state.category : categories[0];
  $("#one-category").value = formCategory;
  $("#add-one-form").reset();
  $("#one-category").value = formCategory;
  $("#one-status").textContent = "";
  setRatingValue("one-skill", 0);
  updateCoverPreview("#one-cover", "#one-cover-preview", "");
  openModal("#add-one-modal");
  $("#one-title").focus();
}

function closeAddOneModal() {
  closeModal("#add-one-modal");
}

function openAddManyModal() {
  if (!ensureEditMode()) return;
  setFabMenu(false);
  populateCategorySelects();
  const formCategory = categories.includes(state.category) ? state.category : categories[0];
  $("#many-category").value = formCategory;
  $("#add-many-form").reset();
  $("#many-category").value = formCategory;
  $("#many-status").textContent = "";
  openModal("#add-many-modal");
  $("#many-rows").focus();
}

function closeAddManyModal() {
  closeModal("#add-many-modal");
}

function findSongById(songId) {
  return songs.find((song) => String(song.id) === String(songId));
}

function isEditedBaseSong(songId) {
  return Boolean(editedSongsById[String(songId)]);
}

function setEditFormValues(song) {
  $("#edit-id").value = song.id;
  $("#edit-category").value = song.category;
  $("#edit-title").value = song.title;
  $("#edit-artist").value = song.artist || "";
  $("#edit-cover").value = song.coverUrl || "";
  updateCoverPreview("#edit-cover", "#edit-cover-preview", song.coverUrl);
  $("#edit-inst").value = song.instUrl || "";
  $("#edit-clip").value = song.jeongwaClipUrl || "";
  $("#edit-lyrics").value = song.lyricsUrl || "";
  setRatingValue("edit-skill", skillValue(song));
  $("#edit-tags").value = normalizeTags(song.tags).join(", ");
  $("#edit-memo").value = memoText(song);
  $("#edit-status").textContent = "";
  $("#reset-edit-song").hidden = song.custom || !isEditedBaseSong(song.id);
  $("#delete-edit-song").hidden = !song.custom;
}

function openEditSongModal(songId) {
  if (!ensureEditMode()) return;
  const song = findSongById(songId);
  if (!song) return;

  setFabMenu(false);
  populateCategorySelects();
  setEditFormValues(song);
  openModal("#edit-song-modal");
  $("#edit-title").focus();
}

function closeEditSongModal() {
  closeModal("#edit-song-modal");
}

function isInteractiveTarget(target) {
  return Boolean(target.closest("a, button, input, select, textarea, label"));
}

function openSongEditFromElement(element) {
  if (!canEdit()) return;
  const target = element.closest("[data-song-id]");
  if (target) openEditSongModal(target.dataset.songId);
}

async function updateSong(songId, updates) {
  const original = findSongById(songId);
  if (!original) return false;

  const normalized = normalizeSongRecord({
    ...original,
    ...updates,
    id: original.id,
    custom: original.custom,
    edited: original.edited || !original.custom,
  });

  if (!normalized.title) return false;
  if (normalized.tags.length && songTagsColumnReady !== true) {
    $("#edit-status").textContent = "태그 저장 설정이 아직 필요합니다. Supabase 태그 SQL을 먼저 실행해주세요.";
    return false;
  }
  if (normalized.lyricsUrl && songLyricsColumnReady !== true) {
    $("#edit-status").textContent = "가사 링크 저장 설정이 아직 필요합니다. Supabase 가사 링크 SQL을 먼저 실행해주세요.";
    return false;
  }

  const recordType = original.custom ? "custom" : "override";
  const { error } = await authDb
    .from("song_changes")
    .upsert(songToChangeRow(normalized, recordType), { onConflict: "id" });

  if (error) {
    $("#edit-status").textContent = `저장하지 못했습니다: ${error.message}`;
    return false;
  }

  if (original.custom) {
    customSongs = customSongs.map((song) => (
      String(song.id) === String(songId) ? normalized : song
    ));
  } else {
    editedSongsById[String(original.id)] = normalized;
  }

  if (state.category !== ALL_CATEGORY) state.category = normalized.category;
  refreshSongs();
  render();
  updateRandomCount();
  return true;
}

async function resetEditedSong(songId) {
  const { data, error } = await authDb
    .from("song_changes")
    .delete()
    .eq("id", songChangeId(songId))
    .select("id")
    .maybeSingle();

  if (error) {
    $("#edit-status").textContent = `원래대로 되돌리지 못했습니다: ${error.message}`;
    return false;
  }
  if (!data || String(data.id) !== songChangeId(songId)) {
    $("#edit-status").textContent = "원래대로 되돌린 결과를 확인하지 못했습니다. 권한과 현재 곡을 다시 확인해주세요.";
    return false;
  }

  delete editedSongsById[String(songId)];
  refreshSongs();

  const restored = findSongById(songId);
  if (restored) {
    if (state.category !== ALL_CATEGORY) state.category = restored.category;
  }

  render();
  updateRandomCount();
  return true;
}

async function deleteCustomSong(songId) {
  const song = findSongById(songId);
  if (!song?.custom) return false;

  const { data, error } = await authDb
    .from("song_changes")
    .delete()
    .eq("id", song.id)
    .eq("record_type", "custom")
    .select("id")
    .maybeSingle();

  if (error) {
    $("#edit-status").textContent = `삭제하지 못했습니다: ${error.message}`;
    return false;
  }
  if (!data || String(data.id) !== String(song.id)) {
    $("#edit-status").textContent = "삭제 결과를 확인하지 못했습니다. 권한과 현재 곡을 다시 확인해주세요.";
    return false;
  }

  customSongs = customSongs.filter((item) => String(item.id) !== String(song.id));
  refreshSongs();
  render();
  updateRandomCount();
  return true;
}

async function addCustomSongs(newSongs) {
  const now = Date.now();
  const normalized = newSongs.map((song, index) => normalizeSongRecord({
    ...song,
    id: `custom-${now}-${index}-${Math.random().toString(36).slice(2, 8)}`,
    custom: true,
  })).filter((song) => song.title);

  if (!normalized.length) return 0;
  if (normalized.some((song) => song.tags.length) && songTagsColumnReady !== true) {
    throw new Error("태그 저장 설정이 아직 필요합니다. Supabase 태그 SQL을 먼저 실행해주세요.");
  }
  if (normalized.some((song) => song.lyricsUrl) && songLyricsColumnReady !== true) {
    throw new Error("가사 링크 저장 설정이 아직 필요합니다. Supabase 가사 링크 SQL을 먼저 실행해주세요.");
  }

  const { error } = await authDb
    .from("song_changes")
    .insert(normalized.map((song) => songToChangeRow(song, "custom")));

  if (error) throw error;

  customSongs = [...customSongs, ...normalized];
  refreshSongs();
  render();
  updateRandomCount();
  return normalized.length;
}

function songFromForm(form) {
  const data = new FormData(form);
  return {
    category: data.get("category"),
    title: data.get("title"),
    artist: data.get("artist"),
    coverUrl: data.get("coverUrl"),
    instUrl: data.get("instUrl"),
    jeongwaClipUrl: data.get("jeongwaClipUrl"),
    lyricsUrl: data.get("lyricsUrl"),
    skillLevel: data.get("skillLevel"),
    tags: data.get("tags"),
    memo: data.get("memo"),
  };
}

function splitBulkLine(line) {
  if (line.includes("\t")) return line.split("\t");
  return line.split(",");
}

function isBulkHeader(cols) {
  const joined = cols.map(normalize).join(" ");
  return joined.includes("노래 제목") || joined.includes("제목");
}

function bulkColumnKey(value) {
  const key = normalize(value).replace(/\s+/g, "");
  const aliases = {
    분류: "category",
    카테고리: "category",
    category: "category",
    노래제목: "title",
    곡명: "title",
    제목: "title",
    title: "title",
    아티스트: "artist",
    가수: "artist",
    artist: "artist",
    커버이미지url: "coverUrl",
    커버url: "coverUrl",
    커버: "coverUrl",
    cover: "coverUrl",
    inst: "instUrl",
    정와클립: "jeongwaClipUrl",
    클립: "jeongwaClipUrl",
    가사링크: "lyricsUrl",
    가사url: "lyricsUrl",
    가사: "lyricsUrl",
    lyrics: "lyricsUrl",
    숙련도: "skillLevel",
    태그: "tags",
    메모: "memo",
    비고: "memo",
  };
  return aliases[key] || "";
}

function positionalBulkValues(cols) {
  const legacy = ["title", "artist", "instUrl", "jeongwaClipUrl", "skillLevel", "memo"];
  const cover = ["title", "artist", "coverUrl", "instUrl", "jeongwaClipUrl", "skillLevel", "memo"];
  const modern = ["title", "artist", "coverUrl", "instUrl", "jeongwaClipUrl", "lyricsUrl", "skillLevel", "tags", "memo"];
  const layouts = cols.length <= 6 ? [legacy.slice(0, cols.length)]
    : cols.length === 7 ? [[...legacy.slice(0, -1), "tags", "memo"], cover]
    : cols.length === 8 ? [[...cover.slice(0, -1), "tags", "memo"], modern.filter(key => key !== "tags")]
    : cols.length === 9 ? [modern] : [];
  const candidates = new Map();
  for (const layout of layouts) {
    const values = { title: "", artist: "", coverUrl: "", instUrl: "", jeongwaClipUrl: "", lyricsUrl: "", skillLevel: "", tags: "", memo: "" };
    layout.forEach((key, index) => { values[key] = cols[index] || ""; });
    if (["coverUrl", "instUrl", "jeongwaClipUrl", "lyricsUrl"].some(key => values[key] && !normalizeUrl(values[key]))) continue;
    if (values.skillLevel && !/^[0-5]$/.test(values.skillLevel)) continue;
    candidates.set(JSON.stringify(values), values);
  }
  if (candidates.size !== 1) {
    throw new Error("곡 목록의 열을 구분하지 못했습니다. 안내된 순서대로 입력하거나 첫 줄에 열 제목을 함께 붙여넣어 주세요.");
  }
  return [...candidates.values()][0];
}

function songFromBulkLine(line, fallbackCategory, headerKeys = null) {
  const cols = splitBulkLine(line).map(clean);
  if (cols.length < 2 || isBulkHeader(cols)) return null;

  if (headerKeys) {
    const values = Object.fromEntries(headerKeys.map((key, index) => [key, cols[index] || ""]));
    return {
      category: categories.includes(values.category) ? values.category : fallbackCategory,
      title: values.title,
      artist: values.artist,
      coverUrl: values.coverUrl,
      instUrl: values.instUrl,
      jeongwaClipUrl: values.jeongwaClipUrl,
      lyricsUrl: values.lyricsUrl,
      skillLevel: values.skillLevel,
      tags: values.tags,
      memo: values.memo,
    };
  }

  const hasCategory = categories.includes(cols[0]);
  const offset = hasCategory ? 1 : 0;
  return {
    category: hasCategory ? cols[0] : fallbackCategory,
    ...positionalBulkValues(cols.slice(offset)),
  };
}

function parseBulkSongs(text, fallbackCategory) {
  const lines = text
    .split(/\r?\n/)
    .filter((line) => line.trim());
  const header = lines
    .map((line) => splitBulkLine(line).map(clean))
    .find((cols) => isBulkHeader(cols));
  const headerKeys = header ? header.map(bulkColumnKey) : null;

  return lines
    .map((line) => songFromBulkLine(line, fallbackCategory, headerKeys))
    .filter((song) => song && clean(song.title));
}

function catalogText(value) {
  // "ROSÉ"와 "ROSE"처럼 알파벳 위 기호만 다른 이름은 같은 이름으로 본다.
  return normalize(value)
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\b(feat|featuring|ft|remaster(?:ed)?|version|ver)\b.*$/i, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSimilarity(left, right) {
  const a = new Set(catalogText(left).split(" ").filter(Boolean));
  const b = new Set(catalogText(right).split(" ").filter(Boolean));
  if (!a.size || !b.size) return 0;
  const common = [...a].filter((token) => b.has(token)).length;
  return common / new Set([...a, ...b]).size;
}

function catalogVariants(value) {
  const raw = normalize(value);
  const variants = [catalogText(raw)];
  for (const match of raw.matchAll(/\(([^)]*)\)|\[([^\]]*)\]/g)) {
    variants.push(catalogText(match[1] || match[2]));
  }
  variants.push(raw.replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim());
  return [...new Set(variants.filter(Boolean))];
}

function directTextSimilarity(left, right) {
  const a = catalogText(left);
  const b = catalogText(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  // "벚꽃 엔딩"과 "벚꽃엔딩"처럼 띄어쓰기만 다른 이름은 같은 이름으로 본다.
  if (a.replace(/ /g, "") === b.replace(/ /g, "")) return 0.96;
  // 한쪽 이름이 다른 쪽에 낱말 단위로 들어 있을 때만 비슷하다고 본다("psycho"와 "psychopath"는 다른 이름).
  if (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `)) return 0.88;
  return tokenSimilarity(a, b);
}

function textSimilarity(left, right) {
  let best = 0;
  catalogVariants(left).forEach((leftVariant) => {
    catalogVariants(right).forEach((rightVariant) => {
      best = Math.max(best, directTextSimilarity(leftVariant, rightVariant));
    });
  });
  return best;
}

function itunesCountryFor(song) {
  if (song.category === "J-POP") return "JP";
  if (song.category === "POP/OST") return "US";
  return "KR";
}

// 검색 결과는 데이터(JSON)로만 받는다. 외부 서버의 스크립트를 이 사이트에서 실행하지 않는다.
async function itunesRequest(path, params) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 12000);
  let payload;
  try {
    const response = await fetch(`https://itunes.apple.com/${path}?${params.toString()}`, {
      credentials: "omit",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`커버 검색 서버 응답 오류 (${response.status})`);
    payload = await response.json();
  } catch (failure) {
    if (failure?.name === "AbortError") throw new Error("검색 시간이 초과되었습니다.");
    throw new Error("커버 검색 서버에 연결하지 못했습니다.");
  } finally {
    window.clearTimeout(timer);
  }
  return Array.isArray(payload?.results) ? payload.results : [];
}

async function itunesSearch(song, country = itunesCountryFor(song)) {
  return itunesRequest("search", new URLSearchParams({
    term: `${song.title} ${song.artist}`.trim(),
    country,
    media: "music",
    entity: "song",
    limit: "12",
  }));
}

// 다른 나라 스토어에서 찾은 곡을 한국 스토어에서 번호로 다시 조회해 한국어 제목·가수 이름을 붙인다.
// (미국 스토어는 "숨 / 박효신"을 "Breath / Park Hyo Shin"처럼 영어 이름으로 돌려준다.)
async function withKoreanStoreNames(results) {
  const ids = [...new Set(results.map((result) => Number(result.trackId)).filter(Number.isSafeInteger))];
  if (!ids.length) return results;
  let korean = [];
  try {
    korean = await itunesRequest("lookup", new URLSearchParams({ id: ids.join(","), country: "KR" }));
  } catch {
    return results;
  }
  const koreanById = new Map(korean.map((item) => [Number(item.trackId), item]));
  return results.map((result) => {
    const local = koreanById.get(Number(result.trackId));
    if (!local) return result;
    return { ...result, altTrackName: local.trackName, altArtistName: local.artistName };
  });
}

// 커버 자동채우기용 곡 찾기. 한국 스토어 검색이 곡을 돌려주지 않는 경우가 있어
// K-POP·숙제곡은 한국에서 못 찾으면 미국 스토어에서 찾고, 한국어 이름으로 다시 맞춰 본다.
async function findCoverMatch(song) {
  const country = itunesCountryFor(song);
  const localMatch = bestCoverMatch(song, await itunesSearch(song, country));
  if (localMatch || country !== "KR") return localMatch;
  await wait(400);
  const foreign = await itunesSearch(song, "US");
  if (!foreign.length) return null;
  await wait(400);
  return bestCoverMatch(song, await withKoreanStoreNames(foreign));
}

// 라이브·리믹스·반주(MR) 같은 다른 버전보다 원곡을 먼저 고른다. 곡 제목에 버전이 적혀 있으면 그대로 둔다.
const COVER_VERSION_PATTERN = /\b(live|remix(?:es)?|inst\.?|instrumental|mr|karaoke|acoustic|sped up|slowed|a ?cappella|acapella|off ?vocal|remaster(?:ed)?|radio (?:edit|version))\b|라이브|리믹스|반주|남자키|여자키/i;

function bestCoverMatch(song, results) {
  const wantsVersion = COVER_VERSION_PATTERN.test(song.title || "");
  const best = results.map((result) => {
    const titleScore = Math.max(
      textSimilarity(song.title, result.trackName),
      result.altTrackName ? textSimilarity(song.title, result.altTrackName) : 0,
    );
    const artistScore = song.artist
      ? Math.max(
        textSimilarity(song.artist, result.artistName),
        result.altArtistName ? textSimilarity(song.artist, result.altArtistName) : 0,
      )
      : 0.72;
    const score = titleScore * 0.74 + artistScore * 0.26;
    const otherVersion = !wantsVersion
      && COVER_VERSION_PATTERN.test(`${result.trackName || ""} ${result.altTrackName || ""} ${result.collectionName || ""}`);
    return { result, titleScore, artistScore, score, rank: score - (otherVersion ? 0.05 : 0) };
  })
    .filter((item) => item.titleScore >= 0.78 && item.artistScore >= 0.32 && item.score >= 0.7)
    .sort((a, b) => b.rank - a.rank)[0];
  return best ? best.result : null;
}

function wait(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function persistSongCover(song, coverUrl) {
  const normalized = normalizeSongRecord({
    ...song,
    coverUrl,
    edited: song.edited || !song.custom,
  });
  const recordType = song.custom ? "custom" : "override";
  const { error } = await authDb
    .from("song_changes")
    .upsert(songToChangeRow(normalized, recordType), { onConflict: "id" });
  if (error) throw error;

  if (song.custom) {
    customSongs = customSongs.map((item) => String(item.id) === String(song.id) ? normalized : item);
  } else {
    editedSongsById[String(song.id)] = normalized;
  }
}

function coverFillCandidates() {
  const scope = $("#cover-fill-scope").value;
  const pool = scope === "all" ? songs : filteredSongs();
  return pool.filter((song) => !clean(song.coverUrl));
}

function openCoverFillModal() {
  if (!ensureEditMode()) return;
  setFabMenu(false);
  coverFillCancelled = false;
  const ready = songCoverColumnReady === true;
  $("#cover-fill-scope").disabled = false;
  $("#start-cover-fill").disabled = !ready;
  $("#stop-cover-fill").disabled = true;
  $("#cover-fill-progress").value = 0;
  $("#cover-fill-progress").max = 1;
  $("#cover-fill-status").textContent = ready
    ? "커버가 비어 있는 곡만 처리합니다."
    : "먼저 Supabase에서 최신 마이그레이션 SQL을 실행한 뒤 페이지를 새로고침해주세요.";
  openModal("#cover-fill-modal");
}

function closeCoverFillModal() {
  if (coverFillRunning) coverFillCancelled = true;
  closeModal("#cover-fill-modal");
}

async function startCoverFill() {
  if (coverFillRunning || songCoverColumnReady !== true) return;
  const candidates = coverFillCandidates();
  const progress = $("#cover-fill-progress");
  const status = $("#cover-fill-status");
  if (!candidates.length) {
    status.textContent = "선택한 범위에는 커버가 비어 있는 곡이 없습니다.";
    return;
  }

  coverFillRunning = true;
  coverFillCancelled = false;
  $("#start-cover-fill").disabled = true;
  $("#stop-cover-fill").disabled = false;
  $("#cover-fill-scope").disabled = true;
  progress.max = candidates.length;
  progress.value = 0;

  // 시작한 계정이 로그아웃하거나 다른 계정으로 바뀌면 그 뒤로는 저장하지 않는다.
  const generation = authUserGeneration;
  const userId = authUser?.id || null;
  const mayContinue = () => !coverFillCancelled
    && generation === authUserGeneration
    && userId === (authUser?.id || null)
    && canEdit();

  let matched = 0;
  let skipped = 0;
  let failed = 0;

  for (let index = 0; index < candidates.length; index += 1) {
    if (!mayContinue()) break;
    const song = candidates[index];
    status.textContent = `${index + 1}/${candidates.length} · ${song.artist || "아티스트 미등록"} - ${song.title}`;

    try {
      const result = await findCoverMatch(song);
      if (!mayContinue()) break;
      const coverUrl = itunesArtwork(result?.artworkUrl100 || result?.artworkUrl60, 128);
      if (result && coverUrl) {
        await persistSongCover(song, coverUrl);
        matched += 1;
      } else {
        skipped += 1;
      }
    } catch (error) {
      console.warn("커버 자동채우기 실패", song.title, error.message);
      failed += 1;
    }

    progress.value = index + 1;
    if (index < candidates.length - 1 && mayContinue()) await wait(450);
  }

  refreshSongs();
  render();
  coverFillRunning = false;
  $("#start-cover-fill").disabled = false;
  $("#stop-cover-fill").disabled = true;
  $("#cover-fill-scope").disabled = false;
  const prefix = mayContinue() ? "완료" : "중지됨";
  status.textContent = `${prefix} · 채움 ${matched}곡 · 일치 결과 없음 ${skipped}곡 · 오류 ${failed}곡`;
}

function bindEvents() {
  mobileSongViewQuery.addEventListener("change", render);

  $("#view-toggle").addEventListener("click", (event) => {
    const button = event.target.closest("[data-view-mode]");
    if (!button) return;
    state.viewMode = button.dataset.viewMode === "album" ? "album" : "list";
    try {
      localStorage.setItem(viewModeStorageKey, state.viewMode);
    } catch (error) {
      /* 저장소를 쓸 수 없어도 보기 전환은 정상 동작한다. */
    }
    render();
  });

  $("#favorite-filter").addEventListener("click", () => {
    state.favoritesOnly = !state.favoritesOnly;
    render();
    updateRandomCount();
  });

  $("#tag-filter-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-filter-tag]");
    if (!button) return;

    const tag = clean(button.dataset.filterTag);
    if (!tag) {
      state.selectedTags = [];
    } else {
      const key = normalize(tag);
      const selected = state.selectedTags.some((item) => normalize(item) === key);
      state.selectedTags = selected
        ? state.selectedTags.filter((item) => normalize(item) !== key)
        : [...state.selectedTags, tag];
    }

    render();
    updateRandomCount();
  });

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-song-reaction]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    toggleSongReaction(button.dataset.reactionSongId, button.dataset.songReaction);
  });

  $("#song-search").addEventListener("input", (event) => {
    state.query = event.target.value;
    window.clearTimeout(searchRenderTimer);
    searchRenderTimer = window.setTimeout(() => {
      render();
      updateRandomCount();
    }, SEARCH_RENDER_DELAY_MS);
  });

  $("#clear-search").addEventListener("click", () => {
    window.clearTimeout(searchRenderTimer);
    state.query = "";
    $("#song-search").value = "";
    $("#song-search").focus();
    render();
    updateRandomCount();
  });

  $("#auth-button").addEventListener("click", (event) => {
    event.stopPropagation();
    if (!isSignedIn()) {
      openLoginModal();
      return;
    }

    setAuthMenu($("#auth-menu").hidden);
  });
  $("#auth-menu").addEventListener("click", (event) => {
    event.stopPropagation();
  });
  $("#open-admin-settings").addEventListener("click", openAdminModal);
  $("#logout-button").addEventListener("click", logout);
  $("#google-login-button").addEventListener("click", signInWithGoogle);
  $("#close-login").addEventListener("click", closeLoginModal);
  $("#close-admin").addEventListener("click", closeAdminModal);
  $("#open-patch-notes").addEventListener("click", openPatchNotesModal);
  $("#close-patch-notes").addEventListener("click", closePatchNotesModal);
  $("#open-guide").addEventListener("click", openGuideModal);
  $("#close-guide").addEventListener("click", closeGuideModal);
  $("#open-random").addEventListener("click", openRandomModal);
  $("#close-random").addEventListener("click", closeRandomModal);
  $("#song-table-body").addEventListener("click", (event) => {
    if (isInteractiveTarget(event.target)) return;
    openSongEditFromElement(event.target);
  });
  $("#song-table-body").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (isInteractiveTarget(event.target)) return;
    event.preventDefault();
    openSongEditFromElement(event.target);
  });
  $("#song-card-list").addEventListener("click", (event) => {
    if (isInteractiveTarget(event.target)) return;
    openSongEditFromElement(event.target);
  });
  $("#song-card-list").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (isInteractiveTarget(event.target)) return;
    event.preventDefault();
    openSongEditFromElement(event.target);
  });
  $("#album-grid").addEventListener("click", (event) => {
    if (isInteractiveTarget(event.target)) return;
    openSongEditFromElement(event.target);
  });
  $("#album-grid").addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (isInteractiveTarget(event.target)) return;
    event.preventDefault();
    openSongEditFromElement(event.target);
  });
  $("#add-fab").addEventListener("click", (event) => {
    event.stopPropagation();
    toggleFabMenu();
  });
  $("#open-add-one").addEventListener("click", openAddOneModal);
  $("#open-add-many").addEventListener("click", openAddManyModal);
  $("#open-cover-fill").addEventListener("click", openCoverFillModal);
  $("#close-add-one").addEventListener("click", closeAddOneModal);
  $("#close-add-many").addEventListener("click", closeAddManyModal);
  $("#close-edit-song").addEventListener("click", closeEditSongModal);
  $("#close-cover-fill").addEventListener("click", closeCoverFillModal);
  $("#start-cover-fill").addEventListener("click", startCoverFill);
  $("#stop-cover-fill").addEventListener("click", () => {
    coverFillCancelled = true;
    $("#stop-cover-fill").disabled = true;
    $("#cover-fill-status").textContent = "현재 곡까지만 처리하고 중지합니다.";
  });
  $("#one-cover").addEventListener("input", () => updateCoverPreview("#one-cover", "#one-cover-preview"));
  $("#edit-cover").addEventListener("input", () => updateCoverPreview("#edit-cover", "#edit-cover-preview"));
  $("#draw-random").addEventListener("click", drawRandom);
  $("#random-modal").addEventListener("click", (event) => {
    if (event.target.id === "random-modal") closeRandomModal();
  });
  $("#patch-notes-modal").addEventListener("click", (event) => {
    if (event.target.id === "patch-notes-modal") closePatchNotesModal();
  });
  $("#guide-modal").addEventListener("click", (event) => {
    if (event.target.id === "guide-modal") closeGuideModal();
  });
  $("#login-modal").addEventListener("click", (event) => {
    if (event.target.id === "login-modal") closeLoginModal();
  });
  $("#admin-modal").addEventListener("click", (event) => {
    if (event.target.id === "admin-modal") closeAdminModal();
  });
  $("#add-one-modal").addEventListener("click", (event) => {
    if (event.target.id === "add-one-modal") closeAddOneModal();
  });
  $("#add-many-modal").addEventListener("click", (event) => {
    if (event.target.id === "add-many-modal") closeAddManyModal();
  });
  $("#edit-song-modal").addEventListener("click", (event) => {
    if (event.target.id === "edit-song-modal") closeEditSongModal();
  });
  $("#cover-fill-modal").addEventListener("click", (event) => {
    if (event.target.id === "cover-fill-modal") closeCoverFillModal();
  });
  $("#up-ranking-modal").addEventListener("click", (event) => {
    if (event.target.id === "up-ranking-modal") closeUpRankingModal();
  });

  document.addEventListener("click", (event) => {
    const wrap = $("#add-fab-wrap");
    if (!$("#add-fab-menu").hidden && !wrap.contains(event.target)) {
      setFabMenu(false);
    }
    if (!$("#auth-menu").hidden && !$("#auth-area").contains(event.target)) {
      setAuthMenu(false);
    }
  });

  document.querySelectorAll("[data-admin-tab]").forEach((button) => {
    button.addEventListener("click", () => setAdminTab(button.dataset.adminTab));
  });

  $("#editor-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    await addEditorEmail($("#editor-email").value);
  });

  $("#editor-list").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-remove-editor]");
    if (!button) return;
    await removeEditorEmail(button.dataset.removeEditor);
  });

  $("#up-event-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    await saveUpEvent(event.currentTarget);
  });

  $("#clear-up-event-form").addEventListener("click", clearUpEventForm);

  $("#up-event-list").addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-edit-up-event]");
    const deleteButton = event.target.closest("[data-delete-up-event]");

    if (editButton) {
      editUpEvent(editButton.dataset.editUpEvent);
      return;
    }

    if (deleteButton) {
      await deleteUpEvent(deleteButton.dataset.deleteUpEvent);
    }
  });

  $("#open-up-ranking").addEventListener("click", () => openUpRankingModal());
  $("#close-up-ranking").addEventListener("click", closeUpRankingModal);
  $("#refresh-up-ranking").addEventListener("click", () => refreshUpRanking(true));
  $("#up-ranking-highlight").addEventListener("click", (event) => {
    if (!event.target.closest("[data-up-highlight-jump]")) return;
    const target = $("#up-ranking-list .highlighted");
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
    target?.focus({ preventScroll: true });
  });
  $("#up-ranking-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-up-ranking-event]");
    if (!button) return;
    activeUpEventId = button.dataset.upRankingEvent;
    refreshUpRanking();
  });

  $("#add-one-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("#one-status").textContent = "저장 중입니다.";
    try {
      const count = await addCustomSongs([songFromForm(event.currentTarget)]);
      if (count) closeAddOneModal();
    } catch (error) {
      $("#one-status").textContent = `추가하지 못했습니다: ${error.message}`;
    }
  });

  $("#add-many-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("#many-status").textContent = "저장 중입니다.";
    try {
      const rows = parseBulkSongs($("#many-rows").value, $("#many-category").value);
      const count = await addCustomSongs(rows);
      $("#many-status").textContent = `${count.toLocaleString("ko-KR")}곡 추가됨`;
      if (count) {
        $("#many-rows").value = "";
      }
    } catch (error) {
      $("#many-status").textContent = `추가하지 못했습니다: ${error.message}`;
    }
  });

  $("#edit-song-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const songId = $("#edit-id").value;
    $("#edit-status").textContent = "저장 중입니다.";
    if (await updateSong(songId, songFromForm(event.currentTarget))) {
      closeEditSongModal();
    }
  });

  $("#reset-edit-song").addEventListener("click", async () => {
    const songId = $("#edit-id").value;
    $("#edit-status").textContent = "되돌리는 중입니다.";
    if (await resetEditedSong(songId)) closeEditSongModal();
  });

  $("#delete-edit-song").addEventListener("click", async () => {
    const songId = $("#edit-id").value;
    const song = findSongById(songId);
    if (!song?.custom) return;
    if (!window.confirm(`'${song.title}' 곡을 삭제할까요?`)) return;

    $("#edit-status").textContent = "삭제 중입니다.";
    if (await deleteCustomSong(songId)) closeEditSongModal();
  });

  document.querySelectorAll('input[name="random-scope"], #exclude-homework').forEach((input) => {
    input.addEventListener("change", updateRandomCount);
  });

  document.addEventListener("keydown", (event) => {
    const modal = visibleModal();
    const search = $("#song-search");
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
      && !event.isComposing && (event.code === "KeyK" || event.key.toLowerCase() === "k")
      && !modal && search.getClientRects().length) {
      event.preventDefault();
      setAuthMenu(false);
      setFabMenu(false);
      search.focus();
      search.select();
      return;
    }
    if (event.key === "Tab" && modal) {
      const focusable = focusableModalElements(modal);
      if (!focusable.length) {
        event.preventDefault();
        return;
      }

      const first = focusable[0];
      const last = focusable.at(-1);
      if (!modal.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    if (event.key === "Escape") {
      setAuthMenu(false);
      setFabMenu(false);
      if (!$("#patch-notes-modal").hidden) closePatchNotesModal();
      if (!$("#guide-modal").hidden) closeGuideModal();
      if (!$("#login-modal").hidden) closeLoginModal();
      if (!$("#admin-modal").hidden) closeAdminModal();
      if (!$("#random-modal").hidden) closeRandomModal();
      if (!$("#add-one-modal").hidden) closeAddOneModal();
      if (!$("#add-many-modal").hidden) closeAddManyModal();
      if (!$("#edit-song-modal").hidden) closeEditSongModal();
      if (!$("#cover-fill-modal").hidden) closeCoverFillModal();
      if (!$("#up-ranking-modal").hidden) closeUpRankingModal();
    }
  });
}

loadLocalReactions();
window.addEventListener("storage", onReactionsStorageChange);
bindEvents();
populateCategorySelects();
bindRatingPickers();
updateAuthUi();
render();
window.lucide?.createIcons();
// The router is loaded by the next script. Even immediately cached responses
// must not finish OAuth before that router can consume the saved return state.
async function startRemoteData() {
  refreshPatchNewDot();
  try {
    await refreshSharedSongData();
    await initAuth();
  } finally {
    initialSongbookDataReady = true;
    window.dispatchEvent(new CustomEvent("jeongwa:songbook-ready"));
  }
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", startRemoteData, { once: true });
} else {
  startRemoteData();
}
