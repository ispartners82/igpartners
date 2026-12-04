/**
 * IGPartners - 기업정보(Companies) 카드 타일 동적 렌더러 및 자동 슬라이더 엔진
 * Firestore 'companies' 컬렉션의 데이터를 order 오름차순으로 조회하여
 * 메인 홈 광고 배너와 동일한 카드 타일 레이아웃으로 렌더링합니다.
 * 사진이 2장 이상 등록된 카드는 지정된 전환 주기(slideInterval)에 맞춰 순차적으로 자동 전환됩니다.
 */

import { db } from "/js/firebase-db.js?v=261130_1";
import { escapeHtml, sanitizeUrl } from "/js/common-utils.js?v=261130_1";
import { collection, getDocs, query, orderBy } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// 기업정보 로컬 SWR 캐시 키
const CACHE_KEY = "cached_companies_data";

// 활성화된 슬라이더 인터벌 타이머 ID 추적 배열 (재렌더링 시 중복 타이머 방지)
let activeCompanySliderIntervals = [];

/**
 * 기업정보 배열을 받아 카드 타일 DOM을 생성하고 다중 이미지 슬라이더를 구동하는 함수
 * @param {Array} list - 표시할 기업정보 데이터 배열
 */
function renderCompanies(list) {
  const gridContainer = document.getElementById("company-grid-container");
  if (!gridContainer) return;

  // 1. 기존 실행 중인 모든 슬라이더 타이머 초기화
  activeCompanySliderIntervals.forEach((timerId) => clearInterval(timerId));
  activeCompanySliderIntervals = [];

  // 2. 등록된 기업정보가 없을 때 빈 상태 안내 UI 표시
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

  // 3. 카드 그리드 컨테이너 초기화 후 카드 요소 동적 주입
  gridContainer.innerHTML = "";

  list.forEach((company, index) => {
    const card = document.createElement("div");
    card.className = "ad-card";
    card.setAttribute("data-company-index", index);

    // XSS 방지를 위한 텍스트 이스케이프 처리
    const safeName = escapeHtml(company.name || company.tag || "");
    const safeSubtitle = escapeHtml(company.subtitle || company.title || "");
    const safeDesc = escapeHtml(company.desc || "");

    // 등록된 이미지 배열을 안전하게 검증하여 슬라이드 img 태그 조립
    let slidesHtml = "";
    if (Array.isArray(company.images) && company.images.length > 0) {
      let validIndex = 0;
      company.images.forEach((imgUrl) => {
        const safeImgUrl = sanitizeUrl(imgUrl, "");
        if (!safeImgUrl) return;
        slidesHtml += `
          <img class="ad-slide ${validIndex === 0 ? "active" : ""}" src="${escapeHtml(safeImgUrl)}" alt="${safeName || "기업"} 이미지 ${validIndex + 1}">
        `;
        validIndex++;
      });
    }

    // 유효한 이미지가 없을 경우 대체 플레이스홀더 표시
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

    gridContainer.appendChild(card);

    // 4. 사진이 2장 이상이면 설정된 slideInterval(ms) 간격으로 순차 롤링 구동
    const slides = card.querySelectorAll(".ad-slide");
    if (slides.length > 1) {
      let currentSlideIdx = 0;
      const nextSlide = () => {
        slides[currentSlideIdx].classList.remove("active");
        currentSlideIdx = (currentSlideIdx + 1) % slides.length;
        slides[currentSlideIdx].classList.add("active");
      };

      const intervalMs = Number(company.slideInterval) >= 1000 ? Number(company.slideInterval) : 4000;
      const timerId = setInterval(nextSlide, intervalMs);
      activeCompanySliderIntervals.push(timerId);
    }
  });
}

/**
 * SWR(Stale-While-Revalidate) 전략으로 로컬 캐시를 먼저 즉시 렌더링하고
 * 백그라운드에서 Firestore 최신 기업정보 데이터를 조회해 동기화합니다.
 */
async function initCompaniesPage() {
  const gridContainer = document.getElementById("company-grid-container");
  if (!gridContainer) return;

  // 1단계(Stale): 로컬 캐시가 존재하면 지연 없이 즉시 화면에 표시
  let rawCacheStr = "";
  let hasRenderedCache = false;
  try {
    const rawCache = localStorage.getItem(CACHE_KEY);
    if (rawCache) {
      rawCacheStr = rawCache;
      const cachedData = JSON.parse(rawCache);
      if (Array.isArray(cachedData) && cachedData.length > 0) {
        renderCompanies(cachedData);
        hasRenderedCache = true;
      }
    }
  } catch (e) {
    console.warn("기업정보 로컬 캐시 파싱 경고:", e);
  }

  // 2단계(Revalidate): Firestore 'companies' 컬렉션 최신 데이터 조회
  try {
    const q = query(collection(db, "companies"), orderBy("order", "asc"));
    const querySnapshot = await getDocs(q);

    const freshCompanies = [];
    if (!querySnapshot.empty) {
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
    }

    // 3단계(Update): 캐시 문자열과 비교하여 변경 사항이 있거나 최초 로드인 경우 화면 및 캐시 갱신
    const freshDataStr = JSON.stringify(freshCompanies);
    if (freshDataStr !== rawCacheStr || !hasRenderedCache) {
      renderCompanies(freshCompanies);
      try {
        localStorage.setItem(CACHE_KEY, freshDataStr);
      } catch (storageErr) {
        console.warn("기업정보 로컬 캐시 저장 용량 경고:", storageErr);
      }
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

// DOM 파싱 상태에 따라 즉시 또는 DOMContentLoaded 시점에 초기화 실행
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initCompaniesPage);
} else {
  initCompaniesPage();
}
