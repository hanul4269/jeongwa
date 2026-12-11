// 다른 사이트가 이 페이지를 보이지 않게 겹쳐 띄우고 편집·삭제 버튼을 누르게 만드는 것(클릭재킹)을 막는다.
// GitHub Pages는 X-Frame-Options나 frame-ancestors 응답 헤더를 보낼 수 없고, <meta> CSP의 frame-ancestors는
// 브라우저가 무시하므로, 페이지가 다른 창 안에 들어가 있으면 화면을 숨기고 맨 위 창에서 다시 연다.
(function () {
  "use strict";
  let framed = true;
  try { framed = window.top !== window.self; } catch { framed = true; }
  if (!framed) return;
  document.documentElement.style.setProperty("display", "none", "important");
  try {
    window.top.location.replace(window.self.location.href);
  } catch {
    /* 맨 위 창 이동이 막힌 액자 안에서는 화면을 숨긴 채로 둔다. */
  }
})();
