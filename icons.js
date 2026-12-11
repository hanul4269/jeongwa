/*
 * 정와 사이트가 쓰는 Lucide 아이콘 6개(scroll-text, circle-help, list, layout-grid, star, heart).
 * lucide v0.468.0의 아이콘 모양과 바꾸는 방식을 그대로 옮겼다.
 * 전체 라이브러리(약 358KB)를 외부 CDN(unpkg)에서 받지 않고, 쓰는 아이콘만 이 사이트에서 직접 제공한다.
 * 아래는 lucide 패키지의 LICENSE 원문이다.
 *
 * ISC License
 *
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.lucide = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const defaultAttributes = Object.freeze({
    xmlns: SVG_NS,
    width: 24,
    height: 24,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 2,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  const icons = Object.freeze({
    "scroll-text": [
      ["path", { d: "M15 12h-5" }],
      ["path", { d: "M15 8h-5" }],
      ["path", { d: "M19 17V5a2 2 0 0 0-2-2H4" }],
      ["path", { d: "M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3" }],
    ],
    "circle-help": [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }],
      ["path", { d: "M12 17h.01" }],
    ],
    "layout-grid": [
      ["rect", { width: "7", height: "7", x: "3", y: "3", rx: "1" }],
      ["rect", { width: "7", height: "7", x: "14", y: "3", rx: "1" }],
      ["rect", { width: "7", height: "7", x: "14", y: "14", rx: "1" }],
      ["rect", { width: "7", height: "7", x: "3", y: "14", rx: "1" }],
    ],
    list: [
      ["path", { d: "M3 12h.01" }],
      ["path", { d: "M3 18h.01" }],
      ["path", { d: "M3 6h.01" }],
      ["path", { d: "M8 12h13" }],
      ["path", { d: "M8 18h13" }],
      ["path", { d: "M8 6h13" }],
    ],
    star: [
      ["path", { d: "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" }],
    ],
    heart: [
      ["path", { d: "M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" }],
    ],
  });

  function classNames(values) {
    const seen = new Set();
    return values
      .flatMap((value) => String(value || "").split(" "))
      .map((value) => value.trim())
      .filter((value) => value && !seen.has(value) && seen.add(value))
      .join(" ");
  }

  function createSvg(doc, tag, attrs) {
    const element = doc.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach((name) => element.setAttribute(name, String(attrs[name])));
    return element;
  }

  // lucide의 replaceElement와 같은 결과(속성 순서·클래스)를 만든다.
  function replaceElement(element) {
    const name = element.getAttribute("data-lucide");
    const children = Object.hasOwn(icons, name) ? icons[name] : null;
    if (!children) return;
    const elementAttrs = {};
    for (const attr of Array.from(element.attributes)) elementAttrs[attr.name] = attr.value;
    const attrs = { ...defaultAttributes, "data-lucide": name, ...elementAttrs };
    const className = classNames(["lucide", `lucide-${name}`, elementAttrs.class]);
    if (className) attrs.class = className;
    const doc = element.ownerDocument;
    const svg = createSvg(doc, "svg", attrs);
    children.forEach(([tag, childAttrs]) => svg.appendChild(createSvg(doc, tag, childAttrs)));
    element.parentNode?.replaceChild(svg, element);
  }

  // 이미 바꾼 <svg>는 다시 만들지 않고, 아직 <i data-lucide> 같은 자리표시만 바꾼다.
  function createIcons(options = {}) {
    const scope = options.root || (typeof document !== "undefined" ? document : null);
    if (!scope) return;
    scope.querySelectorAll("[data-lucide]:not(svg)").forEach(replaceElement);
  }

  return Object.freeze({ createIcons, icons, defaultAttributes });
});
