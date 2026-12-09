/**
 * IGPartners - 홈페이지 실시간 동적 광고 배너 렌더러 및 슬라이더 연동 엔진
 * 5분 TTL 로컬 캐시(SWR)로 불필요한 Firestore 풀스캔을 방지하고,
 * 각 광고별 슬라이드 간격(slideInterval)에 맞춰 사진을 자동 롤링합니다.
 */

import { db } from "/js/firebase-db.js?v=261209_7";
import { escapeHtml, sanitizeUrl, getTtlCache, setTtlCache } from "/js/common-utils.js?v=261209_7";
import { collection, getDocs, query, orderBy } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const CACHE_KEY = "cached_home_ads_data";
const CACHE_TTL_MS = 5 * 60 * 1000; // 5분 TTL

// DB가 비어있을 때 표시되는 백업 샘플 광고 데이터 8개
const FALLBACK_ADS = [
  {
    tag: "이심당치과",
    title: "스마트 디지털 임플란트",
    desc: "정밀 3D 스캔 진단을 기반으로 한 아프지 않은 치아 복원 및 보철 치료",
    slideInterval: 3500,
    images: [
      "https://images.unsplash.com/photo-1629909613654-28e377c37b09?w=400&q=80",
      "https://images.unsplash.com/photo-1588776814546-1ffcf47267a5?w=400&q=80"
    ]
  },
  {
    tag: "BL성형피부과",
    title: "나이 맞춤 안티에이징",
    desc: "글로벌 프리미엄 레이저 리프팅 기기 및 쁘띠 필러 맞춤형 시술 프로그램",
    slideInterval: 4200,
    images: [
      "https://images.unsplash.com/photo-1570172619644-dfd03ed5d881?w=400&q=80",
      "https://images.unsplash.com/photo-1522335789203-aabd1fc54bc9?w=400&q=80"
    ]
  },
  {
    tag: "새론안과 의원",
    title: "통증 최소화 노안 라섹",
    desc: "검증된 50여 가지 사전 안구 안전 검사를 통한 맞춤형 레이저 시력교정",
    slideInterval: 3800,
    images: [
      "https://images.unsplash.com/photo-1579684389782-64d84b5e901a?w=400&q=80",
      "https://images.unsplash.com/photo-1516549655169-df83a0774514?w=400&q=80"
    ]
  },
  {
    tag: "우리들병원",
    title: "비수술 도수 통증관리",
    desc: "전담 물리치료사와 첨단 통증 치료 장비를 통한 척추, 관절 1:1 맞춤 케어",
    slideInterval: 4500,
    images: [
      "https://images.unsplash.com/photo-1576091160550-2173dba999ef?w=400&q=80",
      "https://images.unsplash.com/photo-1597764690523-15bea4c581c9?w=400&q=80"
    ]
  },
  {
    tag: "꽃담한방병원",
    title: "전통 침술 및 한약 처방",
    desc: "기혈 흐름을 회복하는 침구 치료와 체질 맞춤 유기농 한방 보충 약재 조제",
    slideInterval: 3300,
    images: [
      "https://images.unsplash.com/photo-1600566753376-12c8ab7fb75b?w=400&q=80",
      "https://images.unsplash.com/photo-1544367567-0f2fcb009e0b?w=400&q=80"
    ]
  },
  {
    tag: "세강병원 내과",
    title: "위/대장 수면 내시경",
    desc: "대학병원급 정밀 내시경 카메라를 활용한 안전하고 편안한 원스톱 건강검진",
    slideInterval: 4000,
    images: [
      "https://images.unsplash.com/photo-1505751172876-fa1923c5c528?w=400&q=80",
      "https://images.unsplash.com/photo-1581594693702-fbdc51b2763b?w=400&q=80"
    ]
  },
  {
    tag: "더필병원 재활과",
    title: "도수 및 운동치료",
    desc: "수술 후 기능 복원을 돕는 운동 과학 시스템 연계 개인 맞춤 트레이닝",
    slideInterval: 3600,
    images: [
      "https://images.unsplash.com/photo-1512290923902-8a9f81dc236c?w=400&q=80",
      "https://images.unsplash.com/photo-1616391182219-e080b4d1043a?w=400&q=80"
    ]
  },
  {
    tag: "IGPartners",
    title: "1:1 전담 전문 의료 통역",
    desc: "언어 장벽 없는 안심 진료를 위해 다국어 전문 의료 코디네이터가 병원에 동행합니다",
    slideInterval: 4100,
    images: [
      "https://images.unsplash.com/photo-1573497019940-1c28c88b4f3e?w=400&q=80",
      "https://images.unsplash.com/photo-1517245386807-bb43f82c33c4?w=400&q=80"
    ]
  }
];

let activeSliderIntervals = [];

function clearSliderIntervals() {
  activeSliderIntervals.forEach((timerId) => clearInterval(timerId));
  activeSliderIntervals = [];
}

/**
 * 광고 배너 배열을 받아 카드 DOM을 일괄 생성하고 슬라이더를 구동합니다.
 * @param {Array} list - 표시할 광고 데이터 배열
 */
function renderAds(list) {
  const adGridContainer = document.getElementById("ad-grid-container");
  if (!adGridContainer) return;

  clearSliderIntervals();

  const displayList = Array.isArray(list) && list.length > 0 ? list : FALLBACK_ADS;
  const fragment = document.createDocumentFragment();
  const sliderConfigs = [];

  displayList.forEach((ad, index) => {
    const card = document.createElement("div");
    card.className = "ad-card";
    card.setAttribute("data-ad-index", index);

    const safeTag = escapeHtml(ad.tag || "");
    const safeTitle = escapeHtml(ad.title || "");
    const safeDesc = escapeHtml(ad.desc || "");

    // 유효한 첫 번째 이미지에 정확히 active 클래스를 부여하여 빈 슬라이드 버그 방지
    let slidesHtml = "";
    if (Array.isArray(ad.images) && ad.images.length > 0) {
      let validIndex = 0;
      ad.images.forEach((imgUrl) => {
        const safeImgUrl = sanitizeUrl(imgUrl, "");
        if (!safeImgUrl) return;
        const lazyAttr = validIndex === 0 && index < 4 ? 'decoding="async"' : 'loading="lazy" decoding="async"';
        slidesHtml += `
          <img class="ad-slide ${validIndex === 0 ? "active" : ""}" src="${safeImgUrl}" alt="${safeTag || "광고"} 슬라이드 이미지 ${validIndex + 1}" ${lazyAttr}>
        `;
        validIndex++;
      });
    }

    card.innerHTML = `
      <div class="ad-slide-wrapper">
        ${slidesHtml}
      </div>
      <div class="ad-info">
        <span class="ad-tag">${safeTag}</span>
        <h3 class="ad-title">${safeTitle}</h3>
        <p class="ad-desc">${safeDesc}</p>
      </div>
    `;

    fragment.appendChild(card);

    const slides = card.querySelectorAll(".ad-slide");
    if (slides.length > 1) {
      const intervalMs = Number(ad.slideInterval) >= 1000 ? Number(ad.slideInterval) : 4000;
      sliderConfigs.push({ slides, intervalMs });
    }
  });

  adGridContainer.innerHTML = "";
  adGridContainer.appendChild(fragment);

  // 탭이 비활성 상태일 때는 슬라이드 전환을 건너뛰어 CPU 낭비 방지
  sliderConfigs.forEach(({ slides, intervalMs }) => {
    let currentSlideIdx = 0;
    const timerId = setInterval(() => {
      if (document.hidden) return;
      slides[currentSlideIdx].classList.remove("active");
      currentSlideIdx = (currentSlideIdx + 1) % slides.length;
      slides[currentSlideIdx].classList.add("active");
    }, intervalMs);
    activeSliderIntervals.push(timerId);
  });
}

/**
 * 5분 TTL 기반 SWR 전략으로 즉시 렌더링 후 만료 시에만 Firestore 최신 데이터를 동기화합니다.
 */
async function initPage() {
  const adGridContainer = document.getElementById("ad-grid-container");
  if (!adGridContainer) return;

  window.addEventListener("beforeunload", clearSliderIntervals, { once: true });

  const cached = getTtlCache(CACHE_KEY, CACHE_TTL_MS);
  const cachedData = cached && Array.isArray(cached.data) ? cached.data : null;
  const cachedStr = cachedData ? JSON.stringify(cachedData) : "";

  if (cachedData && cachedData.length > 0) {
    renderAds(cachedData);
    // 5분 TTL 이내라면 불필요한 Firestore 재조회 생략
    if (cached.isFresh) return;
  } else {
    renderAds(FALLBACK_ADS);
  }

  try {
    const q = query(collection(db, "ads"), orderBy("order", "asc"));
    const querySnapshot = await getDocs(q);

    const freshAds = [];
    querySnapshot.forEach((docSnap) => {
      const d = docSnap.data();
      freshAds.push({
        id: docSnap.id,
        tag: d.tag || "",
        title: d.title || "",
        desc: d.desc || "",
        slideInterval: d.slideInterval || 4000,
        images: Array.isArray(d.images) ? d.images : [],
        order: typeof d.order === "number" ? d.order : 0
      });
    });

    const freshDataStr = JSON.stringify(freshAds);
    setTtlCache(CACHE_KEY, freshAds);

    if (freshDataStr !== cachedStr) {
      renderAds(freshAds);
    }
  } catch (error) {
    console.error("Firestore ads fetch error:", error);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPage);
} else {
  initPage();
}
