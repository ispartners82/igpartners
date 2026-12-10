/**
 * 전 페이지 공통 방문자 통계 및 실시간 접속자(Presence) 추적 모듈
 * - Firebase Spark 무료 플랜 할당량을 보호하기 위해 세션당 1회 UV 집계 및 2분 간격 활성 탭 하트비트 방식을 사용합니다.
 * - 개인식별정보(UID, 이름, 연락처 등)는 일절 기록하지 않으며 익명 세션 ID와 페이지/언어/기기 메타데이터만 저장합니다.
 */
import { db, auth } from "./firebase-db.js?v=261210_2";
import {
  doc,
  setDoc,
  deleteDoc,
  increment,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

// 하트비트 갱신 주기(2분) 및 세션 만료 기준 시간(3분 30초)
const HEARTBEAT_INTERVAL_MS = 120 * 1000;
const SESSION_TTL_MS = 210 * 1000;

// 로컬 및 세션 스토리지 키 정의
const STORAGE_SESSION_ID_KEY = "igp_presence_session_id";
const STORAGE_UV_DATE_KEY = "igp_uv_counted_date";

// 허용된 15개국 언어 코드 집합 (비정상 키 유입 방지)
const VALID_LANG_CODES = new Set([
  "ko", "ja", "vi", "en", "zh", "ru", "my", "km",
  "mn", "th", "lo", "ne", "id", "si", "bn"
]);

let initialized = false;
let heartbeatTimer = null;
let currentSessionId = null;
let currentIsMember = false;
let currentIsAdmin = false;

/**
 * 한국 표준시(KST, UTC+9) 기준 오늘 날짜 키(YYYY-MM-DD)와 시간 키(00~23)를 반환합니다.
 */
export function getKstDateParts(dateObj = new Date()) {
  const kstMs = dateObj.getTime() + 9 * 60 * 60 * 1000;
  const kst = new Date(kstMs);
  const year = kst.getUTCFullYear();
  const month = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const day = String(kst.getUTCDate()).padStart(2, "0");
  const hour = String(kst.getUTCHours()).padStart(2, "0");
  return {
    dateKey: `${year}-${month}-${day}`,
    hourKey: hour
  };
}

/**
 * 현재 탭의 고유 익명 세션 ID를 가져오거나 최초 생성합니다.
 */
function getOrCreateSessionId() {
  try {
    let sid = sessionStorage.getItem(STORAGE_SESSION_ID_KEY);
    if (sid && sid.length >= 8 && sid.length <= 64) {
      return sid;
    }
    const randomPart =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
        : Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-6);
    sid = `sess_${randomPart}`;
    sessionStorage.setItem(STORAGE_SESSION_ID_KEY, sid);
    return sid;
  } catch {
    return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
}

/**
 * 현재 접속 경로를 대시보드용 표준 페이지 키로 변환합니다.
 */
function resolveCurrentPageKey() {
  const path = (window.location.pathname || "/").toLowerCase();
  if (path === "/" || path.endsWith("/index.html")) return "home";
  if (path.includes("booking")) return "booking";
  if (path.includes("interpreters")) return "interpreters";
  if (path.includes("community")) return "community";
  if (path.includes("companies")) return "companies";
  if (path.includes("partners")) return "partners";
  if (path.includes("about")) return "about";
  if (path.includes("my-reservations")) return "my_reservations";
  if (path.includes("admin")) return "admin";
  if (path.includes("stats")) return "stats";
  return "other";
}

/**
 * 현재 선택된 15개국 언어 코드를 안전하게 조회합니다.
 */
function resolveCurrentLangCode() {
  try {
    const saved = localStorage.getItem("app_selected_language") || "ko";
    return VALID_LANG_CODES.has(saved) ? saved : "ko";
  } catch {
    return "ko";
  }
}

/**
 * 현재 기기가 모바일인지 PC인지 판별합니다.
 */
function resolveDeviceType() {
  const ua = navigator.userAgent || "";
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile/i.test(ua);
  const isNarrow = typeof window.innerWidth === "number" && window.innerWidth <= 768;
  return isMobileUa || isNarrow ? "mobile" : "pc";
}

/**
 * 세션 캐시에서 현재 로그인 사용자의 관리자 여부를 안전하게 확인합니다.
 */
function resolveCachedAdminFlag() {
  try {
    const role = sessionStorage.getItem("cached_user_role") || "";
    return ["admin", "super_admin", "admin_user", "top_manager", "res_manager"].includes(role);
  } catch {
    return false;
  }
}

/**
 * 일자별 방문자 통계(site_stats/YYYY-MM-DD)를 기록합니다.
 * - 동일 브라우저 세션에서 같은 날(KST) 처음 방문한 경우에만 UV(visitors), 시간대, 언어, 기기 카운터를 1 증가시킵니다.
 * - 페이지 이동/새로고침 시에는 페이지뷰(pageViews)만 1 증가시킵니다.
 */
async function recordDailyVisitStats() {
  const { dateKey, hourKey } = getKstDateParts();
  const langCode = resolveCurrentLangCode();
  const deviceType = resolveDeviceType();

  let alreadyCountedToday = false;
  try {
    alreadyCountedToday = sessionStorage.getItem(STORAGE_UV_DATE_KEY) === dateKey;
  } catch {
    alreadyCountedToday = false;
  }

  const statRef = doc(db, "site_stats", dateKey);
  const payload = {
    date: dateKey,
    pageViews: increment(1),
    updatedAt: serverTimestamp()
  };

  if (!alreadyCountedToday) {
    payload.visitors = increment(1);
    payload.hours = { [hourKey]: increment(1) };
    payload.langs = { [langCode]: increment(1) };
    payload.devices = { [deviceType]: increment(1) };
    try {
      sessionStorage.setItem(STORAGE_UV_DATE_KEY, dateKey);
    } catch {
      // 스토리지 차단 환경에서는 무시
    }
  }

  try {
    await setDoc(statRef, payload, { merge: true });
  } catch (err) {
    // 네트워크 일시 오류 또는 봇 차단 시 사용자 화면에 영향을 주지 않도록 조용히 처리
    console.debug("[presence-tracker] 일별 통계 기록 생략:", err?.code || err?.message);
  }
}

/**
 * 현재 탭의 실시간 접속 상태(active_sessions/{sessionId})를 갱신합니다.
 */
async function sendSessionHeartbeat() {
  if (!currentSessionId) return;
  if (document.visibilityState === "hidden") return;

  const sessionRef = doc(db, "active_sessions", currentSessionId);
  const payload = {
    sessionId: currentSessionId,
    page: resolveCurrentPageKey(),
    lang: resolveCurrentLangCode(),
    device: resolveDeviceType(),
    isMember: currentIsMember,
    isAdmin: currentIsAdmin,
    lastSeen: serverTimestamp(),
    expiresAt: Date.now() + SESSION_TTL_MS
  };

  try {
    await setDoc(sessionRef, payload, { merge: true });
  } catch (err) {
    console.debug("[presence-tracker] 하트비트 갱신 생략:", err?.code || err?.message);
  }
}

/**
 * 페이지 이탈 시 현재 세션 문서 삭제를 시도합니다.
 */
function cleanupSessionOnExit() {
  if (!currentSessionId) return;
  try {
    const sessionRef = doc(db, "active_sessions", currentSessionId);
    // 비동기 호출이지만 브라우저 이탈 직전 가능한 범위에서 삭제 요청을 전송
    deleteDoc(sessionRef).catch(() => {});
  } catch {
    // 이탈 직전 예외 무시
  }
}

/**
 * 주기적 하트비트 타이머를 시작하거나 재설정합니다.
 */
function startHeartbeatLoop() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
  }
  heartbeatTimer = setInterval(() => {
    if (document.visibilityState === "visible") {
      sendSessionHeartbeat();
    }
  }, HEARTBEAT_INTERVAL_MS);
}

/**
 * 외부 모듈(예: 언어 변경 시 navigation.js)에서 세션 메타데이터를 즉시 갱신할 때 호출합니다.
 */
export function syncPresenceMetaNow() {
  if (!initialized) return;
  sendSessionHeartbeat();
}

/**
 * 전 페이지 공통 실시간 방문자 추적기를 초기화합니다.
 */
export function initPresenceTracker() {
  if (initialized) return;
  initialized = true;

  // 자동화 봇/크롤러 트래픽 제외
  if (navigator.webdriver) return;

  currentSessionId = getOrCreateSessionId();
  currentIsAdmin = resolveCachedAdminFlag();

  // 초기 캐시 기준 로그인 여부 반영
  try {
    currentIsMember = Boolean(sessionStorage.getItem("cached_user_name"));
  } catch {
    currentIsMember = false;
  }

  // 최초 진입 시 일별 방문 통계 기록 및 실시간 세션 등록
  recordDailyVisitStats();
  sendSessionHeartbeat();
  startHeartbeatLoop();

  // 인증 상태 변화 감지 시 회원/비회원 및 관리자 여부 즉시 동기화
  try {
    onAuthStateChanged(auth, (user) => {
      const nextIsMember = Boolean(user);
      const nextIsAdmin = nextIsMember ? resolveCachedAdminFlag() : false;
      if (nextIsMember !== currentIsMember || nextIsAdmin !== currentIsAdmin) {
        currentIsMember = nextIsMember;
        currentIsAdmin = nextIsAdmin;
        sendSessionHeartbeat();
      }
    });
  } catch {
    // 인증 리스너 예외 무시
  }

  // 탭 활성화 전환 시 즉시 하트비트 갱신
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      sendSessionHeartbeat();
    }
  });

  // 탭 종료/이동 시 세션 정리 시도
  window.addEventListener("pagehide", cleanupSessionOnExit);
}
