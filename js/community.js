/**
 * IGPartners 커뮤니티 전용 마스터 JavaScript 모듈
 * - 대용량 본문/첨부파일 서브컬렉션 분리(detail/body)로 목록 로딩 대역폭 최적화
 * - 비밀글/권한 검증, XSS 방어, 중복 제출 방지 및 조회수 원자적 증분(increment) 적용
 */

import { auth, db } from "./firebase-db.js?v=261209_7";
import { escapeHtml, sanitizeUrl, sanitizeRichHtml, compressImageFile } from "./common-utils.js?v=261209_7";
import { DEFAULT_AVAILABLE_ROLES } from "./lang-config.js?v=261209_7";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { collection, query, limit, orderBy, addDoc, getDocs, doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, serverTimestamp, increment } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// 중복 제출 방지 및 구형 비밀글 자동 이전 1회 실행 플래그
let isSubmittingPost = false;
let isSubmittingComment = false;
let hasRunSecretMigration = false;

// 기본 회원 등급 목록은 공통 설정 모듈(lang-config.js)에서 가져오고 Firestore roles 컬렉션과 동기화
let availableRoles = DEFAULT_AVAILABLE_ROLES.map(r => ({ ...r }));

// 전체 등급 및 관리자 등급 키 헬퍼 배열
const ALL_ROLE_KEYS = availableRoles.map(r => r.key);
const ADMIN_ROLE_KEYS = ["super_admin", "admin", "admin_user"];

// 작성자 UID별 최신 회원 등급(role) 캐시 키 및 메모리 캐시 (세션 스토리지 연동으로 페이지 재진입 시 중복 Firestore 읽기 차단)
const AUTHOR_ROLE_CACHE_STORAGE_KEY = "community_author_roles_cache_v1";
const COMMUNITY_POSTS_CACHE_KEY = "community_cached_posts_v1";

const authorProfileRoleCache = new Map();
try {
  const savedRolesRaw = sessionStorage.getItem(AUTHOR_ROLE_CACHE_STORAGE_KEY);
  if (savedRolesRaw) {
    const parsedRoles = JSON.parse(savedRolesRaw);
    if (parsedRoles && typeof parsedRoles === "object") {
      Object.entries(parsedRoles).forEach(([uid, role]) => {
        if (uid) authorProfileRoleCache.set(uid, String(role || ""));
      });
    }
  }
} catch (e) { }

/**
 * 메모리에 축적된 작성자 등급 캐시를 sessionStorage에 동기화하여 페이지 이동 후에도 재사용할 수 있도록 저장
 */
function persistAuthorRoleCache() {
  try {
    const serialized = {};
    authorProfileRoleCache.forEach((role, uid) => {
      serialized[uid] = role;
    });
    sessionStorage.setItem(AUTHOR_ROLE_CACHE_STORAGE_KEY, JSON.stringify(serialized));
  } catch (e) { }
}

/**
 * 로컬 스토리지에 캐시된 경량 게시글 목록(SWR)을 불러와 0ms 즉시 렌더링에 사용
 * @returns {Array<Object>} 캐시된 경량 게시글 배열 (없거나 손상된 경우 빈 배열)
 */
function loadCachedCommunityPosts() {
  try {
    const raw = localStorage.getItem(COMMUNITY_POSTS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return [];
    return parsed.map((item) => ({
      ...item,
      photos: Array.isArray(item.photos) ? item.photos : [],
      files: Array.isArray(item.files) ? item.files : [],
      photoCount: typeof item.photoCount === "number" ? item.photoCount : 0,
      fileCount: typeof item.fileCount === "number" ? item.fileCount : 0,
      isCacheOnly: true
    }));
  } catch (e) {
    return [];
  }
}

/**
 * 게시글 목록에서 대용량 본문(contentHtml) 및 첨부 Base64 데이터를 제외한 경량 메타데이터만 추출해 로컬 스토리지에 저장
 * @param {Array<Object>} posts - 최신 Firestore 게시글 목록 배열
 */
function saveCachedCommunityPosts(posts) {
  if (!Array.isArray(posts)) return;
  try {
    const lightweight = posts.slice(0, 50).map((p) => ({
      id: p.id || "",
      no: p.no || 0,
      board: p.board || "notice",
      prefix: p.prefix || "일반",
      title: p.title || "제목 없음",
      // 비밀글은 로컬 캐시에도 본문 요약을 저장하지 않음
      content: p.isSecret ? "" : (typeof p.content === "string" ? p.content.slice(0, 180) : ""),
      authorUid: p.authorUid || "",
      rawIsSecret: p.rawIsSecret === true,
      isSecret: p.isSecret === true,
      hasDetailSubdoc: p.hasDetailSubdoc === true,
      isNotice: p.isNotice === true,
      commentCount: typeof p.commentCount === "number" ? p.commentCount : 0,
      photoCount: Array.isArray(p.photos) && p.photos.length > 0 ? p.photos.length : (p.photoCount || 0),
      fileCount: Array.isArray(p.files) && p.files.length > 0 ? p.files.length : (p.fileCount || 0),
      isNew: p.isNew === true,
      authorName: p.authorName || "회원",
      savedAuthorRole: p.savedAuthorRole || "",
      authorRoleKey: p.authorRoleKey || "",
      authorRole: p.authorRole || "U",
      date: p.date || "",
      views: p.views || "1",
      rawViews: typeof p.rawViews === "number" ? p.rawViews : parseInt(p.views || "1", 10),
      timestampMs: p.timestampMs || 0
    }));
    localStorage.setItem(COMMUNITY_POSTS_CACHE_KEY, JSON.stringify(lightweight));
  } catch (e) {
    console.warn("[Community] 경량 게시글 목록 캐시 저장 실패:", e);
  }
}

/**
 * 브라우저 캐시가 전혀 없는 최초 방문 시 빈 화면(0개의 글) 대신 다크 테마 스켈레톤 로딩 행을 렌더링
 */
function renderCommunityLoadingSkeleton() {
  const tbody = document.getElementById("cafe-post-tbody");
  const totalCountEl = document.getElementById("total-count-display");
  if (totalCountEl) totalCountEl.textContent = "불러오는 중...";
  if (!tbody) return;

  const skeletonRows = Array.from({ length: 6 }, () => `
    <tr class="cafe-skeleton-row" aria-hidden="true">
      <td class="cafe-col-no"><span class="cafe-skeleton-bar skeleton-no"></span></td>
      <td class="cafe-col-title"><span class="cafe-skeleton-bar skeleton-title"></span></td>
      <td class="cafe-col-author"><span class="cafe-skeleton-bar skeleton-author"></span></td>
      <td class="cafe-col-date"><span class="cafe-skeleton-bar skeleton-date"></span></td>
      <td class="cafe-col-views"><span class="cafe-skeleton-bar skeleton-views"></span></td>
    </tr>
  `).join("");
  tbody.innerHTML = skeletonRows;
}

/**
 * 3가지 관리자 등급(super_admin, admin, admin_user)에 해당하는 경우 공식 등급명을 반환하는 헬퍼
 * @param {string} roleKey - 사용자 등급 키
 * @returns {string} 관리자 등급명이면 라벨 문자열, 아니면 빈 문자열
 */
function getAdminRoleDisplayLabel(roleKey) {
  const normalized = String(roleKey || "").trim().toLowerCase();
  if (!ADMIN_ROLE_KEYS.includes(normalized)) return "";

  const matched = availableRoles.find(r => String(r.key || "").toLowerCase() === normalized);
  if (matched && matched.label) return matched.label;

  const defaultMeta = DEFAULT_AVAILABLE_ROLES.find(r => r.key === normalized);
  return defaultMeta ? defaultMeta.label : "";
}

/**
 * 등급 표기 텍스트(공백 유무 무관)가 3가지 관리자 등급에 해당할 때 공식 등급 키를 역추적하는 헬퍼
 * - 구형 게시글/댓글 데이터에 authorUid 또는 role 키가 누락된 경우 보조 판별용으로 사용합니다.
 * @param {string} labelText - 등급 표기명 또는 작성자명 문자열
 * @returns {string} 매칭되는 관리자 등급 키(super_admin, admin, admin_user) 또는 빈 문자열
 */
function findAdminRoleKeyByText(labelText) {
  const compact = String(labelText || "").replace(/\s+/g, "").toLowerCase();
  if (!compact) return "";

  for (const roleKey of ADMIN_ROLE_KEYS) {
    const label = getAdminRoleDisplayLabel(roleKey);
    if (label && label.replace(/\s+/g, "").toLowerCase() === compact) {
      return roleKey;
    }
  }

  if (compact === "최고관리자") return "super_admin";
  if (compact === "일반관리자") return "admin";
  if (compact === "관리자") return "admin_user";
  return "";
}

/**
 * 게시글/댓글 작성자의 표시명과 우측 등급 배지 노출 여부를 공통 계산하는 내부 헬퍼
 * - 3가지 관리자 등급(최고 관리자, 일반 관리자, 관리자)이면 실명 대신 등급명만 표출하고 우측 배지를 숨깁니다.
 * @param {Object} item - 게시글 또는 댓글 데이터 객체
 * @param {string} fallbackBadgeText - 일반 등급일 때 사용할 기본 우측 배지 텍스트
 * @returns {{ displayName: string, showRoleBadge: boolean, roleBadgeText: string, isAdminRole: boolean }}
 */
function resolveAuthorDisplayCommon(item, fallbackBadgeText) {
  if (!item) {
    return {
      displayName: "회원",
      showRoleBadge: Boolean(fallbackBadgeText),
      roleBadgeText: fallbackBadgeText || "",
      isAdminRole: false
    };
  }

  const cachedRole = item.authorUid ? (authorProfileRoleCache.get(item.authorUid) || "") : "";
  const rawSavedRole = String(item.authorRoleKey || item.savedAuthorRole || item.authorRole || "").trim().toLowerCase();
  const normalizedSavedRole = rawSavedRole && rawSavedRole !== "u" ? rawSavedRole : "";
  let effectiveRoleKey = cachedRole || normalizedSavedRole;

  // UID 및 등급 키가 없는 구형 데이터는 저장된 등급 라벨 또는 구형 관리자 이름에서 3대 관리자 등급을 보조 판별
  if (!effectiveRoleKey) {
    effectiveRoleKey = findAdminRoleKeyByText(item.authorRoleLabel);
  }
  if (!effectiveRoleKey && !item.authorUid) {
    const legacyNameRole = findAdminRoleKeyByText(item.authorName);
    if (legacyNameRole === "super_admin" || legacyNameRole === "admin") {
      effectiveRoleKey = legacyNameRole;
    }
  }

  const adminLabel = getAdminRoleDisplayLabel(effectiveRoleKey);
  if (adminLabel) {
    return {
      displayName: adminLabel,
      showRoleBadge: false,
      roleBadgeText: "",
      isAdminRole: true
    };
  }

  const rawName = String(item.authorName || "회원").trim();
  return {
    displayName: rawName || "회원",
    showRoleBadge: Boolean(fallbackBadgeText),
    roleBadgeText: fallbackBadgeText || "",
    isAdminRole: false
  };
}

/**
 * 게시글 작성자의 게시판/상세보기 표시명과 우측 등급 배지('U') 노출 여부를 계산하는 헬퍼
 * - 3가지 관리자 등급(최고 관리자, 일반 관리자, 관리자)에 해당하면 실명 대신 등급명만 표출합니다.
 * @param {Object} post - 게시글 데이터 객체
 * @returns {{ displayName: string, showRoleBadge: boolean, roleBadgeText: string, isAdminRole: boolean }}
 */
function resolvePostAuthorDisplay(post) {
  return resolveAuthorDisplayCommon(post, "U");
}

/**
 * 댓글/대댓글 작성자의 표시명과 우측 등급 배지 노출 여부를 계산하는 헬퍼
 * - 3가지 관리자 등급(최고 관리자, 일반 관리자, 관리자)이면 실명 대신 등급명만 표시하고 우측 등급 배지를 숨깁니다.
 * @param {Object} comment - 댓글 데이터 객체
 * @returns {{ displayName: string, showRoleBadge: boolean, roleBadgeText: string, isAdminRole: boolean }}
 */
function resolveCommentAuthorDisplay(comment) {
  if (!comment) {
    return { displayName: "회원", showRoleBadge: false, roleBadgeText: "", isAdminRole: false };
  }

  const rawRole = String(comment.authorRole || "").trim();
  const fallbackBadge = comment.authorRoleLabel || (rawRole && rawRole.toUpperCase() !== "U" ? rawRole : "");
  return resolveAuthorDisplayCommon(comment, fallbackBadge);
}

/**
 * 목록 내 고유 작성자 UID별로 users 컬렉션에서 회원 등급(role)을 일괄 조회해 메모리 및 세션 캐시에 동기화
 * - 이미 캐시에 존재하는 UID는 재조회하지 않아 불필요한 Firestore 읽기를 차단합니다.
 * @param {Array<Object>} items - authorUid 속성을 포함한 게시글 또는 댓글 객체 배열
 * @returns {Promise<boolean>} 새로 조회되어 캐시에 추가된 UID가 있으면 true
 */
async function ensureAuthorsRolesCached(items) {
  if (!Array.isArray(items) || items.length === 0) return false;

  const missingUids = Array.from(new Set(
    items
      .map(item => item && item.authorUid)
      .filter(uid => typeof uid === "string" && uid.trim() !== "" && !authorProfileRoleCache.has(uid))
  ));

  if (missingUids.length > 0) {
    await Promise.all(missingUids.map(async (uid) => {
      try {
        const userSnap = await getDoc(doc(db, "users", uid));
        if (userSnap.exists()) {
          const uData = userSnap.data();
          authorProfileRoleCache.set(uid, String(uData.role || "").trim().toLowerCase());
        } else {
          authorProfileRoleCache.set(uid, "");
        }
      } catch (e) {
        authorProfileRoleCache.set(uid, "");
      }
    }));
    persistAuthorRoleCache();
    return true;
  }
  return false;
}

/**
 * 불러온 게시글 목록의 고유 작성자 UID별로 users 컬렉션에서 회원 등급(role)을 일괄 조회해 동기화
 * @param {Array<Object>} posts - 게시글 객체 배열
 * @returns {Promise<boolean>} 기존 표시 등급과 달라진 항목이 있으면 true
 */
async function syncPostAuthorsRoles(posts) {
  if (!Array.isArray(posts) || posts.length === 0) return false;

  await ensureAuthorsRolesCached(posts);

  let hasRoleChanged = false;
  posts.forEach((post) => {
    const resolvedUidRole = post.authorUid ? (authorProfileRoleCache.get(post.authorUid) || "") : "";
    const nextRoleKey = resolvedUidRole || post.savedAuthorRole || "";
    if (post.authorRoleKey !== nextRoleKey) {
      post.authorRoleKey = nextRoleKey;
      hasRoleChanged = true;
    }
  });
  return hasRoleChanged;
}

// 카테고리 아이콘 기본 SVG 폴백 경로 (community.html 인라인 레지스트리가 없을 때를 대비한 안전 폴백)
const FALLBACK_SVG_ICON_PATHS = {
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  stethoscope: '<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6v0a6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  passport: '<rect width="18" height="14" x="3" y="5" rx="2"/><circle cx="9" cy="12" r="2"/><path d="M14 10h4"/><path d="M14 14h4"/>',
  briefcase: '<rect width="20" height="14" x="2" y="7" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  "file-text": '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  hospital: '<path d="M12 6v4"/><path d="M14 14h-4"/><path d="M14 18h-4"/><path d="M14 8h-4"/><path d="M18 12h2a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h2"/><path d="M18 22V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v18"/>'
};

/**
 * 카테고리 아이콘 값(신규 SVG 키 또는 기존 Firestore 이모지)을 표준 SVG 키로 정규화하는 헬퍼
 * @param {string} rawIcon - 저장된 아이콘 키 또는 레거시 이모지 문자열
 * @returns {string} 표준 SVG 아이콘 키
 */
function resolveCategoryIconKey(rawIcon) {
  if (typeof window.resolveCategoryIconKey === "function") {
    return window.resolveCategoryIconKey(rawIcon);
  }
  const key = String(rawIcon || "").trim();
  return FALLBACK_SVG_ICON_PATHS[key] ? key : "folder";
}

/**
 * 카테고리 아이콘을 통일된 선형 SVG 마크업 문자열로 렌더링하는 헬퍼
 * @param {string} rawIcon - 아이콘 키 또는 기존 이모지
 * @param {string} extraClass - 추가할 CSS 클래스명
 * @returns {string} 안전한 SVG HTML 문자열
 */
function renderCategoryIconSvg(rawIcon, extraClass = "") {
  if (typeof window.renderCategoryIconSvg === "function") {
    return window.renderCategoryIconSvg(rawIcon, extraClass);
  }
  const resolved = resolveCategoryIconKey(rawIcon);
  const cls = extraClass ? `cat-svg-icon ${extraClass}` : "cat-svg-icon";
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${FALLBACK_SVG_ICON_PATHS[resolved] || FALLBACK_SVG_ICON_PATHS.folder}</svg>`;
}

// 기본 6대 커뮤니티 카테고리 정의 - 선형 SVG 아이콘 키, readPermission(열람 권한), writeRoles(글쓰기 허용 등급 배열), description(안내 문구)
const DEFAULT_CATEGORIES = [
  { id: "notice", name: "공지사항", icon: "megaphone", description: "", isPublic: true, readPermission: "all", writeRoles: [...ADMIN_ROLE_KEYS], showCount: true, viewType: "list", isDefault: false, type: "category" },
  { id: "clinic", name: "병원정보", icon: "hospital", description: "", isPublic: true, readPermission: "all", writeRoles: [...ALL_ROLE_KEYS], showCount: true, viewType: "list", isDefault: false, type: "category" },
  { id: "insurance", name: "보험정보", icon: "shield", description: "", isPublic: true, readPermission: "all", writeRoles: [...ALL_ROLE_KEYS], showCount: true, viewType: "list", isDefault: false, type: "category" },
  { id: "visa", name: "비자정보", icon: "passport", description: "", isPublic: true, readPermission: "all", writeRoles: [...ALL_ROLE_KEYS], showCount: true, viewType: "list", isDefault: false, type: "category" },
  { id: "job", name: "구인구직", icon: "briefcase", description: "", isPublic: true, readPermission: "all", writeRoles: [...ALL_ROLE_KEYS], showCount: true, viewType: "list", isDefault: false, type: "category" },
  { id: "resume", name: "이력서업로드", icon: "file-text", description: "", isPublic: true, readPermission: "admin", writeRoles: [...ALL_ROLE_KEYS], showCount: true, viewType: "list", isDefault: false, type: "category" }
];

// SWR 로컬 스토리지 캐시 우선 로드 - 초기 렌더링 딜레이 및 깜빡임 완전 차단
let currentCategories = (function () {
  try {
    const cached = localStorage.getItem("community_cached_categories");
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) { }
  return [...DEFAULT_CATEGORIES];
})();
let editingCategories = [];
let initialCategoriesSnapshot = "";
let selectedCatIndex = 0;
window.canCommunitySetting = false;

// 전역 상태 변수 정돈
let currentBoard = "all";
let itemsPerPage = 15;
let currentPage = 1;
let hideNotice = false;
let periodFilter = "all";
let targetFilter = "all";
let keywordFilter = "";

window.rawFirestorePosts = [];
window.combinedPosts = [];
window.editingPostId = null;
window.attachedPhotos = [];
window.attachedFiles = [];
window.currentUserUid = "";
window.currentUserRole = "";

let savedEditorRange = null;

/**
 * 에디터 커서 위치 기억 유틸리티]
 */
function saveEditorSelection() {
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    savedEditorRange = sel.getRangeAt(0);
  }
}

/**
 * 에디터 본문 내 인라인 이미지 박스(.editor-inline-image-box)에 마우스 호버 전용 삭제(X) 버튼을 보장하는 헬퍼
 * - 신규 삽입 시뿐만 아니라 기존 글 수정(editPost) 진입 시에도 모든 본문 이미지가 동일하게 호버 삭제되도록 보정합니다.
 * @param {HTMLElement} editor - 글쓰기/수정 본문 contenteditable 에디터 요소
 */
function ensureEditorInlineImageControls(editor) {
  if (!editor) return;

  editor.querySelectorAll(".editor-inline-image-wrap").forEach((wrap) => {
    const imgEl = wrap.querySelector("img");
    if (!imgEl) return;

    // 이미지가 래퍼의 직계 자식이면 내부 박스(.editor-inline-image-box)로 감싸 우측 상단 버튼 위치를 이미지 영역에 맞춤
    let boxEl = wrap.querySelector(".editor-inline-image-box");
    if (!boxEl) {
      const candidateBox = imgEl.parentElement;
      if (candidateBox && candidateBox !== wrap && candidateBox.tagName === "DIV") {
        candidateBox.classList.add("editor-inline-image-box");
        boxEl = candidateBox;
      } else {
        boxEl = document.createElement("div");
        boxEl.className = "editor-inline-image-box";
        imgEl.parentNode.insertBefore(boxEl, imgEl);
        boxEl.appendChild(imgEl);
      }
    }

    // 기존 잔여 버튼 중 호버 클래스가 없는 버튼이 있다면 정리 후 단일 호버 전용 버튼 유지
    boxEl.querySelectorAll('button[title="사진 삭제"]').forEach((legacyBtn) => {
      if (!legacyBtn.classList.contains("btn-inline-img-remove")) {
        legacyBtn.remove();
      }
    });

    if (!boxEl.querySelector(".btn-inline-img-remove")) {
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn-inline-img-remove";
      removeBtn.title = "사진 삭제";
      removeBtn.setAttribute("aria-label", "사진 삭제");
      removeBtn.textContent = "✕";
      boxEl.appendChild(removeBtn);
    }
  });
}

/**
 * DB 저장용 에디터 본문 HTML에서 편집기 전용 이미지 삭제(X) 버튼을 제거해 반환하는 헬퍼
 * - 실제 화면의 에디터 DOM은 건드리지 않고 복제본에서만 버튼을 제거해 저장 실패 시에도 편집 상태를 유지합니다.
 * @param {HTMLElement} editor - 글쓰기/수정 본문 contenteditable 에디터 요소
 * @returns {string} 삭제 버튼이 제거된 순수 본문 HTML
 */
function getCleanEditorContentHtml(editor) {
  if (!editor) return "";
  const cloned = editor.cloneNode(true);
  cloned.querySelectorAll('.btn-inline-img-remove, button[title="사진 삭제"], .editor-inline-image-wrap button').forEach((btn) => {
    btn.remove();
  });
  return cloned.innerHTML;
}

/**
 * 네이버 카페 스마트 에디터 스타일 - 커서 위치에 대형 사진 즉시 자동 삽입 모듈
 */
function insertImageAtCursor(imgDataUrl, fileName) {
  const editor = document.getElementById("write-content-editor");
  if (!editor) return;

  editor.focus();

  const imgWrap = document.createElement("div");
  imgWrap.className = "editor-inline-image-wrap";
  imgWrap.contentEditable = "false";
  imgWrap.style.margin = "1.25rem 0";
  imgWrap.style.textAlign = "center";
  imgWrap.style.userSelect = "none";
  imgWrap.innerHTML = `
    <div class="editor-inline-image-box">
      <img src="${escapeHtml(sanitizeUrl(imgDataUrl, ''))}" style="max-width: 100%; max-height: 600px; object-fit: contain; display: block;" alt="${escapeHtml(fileName)}">
      <button type="button" class="btn-inline-img-remove" title="사진 삭제" aria-label="사진 삭제">✕</button>
    </div>
  `;

  const blankPara = document.createElement("p");
  blankPara.innerHTML = "<br>";

  const sel = window.getSelection();
  if (savedEditorRange && editor.contains(savedEditorRange.commonAncestorContainer)) {
    sel.removeAllRanges();
    sel.addRange(savedEditorRange);

    savedEditorRange.deleteContents();
    savedEditorRange.insertNode(blankPara);
    savedEditorRange.insertNode(imgWrap);

    const newRange = document.createRange();
    newRange.setStartAfter(blankPara);
    newRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(newRange);
  } else {
    editor.appendChild(imgWrap);
    editor.appendChild(blankPara);
  }

  savedEditorRange = null;
}

window.insertImageAtCursor = insertImageAtCursor;

/**
 * 이미지 자동 리사이징 & 고효율 압축 래퍼 - 공통 유틸리티(compressImageFile)에 위임하고 기존 Promise/Callback 호환성 유지
 */
function compressImage(inputData, maxDimension = 900, quality = 0.72, callback = null) {
  return compressImageFile(inputData, { maxDimension, quality, outputType: "image/jpeg" })
    .then((result) => {
      if (typeof callback === "function") {
        try {
          callback(result);
        } catch (cbErr) {
          console.warn("압축 콜백 실행 오류:", cbErr);
        }
      }
      return result;
    });
}

window.compressImage = compressImage;

/**
 * DOM 로드 완료 및 지연 로딩 시점 감지 커뮤니티 메인 초기화 엔진
 */
function initCommunityPage() {
  const mainContent = document.getElementById("community-main-content");
  if (mainContent) mainContent.style.display = "grid";

  // 세션 인증 캐시를 즉시 읽어 사이드바 프로필 선표출
  try {
    const rawUserCache = sessionStorage.getItem("auth_user_cache");
    if (rawUserCache) {
      const uCache = JSON.parse(rawUserCache);
      const photoEl = document.getElementById("sidebar-user-photo");
      const nameEl = document.getElementById("sidebar-user-name");
      const badgeEl = document.getElementById("sidebar-user-badge");
      const btnSidebarSetting = document.getElementById("btn-sidebar-setting");

      if (uCache.displayName && nameEl) nameEl.textContent = uCache.displayName;
      if (uCache.photoURL && photoEl) photoEl.src = sanitizeUrl(uCache.photoURL, "https://lh3.googleusercontent.com/a/default-user=s96-c");

      if (uCache.uid) {
        window.currentUserUid = uCache.uid;
        const cachedRole = sessionStorage.getItem(`user_role_cache_${uCache.uid}`);
        if (cachedRole) {
          window.currentUserRole = cachedRole;
          let userTier = "일반회원";
          let canSetting = false;
          if (cachedRole === "super_admin") {
            userTier = "최고관리자";
            canSetting = true;
          } else if (cachedRole === "admin") {
            userTier = "관리자";
          } else if (cachedRole === "partner") {
            userTier = "협력사";
          }
          if (badgeEl) badgeEl.textContent = userTier;
          if (btnSidebarSetting && canSetting) {
            btnSidebarSetting.style.display = "inline-flex";
            window.canCommunitySetting = true;
          }
        }
      }
    }
  } catch (e) {
    console.warn("[Community] 프로필 캐시 즉시 동기화 예외:", e);
  }

  // SWR 패턴: 초기 사이드바 메뉴와 글쓰기 드롭다운 1회만 렌더링
  renderSidebarMenu();
  renderWriteBoardSelect();

  const cachedPosts = loadCachedCommunityPosts();
  if (cachedPosts.length > 0) {
    window.rawFirestorePosts = cachedPosts;
    window.combinedPosts = [...cachedPosts];
    renderCommunityTable();
  } else {
    // 캐시가 없는 최초 방문 시에는 빈 화면(0개의 글) 대신 스켈레톤 로딩 UI 표시
    renderCommunityLoadingSkeleton();
  }

  // 1. 카테고리 설정 최신 동기화
  loadCommunityCategories();

  // 2. 게시글 목록 백그라운드 최신 동기화 (새 글 및 수정사항 자동 반영)
  fetchCommunityPosts();

  // 3. Auth 로그인 세션 수신 - 비로그인 시에도 커뮤니티 목록 및 글 열람은 상시 허용
  onAuthStateChanged(auth, async (user) => {
    const photoEl = document.getElementById("sidebar-user-photo");
    const nameEl = document.getElementById("sidebar-user-name");
    const badgeEl = document.getElementById("sidebar-user-badge");
    const btnSidebarSetting = document.getElementById("btn-sidebar-setting");

    if (user) {
      window.currentUserUid = user.uid;
      window.currentUserRole = "user";

      if (photoEl && user.photoURL) photoEl.src = user.photoURL;

      let userName = user.displayName || user.email?.split("@")[0] || "회원";
      let userTier = "일반회원";
      let canCommunitySetting = false;

      try {
        const userDocSnap = await getDoc(doc(db, "users", user.uid));
        if (userDocSnap.exists()) {
          const uData = userDocSnap.data();
          if (uData.role) window.currentUserRole = uData.role;

          if (uData.name) userName = uData.name;
          else if (uData.displayName) userName = uData.displayName;

          if (uData.tier) userTier = uData.tier;
          else if (uData.role === "super_admin") userTier = "최고관리자";
          else if (uData.role === "admin") userTier = "관리자";
          else if (uData.role === "partner") userTier = "협력사";
        }

        // 로그인한 사용자의 실제 Firestore 등급(role)으로만 '커뮤니티설정(hasCommunitySettings)' 권한 검증
        const roleKey = (window.currentUserRole || "user").toLowerCase();
        if (roleKey === "super_admin") {
          canCommunitySetting = true;
        } else {
          const roleDocSnap = await getDoc(doc(db, "roles", roleKey));
          if (roleDocSnap.exists()) {
            const rData = roleDocSnap.data();
            canCommunitySetting = rData.hasCommunitySettings === true;
          }
        }
      } catch (e) {
        console.warn("[Community] 권한 로드 중 예외 발생:", e);
      }

      window.canCommunitySetting = canCommunitySetting;

      if (nameEl) nameEl.textContent = userName;
      if (badgeEl) badgeEl.textContent = userTier;

      // '커뮤니티설정' 권한이 켜져 있으면 프로필 타일의 '설정' 버튼 표시, 꺼져 있으면 숨김
      if (btnSidebarSetting) {
        btnSidebarSetting.style.display = canCommunitySetting ? "inline-flex" : "none";
      }

      // 관리자/설정 권한 여부에 따라 비공개 카테고리 표시 동기화
      renderSidebarMenu();

      // 사용자 등급 확정 후 글쓰기 버튼 가시성 및 글쓰기 카테고리 드롭다운 즉시 동기화
      updateWriteButtonVisibility();
      renderWriteBoardSelect();

      // 초기 로드에서 게시글이 비어 있었다면 인증 확정 시점에 재조회하고, 관리자인 경우 구형 비밀글 본문 분리 이전 실행
      if (!window.rawFirestorePosts || window.rawFirestorePosts.length === 0) {
        fetchCommunityPosts();
      } else {
        migrateLegacySecretPostsIfNeeded(window.rawFirestorePosts);
      }

      // 로그인 상태에서는 Firestore roles 컬렉션의 최신 등급명을 동기화해 게시판 및 댓글 작성자 등급 표시에 반영
      loadAvailableRoles().then(() => {
        if (window.combinedPosts && window.combinedPosts.length > 0) {
          renderCommunityTable();
        }
        const detailSection = document.getElementById("cafe-post-detail-section");
        if (detailSection && detailSection.style.display !== "none" && detailSection.dataset.currentPostIndex !== undefined) {
          const activeIdx = Number(detailSection.dataset.currentPostIndex);
          const activePost = window.combinedPosts ? window.combinedPosts[activeIdx] : null;
          if (activePost) {
            renderCommentForm(activePost.id || "", activeIdx);
          }
        }
      });
    } else {
      // 비로그인 방문자일 때 프로필 카드 안내 처리 및 설정 버튼 숨김
      window.currentUserUid = "";
      window.currentUserRole = "";
      window.canCommunitySetting = false;
      if (photoEl) photoEl.src = "https://lh3.googleusercontent.com/a/default-user=s96-c";
      if (nameEl) nameEl.textContent = "방문자님";
      if (badgeEl) badgeEl.textContent = "로그인 필요";
      if (btnSidebarSetting) {
        btnSidebarSetting.style.display = "none";
      }
      renderSidebarMenu();

      // 비로그인 방문자 상태에 맞춰 글쓰기 버튼 숨김 처리 및 드롭다운 동기화
      updateWriteButtonVisibility();
      renderWriteBoardSelect();
    }
  });

  // 프로필 타일의 커뮤니티 '설정' 버튼 단일 이벤트 바인딩 (중복 실행 방지)
  const btnSidebarSetting = document.getElementById("btn-sidebar-setting");
  if (btnSidebarSetting && !btnSidebarSetting.dataset.settingBound) {
    btnSidebarSetting.dataset.settingBound = "true";
    btnSidebarSetting.addEventListener("click", () => {
      showCafeCategoryManageSection();
    });
  }

  // 4. UI 컨트롤러 이벤트 등록
  initEventHandlers();
}

// 최초 로딩 시점에는 DOMContentLoaded를 대기하고, 모듈 지연 로드 또는 readyState 완료 시점에는 즉시 실행되도록 분기 처리
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initCommunityPage);
} else {
  initCommunityPage();
}

/**
 * Firestore 게시글 동기화 로드 함수 - 3단계 limit(50) 쿼리 경량화 및 Spark 평생 무료 보호 적용]
 */
async function fetchCommunityPosts() {
  let fetched = [];

  try {
    // 최신 등록 글 50개를 역순 정렬하여 안전하게 로드
    const postsQuery = query(collection(db, "community_posts"), orderBy("createdAt", "desc"), limit(50));
    const snapshot = await getDocs(postsQuery);
    snapshot.forEach(docSnap => {
      try {
        const data = docSnap.data();
        let formattedDate = data.dateStr || "2026.08.13.";
        let timestampMs = 0;

        if (data.createdAt) {
          if (typeof data.createdAt.toDate === "function") {
            const dt = data.createdAt.toDate();
            timestampMs = dt.getTime();
            formattedDate = dt.getFullYear() + "." + String(dt.getMonth() + 1).padStart(2, "0") + "." + String(dt.getDate()).padStart(2, "0") + ".";
          } else if (typeof data.createdAt === "object" && data.createdAt !== null && data.createdAt.seconds) {
            const dt = new Date(data.createdAt.seconds * 1000);
            timestampMs = dt.getTime();
            formattedDate = dt.getFullYear() + "." + String(dt.getMonth() + 1).padStart(2, "0") + "." + String(dt.getDate()).padStart(2, "0") + ".";
          } else if (typeof data.createdAt === "string") {
            const dt = new Date(data.createdAt);
            if (!isNaN(dt.getTime())) {
              timestampMs = dt.getTime();
              formattedDate = dt.getFullYear() + "." + String(dt.getMonth() + 1).padStart(2, "0") + "." + String(dt.getDate()).padStart(2, "0") + ".";
            }
          }
        }

        let safePhotos = [];
        if (Array.isArray(data.photos)) {
          safePhotos = data.photos.map(p => ({
            name: typeof p === "object" && p !== null ? (p.name || "") : "",
            dataUrl: typeof p === "object" && p !== null ? (p.dataUrl || "") : ""
          }));
        }

        let safeFiles = [];
        if (Array.isArray(data.files)) {
          safeFiles = data.files.map(f => ({
            name: typeof f === "object" && f !== null ? (f.name || "") : "",
            size: typeof f === "object" && f !== null ? (f.size || "") : "",
            dataUrl: typeof f === "object" && f !== null ? (f.dataUrl || "") : ""
          }));
        }

        const targetBoard = data.board || data.category || "notice";
        const catConfig = currentCategories.find(c => c.id === targetBoard);
        const isCatSecret = catConfig ? catConfig.readPermission === "admin" : (targetBoard === "resume");
        const isSecretPost = data.isSecret === true || isCatSecret;

        // createdAt 필드가 누락되었거나 변환되지 않은 구형 게시글은 dateStr(예: 2026.08.13.)을 파싱하여 작성 시각 산출
        if (!timestampMs && formattedDate) {
          const cleanDate = formattedDate.replace(/\./g, "-").replace(/-$/, "");
          const parsedDt = new Date(cleanDate);
          if (!isNaN(parsedDt.getTime())) {
            timestampMs = parsedDt.getTime();
          }
        }

        // 게시글 작성 후 일주일(7일)이 지나지 않은 경우에만 새 글 표시(isNew) 활성화
        const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
        const isWithinOneWeek = timestampMs > 0 && (Date.now() - timestampMs) <= sevenDaysMs;

        const savedAuthorRole = typeof data.authorRole === "string" ? data.authorRole.trim().toLowerCase() : "";
        const cachedAuthorRole = data.authorUid ? (authorProfileRoleCache.get(data.authorUid) || "") : "";

        fetched.push({
          id: docSnap.id,
          board: targetBoard,
          prefix: data.prefix || "일반",
          title: data.title || "제목 없음",
          content: data.content || "",
          contentHtml: data.contentHtml || "",
          tags: data.tags || "",
          authorUid: data.authorUid || "",
          rawIsSecret: data.isSecret === true,
          isSecret: isSecretPost,
          hasDetailSubdoc: data.hasDetailSubdoc === true,
          isNotice: data.isNotice === true,
          commentCount: typeof data.commentCount === "number" ? data.commentCount : parseInt(data.commentCount || "0", 10),
          photos: safePhotos,
          files: safeFiles,
          // 루트 문서에 분리 저장된 카운터(photoCount/fileCount)가 있으면 우선 반영하여 첨부 배지 정확도 유지
          photoCount: typeof data.photoCount === "number" ? data.photoCount : safePhotos.length,
          fileCount: typeof data.fileCount === "number" ? data.fileCount : safeFiles.length,
          isNew: isWithinOneWeek,
          authorName: data.authorName || "회원",
          savedAuthorRole: savedAuthorRole,
          authorRoleKey: cachedAuthorRole || savedAuthorRole,
          authorRole: "U",
          date: formattedDate,
          views: data.views ? String(data.views) : "1",
          rawViews: parseInt(data.views || "1", 10),
          timestampMs: timestampMs,
          isCacheOnly: false
        });
      } catch (e) {}
    });
  } catch (err) {
    console.error("Firestore 로드 예외:", err);
    // 네트워크 일시 오류 시 이미 캐시된 목록이 화면에 표시되어 있다면 빈 화면으로 덮어쓰지 않고 유지
    if (window.combinedPosts && window.combinedPosts.length > 0) {
      return;
    }
  }

  // 타임스탬프 내림차순 정렬
  fetched.sort((a, b) => b.timestampMs - a.timestampMs);

  fetched.forEach((item, idx) => {
    item.no = fetched.length - idx;
  });

  // 상세보기 중인 게시글이 있다면 목록 교체 후에도 인덱스가 어긋나지 않도록 현재 글 ID 추적
  const detailSection = document.getElementById("cafe-post-detail-section");
  let activeDetailPostId = "";
  if (detailSection && detailSection.style.display !== "none" && detailSection.dataset.currentPostIndex !== undefined) {
    const prevIdx = Number(detailSection.dataset.currentPostIndex);
    const prevPost = window.combinedPosts ? window.combinedPosts[prevIdx] : null;
    if (prevPost && prevPost.id) activeDetailPostId = prevPost.id;
  }

  window.rawFirestorePosts = fetched;
  window.combinedPosts = [...fetched];

  if (activeDetailPostId && detailSection) {
    const newIdx = window.combinedPosts.findIndex(p => p.id === activeDetailPostId);
    if (newIdx !== -1) {
      detailSection.dataset.currentPostIndex = String(newIdx);
    }
  }

  // 작성자별 users 컬렉션 추가 조회(워터폴)를 기다리지 않고 먼저 목록을 즉시 렌더링 및 경량 캐시 갱신
  saveCachedCommunityPosts(fetched);
  renderCommunityTable();

  // 미캐시 작성자 등급만 백그라운드에서 비동기 동기화하고, 표시 등급이 바뀐 경우에만 조용히 재렌더링
  syncPostAuthorsRoles(fetched).then((hasRoleChanged) => {
    if (hasRoleChanged) {
      saveCachedCommunityPosts(window.rawFirestorePosts);
      renderCommunityTable();
    }
  }).catch(() => {});

  // 관리자가 접속한 경우 루트 문서에 본문·첨부파일이 남아 있는 구형 비밀글/이력서를 detail/body로 1회 안전 이전
  migrateLegacySecretPostsIfNeeded(fetched);
}

/**
 * 루트 문서(community_posts)에 본문이나 첨부파일이 직접 저장된 구형 비밀글/이력서를
 * 서버 보안 규칙으로 보호되는 detail/body 서브컬렉션으로 1회 안전하게 분리 이전하는 함수
 * - 반드시 detail/body 저장 성공이 확인된 후에만 루트 문서의 민감 필드를 정리하여 데이터 유실을 방지합니다.
 * @param {Array<Object>} posts - Firestore에서 조회한 최신 게시글 배열
 */
async function migrateLegacySecretPostsIfNeeded(posts) {
  if (hasRunSecretMigration || !Array.isArray(posts) || posts.length === 0) return;
  if (!auth.currentUser) return;

  const currentRole = String(window.currentUserRole || "").trim().toLowerCase();
  const canMigrate = ADMIN_ROLE_KEYS.includes(currentRole) || window.canCommunitySetting === true;
  if (!canMigrate) return;

  // 비밀글/이력서 중 아직 서브컬렉션 분리가 안 되었거나 루트 문서에 본문·첨부가 남아 있는 문서만 선별
  const legacyTargets = posts.filter((p) => {
    if (!p || !p.id || p.id.startsWith("local-") || p.isCacheOnly) return false;
    if (!p.isSecret) return false;
    const hasRootBody = Boolean(
      (typeof p.content === "string" && p.content.trim() !== "") ||
      (typeof p.contentHtml === "string" && p.contentHtml.trim() !== "") ||
      (Array.isArray(p.photos) && p.photos.length > 0) ||
      (Array.isArray(p.files) && p.files.length > 0)
    );
    return !p.hasDetailSubdoc || hasRootBody;
  });

  if (legacyTargets.length === 0) {
    hasRunSecretMigration = true;
    return;
  }

  hasRunSecretMigration = true;
  let migratedCount = 0;

  for (const post of legacyTargets) {
    try {
      const detailRef = doc(db, "community_posts", post.id, "detail", "body");
      const existingDetail = await getDoc(detailRef);

      // 1단계: detail/body가 아직 없으면 루트 문서의 원본 본문·사진·첨부파일을 먼저 안전하게 백업 저장
      if (!existingDetail.exists()) {
        await setDoc(detailRef, {
          content: post.content || "",
          contentHtml: post.contentHtml || "",
          tags: post.tags || "",
          photos: Array.isArray(post.photos) ? post.photos : [],
          files: Array.isArray(post.files) ? post.files : [],
          migratedAt: serverTimestamp()
        });
      }

      // 2단계: detail/body 존재가 보장된 후에만 루트 문서의 민감 본문 및 첨부 필드를 제거
      await updateDoc(doc(db, "community_posts", post.id), {
        content: "",
        contentHtml: deleteField(),
        photos: deleteField(),
        files: deleteField(),
        isSecret: true,
        hasDetailSubdoc: true,
        photoCount: post.photoCount || (Array.isArray(post.photos) ? post.photos.length : 0),
        fileCount: post.fileCount || (Array.isArray(post.files) ? post.files.length : 0)
      });

      post.hasDetailSubdoc = true;
      post.rawIsSecret = true;
      migratedCount += 1;
    } catch (e) {
      console.warn("[Community] 구형 비밀글 본문 분리 이전 건너뜀:", post.id, e);
    }
  }

  if (migratedCount > 0) {
    console.info(`[Community] 구형 비밀글/이력서 ${migratedCount}건의 본문·첨부파일을 보호 서브컬렉션(detail/body)으로 안전 이전했습니다.`);
  }
}

window.fetchCommunityPosts = fetchCommunityPosts;

/**
 * 카테고리 수치 및 게시판 목록 테이블 렌더링 함수]
 */
function renderCommunityTable() {
  const posts = window.combinedPosts || [];
  const tbody = document.getElementById("cafe-post-tbody");
  const totalCountEl = document.getElementById("total-count-display");
  if (!tbody) return;

  // 동적 카테고리별 글 수 집계 및 뱃지 업데이트
  updateCategoryCounts();

  // 1. 기간 및 검색어 필터가 적용된 전체 유효 게시글 추출
  const searchFiltered = posts.filter(post => {
    if (periodFilter !== "all") {
      const now = Date.now();
      const diffMs = now - post.timestampMs;
      const oneDay = 24 * 60 * 60 * 1000;
      if (periodFilter === "1w" && diffMs > 7 * oneDay) return false;
      if (periodFilter === "1m" && diffMs > 30 * oneDay) return false;
      if (periodFilter === "6m" && diffMs > 180 * oneDay) return false;
      if (periodFilter === "1y" && diffMs > 365 * oneDay) return false;
    }

    if (keywordFilter) {
      const titleMatch = post.title.toLowerCase().includes(keywordFilter);
      const authorMatch = resolvePostAuthorDisplay(post).displayName.toLowerCase().includes(keywordFilter);
      // 비밀글은 본문 검색 노출을 차단하여 타인의 비밀글 내용이 검색어로 추론되지 않도록 보호
      const contentMatch = post.isSecret ? false : (post.content || "").toLowerCase().includes(keywordFilter);
      const commentAuthors = Array.isArray(post.commentAuthors) ? post.commentAuthors.join(" ").toLowerCase() : "";
      const commentMatch = post.isSecret ? false : commentAuthors.includes(keywordFilter);
      if (targetFilter === "title" && !titleMatch) return false;
      if (targetFilter === "author" && !authorMatch) return false;
      if (targetFilter === "comment" && !commentMatch && !authorMatch) return false;
      if (targetFilter === "all" && !titleMatch && !authorMatch && !contentMatch && !commentMatch) return false;
    }

    return true;
  });

  // 공지글 판별 헬퍼 - 공지사항 카테고리 글 또는 isNotice:true 또는 공지/필독 말머리
  const checkIsNotice = (p) => p.isNotice === true || p.board === "notice" || p.prefix === "공지" || p.prefix === "필독";

  // 2. 상단 고정 공지 목록 추출 (Pinned Notices)
  let pinnedNotices = [];
  if (!hideNotice) {
    if (currentBoard === "all") {
      pinnedNotices = searchFiltered.filter(p => checkIsNotice(p));
    } else if (currentBoard === "notice") {
      pinnedNotices = searchFiltered.filter(p => checkIsNotice(p));
    } else {
      pinnedNotices = searchFiltered.filter(p => p.board === currentBoard && checkIsNotice(p));
    }
    // 최신순 정렬
    pinnedNotices.sort((a, b) => b.timestampMs - a.timestampMs);
  }

  // 3. 하단 일반 시간순 게시글 피드 목록 추출 (General Feed)
  let normalPosts = [];
  if (currentBoard === "all") {
    // 전체글보기: 공지사항 전용 카테고리를 제외한 모든 일반 글 (공지 등록된 타 카테고리 글도 일반 번호로 동시 노출)
    normalPosts = searchFiltered.filter(p => p.board !== "notice");
  } else if (currentBoard === "notice") {
    // 공지사항 탭: 공지사항 카테고리 글 + 타 카테고리 공지글
    normalPosts = searchFiltered.filter(p => checkIsNotice(p));
  } else {
    // 특정 카테고리(비자정보 등): 해당 카테고리에 속한 모든 글 (공지 등록된 글도 자신의 일반 번호로 동시 노출)
    normalPosts = searchFiltered.filter(p => p.board === currentBoard);
  }
  // 최신 작성일자순 정렬
  normalPosts.sort((a, b) => b.timestampMs - a.timestampMs);

  // 좌측 사이드바 전체글보기(count-all)와 우측 헤더(total-count-display) 간 수치 불일치를 없애기 위한 통합 카운트 표기
  const isFiltered = Boolean(keywordFilter) || periodFilter !== "all";
  if (totalCountEl) {
    if (currentBoard === "all") {
      const allMatchedCount = searchFiltered.length;
      const allNoticeCount = searchFiltered.filter(p => checkIsNotice(p)).length;
      if (isFiltered) {
        totalCountEl.textContent = hideNotice
          ? `검색 결과 ${normalPosts.length.toLocaleString()}개의 글 (공지 숨김)`
          : `검색 결과 ${allMatchedCount.toLocaleString()}개의 글`;
      } else if (hideNotice) {
        totalCountEl.textContent = `일반 ${normalPosts.length.toLocaleString()}개의 글 (공지 숨김)`;
      } else if (allNoticeCount > 0) {
        totalCountEl.textContent = `전체 ${allMatchedCount.toLocaleString()}개의 글 (공지 ${allNoticeCount.toLocaleString()})`;
      } else {
        totalCountEl.textContent = `전체 ${allMatchedCount.toLocaleString()}개의 글`;
      }
    } else if (currentBoard === "notice") {
      totalCountEl.textContent = isFiltered
        ? `검색 결과 ${normalPosts.length.toLocaleString()}개의 글`
        : `${normalPosts.length.toLocaleString()}개의 글`;
    } else {
      const boardNoticeCount = normalPosts.filter(p => checkIsNotice(p)).length;
      if (isFiltered) {
        totalCountEl.textContent = `검색 결과 ${normalPosts.length.toLocaleString()}개의 글`;
      } else if (hideNotice && boardNoticeCount > 0) {
        totalCountEl.textContent = `${normalPosts.length.toLocaleString()}개의 글 (상단 공지 숨김)`;
      } else {
        totalCountEl.textContent = `${normalPosts.length.toLocaleString()}개의 글`;
      }
    }
  }

  if (pinnedNotices.length === 0 && normalPosts.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 3.5rem 1rem; color: #64748b; font-size: 0.95rem;">
          등록된 게시글이 없거나 선택한 조건에 부합하는 글이 없습니다.
        </td>
      </tr>
    `;
    renderPagination(0);
    return;
  }

  const totalPages = Math.ceil(normalPosts.length / itemsPerPage);
  if (currentPage > totalPages && totalPages > 0) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIndex = (currentPage - 1) * itemsPerPage;
  const pageNormalPosts = normalPosts.slice(startIndex, startIndex + itemsPerPage);

  // 게시글 단일 행(TR) 생성 헬퍼 함수 (마지막 공지글 여부 추가하여 구분선 적용 지원)
  const createPostRowHtml = (post, isPinned, displayNo, isLastNotice = false) => {
    const globalIdx = window.combinedPosts.indexOf(post);

    let badgeHtml = "";
    if (post.prefix === "필독") {
      badgeHtml = `<span class="badge-must-read">필독</span>`;
    } else if (post.prefix === "공지" || isPinned) {
      if (isPinned) {
        // 데스크톱에서는 번호 컬럼에 이미 [공지] 뱃지가 있으므로 제목 앞에서는 숨기고, 번호 컬럼이 숨겨지는 모바일 환경에서만 노출
        badgeHtml = `<span class="badge-notice cafe-mobile-only"><i class="fa-solid fa-bullhorn" style="font-size: 0.65rem; margin-right: 2px;"></i>공지</span>`;
      } else {
        badgeHtml = `<span class="badge-notice">공지</span>`;
      }
    } else if (post.prefix && post.prefix !== "일반") {
      badgeHtml = `<span class="badge-general">${escapeHtml(post.prefix)}</span>`;
    }

    // 첨부 이미지·파일 및 댓글 수는 고채도 컬러 배지 대신 무채색 아이콘 + 숫자로 통합하여 시각적 피로 완화
    const photoCount = Array.isArray(post.photos) && post.photos.length > 0 ? post.photos.length : (post.photoCount || 0);
    const fileCount = Array.isArray(post.files) && post.files.length > 0 ? post.files.length : (post.fileCount || 0);
    const metaParts = [];
    if (photoCount > 0) {
      metaParts.push(`<span class="cafe-meta-chip" title="이미지 ${photoCount}개"><i class="fa-regular fa-image" aria-hidden="true"></i> ${photoCount}</span>`);
    }
    if (fileCount > 0) {
      metaParts.push(`<span class="cafe-meta-chip" title="첨부파일 ${fileCount}개"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> ${fileCount}</span>`);
    }
    if (post.commentCount > 0) {
      metaParts.push(`<span class="cafe-meta-chip" title="댓글 ${post.commentCount}개"><i class="fa-regular fa-comment-dots" aria-hidden="true"></i> ${post.commentCount}</span>`);
    }
    const inlineMetaHtml = metaParts.length > 0
      ? `<span class="cafe-post-meta-inline">${metaParts.join('<span class="cafe-meta-sep" aria-hidden="true">·</span>')}</span>`
      : "";

    // 상태 배지(비밀글·회원전용)만 은은한 컬러 필로 정돈하여 제목 가독성 확보
    let secretBadge = "";
    const postCatConfig = currentCategories.find(c => c.id === post.board);
    const postCatPerm = postCatConfig ? (postCatConfig.readPermission || "all") : (post.board === "resume" ? "admin" : "all");
    const isExplicitSecret = post.rawIsSecret === true;
    if (isExplicitSecret || postCatPerm === "admin") {
      secretBadge = `<span class="badge-secret"><i class="fa-solid fa-lock" aria-hidden="true"></i> 비밀글</span>`;
    } else if (postCatPerm === "member") {
      secretBadge = `<span class="badge-member"><i class="fa-solid fa-user-group" aria-hidden="true"></i> 회원전용</span>`;
    }

    // 게시글 작성일로부터 일주일(7일) 이내인 경우에만 제목 뒤에 새 글(N) 배지 표시
    const isRecentPost = post.isNew && post.timestampMs > 0 && (Date.now() - post.timestampMs) <= (7 * 24 * 60 * 60 * 1000);
    const newHtml = isRecentPost ? `<span class="cafe-new-icon" title="최근 7일 내 새 글">N</span>` : "";

    // 공지글 및 마지막 공지글 구분 클래스 조합
    const rowClasses = [
      isPinned ? 'cafe-tr-notice' : '',
      isLastNotice ? 'cafe-tr-notice-last' : ''
    ].filter(Boolean).join(' ');

    // 3가지 관리자 등급(최고 관리자, 일반 관리자, 관리자)이면 실명 대신 등급명만 표시
    const authorInfo = resolvePostAuthorDisplay(post);
    const authorRoleBadgeHtml = authorInfo.showRoleBadge
      ? `<span class="cafe-author-role">${escapeHtml(authorInfo.roleBadgeText)}</span>`
      : "";

    return `
      <tr class="${rowClasses}">
        <!-- 글 번호 컬럼 (공지는 '공지' 뱃지, 일반글은 순수 번호) -->
        <td class="cafe-col-no cafe-post-no">${displayNo}</td>
        
        <!-- 글 제목 컬럼 -->
        <td class="cafe-col-title">
          <div class="cafe-title-line">
            ${badgeHtml}
            ${secretBadge}
            <a href="#" class="cafe-post-link" onclick="window.showCafeDetailSection(${globalIdx}); return false;">
              ${escapeHtml(post.title)}
            </a>
            ${inlineMetaHtml}
            ${newHtml}
          </div>
          
          <!-- 모바일 전용 메타 정보 영역 -->
          <div class="cafe-mobile-meta">
            <span class="meta-author">
              ${escapeHtml(authorInfo.displayName)}
              ${authorRoleBadgeHtml}
            </span>
            <span class="meta-divider">·</span>
            <span class="meta-date">${escapeHtml(post.date)}</span>
            <span class="meta-divider">·</span>
            <span class="meta-views">조회 ${escapeHtml(post.views)}</span>
          </div>
        </td>
        
        <!-- 데스크톱 작성자 컬럼 -->
        <td class="cafe-col-author">
          <div class="cafe-author-box">
            <span>${escapeHtml(authorInfo.displayName)}</span>
            ${authorRoleBadgeHtml}
          </div>
        </td>
        
        <!-- 데스크톱 작성일 컬럼 -->
        <td class="cafe-col-date" style="color: #64748b;">${escapeHtml(post.date)}</td>
        
        <!-- 데스크톱 조회수 컬럼 -->
        <td class="cafe-col-views" style="color: #64748b;">${escapeHtml(post.views)}</td>
      </tr>
    `;
  };

  // 4. 상단 고정 공지 행 목록 + 현재 페이지 일반 게시글 행 목록 결합 렌더링
  let rowsHtml = "";

  // 1페이지(또는 모든 페이지 상단)에 상단 고정 공지 표출 (확성기 아이콘 뱃지 및 마지막 공지 분리선 전달)
  if (currentPage === 1 && pinnedNotices.length > 0) {
    pinnedNotices.forEach((post, nIdx) => {
      const isLastNotice = (nIdx === pinnedNotices.length - 1);
      rowsHtml += createPostRowHtml(
        post,
        true,
        `<span class="cafe-notice-pin"><i class="fa-solid fa-bullhorn"></i> 공지</span>`,
        isLastNotice
      );
    });
  }

  // 일반 시간순 게시글 목록 렌더링 (원래 번호 7, 6, 5... 부여)
  pageNormalPosts.forEach((post, pIdx) => {
    const postNo = normalPosts.length - (startIndex + pIdx);
    rowsHtml += createPostRowHtml(post, false, postNo);
  });

  tbody.innerHTML = rowsHtml;
  renderPagination(totalPages);
}

window.renderCommunityTable = renderCommunityTable;

function renderPagination(totalPages) {
  const container = document.getElementById("cafe-pagination");
  if (!container) return;

  if (totalPages <= 1) {
    container.innerHTML = `<button class="page-btn active">1</button>`;
    return;
  }

  let html = "";
  if (currentPage > 1) {
    html += `<button class="page-btn" onclick="window.changeCommunityPage(${currentPage - 1})">&lt;</button>`;
  }

  const maxButtons = 10;
  let startPage = Math.max(1, currentPage - 4);
  let endPage = Math.min(totalPages, startPage + maxButtons - 1);

  if (endPage - startPage < maxButtons - 1) {
    startPage = Math.max(1, endPage - maxButtons + 1);
  }

  for (let i = startPage; i <= endPage; i++) {
    const activeClass = i === currentPage ? "active" : "";
    html += `<button class="page-btn ${activeClass}" onclick="window.changeCommunityPage(${i})">${i}</button>`;
  }

  if (currentPage < totalPages) {
    html += `<button class="page-btn" onclick="window.changeCommunityPage(${currentPage + 1})">&gt;</button>`;
  }

  container.innerHTML = html;
}

window.changeCommunityPage = function(pageNum) {
  currentPage = pageNum;
  renderCommunityTable();
  window.scrollTo({ top: 200, behavior: "smooth" });
};

/**
 * 게시글 상세 보기 뷰 및 카테고리별 글 열람 권한 검증 모듈
 * - SWR 경량 캐시 목록에서 백그라운드 동기화 완료 전 즉시 클릭한 경우 해당 글 1건의 본문·첨부파일을 단건 로드해 표시합니다.
 */
async function showCafeDetailSection(postIndex) {
  const postListSection = document.getElementById("cafe-post-list-section");
  const postWriteSection = document.getElementById("cafe-post-write-section");
  const postDetailSection = document.getElementById("cafe-post-detail-section");

  if (!postDetailSection) return;

  const post = window.combinedPosts[postIndex];
  if (!post) return;

  const sidebarNameEl = document.getElementById("sidebar-user-name");
  const sidebarRoleBadgeEl = document.getElementById("sidebar-user-badge");
  const currentUserName = sidebarNameEl ? sidebarNameEl.textContent.trim() : "";
  const currentUserBadge = sidebarRoleBadgeEl ? sidebarRoleBadgeEl.textContent.trim() : "";

  const currentUid = auth.currentUser ? auth.currentUser.uid : (window.currentUserUid || "");
  const userRole = (window.currentUserRole || "").toLowerCase();
  const allowedAdminRoles = ["super_admin", "admin", "admin_user"];

  // 작성자 및 관리자 판별은 표시 이름/배지가 아닌 실제 인증 UID와 권한 등급 키로만 검증하여 위변조 방지
  const isAuthor = Boolean(currentUid && post.authorUid && currentUid === post.authorUid);
  const isAllowedAdmin = allowedAdminRoles.includes(userRole);

  // 해당 게시글이 속한 카테고리의 글 열람 권한(readPermission) 동적 판별
  const targetBoard = post.board || "notice";
  const catConfig = currentCategories.find(c => c.id === targetBoard);
  const catReadPerm = catConfig ? (catConfig.readPermission || "all") : (targetBoard === "resume" ? "admin" : "all");

  const isSecretPost = post.isSecret === true || catReadPerm === "admin";

  // 1단계 - 비밀글 / 관리자 전용 게시판 열람 권한 체크: 작성자 본인 및 관리자만 허용
  if (isSecretPost && !isAuthor && !isAllowedAdmin) {
    alert("🔒 비밀글입니다. 작성자 본인과 지정된 관리자(super_admin, admin, admin_user) 등급만 열람하실 수 있습니다.");
    return;
  }

  // 2단계 - 로그인 회원 전용 게시판 열람 권한 체크: 비로그인 사용자 차단 및 로그인 유도
  if (catReadPerm === "member" && !currentUid) {
    alert("👥 회원 전용 게시판입니다. 로그인 후 열람해 주시기 바랍니다.");
    const btnLogin = document.getElementById("btn-login");
    if (btnLogin) btnLogin.click();
    return;
  }

  const postCategoryManageSection = document.getElementById("cafe-category-manage-section");

  // 게시글 상세보기 전환 시 목록/글쓰기/카테고리 관리 섹션 모두 배타적 숨김 처리
  if (postListSection) postListSection.style.display = "none";
  if (postWriteSection) postWriteSection.style.display = "none";
  if (postCategoryManageSection) postCategoryManageSection.style.display = "none";
  postDetailSection.style.display = "block";

  // 대용량 본문 서브컬렉션(detail/body) 또는 SWR 경량 캐시 항목을 상세 진입 시 1건만 지연 로드
  const needsDetailLoad = Boolean(
    post.id &&
    !post.id.startsWith("local-") &&
    (post.isCacheOnly || (post.hasDetailSubdoc && !post._detailLoaded))
  );
  if (needsDetailLoad) {
    postDetailSection.innerHTML = `
      <div style="text-align: center; padding: 4rem 1rem; color: #94a3b8; font-size: 0.95rem;">
        <i class="fa-solid fa-spinner fa-spin" style="color: #00f3ff; margin-right: 0.5rem;"></i>
        게시글 본문과 첨부파일을 불러오는 중입니다...
      </div>
    `;
    try {
      // 1순위: 분리된 detail/body 서브컬렉션 조회 (신규 최적화 게시글)
      let fullData = null;
      const detailSnap = await getDoc(doc(db, "community_posts", post.id, "detail", "body"));
      if (detailSnap.exists()) {
        fullData = detailSnap.data();
      } else {
        // 2순위: 기존 루트 문서 폴백 조회 (과거 게시글 100% 하위 호환)
        const fullSnap = await getDoc(doc(db, "community_posts", post.id));
        if (fullSnap.exists()) fullData = fullSnap.data();
      }

      if (fullData) {
        post.content = fullData.content || post.content || "";
        post.contentHtml = fullData.contentHtml || "";
        if (fullData.tags !== undefined) post.tags = fullData.tags || "";
        post.photos = Array.isArray(fullData.photos)
          ? fullData.photos.map((p) => ({
              name: typeof p === "object" && p !== null ? p.name || "" : "",
              dataUrl: typeof p === "object" && p !== null ? p.dataUrl || "" : ""
            }))
          : [];
        post.files = Array.isArray(fullData.files)
          ? fullData.files.map((f) => ({
              name: typeof f === "object" && f !== null ? f.name || "" : "",
              size: typeof f === "object" && f !== null ? f.size || "" : "",
              dataUrl: typeof f === "object" && f !== null ? f.dataUrl || "" : ""
            }))
          : [];
        post.photoCount = post.photos.length || post.photoCount || 0;
        post.fileCount = post.files.length || post.fileCount || 0;
        post.isCacheOnly = false;
        post._detailLoaded = true;
      }
    } catch (e) {
      console.warn("[Community] 단건 게시글 상세 로드 예외:", e);
    }
  }

  // 조회수 중복 증가 방지(세션당 글 1회) 및 원자적 increment(1) 업데이트 (로그인 시에만 DB 기록)
  const viewedKey = "community_viewed_posts_session";
  let viewedIds = [];
  try {
    viewedIds = JSON.parse(sessionStorage.getItem(viewedKey) || "[]");
  } catch {}
  if (post.id && !viewedIds.includes(post.id)) {
    viewedIds.push(post.id);
    try {
      sessionStorage.setItem(viewedKey, JSON.stringify(viewedIds.slice(-200)));
    } catch {}
    const currentVal = parseInt(post.rawViews || post.views || "1", 10);
    post.rawViews = currentVal + 1;
    post.views = String(post.rawViews);

    if (auth.currentUser && !post.id.startsWith("local-")) {
      updateDoc(doc(db, "community_posts", post.id), {
        views: increment(1)
      }).catch(() => {});
    }
  }

  // 동적 카테고리 설정에 기반한 게시판 선형 SVG + 라벨 HTML 생성
  const boardLabelHtml = getBoardLabelHtml(post.board);

  let authorActionsHtml = "";
  if (isAuthor || isAllowedAdmin) {
    let noticeToggleBtnHtml = "";
    if (isAllowedAdmin) {
      const isCurrentlyNotice = post.isNotice === true || post.prefix === "공지" || post.prefix === "필독";
      if (isCurrentlyNotice) {
        noticeToggleBtnHtml = `
          <button type="button" onclick="window.togglePostNoticeStatus(${postIndex}, false)" class="btn-action btn-toggle-notice unpin"
            style="padding: 0.45rem 1rem; font-size: 0.85rem; border-radius: 8px; cursor: pointer; background: rgba(245, 158, 11, 0.15); color: #f59e0b; border: 1px solid rgba(245, 158, 11, 0.4); font-weight: 700; display: flex; align-items: center; gap: 0.35rem;" title="전체 공지글에서 해제합니다">
            <i class="fa-solid fa-thumbtack"></i> 공지 해제
          </button>
        `;
      } else {
        noticeToggleBtnHtml = `
          <button type="button" onclick="window.togglePostNoticeStatus(${postIndex}, true)" class="btn-action btn-toggle-notice pin"
            style="padding: 0.45rem 1rem; font-size: 0.85rem; border-radius: 8px; cursor: pointer; background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.4); font-weight: 700; display: flex; align-items: center; gap: 0.35rem;" title="이 글을 공지사항으로 등록하여 상단에 고정합니다">
            <i class="fa-solid fa-bullhorn"></i> 공지 등록
          </button>
        `;
      }
    }

    authorActionsHtml = `
      <div style="display: flex; gap: 0.5rem; margin-left: auto; align-items: center; flex-wrap: wrap;">
        ${noticeToggleBtnHtml}
        <button type="button" onclick="window.editPost(${postIndex})" class="btn-action edit"
          style="padding: 0.45rem 1rem; font-size: 0.85rem; border-radius: 8px; cursor: pointer; background: rgba(0, 243, 255, 0.15); color: #00f3ff; border: 1px solid rgba(0, 243, 255, 0.4); font-weight: 700; display: flex; align-items: center; gap: 0.35rem;">
          <i class="fa-solid fa-pen-to-square"></i> 수정
        </button>
        <button type="button" onclick="window.deletePost(${postIndex})" class="btn-action delete"
          style="padding: 0.45rem 1rem; font-size: 0.85rem; border-radius: 8px; cursor: pointer; background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4); font-weight: 700; display: flex; align-items: center; gap: 0.35rem;">
          <i class="fa-solid fa-trash-can"></i> 삭제
        </button>
      </div>
    `;
  }

  let inBodyPhotosHtml = "";
  if (post.photos && post.photos.length > 0) {
    inBodyPhotosHtml = `
      <div style="margin-top: 1.5rem; display: flex; flex-direction: column; gap: 1.25rem; align-items: center; width: 100%;">
        ${post.photos.map(p => {
          const safePhotoSrc = escapeHtml(sanitizeUrl(p.dataUrl, ""));
          return `
          <div style="width: 100%; max-width: 820px; border-radius: 14px; overflow: hidden; border: 1px solid rgba(0, 243, 255, 0.25); box-shadow: 0 10px 30px rgba(0,0,0,0.5); background: rgba(10, 15, 30, 0.95); text-align: center;">
            <img src="${safePhotoSrc}" loading="lazy" decoding="async" style="width: 100%; max-height: 650px; object-fit: contain; display: block; cursor: zoom-in;" data-lightbox-src="${safePhotoSrc}" title="클릭하여 원본 크게 보기" alt="${escapeHtml(p.name || '본문 이미지')}">
          </div>
        `;
        }).join("")}
      </div>
    `;
  }

  let filesHtml = "";
  if (post.files && post.files.length > 0) {
    filesHtml = `
      <div style="margin-top: 1.5rem; border-top: 1px dashed rgba(192,132,252,0.2); padding-top: 1.25rem;">
        <div style="font-size: 0.95rem; font-weight: 700; color: #c084fc; margin-bottom: 0.75rem; display: flex; align-items: center; gap: 0.5rem;">
          <i class="fa-solid fa-paperclip"></i> 첨부 파일 (${post.files.length})
        </div>
        <div style="display: flex; flex-direction: column; gap: 0.5rem;">
          ${post.files.map((f, idx) => `
            <a href="${escapeHtml(sanitizeUrl(f.dataUrl, '#'))}" download="${escapeHtml(f.name || 'file')}" data-file-idx="${idx}" class="btn-community-file-download" style="display: flex; align-items: center; justify-content: space-between; background: rgba(15,23,42,0.85); border: 1px solid rgba(192,132,252,0.3); padding: 0.65rem 1rem; border-radius: 10px; color: #38bdf8; text-decoration: none; font-size: 0.9rem; transition: all 0.2s;">
              <span style="display: flex; align-items: center; gap: 0.5rem;"><i class="fa-solid fa-file-arrow-down" style="color: #c084fc;"></i> ${escapeHtml(f.name)} (${escapeHtml(f.size)})</span>
              <span style="font-size: 0.8rem; background: rgba(192,132,252,0.15); border: 1px solid rgba(192,132,252,0.4); color: #c084fc; padding: 0.25rem 0.65rem; border-radius: 6px; font-weight: 600;">다운로드</span>
            </a>
          `).join("")}
        </div>
      </div>
    `;
  }

  let tagsHtml = "";
  if (post.tags) {
    tagsHtml = `
      <div style="margin-top: 1.25rem; display: flex; gap: 0.5rem; flex-wrap: wrap;">
        ${post.tags.split(" ").map(t => `<span style="background: rgba(0,243,255,0.1); border: 1px solid rgba(0,243,255,0.3); color: #00f3ff; font-size: 0.8rem; padding: 0.25rem 0.65rem; border-radius: 20px;">${escapeHtml(t)}</span>`).join("")}
      </div>
    `;
  }

  postDetailSection.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(0, 243, 255, 0.2); padding-bottom: 0.85rem; margin-bottom: 1.25rem; flex-wrap: wrap; gap: 0.75rem;">
      <div style="display: flex; align-items: center; gap: 0.65rem;">
        <span style="display: inline-flex; align-items: center; gap: 0.4rem; background: linear-gradient(135deg, rgba(0,243,255,0.2), rgba(0,102,255,0.2)); border: 1px solid rgba(0,243,255,0.4); color: #00f3ff; font-size: 0.82rem; font-weight: 700; padding: 0.3rem 0.75rem; border-radius: 20px;">
          ${boardLabelHtml}
        </span>
        <span style="color: #f59e0b; font-size: 0.82rem; font-weight: 700; background: rgba(245,158,11,0.1); border: 1px solid rgba(245,158,11,0.3); padding: 0.25rem 0.65rem; border-radius: 6px;">
          ${escapeHtml(post.prefix || "일반")}
        </span>
      </div>
      <div style="display: flex; align-items: center; gap: 0.65rem; margin-left: auto;">
        ${authorActionsHtml}
        <button type="button" onclick="showCafeListSection()" class="btn-action cancel"
          style="padding: 0.45rem 1.1rem; font-size: 0.88rem; border-radius: 8px; cursor: pointer; background: rgba(255,255,255,0.1); color: #cbd5e1; border: 1px solid rgba(255,255,255,0.2); display: flex; align-items: center; gap: 0.4rem;">
          <i class="fa-solid fa-list"></i> 목록으로
        </button>
        <button type="button" onclick="showCafeWriteSection()" class="btn-cafe-write"
          style="width: auto; padding: 0.45rem 1.2rem; font-size: 0.88rem;">
          <i class="fa-solid fa-pen"></i> 글쓰기
        </button>
      </div>
    </div>

    <div style="margin-bottom: 1.5rem; background: rgba(15, 23, 42, 0.6); padding: 1.25rem; border-radius: 14px; border: 1px solid rgba(255,255,255,0.08);">
      <h1 style="color: #ffffff; font-size: 1.4rem; font-weight: 800; line-height: 1.4; margin-bottom: 0.75rem; word-break: break-word;">
        ${escapeHtml(post.title)}
      </h1>
      <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.75rem; font-size: 0.85rem; color: #94a3b8;">
        <div style="display: flex; align-items: center; gap: 0.6rem;">
          <img src="https://lh3.googleusercontent.com/a/default-user=s96-c" style="width: 32px; height: 32px; border-radius: 50%; border: 1px solid rgba(0,243,255,0.4);" alt="Avatar">
          <div>
            <strong style="color: #e2e8f0;">${escapeHtml(resolvePostAuthorDisplay(post).displayName)}</strong>
            <span style="font-size: 0.75rem; color: #00f3ff; margin-left: 0.3rem;">[작성자]</span>
          </div>
        </div>
        <div style="display: flex; gap: 1rem;">
          <span><i class="fa-regular fa-clock"></i> ${escapeHtml(post.date)}</span>
          <span><i class="fa-regular fa-eye"></i> 조회 ${escapeHtml(post.views)}</span>
        </div>
      </div>
    </div>

    <div style="background: rgba(10, 15, 30, 0.9); border: 1px solid rgba(0, 243, 255, 0.25); border-radius: 14px; padding: 1.5rem; color: #f1f5f9; font-size: 1rem; line-height: 1.8; word-break: break-word; min-height: 200px;">
      ${post.contentHtml ? sanitizeRichHtml(post.contentHtml) : `${escapeHtml(post.content).replace(/\n/g, '<br>')}${inBodyPhotosHtml}`}
      ${filesHtml}
      ${tagsHtml}
    </div>

    <!-- 네이버 카페 스타일 댓글 시스템 섹션 -->
    <div class="cafe-comment-section" id="cafe-comment-section">
      <!-- 댓글 상단 헤더 (댓글 수 및 새로고침 버튼) -->
      <div class="cafe-comment-header">
        <div class="comment-header-title">
          <i class="fa-regular fa-comment-dots" style="color: #00f3ff;"></i> 댓글 <span id="detail-comment-count" class="comment-count-num">${post.commentCount || 0}</span>
        </div>
        <button type="button" class="btn-refresh-comments" onclick="window.loadPostComments('${escapeHtml(post.id || "")}', ${postIndex})" title="댓글 새로고침">
          <i class="fa-solid fa-rotate-right"></i> 새로고침
        </button>
      </div>

      <!-- 댓글 목록 컨테이너 -->
      <div class="cafe-comment-list" id="cafe-comment-list">
        <div class="comment-loading-msg"><i class="fa-solid fa-spinner fa-spin"></i> 댓글을 불러오는 중입니다...</div>
      </div>

      <!-- 메인 댓글 작성 폼 박스 -->
      <div class="cafe-comment-form-box" id="cafe-comment-form-box">
        <!-- renderCommentForm()에서 로그인 상태에 맞춰 렌더링 -->
      </div>
    </div>

    <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 1.5rem; padding-top: 1rem; border-top: 1px solid rgba(255,255,255,0.1); flex-wrap: wrap; gap: 0.75rem;">
      <button type="button" onclick="showCafeListSection()" class="btn-action cancel"
        style="padding: 0.6rem 1.4rem; font-size: 0.92rem; border-radius: 8px; cursor: pointer; background: rgba(255,255,255,0.1); color: #cbd5e1; border: 1px solid rgba(255,255,255,0.2); display: flex; align-items: center; gap: 0.4rem;">
        <i class="fa-solid fa-arrow-left"></i> 목록으로 돌아가기
      </button>
      <div style="display: flex; gap: 0.65rem;">
        ${authorActionsHtml}
        <button type="button" onclick="showCafeWriteSection()" class="btn-cafe-write"
          style="width: auto; padding: 0.6rem 1.6rem; font-size: 0.92rem;">
          <i class="fa-solid fa-pen"></i> 새 글 작성
        </button>
      </div>
    </div>
  `;

  // 현재 상세 보기 중인 게시글 인덱스를 DOM 속성에 저장하여 위임 핸들러에서 최신 첨부파일을 참조하도록 유지
  postDetailSection.dataset.currentPostIndex = String(postIndex);

  // 본문 첨부 이미지 라이트박스 및 첨부파일 Blob 다운로드 클릭 이벤트 위임 (1회 등록)
  if (!postDetailSection.dataset.lightboxDelegated) {
    postDetailSection.dataset.lightboxDelegated = "1";
    postDetailSection.addEventListener("click", (e) => {
      const targetImg = e.target.closest("img[data-lightbox-src]");
      if (targetImg) {
        window.openImageLightbox(targetImg.getAttribute("data-lightbox-src"));
        return;
      }

      const fileLink = e.target.closest("a.btn-community-file-download[data-file-idx]");
      if (fileLink) {
        const activePostIdx = Number(postDetailSection.dataset.currentPostIndex);
        const activePost = window.combinedPosts ? window.combinedPosts[activePostIdx] : null;
        const fileIdx = Number(fileLink.getAttribute("data-file-idx"));
        const targetFile = activePost && Array.isArray(activePost.files) ? activePost.files[fileIdx] : null;
        const safeUrl = targetFile ? sanitizeUrl(targetFile.dataUrl, "") : "";

        if (!safeUrl) {
          e.preventDefault();
          alert("다운로드할 수 있는 파일 데이터가 없거나 지원되지 않는 형식입니다.");
          return;
        }

        // DataURL 첨부파일은 브라우저 길이 제한 및 빈 MIME/특수문자 파일명 문제를 막기 위해 Blob으로 변환해 다운로드 실행
        if (safeUrl.startsWith("data:")) {
          e.preventDefault();
          triggerDataUrlDownload(safeUrl, (targetFile && targetFile.name) || "download");
        }
      }
    });
  }

  // 상세 화면 진입 시 해당 게시글의 댓글 목록 및 작성 폼 비동기 로딩
  loadPostComments(post.id || "", postIndex);

  const mainCard = document.querySelector(".cafe-main-card");
  if (mainCard) mainCard.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * 관리자 전용 게시글 공지 등록/해제 토글 처리 함수]
 * @param {number} postIndex - window.combinedPosts 내 인덱스
 * @param {boolean} setNotice - true: 공지 등록, false: 공지 해제
 */
async function togglePostNoticeStatus(postIndex, setNotice) {
  const post = window.combinedPosts ? window.combinedPosts[postIndex] : null;
  if (!post) return;

  const actionName = setNotice ? "공지사항으로 등록" : "공지사항에서 해제";
  if (!confirm(`이 게시글을 ${actionName}하시겠습니까?`)) return;

  try {
    post.isNotice = setNotice;
    if (setNotice) {
      if (!post.prefix || post.prefix === "일반") {
        post.prefix = "공지";
      }
    } else {
      if (post.prefix === "공지") {
        post.prefix = "일반";
      }
    }

    if (post.id && !post.id.startsWith("local-")) {
      await updateDoc(doc(db, "community_posts", post.id), {
        isNotice: post.isNotice,
        prefix: post.prefix
      });
    }

    alert(`게시글이 성공적으로 ${actionName}되었습니다.`);

    // 상세 보기 화면 다시 렌더링 및 목록 테이블 동기화
    showCafeDetailSection(postIndex);
    if (typeof window.renderCommunityTable === "function") {
      window.renderCommunityTable();
    }
  } catch (err) {
    console.error("Toggle notice status failed:", err);
    alert(`공지 상태 변경 처리 중 오류가 발생했습니다: ${err.message}`);
  }
}
window.togglePostNoticeStatus = togglePostNoticeStatus;

/**
 * 네이버 카페 스타일 게시글 댓글/대댓글 실시간 로딩 및 렌더링 함수]
 */
async function loadPostComments(postId, postIndex) {
  const commentListEl = document.getElementById("cafe-comment-list");
  const countEl = document.getElementById("detail-comment-count");
  if (!commentListEl) return;

  const post = window.combinedPosts ? window.combinedPosts[postIndex] : null;
  const currentUid = auth.currentUser ? auth.currentUser.uid : (window.currentUserUid || "");
  const sidebarNameEl = document.getElementById("sidebar-user-name");
  const sidebarRoleBadgeEl = document.getElementById("sidebar-user-badge");
  const currentUserName = sidebarNameEl ? sidebarNameEl.textContent.trim() : "";
  const currentUserBadge = sidebarRoleBadgeEl ? sidebarRoleBadgeEl.textContent.trim() : "";
  const userRole = (window.currentUserRole || "").toLowerCase();
  const allowedAdminRoles = ["super_admin", "admin", "admin_user"];
  const isAllowedAdmin = allowedAdminRoles.includes(userRole);

  let comments = [];

  if (postId && !postId.startsWith("local-")) {
    try {
      const commentsRef = collection(db, "community_posts", postId, "comments");
      // 댓글 등록 시간순 오름차순 정렬 쿼리 적용 (정렬 인덱스 보장)
      const commentsQuery = query(commentsRef, orderBy("createdAt", "asc"));
      const snap = await getDocs(commentsQuery);
      snap.forEach(d => {
        comments.push({ id: d.id, ...d.data() });
      });

      // 등록순으로 정렬
      comments.sort((a, b) => {
        const timeA = a.createdAtMs || (a.createdAt && a.createdAt.seconds ? a.createdAt.seconds * 1000 : 0) || 0;
        const timeB = b.createdAtMs || (b.createdAt && b.createdAt.seconds ? b.createdAt.seconds * 1000 : 0) || 0;
        return timeA - timeB;
      });
    } catch (err) {
      console.warn("댓글 불러오기 실패 (로컬 메모리 확인):", err);
      comments = (post && post.comments) ? post.comments : [];
    }
  } else {
    comments = (post && post.comments) ? post.comments : [];
  }

  // 총 댓글 수 업데이트
  const totalComments = comments.length;
  if (countEl) countEl.textContent = totalComments;
  if (post) {
    post.commentCount = totalComments;
    if (typeof window.renderCommunityTable === "function") {
      window.renderCommunityTable();
    }
  }

  if (comments.length === 0) {
    commentListEl.innerHTML = `
      <div class="comment-empty-msg">
        등록된 댓글이 없습니다. 첫 번째 댓글을 남겨보세요!
      </div>
    `;
    renderCommentForm(postId, postIndex);
    return;
  }

  // 기존 댓글 작성자의 최신 회원 등급을 캐시와 동기화해 관리자 실명 노출을 차단
  await ensureAuthorsRolesCached(comments);

  window.currentLoadedComments = comments;

  // 부모 댓글과 대댓글(답글) 구조 분리 및 다중 뎁스 연속 답글 지원
  const allCommentIds = new Set(comments.map(c => c.id));
  const rootComments = comments.filter(c => !c.parentId || !allCommentIds.has(c.parentId));

  const childrenMap = {};
  comments.filter(c => c.parentId && allCommentIds.has(c.parentId)).forEach(r => {
    if (!childrenMap[r.parentId]) childrenMap[r.parentId] = [];
    childrenMap[r.parentId].push(r);
  });

  // 무한 계층 지원을 위한 다크 테마 전용 5대 순환 컬러 팔레트
  const THREAD_COLORS = ["#00f3ff", "#c084fc", "#34d399", "#fbbf24", "#fb923c"];

  // 재귀적으로 모든 하위 답글을 계층별 깊이(depth)와 색상, 해석된 부모 표시명을 매핑하여 렌더링하는 헬퍼 함수
  function renderThread(comment, depth = 0, parentAuthor = null) {
    const resolvedAuthorInfo = resolveCommentAuthorDisplay(comment);
    let threadHtml = renderSingleCommentHtml(comment, depth, postId, postIndex, currentUid, currentUserName, isAllowedAdmin, parentAuthor, THREAD_COLORS, resolvedAuthorInfo);
    const childList = childrenMap[comment.id] || [];
    childList.forEach(child => {
      threadHtml += renderThread(child, depth + 1, resolvedAuthorInfo.displayName);
    });
    return threadHtml;
  }

  let html = "";
  rootComments.forEach(c => {
    html += renderThread(c, 0, null);
  });

  commentListEl.innerHTML = html;
  renderCommentForm(postId, postIndex);
}

window.loadPostComments = loadPostComments;

/**
 * 단일 댓글 / 대댓글 계층형 시각화 HTML 렌더링 헬퍼 함수]
 */
function renderSingleCommentHtml(c, depth, postId, postIndex, currentUid, currentUserName, isAllowedAdmin, parentAuthor, THREAD_COLORS, preResolvedAuthorInfo = null) {
  // 댓글 삭제 권한 역시 UID 기준으로만 확인하여 이름 중복 도용 방지
  const isCommentAuthor = Boolean(currentUid && c.authorUid && currentUid === c.authorUid);
  const canDelete = isCommentAuthor || isAllowedAdmin;

  // 3가지 관리자 등급(최고 관리자, 일반 관리자, 관리자)이면 실명 대신 등급명만 표시하고 우측 등급 배지는 생략
  const authorInfo = preResolvedAuthorInfo || resolveCommentAuthorDisplay(c);
  const roleBadge = (authorInfo.showRoleBadge && authorInfo.roleBadgeText)
    ? `<span class="comment-role-badge">${escapeHtml(authorInfo.roleBadgeText)}</span>`
    : "";
  const currentPost = window.combinedPosts && window.combinedPosts[postIndex];
  // 작성자 표기명이 관리자 등급명으로 치환된 경우에도 UID 일치를 우선 확인해 [작성자] 배지를 정확히 유지
  const isPostAuthor = Boolean(
    currentPost && (
      (currentPost.authorUid && c.authorUid && currentPost.authorUid === c.authorUid) ||
      (!currentPost.authorUid && currentPost.authorName === c.authorName)
    )
  );
  const postAuthorBadge = isPostAuthor
    ? `<span class="comment-role-badge author">작성자</span>` : "";

  const defaultAvatar = "https://lh3.googleusercontent.com/a/default-user=s96-c";
  const avatar = escapeHtml(sanitizeUrl(c.authorPhoto, defaultAvatar));
  const safeCommentId = escapeHtml(c.id || "");
  const safePostId = escapeHtml(postId || "");

  let deleteBtnHtml = "";
  if (canDelete) {
    deleteBtnHtml = `
      <button type="button" class="btn-comment-action delete" onclick="window.deletePostComment('${safePostId}', ${postIndex}, '${safeCommentId}')" title="댓글 삭제">
        <i class="fa-regular fa-trash-can"></i> 삭제
      </button>
    `;
  }

  const isReply = depth > 0;
  const colors = THREAD_COLORS || ["#00f3ff", "#c084fc", "#34d399", "#fbbf24", "#fb923c"];
  const colorIndex = isReply ? ((depth - 1) % colors.length) : 0;
  const threadColor = colors[colorIndex];

  // 깊이(depth)별 동적 들여쓰기 - 1단계: 1.5rem(24px), 2단계: 3.0rem(48px), 3단계: 4.5rem, 4단계 이상: 5.0rem 상한 고정
  const marginRem = isReply ? Math.min(depth * 1.5, 5.0) : 0;
  const itemStyle = isReply ? `style="margin-left: ${marginRem}rem; border-left: 2.5px solid ${threadColor}; background: rgba(15, 23, 42, 0.45); border-radius: 0 10px 10px 0; padding-left: 1rem; margin-top: 0.5rem; margin-bottom: 0.5rem;"` : '';

  // 부모 댓글의 실시간 해석 표시명(parentAuthor)을 우선 사용하여 기존 관리자 대댓글에서도 실명이 노출되지 않도록 보정
  const targetAuthor = parentAuthor || c.parentAuthorName;
  let mentionBadgeHtml = "";
  if (isReply && targetAuthor) {
    mentionBadgeHtml = `<span class="reply-mention-tag" style="display: inline-flex; align-items: center; background: rgba(255, 255, 255, 0.08); color: ${threadColor}; border: 1px solid ${threadColor}66; padding: 0.1rem 0.45rem; border-radius: 6px; font-size: 0.78rem; font-weight: 700; margin-right: 0.45rem;">@${escapeHtml(targetAuthor)}</span>`;
  }

  // 원댓글뿐만 아니라 모든 답글(대댓글)에도 '↪ 답글' 버튼을 노출하여 답글에 연속 답글 작성 지원
  const replyBtnHtml = `
    <button type="button" class="btn-comment-action" onclick="window.toggleReplyForm('${safeCommentId}', '${safePostId}', ${postIndex})" title="답글 달기">
      <i class="fa-solid fa-reply" style="${isReply ? `color: ${threadColor};` : ''}"></i> 답글
    </button>
  `;

  return `
    <div class="cafe-comment-item ${isReply ? 'is-reply' : ''}" id="comment-item-${safeCommentId}" ${itemStyle}>
      <div class="comment-top-row">
        <div class="comment-author-info">
          ${isReply ? `<span style="color: ${threadColor}; font-weight: 800; font-size: 0.95rem; margin-right: 0.25rem;">↳</span>` : ''}
          <img src="${avatar}" class="comment-avatar" alt="Avatar">
          <span class="comment-author-name">${escapeHtml(authorInfo.displayName)}</span>
          ${postAuthorBadge}
          ${roleBadge}
        </div>
        <span class="comment-date">${escapeHtml(c.dateStr || '')}</span>
      </div>
      <div class="comment-content-body">${mentionBadgeHtml}${escapeHtml(c.content || '').replace(/\n/g, '<br>')}</div>
      <div class="comment-actions-bar">
        ${replyBtnHtml}
        ${deleteBtnHtml}
      </div>
      <!-- 대댓글 작성 폼 컨테이너 (토글 방식으로 오픈) -->
      <div class="cafe-reply-form-wrap" id="reply-form-wrap-${safeCommentId}" style="display: none; margin-top: 0.75rem;">
        <textarea id="reply-input-${safeCommentId}" class="cafe-comment-textarea" placeholder="${isReply ? `@${escapeHtml(authorInfo.displayName)}님에게 답글을 남겨보세요.` : '답글을 남겨보세요.'}" style="min-height: 60px;"></textarea>
        <div class="cafe-comment-form-footer">
          <button type="button" class="btn-comment-action" onclick="window.toggleReplyForm('${safeCommentId}', '${safePostId}', ${postIndex})" style="color: #94a3b8;">취소</button>
          <button type="button" class="btn-comment-submit" onclick="window.submitPostComment('${safePostId}', ${postIndex}, '${safeCommentId}')" style="padding: 0.35rem 1rem; font-size: 0.82rem; background: ${isReply ? threadColor : '#00f3ff'}; color: #0a0f1e; border: none; font-weight: 700;">
            답글 등록
          </button>
        </div>
      </div>
    </div>
  `;
}

/**
 * 댓글 작성 폼 렌더링 (로그인 여부에 따라 분기)]
 */
function renderCommentForm(postId, postIndex) {
  const formBox = document.getElementById("cafe-comment-form-box");
  if (!formBox) return;

  const sidebarNameEl = document.getElementById("sidebar-user-name");
  const sidebarRoleBadgeEl = document.getElementById("sidebar-user-badge");
  const currentUserName = sidebarNameEl ? sidebarNameEl.textContent.trim() : "";
  const currentUserBadge = sidebarRoleBadgeEl ? sidebarRoleBadgeEl.textContent.trim() : "";
  // 실제 로그인 인증 상태로만 판별 ("방문자님" 텍스트로 인해 비로그인에 폼이 열리던 버그 수정)
  const isLoggedIn = Boolean(auth.currentUser || window.isLoggedIn);

  if (!isLoggedIn) {
    formBox.innerHTML = `
      <div class="cafe-comment-login-prompt">
        <i class="fa-solid fa-lock" style="color: #00f3ff; margin-right: 0.35rem;"></i>
        댓글을 작성하려면 로그인이 필요합니다.
        <button type="button" class="btn-login-inline-trigger" onclick="if(typeof window.showAuthModal === 'function') window.showAuthModal('login');">
          로그인하기
        </button>
      </div>
    `;
    return;
  }

  const defaultAvatar = "https://lh3.googleusercontent.com/a/default-user=s96-c";
  const userAvatar = escapeHtml(sanitizeUrl(auth.currentUser && auth.currentUser.photoURL, defaultAvatar));
  const safePostId = escapeHtml(postId || "");

  // 현재 로그인한 계정이 3가지 관리자 등급이면 이름 및 우측 등급 배지 대신 등급명만 단독 표기
  const currentRoleKey = String(window.currentUserRole || "").trim().toLowerCase() || findAdminRoleKeyByText(currentUserBadge);
  const adminLabel = getAdminRoleDisplayLabel(currentRoleKey);
  const authorLineHtml = adminLabel
    ? `<span>${escapeHtml(adminLabel)}</span>`
    : `<span>${escapeHtml(currentUserName || '회원')}</span>
      <span class="comment-role-badge">${escapeHtml(currentUserBadge || '일반회원')}</span>`;

  formBox.innerHTML = `
    <div class="comment-form-author-line">
      <img src="${userAvatar}" class="comment-avatar" alt="Avatar">
      ${authorLineHtml}
    </div>
    <textarea id="cafe-main-comment-input" class="cafe-comment-textarea" placeholder="댓글을 남겨보세요. 매너 있는 대화를 부탁드립니다."></textarea>
    <div class="cafe-comment-form-footer">
      <span style="font-size: 0.75rem; color: #64748b;"><i class="fa-regular fa-face-smile"></i> 건전한 소통 문화를 만들어가요</span>
      <button type="button" class="btn-comment-submit" onclick="window.submitPostComment('${safePostId}', ${postIndex}, null)">
        <i class="fa-solid fa-paper-plane"></i> 댓글 등록
      </button>
    </div>
  `;
}

/**
 * 댓글 및 대댓글 Firestore 저장 및 상태 갱신]
 */
async function submitPostComment(postId, postIndex, parentId = null) {
  if (isSubmittingComment) return;
  const sidebarNameEl = document.getElementById("sidebar-user-name");
  const sidebarRoleBadgeEl = document.getElementById("sidebar-user-badge");
  const currentUserName = sidebarNameEl ? sidebarNameEl.textContent.trim() : "";
  const currentUserBadge = sidebarRoleBadgeEl ? sidebarRoleBadgeEl.textContent.trim() : "";
  const isLoggedIn = Boolean(auth.currentUser || window.isLoggedIn);

  if (!isLoggedIn) {
    if (typeof window.showAuthModal === "function") {
      window.showAuthModal("login");
    } else {
      alert("댓글 작성을 위해 먼저 로그인해 주세요.");
    }
    return;
  }

  let content = "";
  let inputEl = null;

  if (parentId) {
    inputEl = document.getElementById(`reply-input-${parentId}`);
    if (inputEl) content = inputEl.value.trim();
  } else {
    inputEl = document.getElementById("cafe-main-comment-input");
    if (inputEl) content = inputEl.value.trim();
  }

  if (!content) {
    alert("댓글 내용을 입력해 주세요.");
    if (inputEl) inputEl.focus();
    return;
  }

  const currentUid = auth.currentUser ? auth.currentUser.uid : (window.currentUserUid || "");
  const authorRole = String(window.currentUserRole || "user").trim().toLowerCase();
  const adminRoleLabel = getAdminRoleDisplayLabel(authorRole);
  const userAvatar = (auth.currentUser && auth.currentUser.photoURL) ? auth.currentUser.photoURL : "https://lh3.googleusercontent.com/a/default-user=s96-c";
  const now = new Date();
  const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}. ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  // 작성자 UID의 최신 등급을 메모리 캐시에도 즉시 반영해 방금 등록한 댓글이 즉각 일치되도록 보장
  if (currentUid) {
    authorProfileRoleCache.set(currentUid, authorRole);
  }

  // 대댓글 대상 부모 표시명 추출 (관리자 등급 부모 댓글은 실명 대신 등급명을 저장)
  let parentAuthorName = "";
  if (parentId && Array.isArray(window.currentLoadedComments)) {
    const parentComment = window.currentLoadedComments.find(c => c.id === parentId);
    if (parentComment) {
      parentAuthorName = resolveCommentAuthorDisplay(parentComment).displayName;
    }
  }

  const commentData = {
    content: content,
    authorName: currentUserName || "회원",
    authorUid: currentUid,
    authorPhoto: userAvatar,
    authorRole: authorRole,
    authorRoleLabel: adminRoleLabel || currentUserBadge || "일반회원",
    parentId: parentId || null,
    parentAuthorName: parentAuthorName || null,
    createdAtMs: Date.now(),
    dateStr: dateStr
  };

  const post = window.combinedPosts ? window.combinedPosts[postIndex] : null;
  isSubmittingComment = true;

  try {
    if (postId && !postId.startsWith("local-")) {
      const commentsRef = collection(db, "community_posts", postId, "comments");
      await addDoc(commentsRef, {
        ...commentData,
        createdAt: serverTimestamp()
      });

      await updateDoc(doc(db, "community_posts", postId), {
        commentCount: increment(1)
      }).catch(() => {});

      if (post) post.commentCount = (post.commentCount || 0) + 1;
    } else if (post) {
      post.comments = post.comments || [];
      post.comments.push({ id: "local-comment-" + Date.now(), ...commentData });
      post.commentCount = post.comments.length;
    }

    if (inputEl) inputEl.value = "";
    await loadPostComments(postId, postIndex);
  } catch (err) {
    console.error("댓글 저장 실패:", err);
    alert("댓글 저장 중 오류가 발생했습니다: " + err.message);
  } finally {
    isSubmittingComment = false;
  }
}

window.submitPostComment = submitPostComment;

/**
 * 댓글 삭제 함수]
 */
async function deletePostComment(postId, postIndex, commentId) {
  if (!confirm("댓글을 삭제하시겠습니까?")) return;

  const post = window.combinedPosts ? window.combinedPosts[postIndex] : null;

  if (postId && !postId.startsWith("local-")) {
    try {
      // 대댓글이 달린 부모 댓글 삭제 시 대댓글 고아화를 막기 위해 소프트 삭제 처리
      const hasReplies =
        Array.isArray(window.currentLoadedComments) &&
        window.currentLoadedComments.some((c) => c.parentId === commentId);

      if (hasReplies) {
        await updateDoc(doc(db, "community_posts", postId, "comments", commentId), {
          content: "삭제된 댓글입니다.",
          isDeleted: true
        });
      } else {
        await deleteDoc(doc(db, "community_posts", postId, "comments", commentId));
        await updateDoc(doc(db, "community_posts", postId), {
          commentCount: increment(-1)
        }).catch(() => {});
        if (post && post.commentCount > 0) post.commentCount = post.commentCount - 1;
      }
    } catch (err) {
      console.error("댓글 삭제 실패:", err);
      alert("댓글 삭제 중 오류가 발생했습니다: " + err.message);
      return;
    }
  } else {
    if (post && post.comments) {
      post.comments = post.comments.filter(c => c.id !== commentId && c.parentId !== commentId);
      post.commentCount = post.comments.length;
    }
  }

  await loadPostComments(postId, postIndex);
}

window.deletePostComment = deletePostComment;

/**
 * 대댓글 작성 폼 토글 함수]
 */
function toggleReplyForm(commentId, postId, postIndex) {
  const wrap = document.getElementById(`reply-form-wrap-${commentId}`);
  if (!wrap) return;

  const isHidden = wrap.style.display === "none" || !wrap.style.display;
  wrap.style.display = isHidden ? "block" : "none";

  if (isHidden) {
    const input = document.getElementById(`reply-input-${commentId}`);
    if (input) input.focus();
  }
}

window.toggleReplyForm = toggleReplyForm;


/**
 * 글쓰기 폼 입력 데이터 및 첨부파일 완전 초기화 엔진 - 취소 또는 다른 카테고리 이동 시 잔여 데이터 제거
 */
function resetCafeWriteForm() {
  window.editingPostId = null;
  const titleEl = document.getElementById("write-title-input");
  const contentEl = document.getElementById("write-content-input");
  const editorEl = document.getElementById("write-content-editor");
  const tagsEl = document.getElementById("write-tags-input");
  const noticeCheck = document.getElementById("write-notice-check");
  const photoInput = document.getElementById("write-photo-input");
  const fileInput = document.getElementById("write-file-input");
  const submitBtnTop = document.getElementById("btn-submit-cafe-post");
  const submitBtnBottom = document.getElementById("btn-submit-cafe-post-bottom");

  if (titleEl) titleEl.value = "";
  if (contentEl) contentEl.value = "";
  if (editorEl) editorEl.innerHTML = "";
  if (tagsEl) tagsEl.value = "";
  if (noticeCheck) noticeCheck.checked = false;
  if (photoInput) photoInput.value = "";
  if (fileInput) fileInput.value = "";
  if (submitBtnTop) submitBtnTop.textContent = "등록";
  if (submitBtnBottom) submitBtnBottom.textContent = "등록";

  window.attachedPhotos = [];
  window.attachedFiles = [];
  if (typeof window.renderPhotoPreviews === "function") window.renderPhotoPreviews();
  if (typeof window.renderFilePreviews === "function") window.renderFilePreviews();
}

window.resetCafeWriteForm = resetCafeWriteForm;

function showCafeWriteSection() {
  // 신규 글쓰기 진입 시 이전 작성 잔여 데이터 완전 초기화
  if (!window.editingPostId) {
    resetCafeWriteForm();
  }

  const currentUid = auth.currentUser ? auth.currentUser.uid : (window.currentUserUid || "");
  const sidebarNameEl = document.getElementById("sidebar-user-name");
  const sidebarRoleBadgeEl = document.getElementById("sidebar-user-badge");
  const currentUserName = sidebarNameEl ? sidebarNameEl.textContent.trim() : "";
  const currentUserBadge = sidebarRoleBadgeEl ? sidebarRoleBadgeEl.textContent.trim() : "";
  const userRole = (window.currentUserRole || "").toLowerCase();
  const allowedAdminRoles = ["super_admin", "admin", "admin_user"];
  const isAllowedAdmin = allowedAdminRoles.includes(userRole);

  const isLoggedIn = Boolean(auth.currentUser || window.isLoggedIn || (currentUid && currentUserName && currentUserName !== "방문자님" && currentUserName !== "로그인 필요"));

  // 비로그인 사용자가 글쓰기 시도 시 로그인 모달 팝업으로 자연스럽게 유도
  if (!isLoggedIn) {
    if (typeof window.showAuthModal === "function") {
      window.showAuthModal("login");
    } else {
      alert("글쓰기는 로그인 후 이용하실 수 있습니다.");
    }
    return;
  }

  // 카테고리별 글쓰기 권한 검증 가드 - 미인가 등급의 글 작성 차단
  if (userRole !== "super_admin") {
    if (currentBoard !== "all") {
      const currentCat = currentCategories.find(c => c.id === currentBoard);
      if (currentCat) {
        const allowed = Array.isArray(currentCat.writeRoles) ? currentCat.writeRoles : availableRoles.map(r => r.key);
        if (!allowed.includes(userRole)) {
          alert(`[${currentCat.name}] 카테고리는 회원님의 등급에 글쓰기 권한이 부여되지 않았습니다.`);
          return;
        }
      }
    } else {
      // '전체글보기'인 경우 글 작성이 허용된 카테고리가 최소 1개 이상 존재하는지 확인
      const writeableCat = currentCategories.find(c => {
        if (c.type === "divider") return false;
        const allowed = Array.isArray(c.writeRoles) ? c.writeRoles : availableRoles.map(r => r.key);
        return allowed.includes(userRole);
      });
      if (!writeableCat) {
        alert("현재 회원님의 등급으로 작성 가능한 커뮤니티 카테고리가 없습니다.");
        return;
      }
    }
  }

  const postListSection = document.getElementById("cafe-post-list-section");
  const postWriteSection = document.getElementById("cafe-post-write-section");
  const postDetailSection = document.getElementById("cafe-post-detail-section");
  const postCategoryManageSection = document.getElementById("cafe-category-manage-section");

  // 글 작성 폼 전환 시 목록/상세보기/카테고리 관리 섹션 배타적 숨김 처리
  if (postListSection) postListSection.style.display = "none";
  if (postDetailSection) postDetailSection.style.display = "none";
  if (postCategoryManageSection) postCategoryManageSection.style.display = "none";
  if (postWriteSection) postWriteSection.style.display = "block";

  // 사용자가 작성 가능한 카테고리만 셀렉트 옵션으로 재구성 (수정 모드에서는 기존 게시글 카테고리 유지)
  renderWriteBoardSelect();
  const writeBoardSelect = document.getElementById("write-board-select");
  if (writeBoardSelect) {
    const targetBoardVal = window.editingPostBoard || (currentBoard && currentBoard !== "all" ? currentBoard : "");
    if (targetBoardVal) {
      const exists = Array.from(writeBoardSelect.options).some((opt) => opt.value === targetBoardVal);
      if (exists) {
        writeBoardSelect.value = targetBoardVal;
      } else if (writeBoardSelect.options.length > 0) {
        writeBoardSelect.selectedIndex = 0;
      }
    } else if (writeBoardSelect.options.length > 0) {
      writeBoardSelect.selectedIndex = 0;
    }
  }

  // 관리자 전용 공지글 설정 체크박스 표출 및 초기화
  const noticeCheckWrap = document.getElementById("write-notice-check-wrapper");
  const noticeCheck = document.getElementById("write-notice-check");
  if (noticeCheckWrap) {
    noticeCheckWrap.style.display = isAllowedAdmin ? "inline-flex" : "none";
    if (noticeCheck && !window.editingPostId) {
      noticeCheck.checked = (currentBoard === "notice");
    }
  }

  const mainCard = document.querySelector(".cafe-main-card");
  if (mainCard) mainCard.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * 게시글 목록 메인 뷰 전환 모듈 - 카테고리 관리 섹션 숨김 보장]
 */
function showCafeListSection() {
  const postListSection = document.getElementById("cafe-post-list-section");
  const postWriteSection = document.getElementById("cafe-post-write-section");
  const postDetailSection = document.getElementById("cafe-post-detail-section");
  const postCategoryManageSection = document.getElementById("cafe-category-manage-section");

  // 글쓰기 화면 이탈 시 미완료 작성 내용 및 첨부 데이터 완전 초기화
  resetCafeWriteForm();

  // 게시글 목록 전환 시 글쓰기/상세보기/카테고리 관리 섹션을 확실하게 숨겨 화면 겹침 방지
  if (postWriteSection) postWriteSection.style.display = "none";
  if (postDetailSection) postDetailSection.style.display = "none";
  if (postCategoryManageSection) postCategoryManageSection.style.display = "none";
  if (postListSection) postListSection.style.display = "block";
}

/**
 * 카테고리 관리 · 설정 인라인 에디터 뷰 전환 모듈]
 */
function showCafeCategoryManageSection() {
  const postListSection = document.getElementById("cafe-post-list-section");
  const postWriteSection = document.getElementById("cafe-post-write-section");
  const postDetailSection = document.getElementById("cafe-post-detail-section");
  const postCategoryManageSection = document.getElementById("cafe-category-manage-section");

  // 카테고리 관리 전환 시 목록/글쓰기/상세보기 섹션 배타적 숨김 처리
  if (postListSection) postListSection.style.display = "none";
  if (postWriteSection) postWriteSection.style.display = "none";
  if (postDetailSection) postDetailSection.style.display = "none";
  if (postCategoryManageSection) postCategoryManageSection.style.display = "block";

  if (typeof window.initCategoryManageEditor === "function") {
    window.initCategoryManageEditor();
  }
}

window.showCafeDetailSection = showCafeDetailSection;
window.viewPostDetail = showCafeDetailSection;
window.showCafeWriteSection = showCafeWriteSection;
window.showCafeListSection = showCafeListSection;
window.showCafeCategoryManageSection = showCafeCategoryManageSection;

window.openImageLightbox = function(src) {
  const safeSrc = sanitizeUrl(src, "");
  if (!safeSrc) return;
  const existing = document.getElementById("image-lightbox-modal");
  if (existing) existing.remove();

  const html = `
    <div id="image-lightbox-modal" onclick="this.remove()" style="display: flex; position: fixed; inset: 0; background: rgba(0,0,0,0.92); align-items: center; justify-content: center; z-index: 100000; padding: 1.5rem; cursor: zoom-out;">
      <div style="position: relative; max-width: 95vw; max-height: 95vh; text-align: center;">
        <img src="${escapeHtml(safeSrc)}" style="max-width: 95vw; max-height: 88vh; border-radius: 14px; box-shadow: 0 25px 60px rgba(0,0,0,0.9); border: 1px solid rgba(0,243,255,0.5); object-fit: contain;" alt="원본 이미지">
        <div style="color: #00f3ff; font-size: 0.95rem; font-weight: 700; margin-top: 0.75rem;"><i class="fa-solid fa-xmark"></i> 클릭하면 화면이 닫힙니다</div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML("beforeend", html);
};

window.editPost = function(postIndex) {
  const post = window.combinedPosts[postIndex];
  if (!post) return;

  window.editingPostId = post.id;
  window.editingPostBoard = post.board || "notice";

  const boardSelect = document.getElementById("write-board-select");
  const prefixSelect = document.getElementById("write-prefix-select");
  const titleInput = document.getElementById("write-title-input");
  const contentInput = document.getElementById("write-content-input");
  const contentEditor = document.getElementById("write-content-editor");
  const tagsInput = document.getElementById("write-tags-input");
  const noticeCheck = document.getElementById("write-notice-check");

  if (boardSelect) boardSelect.value = post.board || "notice";
  if (prefixSelect) prefixSelect.value = post.prefix || "일반";
  if (titleInput) titleInput.value = post.title || "";
  if (contentInput) contentInput.value = post.content || "";
  if (tagsInput) tagsInput.value = post.tags || "";

  // 수정 시 기존 공지글 여부 체크박스 상태 복원
  if (noticeCheck) {
    noticeCheck.checked = (post.isNotice === true || post.board === "notice" || post.prefix === "공지" || post.prefix === "필독");
  }

  if (contentEditor) {
    if (post.contentHtml) {
      contentEditor.innerHTML = sanitizeRichHtml(post.contentHtml);
    } else {
      let editorHtml = escapeHtml(post.content || "").replace(/\n/g, "<br>");
      if (post.photos && post.photos.length > 0) {
        editorHtml += post.photos.map(p => `
          <div class="editor-inline-image-wrap" contenteditable="false" style="margin: 1.25rem 0; text-align: center; user-select: none;">
            <div class="editor-inline-image-box">
              <img src="${escapeHtml(sanitizeUrl(p.dataUrl, ''))}" style="max-width: 100%; max-height: 550px; object-fit: contain; display: block;" alt="${escapeHtml(p.name || '이미지')}">
            </div>
          </div>
          <p><br></p>
        `).join("");
      }
      contentEditor.innerHTML = editorHtml;
    }

    // 수정 화면에서도 모든 인라인 이미지에 마우스 호버 전용 삭제(X) 버튼이 동작하도록 보정
    ensureEditorInlineImageControls(contentEditor);
  }

  window.attachedPhotos = post.photos ? [...post.photos] : [];
  window.attachedFiles = post.files ? [...post.files] : [];

  renderPhotoPreviews();
  renderFilePreviews();

  showCafeWriteSection();

  const submitBtnTop = document.getElementById("btn-submit-cafe-post");
  const submitBtnBottom = document.getElementById("btn-submit-cafe-post-bottom");
  if (submitBtnTop) submitBtnTop.textContent = "수정 완료";
  if (submitBtnBottom) submitBtnBottom.textContent = "수정 완료";
};

window.deletePost = async function(postIndex) {
  const post = window.combinedPosts[postIndex];
  if (!post) return;

  if (!confirm(`'${post.title}' 게시글을 정말 삭제하시겠습니까?\n삭제된 데이터는 deleted_community_posts 백업 보관소에 보존됩니다.`)) {
    return;
  }

  try {
    await addDoc(collection(db, "deleted_community_posts"), {
      originalPostId: post.id || "",
      board: post.board || "notice",
      prefix: post.prefix || "일반",
      title: post.title || "",
      content: post.content || "",
      tags: post.tags || "",
      authorName: post.authorName || "",
      authorUid: post.authorUid || "",
      deletedBy: auth.currentUser ? auth.currentUser.uid : "",
      deletedAt: serverTimestamp()
    });
  } catch (e) {}

  if (post.id && !post.id.startsWith("local-")) {
    try {
      // 분리 저장된 본문 서브컬렉션과 루트 문서를 함께 삭제 (실패 시 예외 무시하지 않고 안내)
      await deleteDoc(doc(db, "community_posts", post.id, "detail", "body")).catch(() => {});
      await deleteDoc(doc(db, "community_posts", post.id));
    } catch (e) {
      console.error("게시글 삭제 실패:", e);
      alert("게시글 삭제 권한이 없거나 네트워크 오류가 발생했습니다.\n(" + (e.message || e) + ")");
      return;
    }
  }

  alert("게시글이 성공적으로 삭제되었습니다.");
  showCafeListSection();
  fetchCommunityPosts();
};

async function submitNewPost() {
  if (isSubmittingPost) return false;
  const currentUser = auth.currentUser;
  if (!currentUser) {
    alert("게시글을 작성하려면 먼저 로그인해 주세요.");
    return false;
  }
  const sidebarName = document.getElementById("sidebar-user-name")?.textContent;
  const authorName = currentUser.displayName || (sidebarName && sidebarName !== "회원님" && sidebarName !== "방문자님" ? sidebarName : "가입회원");

  const boardEl = document.getElementById("write-board-select");
  const titleEl = document.getElementById("write-title-input");
  const contentEl = document.getElementById("write-content-input");
  const editorEl = document.getElementById("write-content-editor");
  const tagsEl = document.getElementById("write-tags-input");

  const board = boardEl ? boardEl.value : "notice";
  let prefix = "일반";
  const title = titleEl ? titleEl.value.trim() : "";
  const content = editorEl && editorEl.innerText ? editorEl.innerText.trim() : (contentEl ? contentEl.value.trim() : "");
  const contentHtml = editorEl ? getCleanEditorContentHtml(editorEl) : content.replace(/\n/g, "<br>");
  const tags = tagsEl ? tagsEl.value.trim() : "";

  const noticeCheckEl = document.getElementById("write-notice-check");
  const userRole = (window.currentUserRole || "").toLowerCase();
  const canSetNotice = ADMIN_ROLE_KEYS.includes(userRole);
  const isNotice = canSetNotice && ((noticeCheckEl && noticeCheckEl.checked) || board === "notice");
  if (isNotice) {
    prefix = "공지";
  }

  if (!title || !content) {
    alert("제목과 내용을 모두 입력해 주세요.");
    return false;
  }

  if (userRole !== "super_admin") {
    const targetCat = currentCategories.find((c) => c.id === board);
    if (targetCat) {
      const allowed = Array.isArray(targetCat.writeRoles) ? targetCat.writeRoles : availableRoles.map((r) => r.key);
      if (!allowed.includes(userRole)) {
        alert(`[${targetCat.name}] 카테고리는 회원님의 등급에 글쓰기 권한이 없습니다.`);
        return false;
      }
    }
  }

  const now = new Date();
  const dateStr = now.getFullYear() + "." + String(now.getMonth() + 1).padStart(2, "0") + "." + String(now.getDate()).padStart(2, "0") + ".";

  // 본문(contentHtml)에 이미 삽입된 사진의 중복 Base64 저장 제거
  const photos = (window.attachedPhotos || []).map((p) => ({
    name: p.name || "",
    dataUrl: contentHtml.includes(p.dataUrl || "__none__") ? "" : p.dataUrl || ""
  }));
  const files = [...(window.attachedFiles || [])];

  const authorUid = currentUser.uid;
  const authorRole = (window.currentUserRole || "user").toLowerCase();
  // 이력서 게시판(resume) 또는 열람 권한이 '비밀글/관리자 전용(admin)'인 카테고리는 모두 비밀글로 강제 지정
  const selectedCatMeta = currentCategories.find((c) => c.id === board);
  const isSecret = board === "resume" || (selectedCatMeta ? selectedCatMeta.readPermission === "admin" : false);

  if (authorUid) {
    authorProfileRoleCache.set(authorUid, authorRole);
  }

  // 대용량 본문 및 첨부파일 크기 사전 검사 (Firestore 단일 문서 1MB 제한 방어)
  const detailPayload = { content, contentHtml, tags, photos, files, updatedAt: serverTimestamp() };
  const approxSizeBytes = new Blob([JSON.stringify(detailPayload)]).size;
  if (approxSizeBytes > 950000) {
    alert("본문 이미지 및 첨부파일 총 용량이 허용 한도(약 950KB)를 초과했습니다. 첨부파일이나 사진 수를 줄여 주세요.");
    return false;
  }

  // 루트 목록 문서는 경량 메타데이터만 저장하며, 비밀글/이력서는 본문 요약도 비워 보호 서브컬렉션(detail/body)에만 보관
  const summaryContent = isSecret ? "" : content.slice(0, 300);
  const photoCount = (window.attachedPhotos || []).length;
  const fileCount = files.length;

  isSubmittingPost = true;
  try {
    if (window.editingPostId && !window.editingPostId.startsWith("local-")) {
      const targetPostId = window.editingPostId;
      // 관리자가 타인 글을 수정할 때 원작성자의 authorRole을 덮어쓰지 않도록 제외하고, 구형 루트 본문·첨부 필드는 정리
      await Promise.all([
        updateDoc(doc(db, "community_posts", targetPostId), {
          board,
          prefix,
          title,
          content: summaryContent,
          contentHtml: deleteField(),
          photos: deleteField(),
          files: deleteField(),
          isSecret,
          tags: isSecret ? "" : tags,
          photoCount,
          fileCount,
          hasDetailSubdoc: true,
          isNotice: Boolean(isNotice)
        }),
        setDoc(doc(db, "community_posts", targetPostId, "detail", "body"), detailPayload)
      ]);
      window.editingPostId = null;
      window.editingPostBoard = null;
      alert("게시글이 성공적으로 수정되었습니다.");
    } else {
      const createdRef = await addDoc(collection(db, "community_posts"), {
        board,
        prefix,
        title,
        content: summaryContent,
        isSecret,
        authorUid,
        tags: isSecret ? "" : tags,
        authorName,
        authorRole,
        commentCount: 0,
        views: 1,
        dateStr,
        photoCount,
        fileCount,
        hasDetailSubdoc: true,
        createdAt: serverTimestamp(),
        isNotice: Boolean(isNotice)
      });
      await setDoc(doc(db, "community_posts", createdRef.id, "detail", "body"), detailPayload);
      alert("게시글이 성공적으로 등록되었습니다!");
    }

    if (titleEl) titleEl.value = "";
    if (contentEl) contentEl.value = "";
    if (editorEl) editorEl.innerHTML = "";
    if (tagsEl) tagsEl.value = "";
    window.attachedPhotos = [];
    window.attachedFiles = [];
    renderPhotoPreviews();
    renderFilePreviews();

    showCafeListSection();
    fetchCommunityPosts();
  } catch (err) {
    console.error("게시글 저장 중 예외 발생:", err);
    alert("저장 중 오류가 발생했습니다: " + err.message);
  } finally {
    isSubmittingPost = false;
  }
  return false;
}

window.submitNewPost = submitNewPost;

function initEventHandlers() {
  const chkNotice = document.getElementById("chk-hide-notice");
  if (chkNotice) {
    chkNotice.addEventListener("change", (e) => {
      hideNotice = e.target.checked;
      currentPage = 1;
      renderCommunityTable();
    });
  }

  const selectPerPage = document.getElementById("select-per-page");
  if (selectPerPage) {
    selectPerPage.addEventListener("change", (e) => {
      itemsPerPage = parseInt(e.target.value, 10) || 15;
      currentPage = 1;
      renderCommunityTable();
    });
  }

  const selectPeriod = document.getElementById("search-period");
  const selectTarget = document.getElementById("search-target");
  const inputKeyword = document.getElementById("search-keyword");
  const btnSearch = document.getElementById("btn-cafe-search");
  const headerSearchInput = document.getElementById("header-search-keyword");
  const headerSearchClearBtn = document.getElementById("btn-header-search-clear");

  // 상단 빠른 검색창 지우기(×) 버튼 노출 상태 동기화 헬퍼
  const syncHeaderSearchClearBtn = (rawVal) => {
    if (headerSearchClearBtn) {
      headerSearchClearBtn.style.display = String(rawVal || "").trim().length > 0 ? "inline-flex" : "none";
    }
  };

  const runSearch = (overrideRawKeyword = null) => {
    if (selectPeriod) periodFilter = selectPeriod.value;
    if (selectTarget) targetFilter = selectTarget.value;
    const rawValue = overrideRawKeyword !== null
      ? overrideRawKeyword
      : (inputKeyword ? inputKeyword.value : (headerSearchInput ? headerSearchInput.value : ""));
    keywordFilter = String(rawValue || "").trim().toLowerCase();
    syncHeaderSearchClearBtn(rawValue);
    currentPage = 1;
    renderCommunityTable();
  };

  // 검색어 타이핑 시 150ms 디바운스를 적용하여 엔터 없이도 즉시 실시간 인메모리 필터링 수행
  let searchDebounceTimer = null;
  const debouncedSearch = (rawValue) => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => runSearch(rawValue), 150);
  };

  if (btnSearch) btnSearch.addEventListener("click", () => runSearch());
  if (inputKeyword) {
    inputKeyword.addEventListener("input", () => {
      // 하단 상세 검색창 입력값을 상단 인라인 검색창과 양방향 동기화
      if (headerSearchInput && headerSearchInput.value !== inputKeyword.value) {
        headerSearchInput.value = inputKeyword.value;
      }
      syncHeaderSearchClearBtn(inputKeyword.value);
      debouncedSearch(inputKeyword.value);
    });
    inputKeyword.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        clearTimeout(searchDebounceTimer);
        runSearch(inputKeyword.value);
      }
    });
  }
  if (headerSearchInput) {
    headerSearchInput.addEventListener("input", () => {
      // 상단 빠른 검색창 입력값을 하단 검색창과 동기화하고 실시간 필터링 실행
      if (inputKeyword && inputKeyword.value !== headerSearchInput.value) {
        inputKeyword.value = headerSearchInput.value;
      }
      syncHeaderSearchClearBtn(headerSearchInput.value);
      debouncedSearch(headerSearchInput.value);
    });
    headerSearchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        clearTimeout(searchDebounceTimer);
        runSearch(headerSearchInput.value);
      } else if (e.key === "Escape") {
        headerSearchInput.value = "";
        if (inputKeyword) inputKeyword.value = "";
        clearTimeout(searchDebounceTimer);
        runSearch("");
      }
    });
  }
  if (headerSearchClearBtn) {
    headerSearchClearBtn.addEventListener("click", () => {
      if (headerSearchInput) {
        headerSearchInput.value = "";
        headerSearchInput.focus();
      }
      if (inputKeyword) inputKeyword.value = "";
      clearTimeout(searchDebounceTimer);
      runSearch("");
    });
  }
  // 기간 및 대상 필터 변경 시 별도 검색 버튼 클릭 없이 즉시 실시간 반영
  if (selectPeriod) selectPeriod.addEventListener("change", () => runSearch());
  if (selectTarget) selectTarget.addEventListener("change", () => runSearch());

  const contentEditor = document.getElementById("write-content-editor");
  if (contentEditor) {
    ["keyup", "mouseup", "focus", "click"].forEach(evtName => {
      contentEditor.addEventListener(evtName, saveEditorSelection);
    });

    // 에디터 본문 내 인라인 이미지 호버 삭제(X) 버튼 클릭 이벤트 위임 (새 글 작성 및 수정 공용)
    if (!contentEditor.dataset.inlineImgRemoveBound) {
      contentEditor.dataset.inlineImgRemoveBound = "1";
      contentEditor.addEventListener("click", (e) => {
        const removeBtn = e.target.closest(".btn-inline-img-remove");
        if (!removeBtn) return;

        e.preventDefault();
        e.stopPropagation();
        const wrap = removeBtn.closest(".editor-inline-image-wrap") || removeBtn.closest(".editor-inline-image-box");
        if (wrap) {
          // 본문 인라인 이미지 삭제 시 상단 첨부 미리보기 배열에서도 함께 동기화 삭제
          const imgEl = wrap.querySelector("img");
          const imgSrc = imgEl ? imgEl.getAttribute("src") : "";
          wrap.remove();
          if (imgSrc && Array.isArray(window.attachedPhotos)) {
            const idx = window.attachedPhotos.findIndex((p) => p && p.dataUrl === imgSrc);
            if (idx !== -1) {
              window.attachedPhotos.splice(idx, 1);
              renderPhotoPreviews();
            }
          }
        }
      });
    }
  }

  const photoInput = document.getElementById("write-photo-input");
  if (photoInput) {
    // community.html의 onchange="window.handlePhotoSelect(event)" 단일 핸들러와 상호 연동
    photoInput.onchange = (e) => {
      if (typeof window.handlePhotoSelect === "function") {
        window.handlePhotoSelect(e);
      }
    };
  }

  const fileInput = document.getElementById("write-file-input");
  if (fileInput) {
    // HTML 인라인 onchange와 중복 실행되지 않도록 단일 handleFileSelect 핸들러로 통합 바인딩
    window.handleFileSelect = (e) => {
      const files = e && e.target && e.target.files ? Array.from(e.target.files) : [];
      const MAX_FILE_BYTES = 700 * 1024; // Firestore 1MB 문서 제한 방어를 위해 700KB 제한
      files.forEach((file) => {
        if (file.size > MAX_FILE_BYTES) {
          alert(`'${file.name}' 파일이 700KB를 초과합니다. 700KB 이하의 파일만 첨부할 수 있습니다.`);
          return;
        }
        const reader = new FileReader();
        reader.onload = (evt) => {
          const sizeKb = (file.size / 1024).toFixed(1) + " KB";
          window.attachedFiles.push({ name: file.name, size: sizeKb, dataUrl: evt.target.result });
          renderFilePreviews();
        };
        reader.readAsDataURL(file);
      });
      if (e && e.target) e.target.value = "";
    };
    fileInput.onchange = (e) => {
      window.handleFileSelect(e);
    };
  }
}

/**
 * 안전성이 검증된 DataURL을 Blob 객체로 디코딩하여 파일 다운로드를 실행하는 헬퍼 함수
 * @param {string} dataUrl - Base64 인코딩된 안전한 DataURL 문자열
 * @param {string} fileName - 저장할 원본 파일명
 */
function triggerDataUrlDownload(dataUrl, fileName) {
  try {
    const base64Marker = ";base64,";
    const markerIdx = dataUrl.indexOf(base64Marker);
    if (markerIdx === -1) {
      throw new Error("유효한 Base64 DataURL 형식이 아닙니다.");
    }

    // 헤더에서 MIME 타입 추출 (빈 MIME인 경우 일반 바이너리 스트림으로 대체)
    const header = dataUrl.slice(5, markerIdx);
    const mimePart = header.split(";")[0].trim();
    const mimeType = mimePart || "application/octet-stream";

    const base64Data = dataUrl.slice(markerIdx + base64Marker.length).replace(/\s+/g, "");
    const binaryStr = atob(base64Data);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    const blob = new Blob([bytes], { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);

    const tempLink = document.createElement("a");
    tempLink.href = blobUrl;
    tempLink.download = fileName || "download";
    tempLink.style.display = "none";
    document.body.appendChild(tempLink);
    tempLink.click();
    document.body.removeChild(tempLink);

    // 다운로드 트리거 완료 후 메모리 누수 방지를 위해 Object URL 해제
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch (err) {
    console.error("[Community] 첨부파일 Blob 다운로드 변환 실패:", err);
    alert("파일 다운로드 처리 중 오류가 발생했습니다.");
  }
}

function renderPhotoPreviews() {
  const grid = document.getElementById("write-photo-preview-grid");
  if (!grid) return;
  if (!window.attachedPhotos || window.attachedPhotos.length === 0) {
    grid.innerHTML = "";
    return;
  }
  grid.innerHTML = window.attachedPhotos.map((photo, idx) => `
    <div class="photo-preview-thumb">
      <img src="${escapeHtml(sanitizeUrl(photo.dataUrl, ''))}" style="width: 100%; height: 100%; object-fit: cover;" alt="${escapeHtml(photo.name || '첨부 사진')}">
      <button type="button" class="btn-photo-preview-remove" onclick="window.removeAttachedPhoto(${idx})" title="사진 삭제" aria-label="사진 삭제">✕</button>
    </div>
  `).join("");
}

function renderFilePreviews() {
  const list = document.getElementById("write-file-preview-list");
  if (!list) return;
  if (!window.attachedFiles || window.attachedFiles.length === 0) {
    list.innerHTML = "";
    return;
  }
  list.innerHTML = window.attachedFiles.map((file, idx) => `
    <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(15, 23, 42, 0.8); border: 1px solid rgba(0, 243, 255, 0.2); padding: 0.4rem 0.75rem; border-radius: 8px; font-size: 0.85rem; color: #cbd5e1;">
      <div style="display: flex; align-items: center; gap: 0.5rem; overflow: hidden;">
        <i class="fa-solid fa-paperclip" style="color: #00f3ff;"></i>
        <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 250px;">${escapeHtml(file.name)}</span>
        <span style="color: #64748b; font-size: 0.78rem;">(${escapeHtml(file.size)})</span>
      </div>
      <button type="button" onclick="window.removeAttachedFile(${idx})" style="background: transparent; color: #ef4444; border: none; cursor: pointer; padding: 0 0.3rem;">✕</button>
    </div>
  `).join("");
}

window.renderPhotoPreviews = renderPhotoPreviews;
window.renderFilePreviews = renderFilePreviews;

window.removeAttachedPhoto = function(idx) {
  const removed = window.attachedPhotos.splice(idx, 1)[0];
  renderPhotoPreviews();
  // 미리보기에서 삭제 시 본문 에디터의 동일 이미지도 함께 제거하여 양방향 동기화
  const editorEl = document.getElementById("write-content-editor");
  if (removed && removed.dataUrl && editorEl) {
    editorEl.querySelectorAll("img").forEach((img) => {
      if (img.getAttribute("src") === removed.dataUrl) {
        const wrap = img.closest(".editor-inline-image-wrap") || img.closest(".editor-inline-image-box");
        if (wrap) wrap.remove();
        else img.remove();
      }
    });
  }
};

window.removeAttachedFile = function(idx) {
  window.attachedFiles.splice(idx, 1);
  renderFilePreviews();
};

/* ==========================================================================
   카테고리 관리 · 설정 에디터 마스터 비즈니스 로직
   - Firestore settings/community_categories 문서 연동
   - HTML5 드래그 앤 드롭 순서 변경 및 세부 설정 폼 바인딩
   - 좌측 사이드바 메뉴 및 글쓰기 드롭다운 실시간 동적 렌더링
   ========================================================================== */

/**
 * Firestore roles 컬렉션에서 현재 등록된 모든 회원 등급 목록을 비동기 조회하여 동기화하는 함수]
 */
async function loadAvailableRoles() {
  try {
    const rolesSnap = await getDocs(collection(db, "roles"));
    if (!rolesSnap.empty) {
      const fetchedRoles = [];
      rolesSnap.forEach(docSnap => {
        const d = docSnap.data();
        fetchedRoles.push({
          key: docSnap.id,
          label: d.label || docSnap.id,
          createdAt: d.createdAt || 0
        });
      });
      fetchedRoles.sort((a, b) => {
        if (a.createdAt && b.createdAt) return a.createdAt - b.createdAt;
        return 0;
      });
      if (fetchedRoles.length > 0) {
        availableRoles = fetchedRoles;
      }
    }
  } catch (err) {
    console.warn("[Community] roles 컬렉션 동적 조회 예외 (기본 등급 유지):", err);
  }
}
window.loadAvailableRoles = loadAvailableRoles;

/**
 * 현재 선택된 카테고리 및 사용자 등급에 따라 글쓰기 버튼 노출/숨김을 실시간 제어하는 함수]
 * - 선택된 등급만 글쓰기 버튼이 노출되고, 선택되지 않은 등급은 버튼이 숨겨집니다.
 * - 최고 관리자(super_admin)는 모든 카테고리에서 글쓰기 버튼이 상시 노출됩니다.
 */
function updateWriteButtonVisibility() {
  const userRole = (window.currentUserRole || "").toLowerCase();
  const isSuperAdmin = (userRole === "super_admin");

  // 메인 및 사이드바 글쓰기 버튼 요소들
  const btnSidebarWrite = document.getElementById("btn-sidebar-write");
  const btnMainWrite = document.getElementById("btn-main-write");
  const btnBottomWrite = document.getElementById("btn-bottom-write");

  let canWrite = false;

  if (isSuperAdmin) {
    // 최고관리자는 모든 카테고리에서 글쓰기 허용
    canWrite = true;
  } else if (!userRole) {
    // 비로그인 방문자는 글쓰기 버튼 숨김
    canWrite = false;
  } else if (currentBoard === "all") {
    // '전체글보기'인 경우: 회원이 글을 작성할 수 있는 권한을 가진 카테고리가 1개 이상 있는지 확인
    canWrite = currentCategories.some(cat => {
      if (cat.type === "divider") return false;
      const allowed = Array.isArray(cat.writeRoles) ? cat.writeRoles : availableRoles.map(r => r.key);
      return allowed.includes(userRole);
    });
  } else {
    // 특정 카테고리인 경우: 해당 카테고리의 writeRoles에 현재 등급이 포함되어 있는지 확인
    const currentCat = currentCategories.find(c => c.id === currentBoard);
    if (currentCat) {
      const allowed = Array.isArray(currentCat.writeRoles) ? currentCat.writeRoles : availableRoles.map(r => r.key);
      canWrite = allowed.includes(userRole);
    }
  }

  const displayVal = canWrite ? "inline-flex" : "none";
  if (btnSidebarWrite) btnSidebarWrite.style.display = displayVal;
  if (btnMainWrite) btnMainWrite.style.display = displayVal;
  if (btnBottomWrite) btnBottomWrite.style.display = displayVal;

  // 게시글 상세보기 화면 내의 글쓰기 / 새 글 작성 버튼도 함께 동기화
  document.querySelectorAll("#cafe-post-detail-section .btn-cafe-write").forEach(btn => {
    if (btn.textContent.includes("글쓰기") || btn.textContent.includes("새 글")) {
      btn.style.display = displayVal;
    }
  });
}
window.updateWriteButtonVisibility = updateWriteButtonVisibility;

/**
 * Firestore에서 카테고리 설정 로드 함수
 */
async function loadCommunityCategories() {
  // 비로그인 시 불필요한 roles 조회(permission-denied 경고) 생략
  if (auth.currentUser) {
    await loadAvailableRoles();
  }

  try {
    const catDocRef = doc(db, "settings", "community_categories");
    const catDocSnap = await getDoc(catDocRef);
    if (catDocSnap.exists()) {
      const data = catDocSnap.data();
      if (Array.isArray(data.categories) && data.categories.length > 0) {
        // Firestore에 저장된 카테고리 데이터에 readPermission 및 writeRoles 필드가 누락된 경우 기본값으로 안전 보정
        currentCategories = data.categories.map(c => {
          if (c.type === "divider") return c;
          const defaultWriteRoles = (c.id === "notice") ? [...ADMIN_ROLE_KEYS] : availableRoles.map(r => r.key);
          return {
            ...c,
            description: c.description || "",
            readPermission: c.readPermission || (c.id === "resume" ? "admin" : "all"),
            writeRoles: Array.isArray(c.writeRoles) && c.writeRoles.length > 0 ? c.writeRoles : defaultWriteRoles
          };
        });
      } else {
        currentCategories = JSON.parse(JSON.stringify(DEFAULT_CATEGORIES));
      }
    } else {
      currentCategories = JSON.parse(JSON.stringify(DEFAULT_CATEGORIES));
      // 비로그인·일반 사용자 요청으로 Firestore 쓰기가 거부되지 않도록 설정 권한자/관리자인 경우에만 초기 시딩 수행
      const activeRole = (window.currentUserRole || "").toLowerCase();
      if (auth.currentUser && (window.canCommunitySetting || ADMIN_ROLE_KEYS.includes(activeRole))) {
        setDoc(catDocRef, {
          categories: DEFAULT_CATEGORIES,
          updatedAt: serverTimestamp()
        }).catch(console.error);
      }
    }
  } catch (e) {
    console.warn("[Category] 카테고리 로드 중 예외 발생:", e);
    currentCategories = JSON.parse(JSON.stringify(DEFAULT_CATEGORIES));
  }

  // Firestore 조회 완료 즉시 브라우저 로컬 스토리지에 캐싱하여 다음 접속 시 0.001초 로딩 보장
  try {
    localStorage.setItem("community_cached_categories", JSON.stringify(currentCategories));
  } catch (err) { }

  renderSidebarMenu();
  renderWriteBoardSelect();
  updateCategoryCounts();
  updateBoardTitleDisplay();
  // 카테고리 설정 로드 직후 현재 사용자의 글쓰기 권한에 맞춰 버튼 노출/숨김 즉시 동기화
  updateWriteButtonVisibility();
}

/**
 * 좌측 사이드바 메뉴 목록 동적 렌더링 함수
 */
function renderSidebarMenu() {
  const menuList = document.getElementById("cafe-sidebar-menu-list");
  if (!menuList) return;

  let html = `
    <li class="cafe-menu-item ${currentBoard === 'all' ? 'active' : ''}" data-board="all">
      <span class="cafe-menu-label">${renderCategoryIconSvg("layers")}<span class="cafe-menu-text">전체글보기</span></span>
      <span class="cafe-menu-count" id="count-all">0</span>
    </li>
  `;

  currentCategories.forEach((cat) => {
    if (cat.type === "divider") {
      html += `<li class="cafe-menu-divider"></li>`;
      return;
    }
    // 비공개 카테고리는 일반 사용자에게 숨김 처리, 관리자/설정 권한자에게는 표출
    if (!cat.isPublic && !window.canCommunitySetting) {
      return;
    }
    const safeCatId = escapeHtml(cat.id);
    const catIconSvg = renderCategoryIconSvg(cat.icon || "folder");
    const countDisplay = cat.showCount !== false ? `<span class="cafe-menu-count" id="count-${safeCatId}">0</span>` : "";
    const isActive = currentBoard === cat.id ? "active" : "";
    const privateBadge = !cat.isPublic ? `<span class="cat-item-private-badge">비공개</span>` : "";

    html += `
      <li class="cafe-menu-item ${isActive}" data-board="${safeCatId}">
        <span class="cafe-menu-label">${catIconSvg}<span class="cafe-menu-text">${escapeHtml(cat.name)}</span>${privateBadge}</span>
        ${countDisplay}
      </li>
    `;
  });

  menuList.innerHTML = html;

  // 사이드바 메뉴 클릭 이벤트 바인딩
  menuList.querySelectorAll(".cafe-menu-item").forEach(item => {
    item.addEventListener("click", () => {
      menuList.querySelectorAll(".cafe-menu-item").forEach(m => m.classList.remove("active"));
      item.classList.add("active");
      currentBoard = item.getAttribute("data-board");
      currentPage = 1;
      showCafeListSection();
      updateBoardTitleDisplay();
      renderCommunityTable();
      // 카테고리 전환 시 해당 카테고리의 글쓰기 권한에 맞춰 글쓰기 버튼 노출/숨김 즉시 갱신
      updateWriteButtonVisibility();
    });
  });

  // 사이드바 메뉴 HTML 구성 완료 후 현재 로드된 게시글 데이터(window.combinedPosts)를 기반으로 카테고리별 글 수 뱃지 실시간 동기화 갱신
  updateCategoryCounts();
}

/**
 * 글쓰기 폼 내 카테고리(게시판) 선택 셀렉트 박스 동적 빌드 함수
 * - 현재 로그인한 사용자가 글쓰기 권한을 보유한 카테고리만 옵션으로 노출 (최고 관리자는 전체 노출)
 */
function renderWriteBoardSelect() {
  const selectEl = document.getElementById("write-board-select");
  if (!selectEl) return;

  const userRole = (window.currentUserRole || "").toLowerCase();
  const isSuperAdmin = (userRole === "super_admin");

  let html = "";
  currentCategories.forEach(cat => {
    if (cat.type === "divider") return;

    // 사용자가 글쓰기 권한을 가진 카테고리만 옵션으로 노출하여 미인가 작성을 원천 방지
    const allowed = Array.isArray(cat.writeRoles) ? cat.writeRoles : availableRoles.map(r => r.key);
    if (!isSuperAdmin && userRole && !allowed.includes(userRole)) {
      return;
    }

    html += `<option value="${escapeHtml(cat.id)}">${escapeHtml(cat.name)}</option>`;
  });

  selectEl.innerHTML = html;
  if (currentBoard && currentBoard !== "all") {
    const exists = Array.from(selectEl.options).some(opt => opt.value === currentBoard);
    if (exists) {
      selectEl.value = currentBoard;
    }
  }
}

/**
 * 카테고리 ID로부터 순수 텍스트 라벨을 조회하는 함수
 */
function getBoardLabel(boardId) {
  if (boardId === "all") return "전체글보기";
  const cat = currentCategories.find(c => c.id === boardId);
  if (cat) return cat.name || "커뮤니티";
  return "커뮤니티";
}

/**
 * 카테고리 ID로부터 선형 SVG 아이콘과 안전한 텍스트가 결합된 HTML 라벨을 반환하는 함수
 * @param {string} boardId - 카테고리 ID
 * @returns {string} SVG 아이콘 + 카테고리명 HTML 문자열
 */
function getBoardLabelHtml(boardId) {
  if (boardId === "all") {
    return `${renderCategoryIconSvg("layers")}<span>전체글보기</span>`;
  }
  const cat = currentCategories.find(c => c.id === boardId);
  if (cat) {
    return `${renderCategoryIconSvg(cat.icon || "folder")}<span>${escapeHtml(cat.name || "")}</span>`;
  }
  return `${renderCategoryIconSvg("layers")}<span>커뮤니티</span>`;
}

/**
 * 상단 게시판 제목 및 카테고리 안내 문구 헤더 업데이트 함수
 */
function updateBoardTitleDisplay() {
  const titleEl = document.getElementById("board-title-display");
  if (titleEl) {
    titleEl.innerHTML = getBoardLabelHtml(currentBoard);
  }

  // 게시판 제목 바로 아래 카테고리 주의 및 설명 문구 갱신
  const descWrap = document.getElementById("board-desc-wrapper");
  const descEl = document.getElementById("board-desc-display");
  if (descWrap && descEl) {
    if (currentBoard === "all") {
      // 전체글보기 모드에서는 개별 카테고리 주의사항을 표시하지 않고 숨김 처리
      descWrap.style.display = "none";
      descEl.textContent = "";
    } else {
      // 현재 선택된 카테고리 설정 정보 조회
      const curCat = currentCategories.find(c => c.id === currentBoard);
      const descText = (curCat && curCat.description) ? curCat.description.trim() : "";
      if (descText) {
        // 주의 및 설명 내용이 있는 경우 정보 박스 노출 및 텍스트 반영
        descEl.textContent = descText;
        descWrap.style.display = "flex";
      } else {
        // 주의 및 설명 내용이 비어있으면 숨김 처리
        descWrap.style.display = "none";
        descEl.textContent = "";
      }
    }
  }
}

/**
 * 동적 카테고리별 글 수 집계 및 뱃지 업데이트 함수
 */
function updateCategoryCounts() {
  const allPosts = window.combinedPosts || [];
  const countAllEl = document.getElementById("count-all");
  if (countAllEl) countAllEl.textContent = allPosts.length.toLocaleString();

  currentCategories.forEach(cat => {
    if (cat.type === "divider") return;
    const countEl = document.getElementById(`count-${cat.id}`);
    if (countEl) {
      let c = 0;
      if (cat.id === "notice") {
        c = allPosts.filter(p => p.board === "notice" || p.isNotice === true || p.prefix === "공지" || p.prefix === "필독").length;
      } else {
        c = allPosts.filter(p => p.board === cat.id).length;
      }
      countEl.textContent = c.toLocaleString();
    }
  });

  const totalDisplay = document.getElementById("total-count-display");
  if (totalDisplay && !keywordFilter && periodFilter === "all") {
    const checkNoticeFn = (p) => p.board === "notice" || p.isNotice === true || p.prefix === "공지" || p.prefix === "필독";
    if (currentBoard === "all") {
      const noticeCnt = allPosts.filter(checkNoticeFn).length;
      if (hideNotice) {
        const normalCnt = allPosts.filter(p => p.board !== "notice").length;
        totalDisplay.textContent = `일반 ${normalCnt.toLocaleString()}개의 글 (공지 숨김)`;
      } else if (noticeCnt > 0) {
        totalDisplay.textContent = `전체 ${allPosts.length.toLocaleString()}개의 글 (공지 ${noticeCnt.toLocaleString()})`;
      } else {
        totalDisplay.textContent = `전체 ${allPosts.length.toLocaleString()}개의 글`;
      }
    } else if (currentBoard === "notice") {
      const filtered = allPosts.filter(checkNoticeFn);
      totalDisplay.textContent = `${filtered.length.toLocaleString()}개의 글`;
    } else {
      const filtered = allPosts.filter(p => p.board === currentBoard);
      totalDisplay.textContent = `${filtered.length.toLocaleString()}개의 글`;
    }
  }
}

/**
 * 카테고리 관리 에디터의 변경사항 여부를 초기 스냅샷과 비교해 상·하단 '변경사항 저장' 버튼 활성 상태를 동기화
 */
function updateCategorySaveButtonState() {
  const hasChanges = JSON.stringify(editingCategories) !== initialCategoriesSnapshot;
  const topBtn = document.getElementById("btn-save-cat-manage-top");
  const bottomBtn = document.getElementById("btn-save-cat-manage-bottom");
  [topBtn, bottomBtn].forEach((btn) => {
    if (!btn) return;
    btn.disabled = !hasChanges;
    btn.title = hasChanges ? "수정된 카테고리 설정을 저장합니다." : "변경된 내용이 없습니다.";
  });
}

/**
 * 글 열람 권한 선택형 라디오 카드의 선택 하이라이트 클래스(.is-selected)를 현재 체크된 라디오 상태와 동기화
 */
function syncReadPermissionCardSelection() {
  const cardGroup = document.getElementById("cat-read-perm-card-group");
  if (!cardGroup) return;
  cardGroup.querySelectorAll(".cat-perm-card").forEach((card) => {
    const radio = card.querySelector('input[type="radio"]');
    card.classList.toggle("is-selected", Boolean(radio && radio.checked));
  });
}

/**
 * 아이콘 피커 드롭다운 내에서 현재 선택된 아이콘 버튼에 활성 상태(.active)를 표시하는 헬퍼
 * @param {string} rawIcon - 현재 카테고리의 아이콘 키 또는 레거시 이모지
 */
function syncIconPickerActiveState(rawIcon) {
  const activeKey = resolveCategoryIconKey(rawIcon);
  document.querySelectorAll("#cat-icon-picker-dropdown .icon-opt").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.iconKey === activeKey);
  });
}

/**
 * 카테고리 관리 · 설정 인라인 에디터 초기화 함수
 */
async function initCategoryManageEditor() {
  // 에디터 오픈 시 최신 회원 등급 목록 먼저 백그라운드 동기화
  await loadAvailableRoles();
  editingCategories = JSON.parse(JSON.stringify(currentCategories));
  // 초기 스냅샷 저장 (실제 변경사항이 발생했을 때만 '변경사항 저장' 버튼 활성화)
  initialCategoriesSnapshot = JSON.stringify(editingCategories);
  if (editingCategories.length > 0) {
    selectedCatIndex = 0;
  } else {
    selectedCatIndex = -1;
  }
  renderCategoryEditorList();
  bindCategoryDetailForm();
  updateCategorySaveButtonState();
}
window.initCategoryManageEditor = initCategoryManageEditor;

/**
 * 에디터 좌측 카테고리 트리 목록 렌더링 함수
 */
function renderCategoryEditorList() {
  const listEl = document.getElementById("cat-tree-item-list");
  const countEl = document.getElementById("cat-tree-total-count");
  if (!listEl) return;

  const validCats = editingCategories.filter(c => c.type !== "divider");
  if (countEl) countEl.textContent = `(${validCats.length})`;

  listEl.innerHTML = "";

  if (editingCategories.length === 0) {
    listEl.innerHTML = `<li style="text-align:center; padding:2rem 1rem; color:#64748b; font-size:0.85rem;">카테고리가 없습니다. 상단 '카테고리 추가'를 눌러주세요.</li>`;
    bindCategoryDetailForm();
    return;
  }

  editingCategories.forEach((cat, idx) => {
    const li = document.createElement("li");
    li.className = `cat-tree-item ${idx === selectedCatIndex ? 'active' : ''} ${cat.type === 'divider' ? 'is-divider' : ''}`;
    li.draggable = true;
    li.dataset.index = idx;

    if (cat.type === "divider") {
      li.innerHTML = `
        <div class="cat-item-left" style="width: 100%;">
          <i class="fa-solid fa-grip-vertical cat-drag-handle" title="드래그하여 순서 이동"></i>
          <span style="color: #64748b; font-size: 0.78rem; font-weight:700;">구분선</span>
          <div class="cat-tree-divider-line"></div>
        </div>
      `;
    } else {
      const privateBadge = !cat.isPublic ? `<span class="cat-item-private-badge">비공개</span>` : "";
      const defaultBadge = cat.isDefault ? `<span style="background: rgba(16,185,129,0.2); color:#34d399; font-size:0.68rem; padding:0.1rem 0.35rem; border-radius:4px; margin-left:0.25rem;">대표</span>` : "";
      
      // 카테고리별 글 열람 권한 뱃지 (all: 전체공개, member: 회원전용, admin: 비밀글·관리자)
      let permBadge = "";
      const rp = cat.readPermission || (cat.id === "resume" ? "admin" : "all");
      if (rp === "admin") {
        permBadge = `<span class="cat-item-perm-badge admin"><i class="fa-solid fa-lock"></i> 관리자</span>`;
      } else if (rp === "member") {
        permBadge = `<span class="cat-item-perm-badge member"><i class="fa-solid fa-user-group"></i> 회원</span>`;
      }

      // 글쓰기 권한 뱃지 - 전체 등급이 아닌 특정 등급으로 제한된 경우 시각적 표출
      let writePermBadge = "";
      const wr = Array.isArray(cat.writeRoles) ? cat.writeRoles : availableRoles.map(r => r.key);
      if (wr.length > 0 && wr.length < availableRoles.length) {
        const isAdminOnly = wr.every(k => ADMIN_ROLE_KEYS.includes(k));
        if (isAdminOnly) {
          writePermBadge = `<span class="cat-item-perm-badge admin" style="background: rgba(245, 158, 11, 0.15); color: #fbbf24; border-color: rgba(245, 158, 11, 0.3);" title="글쓰기: 관리자 전용"><i class="fa-solid fa-pen"></i> 관리자</span>`;
        } else {
          writePermBadge = `<span class="cat-item-perm-badge member" style="background: rgba(14, 165, 233, 0.15); color: #38bdf8; border-color: rgba(14, 165, 233, 0.3);" title="글쓰기: ${wr.length}개 등급 허용"><i class="fa-solid fa-pen"></i> ${wr.length}개등급</span>`;
        }
      } else if (wr.length === 0) {
        writePermBadge = `<span class="cat-item-perm-badge admin" style="background: rgba(239, 68, 68, 0.15); color: #f87171; border-color: rgba(239, 68, 68, 0.3);" title="글쓰기: 전체 금지"><i class="fa-solid fa-ban"></i> 쓰기금지</span>`;
      }

      li.innerHTML = `
        <div class="cat-item-left">
          <i class="fa-solid fa-grip-vertical cat-drag-handle" title="드래그하여 순서 이동"></i>
          <span class="cat-item-icon">${renderCategoryIconSvg(cat.icon || "folder")}</span>
          <span class="cat-item-name">${escapeHtml(cat.name)}</span>
          ${permBadge}
          ${writePermBadge}
          ${privateBadge}
          ${defaultBadge}
        </div>
        <span class="cat-item-count">${cat.showCount !== false ? '●' : '○'}</span>
      `;
    }

    li.addEventListener("click", () => {
      selectedCatIndex = idx;
      renderCategoryEditorList();
      bindCategoryDetailForm();
    });

    li.addEventListener("dragstart", handleCatDragStart);
    li.addEventListener("dragover", handleCatDragOver);
    li.addEventListener("dragleave", handleCatDragLeave);
    li.addEventListener("drop", handleCatDrop);
    li.addEventListener("dragend", handleCatDragEnd);

    listEl.appendChild(li);
  });
}

// HTML5 드래그 앤 드롭 순서 변경 이벤트 핸들러
let dragSrcIndex = null;
function handleCatDragStart(e) {
  dragSrcIndex = parseInt(this.dataset.index, 10);
  this.classList.add("dragging");
  e.dataTransfer.effectAllowed = "move";
}
function handleCatDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  this.classList.add("drag-over");
}
function handleCatDragLeave() {
  this.classList.remove("drag-over");
}
function handleCatDrop(e) {
  e.stopPropagation();
  e.preventDefault();
  this.classList.remove("drag-over");
  const targetIndex = parseInt(this.dataset.index, 10);
  if (dragSrcIndex !== null && dragSrcIndex !== targetIndex) {
    const moved = editingCategories.splice(dragSrcIndex, 1)[0];
    editingCategories.splice(targetIndex, 0, moved);
    selectedCatIndex = targetIndex;
    renderCategoryEditorList();
    bindCategoryDetailForm();
    updateCategorySaveButtonState();
  }
}
function handleCatDragEnd() {
  this.classList.remove("dragging");
  document.querySelectorAll(".cat-tree-item").forEach(el => el.classList.remove("drag-over"));
  dragSrcIndex = null;
}

/**
 * 우측 세부 설정 폼 바인딩 함수
 */
function bindCategoryDetailForm() {
  const formEl = document.getElementById("form-cat-detail");
  const emptyNotice = document.getElementById("cat-empty-notice");
  if (!formEl) return;

  if (selectedCatIndex < 0 || selectedCatIndex >= editingCategories.length) {
    formEl.style.display = "none";
    if (emptyNotice) {
      emptyNotice.style.display = "block";
      emptyNotice.innerHTML = `
        <i class="fa-solid fa-hand-pointer" style="font-size: 2rem; margin-bottom: 1rem; color: #00f3ff;"></i>
        <p>좌측 목록에서 설정할 카테고리를 선택해 주세요.</p>
      `;
    }
    return;
  }

  const cat = editingCategories[selectedCatIndex];
  if (cat.type === "divider") {
    formEl.style.display = "none";
    if (emptyNotice) {
      emptyNotice.style.display = "block";
      emptyNotice.innerHTML = `
        <i class="fa-solid fa-minus" style="font-size: 2rem; margin-bottom: 1rem; color: #00f3ff;"></i>
        <p>선택된 항목은 '구분선'입니다.<br>드래그하거나 순서 정렬 버튼으로 위치를 변경할 수 있습니다.</p>
        <button type="button" class="btn-cat-tool danger" onclick="window.deleteSelectedCategoryItem()" style="margin-top:1rem;">
          <i class="fa-solid fa-trash-can"></i> 이 구분선 삭제
        </button>
      `;
    }
    return;
  }

  formEl.style.display = "block";
  if (emptyNotice) emptyNotice.style.display = "none";

  const nameInput = document.getElementById("cat-detail-name");
  const descInput = document.getElementById("cat-detail-desc");
  const iconPreview = document.getElementById("cat-selected-icon-preview");
  const showCountChk = document.getElementById("cat-detail-show-count");
  const isDefaultChk = document.getElementById("cat-detail-is-default");
  const publicYes = document.getElementById("cat-public-yes");
  const publicNo = document.getElementById("cat-public-no");
  const readPermAll = document.getElementById("cat-read-perm-all");
  const readPermMember = document.getElementById("cat-read-perm-member");
  const readPermAdmin = document.getElementById("cat-read-perm-admin");
  const viewList = document.getElementById("cat-view-list");
  const viewCard = document.getElementById("cat-view-card");
  const viewAlbum = document.getElementById("cat-view-album");

  if (nameInput) nameInput.value = cat.name || "";
  if (descInput) descInput.value = cat.description || "";
  if (iconPreview) {
    iconPreview.innerHTML = renderCategoryIconSvg(cat.icon || "megaphone");
    syncIconPickerActiveState(cat.icon || "megaphone");
  }
  if (showCountChk) showCountChk.checked = cat.showCount !== false;
  if (isDefaultChk) isDefaultChk.checked = cat.isDefault === true;

  if (cat.isPublic !== false) {
    if (publicYes) publicYes.checked = true;
  } else {
    if (publicNo) publicNo.checked = true;
  }

  // 글 열람 권한 라디오 카드 선택 상태 바인딩 및 시각 하이라이트 동기화
  const rp = cat.readPermission || (cat.id === "resume" ? "admin" : "all");
  if (rp === "admin" && readPermAdmin) readPermAdmin.checked = true;
  else if (rp === "member" && readPermMember) readPermMember.checked = true;
  else if (readPermAll) readPermAll.checked = true;
  syncReadPermissionCardSelection();

  // 글쓰기 권한 등급 다중 선택 체크박스 그리드 동적 바인딩
  const writeRolesContainer = document.getElementById("cat-write-roles-container");
  if (writeRolesContainer) {
    if (!Array.isArray(cat.writeRoles)) {
      cat.writeRoles = (cat.id === "notice") ? [...ADMIN_ROLE_KEYS] : availableRoles.map(r => r.key);
    }

    let rolesHtml = "";
    availableRoles.forEach(role => {
      const isChecked = cat.writeRoles.includes(role.key) ? "checked" : "";
      rolesHtml += `
        <label class="cat-role-check-item">
          <input type="checkbox" class="cat-role-perm-chk" value="${escapeHtml(role.key)}" ${isChecked} onchange="window.handleWriteRoleCheckboxChange(this)">
          <span>${escapeHtml(role.label)}</span>
        </label>
      `;
    });
    writeRolesContainer.innerHTML = rolesHtml;
  }

  const vt = cat.viewType || "list";
  if (vt === "card" && viewCard) viewCard.checked = true;
  else if (vt === "album" && viewAlbum) viewAlbum.checked = true;
  else if (viewList) viewList.checked = true;
}

/**
 * 글쓰기 권한 개별 등급 체크박스 선택 변경 핸들러]
 */
window.handleWriteRoleCheckboxChange = function(chkEl) {
  if (selectedCatIndex < 0 || selectedCatIndex >= editingCategories.length) return;
  const cat = editingCategories[selectedCatIndex];
  if (cat.type === "divider") return;

  if (!Array.isArray(cat.writeRoles)) {
    cat.writeRoles = (cat.id === "notice") ? [...ADMIN_ROLE_KEYS] : availableRoles.map(r => r.key);
  }

  const roleKey = chkEl.value;
  if (chkEl.checked) {
    if (!cat.writeRoles.includes(roleKey)) {
      cat.writeRoles.push(roleKey);
    }
  } else {
    cat.writeRoles = cat.writeRoles.filter(k => k !== roleKey);
  }

  renderCategoryEditorList();
  updateCategorySaveButtonState();
};

/**
 * 글쓰기 권한 전체 선택 / 전체 해제 일괄 토글 함수
 */
window.toggleAllWriteRoles = function(isCheckAll) {
  if (selectedCatIndex < 0 || selectedCatIndex >= editingCategories.length) return;
  const cat = editingCategories[selectedCatIndex];
  if (cat.type === "divider") return;

  if (isCheckAll) {
    cat.writeRoles = availableRoles.map(r => r.key);
  } else {
    cat.writeRoles = [];
  }

  // 화면 체크박스 UI 즉시 동기화
  const container = document.getElementById("cat-write-roles-container");
  if (container) {
    container.querySelectorAll(".cat-role-perm-chk").forEach(chk => {
      chk.checked = isCheckAll;
    });
  }

  renderCategoryEditorList();
  updateCategorySaveButtonState();
};

window.handleCatNameInput = function(val) {
  if (selectedCatIndex >= 0 && selectedCatIndex < editingCategories.length) {
    editingCategories[selectedCatIndex].name = val;
    const activeItem = document.querySelector(`.cat-tree-item[data-index="${selectedCatIndex}"] .cat-item-name`);
    if (activeItem) activeItem.textContent = val || "이름 없음";
    updateCategorySaveButtonState();
  }
};

/**
 * 게시판 안내 문구 실시간 입력 핸들러
 */
window.handleCatDescInput = function(val) {
  if (selectedCatIndex >= 0 && selectedCatIndex < editingCategories.length) {
    editingCategories[selectedCatIndex].description = val;
    updateCategorySaveButtonState();
  }
};

window.handleCatSettingChange = function() {
  if (selectedCatIndex < 0 || selectedCatIndex >= editingCategories.length) return;
  const cat = editingCategories[selectedCatIndex];
  if (cat.type === "divider") return;

  const showCountChk = document.getElementById("cat-detail-show-count");
  const isDefaultChk = document.getElementById("cat-detail-is-default");
  const publicYes = document.getElementById("cat-public-yes");
  const readPermMember = document.getElementById("cat-read-perm-member");
  const readPermAdmin = document.getElementById("cat-read-perm-admin");
  const viewCard = document.getElementById("cat-view-card");
  const viewAlbum = document.getElementById("cat-view-album");

  cat.showCount = showCountChk ? showCountChk.checked : true;
  cat.isPublic = publicYes ? publicYes.checked : true;
  
  // 글 열람 권한 상태 저장 (all / member / admin) 및 라디오 카드 선택 강조 동기화
  if (readPermAdmin && readPermAdmin.checked) cat.readPermission = "admin";
  else if (readPermMember && readPermMember.checked) cat.readPermission = "member";
  else cat.readPermission = "all";
  syncReadPermissionCardSelection();

  if (isDefaultChk && isDefaultChk.checked) {
    editingCategories.forEach(c => c.isDefault = false);
    cat.isDefault = true;
  } else if (isDefaultChk) {
    cat.isDefault = false;
  }

  if (viewCard && viewCard.checked) cat.viewType = "card";
  else if (viewAlbum && viewAlbum.checked) cat.viewType = "album";
  else cat.viewType = "list";

  renderCategoryEditorList();
  updateCategorySaveButtonState();
};

window.toggleCatIconPicker = function(e) {
  if (e) e.stopPropagation();
  const dropdown = document.getElementById("cat-icon-picker-dropdown");
  if (dropdown) {
    dropdown.style.display = dropdown.style.display === "none" ? "block" : "none";
  }
};

window.selectCategoryIcon = function(icon) {
  if (selectedCatIndex >= 0 && selectedCatIndex < editingCategories.length) {
    const normalizedIconKey = resolveCategoryIconKey(icon);
    editingCategories[selectedCatIndex].icon = normalizedIconKey;
    const iconPreview = document.getElementById("cat-selected-icon-preview");
    if (iconPreview) iconPreview.innerHTML = renderCategoryIconSvg(normalizedIconKey);
    syncIconPickerActiveState(normalizedIconKey);
    const dropdown = document.getElementById("cat-icon-picker-dropdown");
    if (dropdown) dropdown.style.display = "none";
    renderCategoryEditorList();
    updateCategorySaveButtonState();
  }
};

document.addEventListener("click", (e) => {
  const pickerWrap = document.querySelector(".cat-icon-picker-wrap");
  const dropdown = document.getElementById("cat-icon-picker-dropdown");
  if (dropdown && pickerWrap && !pickerWrap.contains(e.target)) {
    dropdown.style.display = "none";
  }
});

window.addNewCategoryItem = function() {
  const newId = "cat_" + Date.now().toString(36);
  const newItem = {
    id: newId,
    name: "새 카테고리",
    icon: "folder",
    description: "",
    isPublic: true,
    readPermission: "all",
    writeRoles: availableRoles.map(r => r.key), // 새 카테고리는 기본적으로 모든 등급 글쓰기 허용
    showCount: true,
    viewType: "list",
    isDefault: false,
    type: "category"
  };
  editingCategories.push(newItem);
  selectedCatIndex = editingCategories.length - 1;
  renderCategoryEditorList();
  bindCategoryDetailForm();
  updateCategorySaveButtonState();
  const nameInput = document.getElementById("cat-detail-name");
  if (nameInput) {
    nameInput.focus();
    nameInput.select();
  }
};

window.addNewDividerItem = function() {
  const newDivider = {
    id: "div_" + Date.now().toString(36),
    type: "divider"
  };
  if (selectedCatIndex >= 0 && selectedCatIndex < editingCategories.length) {
    editingCategories.splice(selectedCatIndex + 1, 0, newDivider);
    selectedCatIndex = selectedCatIndex + 1;
  } else {
    editingCategories.push(newDivider);
    selectedCatIndex = editingCategories.length - 1;
  }
  renderCategoryEditorList();
  bindCategoryDetailForm();
  updateCategorySaveButtonState();
};

window.deleteSelectedCategoryItem = function() {
  if (selectedCatIndex < 0 || selectedCatIndex >= editingCategories.length) {
    alert("삭제할 카테고리를 먼저 선택해 주세요.");
    return;
  }
  const item = editingCategories[selectedCatIndex];
  const label = item.type === "divider" ? "구분선" : `[${item.name}] 카테고리`;
  if (confirm(`${label}을(를) 삭제하시겠습니까?`)) {
    editingCategories.splice(selectedCatIndex, 1);
    if (selectedCatIndex >= editingCategories.length) {
      selectedCatIndex = editingCategories.length - 1;
    }
    renderCategoryEditorList();
    bindCategoryDetailForm();
    updateCategorySaveButtonState();
  }
};

window.moveCategoryOrder = function(dir) {
  if (selectedCatIndex < 0 || selectedCatIndex >= editingCategories.length) return;
  const cur = selectedCatIndex;
  if (dir === "up" && cur > 0) {
    const item = editingCategories.splice(cur, 1)[0];
    editingCategories.splice(cur - 1, 0, item);
    selectedCatIndex = cur - 1;
  } else if (dir === "down" && cur < editingCategories.length - 1) {
    const item = editingCategories.splice(cur, 1)[0];
    editingCategories.splice(cur + 1, 0, item);
    selectedCatIndex = cur + 1;
  } else if (dir === "top" && cur > 0) {
    const item = editingCategories.splice(cur, 1)[0];
    editingCategories.unshift(item);
    selectedCatIndex = 0;
  } else if (dir === "bottom" && cur < editingCategories.length - 1) {
    const item = editingCategories.splice(cur, 1)[0];
    editingCategories.push(item);
    selectedCatIndex = editingCategories.length - 1;
  }
  renderCategoryEditorList();
  bindCategoryDetailForm();
  updateCategorySaveButtonState();
};

/**
 * 에디터에서 변경한 카테고리 목록을 Firestore에 저장하고 화면을 즉시 동기화하는 함수
 */
async function saveCategoryManageChanges() {
  if (JSON.stringify(editingCategories) === initialCategoriesSnapshot) {
    return;
  }
  try {
    const validCats = editingCategories.filter(c => c.type !== "divider");
    if (validCats.length === 0) {
      alert("카테고리가 최소 1개 이상 존재해야 합니다.");
      return;
    }
    const catDocRef = doc(db, "settings", "community_categories");
    await setDoc(catDocRef, {
      categories: editingCategories,
      updatedAt: serverTimestamp(),
      updatedBy: window.currentUserUid || "admin"
    });
    currentCategories = JSON.parse(JSON.stringify(editingCategories));
    initialCategoriesSnapshot = JSON.stringify(editingCategories);
    updateCategorySaveButtonState();
    // 카테고리 저장 즉시 로컬 캐시를 최신화하여 화면 새로고침 시에도 지연 없이 즉시 반영
    try {
      localStorage.setItem("community_cached_categories", JSON.stringify(currentCategories));
    } catch (err) { }

    renderSidebarMenu();
    renderWriteBoardSelect();
    updateCategoryCounts();
    updateBoardTitleDisplay();
    // 카테고리 권한/설정 변경사항을 현재 글 목록 테이블에 즉시 재렌더링하여 회원전용/비밀글/전체공개 뱃지 실시간 반영
    renderCommunityTable();
    // 카테고리 저장 완료 시 현재 사용자의 등급에 맞춰 글쓰기 버튼 노출/숨김 상태 즉시 동기화
    updateWriteButtonVisibility();
    alert("카테고리 설정이 성공적으로 저장되었습니다.");
    showCafeListSection();
  } catch (e) {
    console.error("카테고리 저장 중 오류:", e);
    alert("저장에 실패했습니다: " + e.message);
  }
}
window.saveCategoryManageChanges = saveCategoryManageChanges;
