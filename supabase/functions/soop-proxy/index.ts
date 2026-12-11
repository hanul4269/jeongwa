// soop-proxy: 브라우저가 직접 부를 수 없을 때 SOOP API를 대신 불러오는 프록시.
// beadyo.com과 jeongwa.com이 쓰는 SOOP 주소(방송 상태·공지·UP 댓글)만 통과시킨다.
// Deno Deploy(clever-rhino-36)가 2027년 4월 종료되어 각 사이트의 Supabase로 옮겼다.
// 두 사이트의 supabase/functions/soop-proxy/index.ts는 같은 내용으로 유지한다.
//
// Deploy with JWT verification OFF (verify_jwt = false): 사이트가 로그인 없이 GET으로 부른다.
// 요청: GET /functions/v1/soop-proxy?url=<encodeURIComponent(SOOP 주소)>
//
// 2026-12-11 보안점검: 두 사이트가 실제로 부르는 API 경로 모양만 허용하고(다른 SOOP API 대리 호출 차단),
// SOOP 응답을 8초까지만 기다리며, 같은 주소는 15초 동안 한 번만 SOOP에 묻는다(방문자가 많아도 SOOP 호출 수 제한).
const ALLOWED_PATHS: Record<string, RegExp[]> = {
  "chapi.sooplive.co.kr": [
    /^\/api\/[a-z0-9_]{1,40}\/station$/i, // 방송 상태
    /^\/api\/[a-z0-9_]{1,40}\/board\/[0-9]{1,12}$/i, // 방송공지 게시판(jeongwa)
  ],
  "api-channel.sooplive.com": [
    /^\/v1\.1\/channel\/[a-z0-9_]{1,40}\/board$/i, // 게시판 목록(beadyo)
    /^\/v1\.1\/channel\/[a-z0-9_]{1,40}\/post\/[0-9]{1,12}\/comment$/i, // UP 이벤트 댓글
  ],
};
const MAX_TARGET_LENGTH = 600;
const UPSTREAM_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 15000;
const CACHE_MAX_ENTRIES = 100;
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };
const cache = new Map<string, { body: string; expiresAt: number }>();

// 주소는 글자 비교가 아니라 URL로 풀어서 호스트 이름과 경로를 정확히 대조한다.
function parseTarget(raw: string | null): URL | null {
  if (!raw || raw.length > MAX_TARGET_LENGTH) return null;
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return null;
  }
  if (target.protocol !== "https:") return null;
  if (target.username || target.password || target.port) return null;
  const paths = Object.hasOwn(ALLOWED_PATHS, target.hostname) ? ALLOWED_PATHS[target.hostname] : null;
  if (!paths || !paths.some((pattern) => pattern.test(target.pathname))) return null;
  target.hash = "";
  return target;
}

function respond(body: string | null, status: number) {
  return new Response(body, {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }
  if (req.method !== "GET") {
    return respond(JSON.stringify({ error: "Method Not Allowed" }), 405);
  }
  const target = parseTarget(new URL(req.url).searchParams.get("url"));
  if (!target) {
    return respond(JSON.stringify({ error: "Bad Request" }), 400);
  }
  const key = target.href;
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return respond(cached.body, 200);

  let ok = false;
  let body = "";
  try {
    const resp = await fetch(target, {
      // 허용한 주소가 다른 사이트로 넘기는 경우에도 따라가지 않는다.
      redirect: "error",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/json",
        "Referer": "https://www.sooplive.co.kr/",
        "Origin": "https://www.sooplive.co.kr",
      },
    });
    ok = resp.ok;
    body = await resp.text();
  } catch {
    // 시간 초과·연결 실패도 CORS 헤더를 붙여 돌려줘야 사이트가 '확인 실패'로 안내할 수 있다.
    return respond(JSON.stringify({ error: "Upstream unavailable" }), 502);
  }
  // 예전과 같이 SOOP 응답 본문은 그대로 200으로 전달한다. 정상 응답만 잠깐 저장한다.
  if (ok) {
    if (cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { body, expiresAt: now + CACHE_TTL_MS });
  }
  return respond(body, 200);
});
