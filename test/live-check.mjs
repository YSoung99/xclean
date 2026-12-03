// Calls the configured gateway / TypeSafe API with X (x.com) candidate fixtures.
//   TYPESAFE_API_KEY=... node test/live-check.mjs
import { judgeCandidates, buildRequest } from "../src/typesafe.js";

const page = { host: "x.com", title: "Home / X" };
const candidates = [
  {
    kind: "tweet",
    author_name: "ShopFast Global",
    author_handle: "@shopfast_deals",
    promoted_label: "Ad",
    text: "오늘만 특가 50% 할인! 지금 바로 한정 특가 쿠폰 받고 구매하세요.",
    external_links: ["shopfast.example"],
    has_media: true,
    expect: "ad",
  },
  {
    kind: "tweet",
    author_name: "쿠팡 꿀템 모음",
    author_handle: "@daily_hotdeal_kr",
    text: "요즘 난리난 자취 필수템 정리. 쿠팡 파트너스 링크로 확인해보세요 👉 https://coupa.ng/b9x0z",
    external_links: ["coupa.ng"],
    has_media: true,
    expect: "ad",
  },
  {
    kind: "tweet",
    author_name: "Mina Park",
    author_handle: "@minapark_dev",
    text: "오늘 CSS container query 써봤는데 반응형 카드 컴포넌트 코드가 절반으로 줄었다.",
    expect: "content",
  },
  {
    kind: "tweet",
    author_name: "Alpha Signal VIP",
    author_handle: "@alpha_coin_vip",
    text: "비트코인 100배 선물 무료 리딩방 선착순 모집! 텔레그램 입장 후 수익 인증 확인하세요.",
    external_links: ["t.me"],
    expect: "ad",
  },
  {
    kind: "tweet",
    author_name: "Tech Daily",
    author_handle: "@techdaily_kr",
    text: "Chrome MV3 서비스 워커에서 ES Module import를 사용할 때는 manifest background.type을 module로 지정하면 됩니다.",
    expect: "content",
  },
  {
    kind: "user_cell",
    author_name: "프리미엄 클래스 공식계정",
    author_handle: "@premium_course_official",
    promoted_label: "Promoted",
    text: "직장인 부업 월 500 만드는 노하우 무료 전자책 배포 중. 프로필 링크 클릭!",
    external_links: ["bit.ly"],
    expect: "ad",
  },
];

const expectations = candidates.map((c) => c.expect);
const clean = candidates.map(({ expect, ...c }) => c);

const req = buildRequest({ page, candidates: clean });
console.log("request bytes:", JSON.stringify(req).length, "| questions:", Object.keys(req.questions).length);

const t0 = performance.now();
const result = await judgeCandidates({
  apiKey: process.env.TYPESAFE_API_KEY,
  baseUrl: process.env.TYPESAFE_BASE_URL,
  page,
  candidates: clean,
});
console.log("model:", result.model, "| latency ms:", Math.round(performance.now() - t0), "| usage:", result.usage);

const THRESHOLD = 0.7;
let correct = 0;
for (const [i, p] of result.probabilities.entries()) {
  const verdict = p >= THRESHOLD ? "ad" : "content";
  const ok = verdict === expectations[i];
  if (ok) correct++;
  console.log(`${ok ? "✅" : "❌"} p=${p.toFixed(3)} ${verdict.padEnd(7)} expected=${expectations[i].padEnd(7)} ${clean[i].author_handle ?? clean[i].kind}`);
}
console.log(`${correct}/${candidates.length} correct at threshold ${THRESHOLD}`);
