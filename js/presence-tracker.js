/**
 * 전 페이지 공통 방문자 통계 및 실시간 접속자(Presence) 추적 모듈
 * - Firebase Spark 무료 플랜 할당량을 보호하기 위해 세션당 1회 UV 집계 및 2분 간격 활성 탭 하트비트 방식을 사용합니다.
 * - 일반 익명 통계(active_sessions, site_stats)에는 개인식별정보를 일절 기록하지 않으며,
 *   로그인 회원의 아이디 추적은 최고 관리자(super_admin) 전용 보안 규칙으로 격리된
 *   active_member_sessions/{uid} 및 daily_member_visits/{YYYY-MM-DD}/members/{uid}에만 별도 기록합니다.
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
const STORAGE_MEMBER_DAILY_PREFIX = "igp_member_daily_logged_";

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
let currentMemberUid = null;
let currentMemberProfile = null;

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
function resolveCachedAdminFlag(uid = null) {
  try {
    if (uid) {
      const permRaw = sessionStorage.getItem(`admin_permissions_${uid}`);
      if (permRaw) {
        const parsed = JSON.parse(permRaw);
        if (parsed?.permissions?.isAdmin) return true;
        if (["admin", "super_admin", "admin_user", "top_manager", "res_manager"].includes(parsed?.role || "")) {
          return true;
        }
      }
      const uidRole = sessionStorage.getItem(`user_role_cache_${uid}`) || "";
      if (["admin", "super_admin", "admin_user", "top_manager", "res_manager"].includes(uidRole)) {
        return true;
      }
    }
    const role = sessionStorage.getItem("cached_user_role") || "";
    return ["admin", "super_admin", "admin_user", "top_manager", "res_manager"].includes(role);
  } catch {
    return false;
  }
}

/**
 * auth.js가 이미 세션 스토리지에 캐싱한 로그인 회원 정보(loginId, name)를 추가 DB 읽기 없이 조회합니다.
 */
function resolveCachedMemberProfile(user) {
  if (!user || !user.uid) return null;
  let cached = null;
  try {
    const raw = sessionStorage.getItem("auth_user_cache");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.uid === user.uid) {
        cached = parsed;
      }
    }
  } catch {
    cached = null;
  }

  const fallbackId = user.email ? String(user.email).split("@")[0] : "";
  const loginId = String(cached?.loginId || fallbackId || user.uid.slice(0, 8)).trim();
  const name = String(cached?.name || cached?.displayName || user.displayName || loginId).trim();

  return {
    uid: user.uid,
    loginId,
    name
  };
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
 * 로그인 회원의 일자별 접속 기록(daily_member_visits/{YYYY-MM-DD}/members/{uid})을 기록합니다.
 * - Spark 무료 플랜 보호를 위해 동일 회원은 하루(KST 기준) 최초 1회만 기록하며, loginId가 보강된 경우에만 1회 갱신합니다.
 */
async function recordDailyMemberVisit(profile) {
  if (!profile || !profile.uid || !auth.currentUser || auth.currentUser.uid !== profile.uid) return;

  const { dateKey } = getKstDateParts();
  const storageKey = `${STORAGE_MEMBER_DAILY_PREFIX}${profile.uid}`;
  const signature = `${dateKey}|${profile.loginId}|${profile.name}`;

  let prevSignature = "";
  try {
    prevSignature = localStorage.getItem(storageKey) || "";
  } catch {
    prevSignature = "";
  }

  // 같은 날짜에 동일한 회원 아이디/이름으로 이미 기록되어 있으면 추가 쓰기 생략
  if (prevSignature === signature) return;

  const isSameDayUpdate = prevSignature.startsWith(`${dateKey}|`);
  const visitRef = doc(db, "daily_member_visits", dateKey, "members", profile.uid);
  const payload = {
    uid: profile.uid,
    loginId: profile.loginId,
    name: profile.name,
    lastSeen: serverTimestamp(),
    lastPage: resolveCurrentPageKey(),
    lang: resolveCurrentLangCode(),
    device: resolveDeviceType()
  };

  // 당일 최초 기록 시에만 최초 접속 시각(firstSeen) 설정
  if (!isSameDayUpdate) {
    payload.firstSeen = serverTimestamp();
  }

  try {
    await setDoc(visitRef, payload, { merge: true });
    try {
      localStorage.setItem(storageKey, signature);
    } catch {
      // 스토리지 차단 환경에서는 무시
    }
  } catch (err) {
    console.debug("[presence-tracker] 일별 회원 접속 기록 생략:", err?.code || err?.message);
  }
}

/**
 * 로그인 회원의 현재 실시간 접속 세션(active_member_sessions/{uid})을 갱신합니다.
 * - 최고 관리자 전용 보안 규칙으로 보호되며 비회원은 기록하지 않습니다.
 */
async function sendMemberSessionHeartbeat() {
  if (!currentMemberUid || !currentMemberProfile) return;
  if (!auth.currentUser || auth.currentUser.uid !== currentMemberUid) return;
  if (document.visibilityState === "hidden") return;

  const memberSessionRef = doc(db, "active_member_sessions", currentMemberUid);
  const payload = {
    uid: currentMemberUid,
    loginId: currentMemberProfile.loginId,
    name: currentMemberProfile.name,
    page: resolveCurrentPageKey(),
    lang: resolveCurrentLangCode(),
    device: resolveDeviceType(),
    lastSeen: serverTimestamp(),
    expiresAt: Date.now() + SESSION_TTL_MS
  };

  try {
    await setDoc(memberSessionRef, payload, { merge: true });
  } catch (err) {
    console.debug("[presence-tracker] 회원 하트비트 갱신 생략:", err?.code || err?.message);
  }
}

/**
 * 현재 탭의 실시간 접속 상태(active_sessions/{sessionId}) 및 로그인 회원 세션을 갱신합니다.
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

  // 로그인 회원인 경우 최고 관리자 전용 현재 접속 세션도 함께 갱신
  if (currentIsMember && currentMemberUid) {
    sendMemberSessionHeartbeat();
  }
}

/**
 * 페이지 이탈 시 현재 익명 세션 및 로그인 회원 세션 문서 삭제를 시도합니다.
 */
function cleanupSessionOnExit() {
  if (currentSessionId) {
    try {
      const sessionRef = doc(db, "active_sessions", currentSessionId);
      // 비동기 호출이지만 브라우저 이탈 직전 가능한 범위에서 삭제 요청을 전송
      deleteDoc(sessionRef).catch(() => {});
    } catch {
      // 이탈 직전 예외 무시
    }
  }

  if (currentMemberUid && auth.currentUser && auth.currentUser.uid === currentMemberUid) {
    try {
      const memberSessionRef = doc(db, "active_member_sessions", currentMemberUid);
      deleteDoc(memberSessionRef).catch(() => {});
    } catch {
      // 이탈 직전 예외 무시
    }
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

  // 초기 캐시 기준 로그인 여부 반영 (auth_user_cache 및 하위 호환 키 확인)
  try {
    const authCacheRaw = sessionStorage.getItem("auth_user_cache");
    if (authCacheRaw) {
      const parsed = JSON.parse(authCacheRaw);
      currentIsMember = Boolean(parsed && parsed.uid);
      if (parsed && parsed.uid) {
        currentIsAdmin = resolveCachedAdminFlag(parsed.uid);
      }
    } else {
      currentIsMember = Boolean(sessionStorage.getItem("cached_user_name"));
    }
  } catch {
    currentIsMember = false;
  }

  // 최초 진입 시 일별 방문 통계 기록 및 실시간 세션 등록
  recordDailyVisitStats();
  sendSessionHeartbeat();
  startHeartbeatLoop();

  // 인증 상태 변화 감지 시 회원/비회원, 관리자 여부 및 최고 관리자용 회원 아이디 세션 즉시 동기화
  try {
    onAuthStateChanged(auth, (user) => {
      const nextIsMember = Boolean(user);
      const nextIsAdmin = nextIsMember ? resolveCachedAdminFlag(user.uid) : false;
      const statusChanged = nextIsMember !== currentIsMember || nextIsAdmin !== currentIsAdmin;

      currentIsMember = nextIsMember;
      currentIsAdmin = nextIsAdmin;

      if (user) {
        currentMemberUid = user.uid;
        currentMemberProfile = resolveCachedMemberProfile(user);
        recordDailyMemberVisit(currentMemberProfile);
        if (statusChanged) {
          sendSessionHeartbeat();
        } else {
          sendMemberSessionHeartbeat();
        }
      } else {
        currentMemberUid = null;
        currentMemberProfile = null;
        if (statusChanged) {
          sendSessionHeartbeat();
        }
      }
    });
  } catch {
    // 인증 리스너 예외 무시
  }

  // auth.js가 Firestore users/{uid}에서 정확한 loginId를 캐싱 완료하면 즉시 회원 세션과 일별 방문 로그에 반영
  window.addEventListener("authProfileCached", (e) => {
    const detail = e?.detail;
    if (!detail || !detail.uid || !auth.currentUser || auth.currentUser.uid !== detail.uid) return;

    const prevLoginId = currentMemberProfile?.loginId || "";
    const prevName = currentMemberProfile?.name || "";
    currentMemberUid = detail.uid;
    currentMemberProfile = {
      uid: detail.uid,
      loginId: String(detail.loginId || prevLoginId || detail.uid.slice(0, 8)).trim(),
      name: String(detail.name || prevName || detail.loginId || "").trim()
    };

    recordDailyMemberVisit(currentMemberProfile);
    if (prevLoginId !== currentMemberProfile.loginId || prevName !== currentMemberProfile.name) {
      sendMemberSessionHeartbeat();
    }
  });

  // 탭 활성화 전환 시 즉시 하트비트 갱신
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      sendSessionHeartbeat();
    }
  });

  // 탭 종료/이동 시 세션 정리 시도
  window.addEventListener("pagehide", cleanupSessionOnExit);
}
