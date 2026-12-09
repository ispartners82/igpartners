/**
 * 프로젝트 전반에서 공통으로 사용하는 보안(XSS 방어, 해시, 엑셀 수식 방어),
 * TTL 캐시, 이미지 압축, 날짜 포맷팅, 페이지네이션, 드래그 정렬 및 솔라피 프록시 유틸리티 모듈
 */

/**
 * XSS 공격 방지를 위한 HTML 특수문자 이스케이프 함수
 * @param {*} str - 변환할 원본 문자열 또는 값
 * @returns {string} 안전하게 이스케이프된 문자열
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * href, src 등 URL 속성에 삽입될 문자열에서 위험 스킴(javascript:, vbscript:, //evil.com, data:text/html 등)과
 * 속성 탈출 문자를 차단합니다.
 * @param {string} url - 검증할 URL 또는 DataURL 문자열
 * @param {string} [fallback=""] - 안전하지 않을 때 반환할 대체 문자열
 * @returns {string} 검증 및 속성 탈출 문자가 인코딩된 안전한 URL
 */
export function sanitizeUrl(url, fallback = "") {
  if (!url) return fallback;
  // 제어문자 제거 후 앞뒤 공백 정리
  const cleaned = String(url).replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (!cleaned) return fallback;

  // 프로토콜 상대 URL(//evil.com) 및 공백 포함 스킴 우회 차단
  if (cleaned.startsWith("//")) return fallback;

  const normalized = cleaned.replace(/\s+/g, "").toLowerCase();
  const isSafeHttp = normalized.startsWith("http://") || normalized.startsWith("https://");
  const isSafeRelative =
    (cleaned.startsWith("/") && !cleaned.startsWith("//")) ||
    cleaned.startsWith("./") ||
    cleaned.startsWith("../");
  const isSafeImageDataUrl = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]+$/i.test(normalized);
  // 첨부파일 다운로드용 안전한 DataURL 허용 (실행형 HTML/SVG/JS MIME 차단)
  const isSafeFileDataUrl =
    /^data:(?:(?:application\/(?:pdf|msword|rtf|hwp|x-hwp|hwpx|x-hwpx|docx|x-docx|xlsx|x-xlsx|pptx|x-pptx|x-ole-storage|haansoft[a-z0-9.+-]+|zip|x-zip-compressed|x-7z-compressed|x-rar-compressed|gzip|x-gzip|octet-stream|vnd\.[a-z0-9.+-]+)|text\/(?:plain|csv))(?:;charset=[a-z0-9-]+)?)?;base64,[a-z0-9+/=]+$/i.test(
      normalized
    );

  if (isSafeHttp || isSafeRelative || isSafeImageDataUrl || isSafeFileDataUrl) {
    // HTML 속성 탈출 및 태그 주입 방지를 위해 위험 문자를 퍼센트 인코딩
    return cleaned
      .replace(/"/g, "%22")
      .replace(/'/g, "%27")
      .replace(/</g, "%3C")
      .replace(/>/g, "%3E");
  }
  return fallback;
}

/**
 * 인라인 style 속성 문자열에서 허용된 안전한 시각 속성만 선별하여 반환합니다.
 * position/z-index 기반 피싱 오버레이와 url()/expression() 기반 스크립트·추적을 차단합니다.
 * @param {string} rawStyle - 원본 style 문자열
 * @returns {string} 정화된 style 문자열
 */
function sanitizeInlineStyle(rawStyle) {
  if (!rawStyle) return "";
  const allowedProps = new Set([
    "color",
    "background-color",
    "font-size",
    "font-weight",
    "font-style",
    "font-family",
    "text-decoration",
    "text-align",
    "line-height",
    "margin",
    "margin-top",
    "margin-bottom",
    "margin-left",
    "margin-right",
    "padding",
    "width",
    "max-width",
    "height",
    "max-height",
    "border",
    "border-radius",
    "display"
  ]);

  const safeDeclarations = [];
  String(rawStyle)
    .split(";")
    .forEach((decl) => {
      const colonIdx = decl.indexOf(":");
      if (colonIdx === -1) return;
      const prop = decl.slice(0, colonIdx).trim().toLowerCase();
      const val = decl.slice(colonIdx + 1).trim();
      if (!allowedProps.has(prop) || !val) return;
      // 위험 함수 및 외부 리소스 참조 차단
      if (/url\s*\(|expression\s*\(|javascript:|vbscript:|behavior\s*:|@import/i.test(val)) {
        return;
      }
      // display 속성에서 테이블/오버레이 악용 방지
      if (prop === "display" && !/^(block|inline|inline-block|flex|none)$/i.test(val)) {
        return;
      }
      safeDeclarations.push(`${prop}: ${val}`);
    });

  return safeDeclarations.join("; ");
}

/**
 * 커뮤니티 리치 에디터 HTML(contentHtml) 렌더링 전 화이트리스트 기반으로 위험 요소를 제거합니다.
 * @param {string} rawHtml - DB에서 불러온 HTML 본문
 * @returns {string} XSS 및 피싱 오버레이 요소가 제거된 안전한 HTML 문자열
 */
export function sanitizeRichHtml(rawHtml) {
  if (!rawHtml) return "";

  const parser = new DOMParser();
  const parsedDoc = parser.parseFromString(String(rawHtml), "text/html");

  // 에디터 전용 삭제(X) 버튼 잔여물 선제 제거
  parsedDoc.body
    .querySelectorAll('.btn-inline-img-remove, button[title="사진 삭제"], .editor-inline-image-wrap button')
    .forEach((btn) => btn.remove());

  // 화이트리스트 허용 태그 목록 (script, template, iframe, form, input, button, svg 등 원천 차단)
  const allowedTags = new Set([
    "P", "BR", "DIV", "SPAN", "STRONG", "B", "EM", "I", "U", "S", "STRIKE",
    "H1", "H2", "H3", "H4", "H5", "H6",
    "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "CODE", "HR",
    "A", "IMG", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "FIGURE", "FIGCAPTION"
  ]);

  // 화이트리스트 허용 속성 (contenteditable 제외)
  const allowedAttrs = new Set(["class", "style", "src", "href", "alt", "title", "target", "rel", "colspan", "rowspan"]);

  // 내용을 포함해 완전히 제거해야 하는 실행형/메타 태그
  const dropWithContentTags = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "TEMPLATE", "SVG", "MATH", "NOSCRIPT"]);

  const walkAndSanitize = (node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tagName = node.tagName.toUpperCase();
    if (dropWithContentTags.has(tagName)) {
      node.remove();
      return;
    }

    if (!allowedTags.has(tagName)) {
      // 허용되지 않은 비위험 래퍼 태그는 자식 텍스트만 보존하고 태그 제거
      const parent = node.parentNode;
      if (parent) {
        while (node.firstChild) {
          parent.insertBefore(node.firstChild, node);
        }
        node.remove();
      }
      return;
    }

    Array.from(node.attributes).forEach((attr) => {
      const attrName = attr.name.toLowerCase();
      if (attrName.startsWith("on") || !allowedAttrs.has(attrName)) {
        node.removeAttribute(attr.name);
        return;
      }

      if (attrName === "src" || attrName === "href") {
        const safe = sanitizeUrl(attr.value, "");
        if (!safe) {
          node.removeAttribute(attr.name);
        } else {
          node.setAttribute(attr.name, safe);
          if (attrName === "href" && tagName === "A") {
            node.setAttribute("rel", "noopener noreferrer");
            if (node.getAttribute("target") === "_blank") {
              node.setAttribute("target", "_blank");
            } else {
              node.removeAttribute("target");
            }
          }
        }
      } else if (attrName === "style") {
        const safeStyle = sanitizeInlineStyle(attr.value);
        if (safeStyle) {
          node.setAttribute("style", safeStyle);
        } else {
          node.removeAttribute("style");
        }
      }
    });

    // 자식 노드는 스냅샷 배열로 순회하여 DOM 변경 시 누락 방지
    Array.from(node.children).forEach(walkAndSanitize);
  };

  Array.from(parsedDoc.body.children).forEach(walkAndSanitize);
  return parsedDoc.body.innerHTML;
}

/**
 * Excel / CSV 내보내기 시 수식 인젝션(Formula Injection)을 방지하는 셀 값 정제 함수
 * =, +, -, @, 탭, 개행으로 시작하는 문자열 앞에 작은따옴표(')를 붙여 수식 실행을 차단합니다.
 * @param {*} val - 셀에 기록할 원본 값
 * @returns {string} 안전하게 이스케이프된 문자열
 */
export function sanitizeExcelCell(val) {
  if (val === null || val === undefined) return "";
  const str = String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

/**
 * Web Crypto API 기반 단방향 SHA-256 해시(소문자 16진수) 생성 함수
 * 아이디 찾기 및 이름 검증 매핑 키 생성에 사용합니다.
 * @param {string} text - 해시 대상 원문 문자열
 * @returns {Promise<string>} 64자리 SHA-256 16진수 문자열
 */
export async function sha256Hex(text) {
  const normalized = String(text || "");
  if (typeof window !== "undefined" && window.crypto && window.crypto.subtle) {
    const data = new TextEncoder().encode(normalized);
    const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  // 비-HTTPS 로컬 개발 환경 폴백(운영 HTTPS 환경에서는 항상 Web Crypto 사용)
  let h1 = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    h1 ^= normalized.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return "fallback_" + (h1 >>> 0).toString(16).padStart(8, "0");
}

/**
 * TTL(만료 시간) 기반 localStorage 안전 조회 헬퍼 (Firestore 불필요 읽기 절감용)
 * @param {string} key - 스토리지 키
 * @param {number} [ttlMs=300000] - 유효 시간(밀리초, 기본 5분)
 * @returns {{ data: *, isFresh: boolean } | null} 캐시 데이터와 신선도 여부
 */
export function getTtlCache(key, ttlMs = 300000) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "ts" in parsed && "data" in parsed) {
      return {
        data: parsed.data,
        isFresh: Date.now() - Number(parsed.ts || 0) < ttlMs
      };
    }
    // 구형 포맷(배열 등 직접 저장) 하위 호환: 즉시 렌더하되 백그라운드 갱신 유도
    return { data: parsed, isFresh: false };
  } catch {
    return null;
  }
}

/**
 * TTL 메타데이터를 포함하여 localStorage에 안전하게 저장하는 헬퍼
 * @param {string} key - 스토리지 키
 * @param {*} data - 저장할 직렬화 가능 데이터
 */
export function setTtlCache(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    // 용량 초과 또는 프라이빗 모드 차단 시 조용히 무시
  }
}

/**
 * 이미지 파일(File/Blob) 또는 DataURL을 Canvas로 리사이징 및 JPEG 압축하는 통합 유틸리티
 * @param {File|Blob|string} inputData - 원본 이미지 파일 또는 DataURL
 * @param {Object} [options] - 압축 설정 옵션
 * @returns {Promise<string>} 압축된 JPEG DataURL
 */
export function compressImageFile(inputData, options = {}) {
  const {
    maxDimension = 900,
    quality = 0.75,
    targetWidth = 0,
    targetHeight = 0,
    portraitTopCrop = false
  } = options;

  return new Promise((resolve, reject) => {
    const processDataUrl = (dataUrl) => {
      if (!dataUrl) {
        resolve("");
        return;
      }

      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");

        if (targetWidth > 0 && targetHeight > 0) {
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";

          const targetRatio = targetWidth / targetHeight;
          const imgRatio = img.width / img.height;
          let srcX = 0;
          let srcY = 0;
          let srcW = img.width;
          let srcH = img.height;

          if (imgRatio > targetRatio) {
            srcW = img.height * targetRatio;
            srcX = (img.width - srcW) / 2;
          } else {
            srcH = img.width / targetRatio;
            srcY = portraitTopCrop ? Math.max(0, (img.height - srcH) * 0.15) : (img.height - srcH) / 2;
          }

          ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, targetWidth, targetHeight);
        } else {
          let width = img.width;
          let height = img.height;
          if (width > maxDimension || height > maxDimension) {
            if (width > height) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            } else {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }
          canvas.width = width;
          canvas.height = height;
          ctx.drawImage(img, 0, 0, width, height);
        }

        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => reject(new Error("이미지를 불러오는 데 실패했습니다."));
      img.src = dataUrl;
    };

    if (typeof inputData === "string") {
      processDataUrl(inputData);
    } else if (inputData instanceof Blob) {
      const reader = new FileReader();
      reader.onload = (e) => processDataUrl(e.target.result);
      reader.onerror = () => reject(new Error("파일 읽기에 실패했습니다."));
      reader.readAsDataURL(inputData);
    } else {
      resolve("");
    }
  });
}

/**
 * Firestore Timestamp, {seconds}, ISO 문자열, Date 객체를 한국어 날짜 문자열로 안전 변환합니다.
 * @param {*} dateVal - 변환 대상 날짜 값
 * @param {Intl.DateTimeFormatOptions} [formatOptions] - toLocaleString / toLocaleDateString 옵션
 * @param {boolean} [dateOnly=false] - 날짜만 출력할지 여부
 * @returns {string} 포맷팅된 날짜 문자열 (실패 시 "-")
 */
export function formatFirestoreDate(dateVal, formatOptions = null, dateOnly = false) {
  if (dateVal === null || dateVal === undefined || dateVal === "") return "-";
  let jsDate = null;

  if (typeof dateVal.toDate === "function") {
    jsDate = dateVal.toDate();
  } else if (typeof dateVal === "object" && typeof dateVal.seconds === "number") {
    jsDate = new Date(dateVal.seconds * 1000);
  } else {
    jsDate = new Date(dateVal);
  }

  if (!jsDate || isNaN(jsDate.getTime())) return "-";
  if (dateOnly) {
    return jsDate.toLocaleDateString("ko-KR", formatOptions || { year: "numeric", month: "short", day: "numeric" });
  }
  return jsDate.toLocaleString("ko-KR", formatOptions || undefined);
}

/**
 * 테이블 공용 페이지네이션 컨트롤러를 렌더링합니다.
 * @param {HTMLElement} container - 페이지네이션이 렌더링될 컨테이너 요소
 * @param {Object} params - 페이지네이션 설정값
 */
export function renderPaginationControls(
  container,
  { totalItems, itemsPerPage, currentPage, infoPrefix = "전체", unitLabel = "명", onPageChange }
) {
  if (!container) return;
  const safePerPage = Math.max(1, Number(itemsPerPage) || 10);
  if (totalItems <= 0) {
    container.innerHTML = "";
    return;
  }

  const totalPages = Math.ceil(totalItems / safePerPage) || 1;
  const safePage = Math.min(Math.max(1, Number(currentPage) || 1), totalPages);
  let startPage = Math.max(1, safePage - 2);
  const endPage = Math.min(totalPages, startPage + 4);
  if (endPage - startPage < 4) {
    startPage = Math.max(1, endPage - 4);
  }

  let html = `
    <div class="admin-pagination-info">
      ${escapeHtml(infoPrefix)} <strong>${totalItems}</strong>${escapeHtml(unitLabel)} (페이지 <strong>${safePage}</strong> / ${totalPages})
    </div>
    <div class="admin-pagination">
      <button type="button" class="admin-page-btn btn-first" ${safePage <= 1 ? "disabled" : ""} title="첫 페이지">«</button>
      <button type="button" class="admin-page-btn btn-prev" ${safePage <= 1 ? "disabled" : ""} title="이전 페이지">‹</button>
  `;

  for (let p = startPage; p <= endPage; p++) {
    html += `<button type="button" class="admin-page-btn btn-num ${p === safePage ? "active" : ""}" data-page="${p}">${p}</button>`;
  }

  html += `
      <button type="button" class="admin-page-btn btn-next" ${safePage >= totalPages ? "disabled" : ""} title="다음 페이지">›</button>
      <button type="button" class="admin-page-btn btn-last" ${safePage >= totalPages ? "disabled" : ""} title="마지막 페이지">»</button>
    </div>
  `;

  container.innerHTML = html;

  const btnFirst = container.querySelector(".btn-first");
  const btnPrev = container.querySelector(".btn-prev");
  const btnNext = container.querySelector(".btn-next");
  const btnLast = container.querySelector(".btn-last");

  if (btnFirst && !btnFirst.disabled) btnFirst.addEventListener("click", () => onPageChange(1));
  if (btnPrev && !btnPrev.disabled) btnPrev.addEventListener("click", () => onPageChange(Math.max(1, safePage - 1)));
  if (btnNext && !btnNext.disabled) btnNext.addEventListener("click", () => onPageChange(Math.min(totalPages, safePage + 1)));
  if (btnLast && !btnLast.disabled) btnLast.addEventListener("click", () => onPageChange(totalPages));

  container.querySelectorAll(".btn-num").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetPage = parseInt(btn.getAttribute("data-page"), 10);
      if (targetPage && targetPage !== safePage) {
        onPageChange(targetPage);
      }
    });
  });
}

/**
 * 테이블 행(`tr`)의 HTML5 드래그 앤 드롭 순서 변경 및 콜백 실행을 공통으로 바인딩합니다.
 * @param {HTMLElement} tbodyEl - 대상 tbody 요소
 * @param {Object} options - 행 클래스, 순번 셀렉터 및 순서 변경 콜백
 */
export function initTableDragReorder(tbodyEl, { rowClass, orderNumSelector, onReorder }) {
  if (!tbodyEl || tbodyEl.dataset.dragReorderBound === "true") return;
  tbodyEl.dataset.dragReorderBound = "true";

  let draggedRow = null;

  tbodyEl.addEventListener("dragstart", (e) => {
    const targetEl = e.target instanceof Element ? e.target : null;
    if (!targetEl) return;
    if (targetEl.closest("button, a, input, select, textarea")) {
      e.preventDefault();
      return;
    }
    const row = targetEl.closest(`.${rowClass}`);
    if (!row) return;

    draggedRow = row;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", row.getAttribute("data-id") || "");
    setTimeout(() => {
      if (draggedRow) draggedRow.classList.add("dragging");
    }, 0);
  });

  tbodyEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!draggedRow) return;

    const targetEl = e.target instanceof Element ? e.target : null;
    if (!targetEl) return;
    const targetRow = targetEl.closest(`.${rowClass}`);
    if (!targetRow || targetRow === draggedRow) return;

    const rect = targetRow.getBoundingClientRect();
    const isAfter = (e.clientY - rect.top) / (rect.bottom - rect.top) > 0.5;
    tbodyEl.insertBefore(draggedRow, isAfter ? targetRow.nextSibling : targetRow);
  });

  tbodyEl.addEventListener("dragend", async () => {
    if (!draggedRow) return;
    draggedRow.classList.remove("dragging");
    draggedRow = null;

    const rows = tbodyEl.querySelectorAll(`.${rowClass}`);
    if (!rows || rows.length === 0) return;

    const reorderPayload = [];
    let hasChanges = false;

    rows.forEach((row, index) => {
      const id = row.getAttribute("data-id");
      const oldOrder = parseInt(row.getAttribute("data-order") || "0", 10);
      const newOrder = index + 1;

      const orderNumEl = row.querySelector(orderNumSelector);
      if (orderNumEl) orderNumEl.textContent = newOrder;
      if (oldOrder !== newOrder) hasChanges = true;

      row.setAttribute("data-order", newOrder);
      reorderPayload.push({ id, order: oldOrder, newOrder });
    });

    if (hasChanges && typeof onReorder === "function") {
      await onReorder(reorderPayload, rows.length);
    }
  });
}

/**
 * Cloudflare Workers 프록시 서버를 통해 Solapi 메시지(알림톡/SMS/LMS)를 안전하게 발송하는 공용 헬퍼
 * 클라이언트 코드에 Solapi API Key/Secret을 노출하지 않고 Firebase ID Token으로 인증합니다.
 * @param {string} proxyUrl - 배포된 Cloudflare Workers 프록시 URL
 * @param {Object} authInstance - Firebase Auth 인스턴스
 * @param {Object} payload - { mode: 'send' | 'send-many', message?, messages? }
 * @returns {Promise<{ ok: boolean, status: number, data: Object, error?: string }>}
 */
export async function sendViaSolapiProxy(proxyUrl, authInstance, payload) {
  if (!proxyUrl) {
    return {
      ok: false,
      status: 0,
      data: {},
      error: "솔라피 보안 프록시 URL(SOLAPI_PROXY_URL)이 아직 설정되지 않았습니다. workers/solapi-proxy.js를 Cloudflare Workers에 배포 후 URL을 입력해 주세요."
    };
  }

  const currentUser = authInstance && authInstance.currentUser;
  if (!currentUser) {
    return { ok: false, status: 401, data: {}, error: "로그인 인증이 필요합니다." };
  }

  try {
    const idToken = await currentUser.getIdToken();
    const res = await fetch(proxyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify(payload)
    });

    const resData = await res.json().catch(() => ({}));
    const statusCode = String(resData.statusCode || "");
    const hasCarrierFail = statusCode.startsWith("3") || statusCode.startsWith("4") || resData.errorCode;

    if (!res.ok || hasCarrierFail) {
      return {
        ok: false,
        status: res.status,
        data: resData,
        error: resData.errorMessage || resData.error || resData.message || `HTTP ${res.status}`
      };
    }

    return { ok: true, status: res.status, data: resData };
  } catch (err) {
    return { ok: false, status: 0, data: {}, error: err.message || "네트워크 오류" };
  }
}

/**
 * 예약 통역요청 여부('네' / '아니오')를 테이블 셀용 배지 HTML로 변환하는 공용 헬퍼
 * @param {string} val - 저장된 통역요청 값 ('네', '아니오' 등)
 * @returns {string} 안전하게 이스케이프된 배지 HTML 또는 '-'
 */
export function formatInterpretationBadge(val) {
  const raw = String(val || "").trim();
  if (raw === "네") {
    return `<span class="badge badge-interp-yes">네</span>`;
  }
  if (raw === "아니오") {
    return `<span class="badge badge-interp-no">아니오</span>`;
  }
  return raw ? escapeHtml(raw) : "-";
}
