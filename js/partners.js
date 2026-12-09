/**
 * 협력업체 페이지(partners.html) 전용 클라이언트 스크립트
 * 정적 성격의 제휴사 목록에 상시 onSnapshot 대신 5분 TTL 로컬 캐시 + getDocs 조회를 적용하여
 * Firestore 읽기 비용을 절감하고 즉각적인 화면 렌더링을 제공합니다.
 */

import { db } from "/js/firebase-db.js?v=261209_4";
import { escapeHtml, sanitizeUrl, getTtlCache, setTtlCache } from "/js/common-utils.js?v=261209_4";
import { collection, getDocs, query, orderBy } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const CACHE_KEY = "cached_partners_data";
const CACHE_TTL_MS = 5 * 60 * 1000; // 5분 TTL

/**
 * 협력업체 와이드 명함 카드 배열 렌더링 함수
 * @param {HTMLElement} container 그리드 요소
 * @param {Array} list 협력업체 데이터 배열
 */
function renderPartnerCards(container, list) {
  if (!container) return;

  // 비활성화 항목을 선필터링하여 전체 비활성 시에도 빈 안내 UI가 정상 표시되도록 처리
  const activeList = Array.isArray(list) ? list.filter((item) => item && item.isActive !== false && !item.isDeleted) : [];

  if (activeList.length === 0) {
    container.innerHTML = `
      <div class="partners-empty">
        <span style="font-size: 2.2rem; display: block; margin-bottom: 0.8rem;">🤝</span>
        <h3 style="color: #ffffff; margin-bottom: 0.5rem; font-size: 1.15rem;">등록된 협력업체가 없습니다</h3>
        <p style="font-size: 0.9rem; color: rgba(255,255,255,0.6);">IGPartners와 함께할 공식 제휴 파트너 네트워크를 준비 중입니다.</p>
      </div>
    `;
    return;
  }

  let html = "";
  activeList.forEach((item) => {
    const title = escapeHtml(item.title || "협력업체");
    const subtitle = escapeHtml(item.subtitle || "");
    const tag = escapeHtml(item.tag || "Partner");
    const imageUrl = sanitizeUrl(item.imageUrl, "/img/logo.png");
    const linkUrl = item.linkUrl ? item.linkUrl.trim() : "";

    const safeLinkUrl =
      linkUrl && (linkUrl.startsWith("http://") || linkUrl.startsWith("https://"))
        ? sanitizeUrl(linkUrl, "")
        : "";
    const hasLink = Boolean(safeLinkUrl);
    const linkAttr = hasLink ? `data-link="${safeLinkUrl}"` : "";
    const cursorStyle = hasLink ? "cursor: pointer;" : "";

    const bottomInfoHtml = hasLink
      ? `<div class="partner-bottom-row"><span class="partner-link-row">🌐 공식 사이트 방문 ➔</span></div>`
      : `<div class="partner-bottom-row"><span class="partner-verified-badge">🤝 IGPartners 공식 제휴사</span></div>`;

    html += `
      <div class="partner-card" ${linkAttr} style="${cursorStyle}" title="${hasLink ? "클릭 시 공식 웹사이트로 이동합니다" : ""}">
        <div class="partner-logo-box">
          <img src="${imageUrl}" alt="${title}" loading="lazy" decoding="async" onerror="this.src='/img/logo.png';">
        </div>
        <div class="partner-content">
          <span class="partner-tag-badge">${tag}</span>
          <h3 class="partner-title">${title}</h3>
          <p class="partner-subtitle">${subtitle}</p>
          ${bottomInfoHtml}
        </div>
      </div>
    `;
  });

  container.innerHTML = html;

  if (container.dataset.partnerClickBound !== "true") {
    container.dataset.partnerClickBound = "true";
    container.addEventListener("click", (e) => {
      const card = e.target instanceof Element ? e.target.closest(".partner-card[data-link]") : null;
      if (!card) return;
      const targetUrl = sanitizeUrl(card.getAttribute("data-link"), "");
      if (targetUrl) {
        window.open(targetUrl, "_blank", "noopener,noreferrer");
      }
    });
  }
}

/**
 * 5분 TTL 기반 SWR 전략으로 협력업체 목록을 초기화합니다.
 */
async function initPartnersList() {
  const gridEl = document.getElementById("partners-grid");
  if (!gridEl) return;

  const cached = getTtlCache(CACHE_KEY, CACHE_TTL_MS);
  const cachedData = cached && Array.isArray(cached.data) ? cached.data : null;
  const cachedStr = cachedData ? JSON.stringify(cachedData) : "";
  let hasRenderedCache = false;

  if (cachedData) {
    renderPartnerCards(gridEl, cachedData);
    hasRenderedCache = true;
    if (cached.isFresh) return;
  }

  try {
    const q = query(collection(db, "partners"), orderBy("order", "asc"));
    const snapshot = await getDocs(q);

    const freshList = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      if (data.isDeleted) return;
      freshList.push({ id: docSnap.id, ...data });
    });

    const freshDataStr = JSON.stringify(freshList);
    setTtlCache(CACHE_KEY, freshList);

    if (freshDataStr !== cachedStr || !hasRenderedCache) {
      renderPartnerCards(gridEl, freshList);
    }
  } catch (error) {
    console.error("협력업체 목록 수신 오류:", error);
    if (!hasRenderedCache) {
      gridEl.innerHTML = `
        <div class="partners-empty">
          <p style="color: #ef4444;">협력업체 목록을 불러오는 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.</p>
        </div>
      `;
    }
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPartnersList);
} else {
  initPartnersList();
}
