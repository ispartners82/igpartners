/**
 * 전문 의료 통역 서비스 클라이언트 스크립트 (interpreters.js)
 * - 5분 TTL 로컬 캐시(SWR)로 불필요한 Firestore 풀스캔 및 중복 렌더링 방지
 * - 'IGPartners 소속 통역' 및 '프리랜서 통역사' 카드 동적 렌더링
 */

import { db } from "/js/firebase-db.js?v=261209_7";
import { escapeHtml, sanitizeUrl, getTtlCache, setTtlCache } from "/js/common-utils.js?v=261209_7";
import { collection, getDocs, query, orderBy } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const CACHE_KEY = "igpartners_cached_interpreters_v2";
const CACHE_TTL_MS = 5 * 60 * 1000; // 5분 TTL

// Firestore Timestamp / ISO 문자열 모두 안전하게 밀리초로 변환하는 정렬 헬퍼
function getSafeCreatedMs(val) {
  if (!val) return 0;
  if (typeof val.toDate === "function") return val.toDate().getTime();
  if (typeof val === "object" && typeof val.seconds === "number") return val.seconds * 1000;
  const parsed = Date.parse(val);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * 통역사 목록 로드 및 화면 렌더링 메인 함수 (5분 TTL SWR 캐싱 적용)
 */
async function loadInterpreters() {
  const staffContainer = document.getElementById("staff-interpreters-grid");
  const freelanceContainer = document.getElementById("freelance-interpreters-grid");
  if (!staffContainer || !freelanceContainer) return;

  const cached = getTtlCache(CACHE_KEY, CACHE_TTL_MS);
  const cachedData = cached && cached.data ? cached.data : null;
  const cachedStr = cachedData ? JSON.stringify(cachedData) : "";
  let hasRenderedFromCache = false;

  if (cachedData && Array.isArray(cachedData.staffList) && Array.isArray(cachedData.freelanceList)) {
    renderStaffInterpreters(cachedData.staffList, staffContainer);
    renderFreelanceInterpreters(cachedData.freelanceList, freelanceContainer);
    hasRenderedFromCache = true;
    if (cached.isFresh) return;
  }

  if (!hasRenderedFromCache) {
    staffContainer.innerHTML = `
      <div class="interpreters-loading" style="grid-column: 1 / -1;">
        <div class="interpreters-spinner"></div>
        <p>소속 전문 통역사 정보를 불러오는 중입니다...</p>
      </div>
    `;
    freelanceContainer.innerHTML = `
      <div class="interpreters-loading" style="grid-column: 1 / -1;">
        <div class="interpreters-spinner"></div>
        <p>프리랜서 통역사 정보를 불러오는 중입니다...</p>
      </div>
    `;
  }

  try {
    const q = query(collection(db, "interpreters"), orderBy("order", "asc"));
    const querySnapshot = await getDocs(q);

    const staffList = [];
    const freelanceList = [];

    querySnapshot.forEach((docSnap) => {
      const data = { ...docSnap.data(), id: docSnap.id };
      if (data.type === "staff") {
        staffList.push(data);
      } else {
        freelanceList.push(data);
      }
    });

    const sortByOrderThenCreated = (a, b) => {
      const orderA = Number(a.order) || 999;
      const orderB = Number(b.order) || 999;
      if (orderA !== orderB) return orderA - orderB;
      return getSafeCreatedMs(a.createdAt) - getSafeCreatedMs(b.createdAt);
    };

    staffList.sort(sortByOrderThenCreated);
    freelanceList.sort(sortByOrderThenCreated);

    const payload = { staffList, freelanceList };
    const freshStr = JSON.stringify(payload);
    setTtlCache(CACHE_KEY, payload);

    if (!hasRenderedFromCache || freshStr !== cachedStr) {
      renderStaffInterpreters(staffList, staffContainer);
      renderFreelanceInterpreters(freelanceList, freelanceContainer);
    }
  } catch (error) {
    console.error("Failed to load interpreters:", error);
    if (!hasRenderedFromCache) {
      staffContainer.innerHTML = `<div class="interpreters-empty">통역사 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.</div>`;
      freelanceContainer.innerHTML = `<div class="interpreters-empty">통역사 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.</div>`;
    }
  }
}

function parseInterpreterName(item) {
  let nameKo = item.nameKo || "";
  let nameEn = item.nameEn || "";
  if (!nameKo && item.name) {
    if (item.name.includes(",")) {
      const parts = item.name.split(",");
      nameKo = parts[0].trim();
      nameEn = parts.slice(1).join(",").trim();
    } else if (item.name.includes("(")) {
      const match = item.name.match(/^(.*?)\s*\((.*?)\)$/);
      if (match) {
        nameKo = match[1].trim();
        nameEn = match[2].trim();
      } else {
        nameKo = item.name;
      }
    } else {
      nameKo = item.name;
    }
  }
  return { nameKo, nameEn };
}

function renderStaffInterpreters(list, container) {
  if (!list || list.length === 0) {
    container.innerHTML = `<div class="interpreters-empty">등록된 소속 통역사가 없습니다.</div>`;
    return;
  }

  const fragment = document.createDocumentFragment();
  list.forEach((item) => {
    const card = document.createElement("div");
    card.className = "staff-card";

    const photoUrl = sanitizeUrl(item.image, "/img/logo.png");
    const flagUrl = sanitizeUrl(item.flag || `https://flagcdn.com/w80/${item.countryCode || "kr"}.png`, "");
    const { nameKo, nameEn } = parseInterpreterName(item);
    const safeNameKo = escapeHtml(nameKo);
    const safeNameEn = escapeHtml(nameEn);
    const safeCountry = escapeHtml(item.country || "");

    let contactItems = "";
    if (item.phone) {
      const phoneTel = String(item.phone).replace(/[^0-9+]/g, "");
      contactItems += `
        <div class="staff-contact-item">
          <span class="staff-contact-icon">📞</span>
          <a href="tel:${escapeHtml(phoneTel)}" title="전화걸기">${escapeHtml(item.phone)}</a>
        </div>
      `;
    }
    if (item.email) {
      const safeEmail = escapeHtml(item.email);
      contactItems += `
        <div class="staff-contact-item">
          <span class="staff-contact-icon">✉️</span>
          <a href="mailto:${safeEmail}" title="이메일 보내기">${safeEmail}</a>
        </div>
      `;
    }
    const contactHTML = `<div class="staff-contact-box">${contactItems}</div>`;

    card.innerHTML = `
      <div class="staff-card-left">
        <div class="staff-photo-wrapper">
          <img src="${photoUrl}" alt="${safeNameKo}" class="staff-photo" loading="lazy" decoding="async" onerror="this.src='/img/logo.png'">
        </div>
      </div>
      <div class="staff-card-right">
        <div class="staff-country-badge">
          <img src="${flagUrl}" alt="${safeCountry}" class="staff-flag-icon" loading="lazy" decoding="async" onerror="this.style.display='none'">
          <span class="staff-country-name">${safeCountry}</span>
        </div>
        <div class="staff-name-box">
          <h3 class="staff-name-ko">${safeNameKo}</h3>
          ${safeNameEn ? `<div class="staff-name-en">${safeNameEn}</div>` : ""}
          <span class="staff-role-badge">IGPartners 전담</span>
        </div>
        ${contactHTML}
      </div>
    `;

    fragment.appendChild(card);
  });

  container.innerHTML = "";
  container.appendChild(fragment);
}

function renderFreelanceInterpreters(list, container) {
  if (!list || list.length === 0) {
    container.innerHTML = `<div class="interpreters-empty">등록된 프리랜서 통역사가 없습니다.</div>`;
    return;
  }

  const fragment = document.createDocumentFragment();
  list.forEach((item) => {
    const card = document.createElement("div");
    card.className = "freelance-card";

    const flagUrl = sanitizeUrl(item.flag || `https://flagcdn.com/w80/${item.countryCode || "kr"}.png`, "");
    const { nameKo, nameEn } = parseInterpreterName(item);
    const safeNameKo = escapeHtml(nameKo);
    const safeNameEn = escapeHtml(nameEn);
    const safeCountry = escapeHtml(item.country || "");

    let contactHTML = "";
    if (item.phone || item.email) {
      contactHTML = `<div class="freelance-contact-row">`;
      if (item.phone) {
        const phoneTel = String(item.phone).replace(/[^0-9+]/g, "");
        contactHTML += `
          <div class="freelance-contact-item">
            <span>📞</span>
            <a href="tel:${escapeHtml(phoneTel)}" title="전화걸기">${escapeHtml(item.phone)}</a>
          </div>
        `;
      }
      if (item.email) {
        const safeEmail = escapeHtml(item.email);
        contactHTML += `
          <div class="freelance-contact-item">
            <span>✉️</span>
            <a href="mailto:${safeEmail}" title="이메일 보내기">${safeEmail}</a>
          </div>
        `;
      }
      contactHTML += `</div>`;
    }

    card.innerHTML = `
      <div class="freelance-card-left">
        <div class="freelance-flag-box">
          <img src="${flagUrl}" alt="${safeCountry}" class="freelance-flag-img" loading="lazy" decoding="async" onerror="this.style.display='none'">
        </div>
      </div>
      <div class="freelance-card-right">
        <div class="freelance-country-tag">${safeCountry}</div>
        <div class="freelance-name-box">
          <h4 class="freelance-name-ko">${safeNameKo}</h4>
          ${safeNameEn ? `<div class="freelance-name-en">${safeNameEn}</div>` : ""}
        </div>
        ${contactHTML}
      </div>
    `;

    fragment.appendChild(card);
  });

  container.innerHTML = "";
  container.appendChild(fragment);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", loadInterpreters);
} else {
  loadInterpreters();
}
