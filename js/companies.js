/**
 * IGPartners - 기업정보(Companies) 카드 타일 동적 렌더러 및 자동 슬라이더 엔진
 * 5분 TTL 로컬 캐시(SWR)로 불필요한 Firestore 재조회를 방지합니다.
 */

import { db } from "/js/firebase-db.js?v=261209_2";
import { escapeHtml, sanitizeUrl, getTtlCache, setTtlCache } from "/js/common-utils.js?v=261209_2";
import { collection, getDocs, query, orderBy } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const CACHE_KEY = "cached_companies_data";
const CACHE_TTL_MS = 5 * 60 * 1000; // 5분 TTL

let activeCompanySliderIntervals = [];

function clearCompanySliderIntervals() {
  activeCompanySliderIntervals.forEach((timerId) => clearInterval(timerId));
  activeCompanySliderIntervals = [];
}

/**
 * 기업정보 배열을 받아 카드 타일 DOM을 일괄 생성하고 슬라이더를 구동합니다.
 * @param {Array} list - 표시할 기업정보 데이터 배열
 */
function renderCompanies(list) {
  const gridContainer = document.getElementById("company-grid-container");
  if (!gridContainer) return;

  clearCompanySliderIntervals();

  if (!Array.isArray(list) || list.length === 0) {
    gridContainer.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 4.5rem 1.5rem; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 16px; color: rgba(255, 255, 255, 0.75);">
        <div style="font-size: 2.2rem; margin-bottom: 0.75rem;">🏢</div>
        <h3 style="margin: 0 0 0.5rem 0; color: #ffffff; font-size: 1.15rem;">등록된 기업정보가 아직 없습니다.</h3>
        <p style="margin: 0; font-size: 0.92rem; color: rgba(255, 255, 255, 0.55);">관리자 페이지의 [기업정보관리] 메뉴에서 새로운 기업정보를 등록해 주세요.</p>
      </div>
    `;
    return;
  }

  const fragment = document.createDocumentFragment();
  const sliderConfigs = [];

  list.forEach((company, index) => {
    const card = document.createElement("div");
    card.className = "ad-card";
    card.setAttribute("data-company-index", index);

    const safeName = escapeHtml(company.name || company.tag || "");
    const safeSubtitle = escapeHtml(company.subtitle || company.title || "");
    const safeDesc = escapeHtml(company.desc || "");

    let slidesHtml = "";
    if (Array.isArray(company.images) && company.images.length > 0) {
      let validIndex = 0;
      company.images.forEach((imgUrl) => {
        const safeImgUrl = sanitizeUrl(imgUrl, "");
        if (!safeImgUrl) return;
        const lazyAttr = validIndex === 0 && index < 4 ? 'decoding="async"' : 'loading="lazy" decoding="async"';
        slidesHtml += `
          <img class="ad-slide ${validIndex === 0 ? "active" : ""}" src="${safeImgUrl}" alt="${safeName || "기업"} 이미지 ${validIndex + 1}" ${lazyAttr}>
        `;
        validIndex++;
      });
    }

    if (!slidesHtml) {
      slidesHtml = `
        <div style="width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; background: rgba(15, 23, 42, 0.9); color: rgba(255, 255, 255, 0.35); font-size: 0.9rem;">
          이미지 없음
        </div>
      `;
    }

    card.innerHTML = `
      <div class="ad-slide-wrapper">
        ${slidesHtml}
      </div>
      <div class="ad-info">
        <span class="ad-tag">${safeName}</span>
        ${safeSubtitle ? `<h3 class="ad-title">${safeSubtitle}</h3>` : ""}
        <p class="ad-desc">${safeDesc}</p>
      </div>
    `;

    fragment.appendChild(card);

    const slides = card.querySelectorAll(".ad-slide");
    if (slides.length > 1) {
      const intervalMs = Number(company.slideInterval) >= 1000 ? Number(company.slideInterval) : 4000;
      sliderConfigs.push({ slides, intervalMs });
    }
  });

  gridContainer.innerHTML = "";
  gridContainer.appendChild(fragment);

  sliderConfigs.forEach(({ slides, intervalMs }) => {
    let currentSlideIdx = 0;
    const timerId = setInterval(() => {
      if (document.hidden) return;
      slides[currentSlideIdx].classList.remove("active");
      currentSlideIdx = (currentSlideIdx + 1) % slides.length;
      slides[currentSlideIdx].classList.add("active");
    }, intervalMs);
    activeCompanySliderIntervals.push(timerId);
  });
}

/**
 * 5분 TTL 기반 SWR 전략으로 즉시 렌더링 후 만료 시에만 Firestore 최신 데이터를 조회합니다.
 */
async function initCompaniesPage() {
  const gridContainer = document.getElementById("company-grid-container");
  if (!gridContainer) return;

  window.addEventListener("beforeunload", clearCompanySliderIntervals, { once: true });

  const cached = getTtlCache(CACHE_KEY, CACHE_TTL_MS);
  const cachedData = cached && Array.isArray(cached.data) ? cached.data : null;
  const cachedStr = cachedData ? JSON.stringify(cachedData) : "";
  let hasRenderedCache = false;

  if (cachedData && cachedData.length > 0) {
    renderCompanies(cachedData);
    hasRenderedCache = true;
    if (cached.isFresh) return;
  }

  try {
    const q = query(collection(db, "companies"), orderBy("order", "asc"));
    const querySnapshot = await getDocs(q);

    const freshCompanies = [];
    querySnapshot.forEach((docSnap) => {
      const d = docSnap.data();
      freshCompanies.push({
        id: docSnap.id,
        name: d.name || d.tag || "",
        subtitle: d.subtitle || d.title || "",
        desc: d.desc || "",
        slideInterval: d.slideInterval || 4000,
        images: Array.isArray(d.images) ? d.images : [],
        order: typeof d.order === "number" ? d.order : 0
      });
    });

    const freshDataStr = JSON.stringify(freshCompanies);
    setTtlCache(CACHE_KEY, freshCompanies);

    if (freshDataStr !== cachedStr || !hasRenderedCache) {
      renderCompanies(freshCompanies);
    }
  } catch (error) {
    console.error("Firestore 기업정보 로드 오류:", error);
    if (!hasRenderedCache) {
      gridContainer.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 3.5rem 1.5rem; color: #fda4af;">
          기업정보를 불러오는 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.
        </div>
      `;
    }
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initCompaniesPage);
} else {
  initCompaniesPage();
}
