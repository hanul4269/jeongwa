// soop-proxy: 브라우저가 직접 부를 수 없을 때 SOOP API를 대신 불러오는 프록시.
// beadyo.com과 jeongwa.com이 쓰는 SOOP 주소(방송 상태·공지·UP 댓글)만 통과시킨다.
// Deno Deploy(clever-rhino-36)가 2027년 4월 종료되어 각 사이트의 Supabase로 옮겼다.
// 두 사이트의 supabase/functions/soop-proxy/index.ts는 같은 내용으로 유지한다.
//
// Deploy with JWT verification OFF (verify_jwt = false): 사이트가 로그인 없이 GET으로 부른다.
// 요청: GET /functions/v1/soop-proxy?url=<encodeURIComponent(SOOP 주소)>
const ALLOWED_HOSTS = new Set([
  "chapi.sooplive.co.kr",
  "api-channel.sooplive.com",
]);

// 주소는 글자 비교가 아니라 URL로 풀어서 호스트 이름을 정확히 대조한다.
function parseTarget(raw: string | null): URL | null {
  if (!raw) return null;
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return null;
  }
  if (target.protocol !== "https:") return null;
  if (target.username || target.password || target.port) return null;
  if (!ALLOWED_HOSTS.has(target.hostname)) return null;
  return target;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }
  const target = parseTarget(new URL(req.url).searchParams.get("url"));
  if (!target) {
    return new Response("Bad Request", { status: 400 });
  }
  const resp = await fetch(target, {
    // 허용한 주소가 다른 사이트로 넘기는 경우에도 따라가지 않는다.
    redirect: "error",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Accept": "application/json",
      "Referer": "https://www.sooplive.co.kr/",
      "Origin": "https://www.sooplive.co.kr",
    },
  });
  const body = await resp.text();
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
});
