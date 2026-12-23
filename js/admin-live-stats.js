/**
 * 관리자 페이지 상단 실시간 라이브 관제 대시보드(추천안 A: 4분할 글래스 카드 + 미니 그래프) 모듈
 * - 카드 1: 현재 실시간 접속자(LIVE 펄스, 회원/비회원, 모바일/PC 비율)
 * - 카드 2: 오늘 총 접속자(UV, 전일 대비 증감률, PV, 시간대별 네온 SVG 스파크라인)
 * - 카드 3: 오늘 신규 실적(오늘 신규 예약 건수, 미처리 대기 뱃지, 오늘 신규 가입자 수)
 * - 카드 4: 실시간 접속 언어 TOP 3(국기 + 비율 바) & 현재 인기 체류 페이지
 */
import { db } from "./firebase-db.js?v=261210_2";
import { LANG_LIST } from "./lang-config.js?v=261209_7";
import { escapeHtml } from "./common-utils.js?v=261209_7";
import { getKstDateParts } from "./presence-tracker.js?v=261223_1";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  deleteDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  Timestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// 페이지 키 -> 관리자 화면 표시용 한글 라벨 매핑
const PAGE_LABELS = {
  home: "홈",
  booking: "진료예약",
  interpreters: "전문통역",
  community: "커뮤니티",
  companies: "기업정보",
  partners: "협력업체",
  about: "회사소개",
  my_reservations: "예약조회",
  admin: "관리자",
  stats: "예약통계",
  other: "기타"
};

// 언어 코드 -> 국기 URL 및 한글명 빠른 조회 맵
const LANG_INFO_MAP = {};
(Array.isArray(LANG_LIST) ? LANG_LIST : []).forEach((item) => {
  LANG_INFO_MAP[item.code] = {
    name: item.name || item.code.toUpperCase(),
    flag: item.flag || "https://flagcdn.com/w80/kr.png"
  };
});

// 대시보드 내부 상태 관리
let liveInitialized = false;
let unsubSessions = null;
let unsubTodayStats = null;
let expiryRefreshTimer = null;
let cachedRawSessions = [];
let cachedTodayStats = null;
let cachedYesterdayVisitors = null;
let lastCleanupAt = 0;

// 최고 관리자(super_admin) 전용 접속자 아이디 지연 로딩 모달 상태
const DAILY_VISITOR_PAGE_SIZE = 50;
const DAILY_VISITOR_CACHE_TTL_MS = 60 * 1000;
let currentIsSuperAdmin = false;
let visitorModalEventsBound = false;
let isVisitorModalOpen = false;
let activeVisitorModalTab = "online";
let visitorSearchKeyword = "";
let unsubOnlineMembers = null;
let cachedOnlineMemberSessions = [];
let lastMemberCleanupAt = 0;
let dailyMemberItems = [];
let dailyLastVisibleDoc = null;
let dailyHasMore = false;
let dailyLoading = false;
let dailyCachedDateKey = "";
let dailyFetchedAt = 0;

/**
 * 한국 표준시(KST) 기준 오늘 00:00:00의 UTC Date 객체와 어제 날짜 키를 반환합니다.
 */
function getKstDayBoundaries() {
  const now = new Date();
  const { dateKey: todayKey, hourKey: currentHourKey } = getKstDateParts(now);

  // 어제(24시간 전) KST 날짜 키 계산
  const yesterdayDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const { dateKey: yesterdayKey } = getKstDateParts(yesterdayDate);

  // KST 자정(YYYY-MM-DDT00:00:00+09:00) Date 객체 생성
  const todayMidnightUtc = new Date(`${todayKey}T00:00:00+09:00`);

  return {
    todayKey,
    yesterdayKey,
    currentHour: parseInt(currentHourKey, 10) || 0,
    todayMidnightUtc
  };
}

/**
 * 숫자 변경 시 부드럽게 카운트업/다운되는 애니메이션을 적용합니다.
 */
function animateCount(el, targetValue, suffix = "") {
  if (!el) return;
  const target = Math.max(0, Math.round(Number(targetValue) || 0));
  const prev = parseInt(el.dataset.numVal || "0", 10);
  el.dataset.numVal = String(target);

  if (prev === target) {
    el.textContent = target.toLocaleString("ko-KR") + suffix;
    return;
  }

  const duration = 420;
  const startTime = performance.now();

  const step = (now) => {
    const progress = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(prev + (target - prev) * eased);
    el.textContent = current.toLocaleString("ko-KR") + suffix;
    if (progress < 1) {
      requestAnimationFrame(step);
    }
  };
  requestAnimationFrame(step);
}

/**
 * 카드 1(현재 실시간 접속자) 및 카드 4(실시간 언어 TOP 3 & 인기 페이지)를 렌더링합니다.
 */
function renderLivePresenceUI() {
  const nowMs = Date.now();
  const active = cachedRawSessions.filter((s) => typeof s.expiresAt === "number" && s.expiresAt > nowMs);

  // 만료된 지 10분 이상 지난 잔여 세션 문서는 5분 간격으로 백그라운드 정리
  if (nowMs - lastCleanupAt > 5 * 60 * 1000) {
    lastCleanupAt = nowMs;
    const staleThreshold = nowMs - 10 * 60 * 1000;
    const staleSessions = cachedRawSessions.filter(
      (s) => typeof s.expiresAt === "number" && s.expiresAt < staleThreshold
    );
    staleSessions.slice(0, 15).forEach((s) => {
      if (s.id) {
        deleteDoc(doc(db, "active_sessions", s.id)).catch(() => {});
      }
    });
  }

  const totalOnline = active.length;
  let memberCount = 0;
  let guestCount = 0;
  let mobileCount = 0;
  let pcCount = 0;
  const activeLangCounts = {};
  const activePageCounts = {};

  active.forEach((s) => {
    if (s.isMember) memberCount++;
    else guestCount++;

    if (s.device === "mobile") mobileCount++;
    else pcCount++;

    const lang = s.lang || "ko";
    activeLangCounts[lang] = (activeLangCounts[lang] || 0) + 1;

    const page = s.page || "other";
    activePageCounts[page] = (activePageCounts[page] || 0) + 1;
  });

  // 카드 1: 현재 접속자 수 및 회원/비회원 배지
  animateCount(document.getElementById("live-online-count"), totalOnline);

  const memberBadge = document.getElementById("live-member-split");
  if (memberBadge) {
    memberBadge.textContent = `회원 ${memberCount} · 비회원 ${guestCount}`;
  }

  // 모바일 vs PC 비율 계산 (접속자 없을 시 오늘 누적 기기 비율로 대체 표시)
  let mobRatio = 0;
  let pcRatio = 0;
  if (totalOnline > 0) {
    mobRatio = Math.round((mobileCount / totalOnline) * 100);
    pcRatio = 100 - mobRatio;
  } else if (cachedTodayStats?.devices) {
    const tMob = Number(cachedTodayStats.devices.mobile || 0);
    const tPc = Number(cachedTodayStats.devices.pc || 0);
    const tSum = tMob + tPc;
    if (tSum > 0) {
      mobRatio = Math.round((tMob / tSum) * 100);
      pcRatio = 100 - mobRatio;
    }
  }

  const deviceTextEl = document.getElementById("live-device-text");
  const deviceBarMob = document.getElementById("live-device-bar-mobile");
  if (deviceTextEl) {
    deviceTextEl.textContent =
      mobRatio + pcRatio > 0 ? `모바일 ${mobRatio}% · PC ${pcRatio}%` : "기기 집계 대기중";
  }
  if (deviceBarMob) {
    deviceBarMob.style.width = `${mobRatio}%`;
  }

  // 카드 4: 실시간 접속 언어 TOP 3 (현재 접속자 우선, 없으면 오늘 누적 기준)
  const useActiveLangs = totalOnline > 0;
  const langSource = useActiveLangs ? activeLangCounts : (cachedTodayStats?.langs || {});
  renderTopLanguages(langSource, useActiveLangs);

  // 카드 4 하단: 현재 인기 체류 페이지 TOP 3
  renderTopPages(activePageCounts);

  // 최고 관리자 모달이 현재 접속자 탭으로 열려 있으면 요약 수치와 만료 필터를 동기화
  if (isVisitorModalOpen && activeVisitorModalTab === "online") {
    renderVisitorModalContent();
  }
}

/**
 * 카드 4의 상위 3개 언어 국기 및 비율 프로그레스 바를 렌더링합니다.
 */
function renderTopLanguages(langCountsMap, isLiveMode) {
  const listEl = document.getElementById("live-top-langs-list");
  const modeBadgeEl = document.getElementById("live-lang-mode-badge");
  if (!listEl) return;

  if (modeBadgeEl) {
    modeBadgeEl.textContent = isLiveMode ? "실시간" : "오늘 누적";
  }

  const entries = Object.entries(langCountsMap || {})
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));

  const total = entries.reduce((sum, [, c]) => sum + Number(c), 0);

  if (total === 0) {
    listEl.innerHTML = `<div class="live-empty-hint">접속 언어 데이터를 집계 중입니다...</div>`;
    return;
  }

  const top3 = entries.slice(0, 3);
  listEl.innerHTML = top3
    .map(([code, count], idx) => {
      const info = LANG_INFO_MAP[code] || {
        name: code.toUpperCase(),
        flag: "https://flagcdn.com/w80/kr.png"
      };
      const pct = Math.max(1, Math.round((Number(count) / total) * 100));
      const barColors = ["#00f3ff", "#10b981", "#818cf8"];
      const color = barColors[idx] || "#818cf8";
      return `
        <div class="live-lang-row">
          <div class="live-lang-label">
            <img src="${info.flag}" alt="${info.name}" class="live-lang-flag" loading="lazy">
            <span class="live-lang-name">${info.name}</span>
          </div>
          <div class="live-lang-bar-track">
            <div class="live-lang-bar-fill" style="width: ${pct}%; background: ${color};"></div>
          </div>
          <span class="live-lang-pct">${pct}%</span>
        </div>
      `;
    })
    .join("");
}

/**
 * 카드 4 하단의 현재 인기 체류 페이지 칩을 렌더링합니다.
 */
function renderTopPages(pageCountsMap) {
  const el = document.getElementById("live-top-pages");
  if (!el) return;

  const entries = Object.entries(pageCountsMap || {})
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 3);

  if (entries.length === 0) {
    el.innerHTML = `<span class="live-page-tag muted">인기 체류 페이지 대기중</span>`;
    return;
  }

  el.innerHTML = entries
    .map(([key, count]) => {
      const label = PAGE_LABELS[key] || key;
      return `<span class="live-page-tag">${label} <strong>${count}</strong></span>`;
    })
    .join("");
}

/**
 * 카드 2: 오늘 총 접속자(UV), 페이지뷰(PV), 전일 대비 증감률 및 시간대별 SVG 스파크라인을 렌더링합니다.
 */
function renderTodayStatsUI() {
  const stats = cachedTodayStats || {};
  const todayVisitors = Number(stats.visitors || 0);
  const todayPageViews = Number(stats.pageViews || 0);

  animateCount(document.getElementById("live-today-visitors"), todayVisitors);

  const pvEl = document.getElementById("live-today-pv");
  if (pvEl) {
    pvEl.textContent = `PV ${todayPageViews.toLocaleString("ko-KR")}`;
  }

  // 전일 대비 증감률 뱃지 계산
  const deltaEl = document.getElementById("live-today-delta");
  if (deltaEl) {
    if (cachedYesterdayVisitors === null) {
      deltaEl.className = "live-trend-pill neutral";
      deltaEl.textContent = "집계중";
    } else if (cachedYesterdayVisitors === 0) {
      if (todayVisitors > 0) {
        deltaEl.className = "live-trend-pill up";
        deltaEl.textContent = "▲ 신규";
      } else {
        deltaEl.className = "live-trend-pill neutral";
        deltaEl.textContent = "0%";
      }
    } else {
      const diffPct = Math.round(((todayVisitors - cachedYesterdayVisitors) / cachedYesterdayVisitors) * 100);
      if (diffPct > 0) {
        deltaEl.className = "live-trend-pill up";
        deltaEl.textContent = `▲ +${diffPct}%`;
      } else if (diffPct < 0) {
        deltaEl.className = "live-trend-pill down";
        deltaEl.textContent = `▼ ${diffPct}%`;
      } else {
        deltaEl.className = "live-trend-pill neutral";
        deltaEl.textContent = "— 0%";
      }
    }
  }

  // 시간대별(00~23시) 네온 SVG 스파크라인 렌더링
  renderHourlySparkline(stats.hours || {});

  // 현재 접속자가 0명일 때 카드 1 기기 비율과 카드 4 언어 통계가 오늘 누적을 반영하도록 동기화
  renderLivePresenceUI();

  // 최고 관리자 모달이 오늘 접속자 탭으로 열려 있으면 상단 요약 UV 숫자를 최신 반영
  if (isVisitorModalOpen && activeVisitorModalTab === "today") {
    renderVisitorModalSummary();
  }
}

/**
 * 오늘 0시~23시 시간대별 접속 추이를 부드러운 네온 SVG 스파크라인 그래프로 그립니다.
 */
function renderHourlySparkline(hoursMap) {
  const container = document.getElementById("live-sparkline-wrap");
  if (!container) return;

  const { currentHour } = getKstDayBoundaries();
  const values = [];
  for (let h = 0; h < 24; h++) {
    const key = String(h).padStart(2, "0");
    values.push(Number(hoursMap[key] || 0));
  }

  const maxVal = Math.max(1, ...values);
  const width = 180;
  const height = 46;
  const padX = 4;
  const padTop = 6;
  const padBottom = 4;
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;

  const points = values.map((v, i) => {
    const x = padX + (i / 23) * innerW;
    const y = padTop + innerH - (v / maxVal) * innerH;
    return { x, y, v, h: i };
  });

  // 부드러운 곡선 경로(Cubic Bezier 근사) 생성
  let linePath = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const cx = ((prev.x + curr.x) / 2).toFixed(1);
    linePath += ` C ${cx} ${prev.y.toFixed(1)}, ${cx} ${curr.y.toFixed(1)}, ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
  }

  const areaPath = `${linePath} L ${points[23].x.toFixed(1)} ${(height - padBottom).toFixed(1)} L ${points[0].x.toFixed(1)} ${(height - padBottom).toFixed(1)} Z`;
  const curPt = points[Math.min(23, Math.max(0, currentHour))];

  // 호버 시 시간대별 수치를 보여줄 투명 인터랙션 포인트
  const hoverDots = points
    .map(
      (p) =>
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="transparent" class="spark-hit"><title>${String(p.h).padStart(2, "0")}시: ${p.v}명</title></circle>`
    )
    .join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" class="live-sparkline-svg" preserveAspectRatio="none" aria-label="오늘 시간대별 접속자 추이">
      <defs>
        <linearGradient id="igpSparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#00f3ff" stop-opacity="0.38" />
          <stop offset="100%" stop-color="#00f3ff" stop-opacity="0.0" />
        </linearGradient>
      </defs>
      <path d="${areaPath}" fill="url(#igpSparkFill)"></path>
      <path d="${linePath}" fill="none" stroke="#00f3ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path>
      <circle cx="${curPt.x.toFixed(1)}" cy="${curPt.y.toFixed(1)}" r="3.2" fill="#00f3ff" stroke="#060918" stroke-width="1.5">
        <title>현재 ${String(curPt.h).padStart(2, "0")}시: ${curPt.v}명</title>
      </circle>
      ${hoverDots}
    </svg>
  `;
}

/**
 * Firestore 문서의 createdAt 필드를 KST 날짜 키(YYYY-MM-DD)로 변환합니다.
 */
function extractKstDateKey(createdAt) {
  if (!createdAt) return null;
  let d = null;
  if (typeof createdAt.toDate === "function") {
    d = createdAt.toDate();
  } else if (createdAt instanceof Date) {
    d = createdAt;
  } else if (typeof createdAt === "number") {
    d = new Date(createdAt);
  } else if (typeof createdAt === "string") {
    d = new Date(createdAt);
  } else if (typeof createdAt.seconds === "number") {
    d = new Date(createdAt.seconds * 1000);
  }
  if (!d || isNaN(d.getTime())) return null;
  return getKstDateParts(d).dateKey;
}

/**
 * 카드 3: admin.js에서 이미 불러온 예약 목록을 받아 오늘 신규 예약 및 미처리 대기 건수를 즉시 갱신합니다.
 * @param {Array} reservations - 전체 예약 원본 배열
 */
export function updateLiveDashboardReservations(reservations = []) {
  const { todayKey } = getKstDayBoundaries();
  let todayCount = 0;
  let pendingTotal = 0;

  (Array.isArray(reservations) ? reservations : []).forEach((item) => {
    if (item.status === "pending") {
      pendingTotal++;
    }
    const itemDateKey = extractKstDateKey(item.createdAt);
    if (itemDateKey === todayKey) {
      todayCount++;
    }
  });

  animateCount(document.getElementById("live-today-reservations"), todayCount);

  const pendingBadge = document.getElementById("live-pending-badge");
  if (pendingBadge) {
    if (pendingTotal > 0) {
      pendingBadge.style.display = "inline-flex";
      pendingBadge.textContent = `대기 ${pendingTotal}`;
    } else {
      pendingBadge.style.display = "none";
    }
  }
}

/**
 * 카드 3의 오늘 신규 가입자 수(users)와 초기 예약 지표(예약 탭 미진입 시 보완용)를 조회합니다.
 */
async function loadTodaySignupAndInitialRes(permissions) {
  const { todayKey, todayMidnightUtc } = getKstDayBoundaries();

  // 카드 3 헤더 날짜 라벨 표시 (예: 12.10 기준)
  const dateLabelEl = document.getElementById("live-today-date-label");
  if (dateLabelEl) {
    const [, mm, dd] = todayKey.split("-");
    dateLabelEl.textContent = `${mm}.${dd} 기준`;
  }

  // 오늘 신규 가입 회원 수 조회
  try {
    const usersQ = query(
      collection(db, "users"),
      where("createdAt", ">=", Timestamp.fromDate(todayMidnightUtc))
    );
    const snap = await getDocs(usersQ);
    animateCount(document.getElementById("live-today-signups"), snap.size);
  } catch (err) {
    console.debug("[admin-live-stats] 오늘 신규 가입 조회 생략:", err?.code || err?.message);
  }

  // 예약 탭이 아닌 다른 탭으로 진입한 경우에도 오늘 예약 건수가 비어 있지 않도록 1회 경량 조회
  if (permissions?.hasReservations) {
    try {
      const resQ = query(
        collection(db, "reservations"),
        where("createdAt", ">=", Timestamp.fromDate(todayMidnightUtc))
      );
      const snap = await getDocs(resQ);
      const todayEl = document.getElementById("live-today-reservations");
      if (todayEl && !todayEl.dataset.numVal) {
        animateCount(todayEl, snap.size);
      }
    } catch {
      // 예약 탭 로드 시 updateLiveDashboardReservations가 덮어쓰므로 조용히 무시
    }
  }
}

/**
 * Firestore 타임스탬프 값을 Date 객체로 안전하게 변환합니다.
 */
function toSafeDate(value) {
  if (!value) return null;
  let d = null;
  if (typeof value.toDate === "function") {
    d = value.toDate();
  } else if (value instanceof Date) {
    d = value;
  } else if (typeof value === "number") {
    d = new Date(value);
  } else if (typeof value === "string") {
    d = new Date(value);
  } else if (typeof value.seconds === "number") {
    d = new Date(value.seconds * 1000);
  }
  return d && !isNaN(d.getTime()) ? d : null;
}

/**
 * KST 기준 시:분:초(HH:MM:SS) 문자열과 상대 경과 시간을 포맷합니다.
 */
function formatKstTimeParts(value) {
  const d = toSafeDate(value);
  if (!d) return { clock: "-", relative: "" };

  const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  const hh = String(kst.getUTCHours()).padStart(2, "0");
  const mm = String(kst.getUTCMinutes()).padStart(2, "0");
  const ss = String(kst.getUTCSeconds()).padStart(2, "0");

  const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  let relative = "방금 전";
  if (diffSec >= 3600) {
    relative = `${Math.floor(diffSec / 3600)}시간 전`;
  } else if (diffSec >= 60) {
    relative = `${Math.floor(diffSec / 60)}분 전`;
  } else if (diffSec >= 10) {
    relative = `${diffSec}초 전`;
  }

  return { clock: `${hh}:${mm}:${ss}`, relative };
}

/**
 * 최고 관리자 모달의 현재 접속 회원 실시간 구독을 즉시 해제합니다.
 */
function stopOnlineMembersSubscription() {
  if (typeof unsubOnlineMembers === "function") {
    unsubOnlineMembers();
    unsubOnlineMembers = null;
  }
}

/**
 * 현재 접속 중인 만료 전 회원 세션 목록을 반환하고, 10분 이상 지난 잔여 문서는 백그라운드에서 정리합니다.
 */
function getActiveOnlineMembers() {
  const nowMs = Date.now();
  const active = cachedOnlineMemberSessions.filter(
    (item) => typeof item.expiresAt === "number" && item.expiresAt > nowMs
  );

  // 만료된 지 10분 이상 경과한 잔여 회원 세션 문서는 3분 간격으로 최고 관리자 권한으로 백그라운드 정리
  if (currentIsSuperAdmin && nowMs - lastMemberCleanupAt > 3 * 60 * 1000) {
    lastMemberCleanupAt = nowMs;
    const staleThreshold = nowMs - 10 * 60 * 1000;
    const staleItems = cachedOnlineMemberSessions.filter(
      (item) => typeof item.expiresAt === "number" && item.expiresAt < staleThreshold
    );
    staleItems.slice(0, 15).forEach((item) => {
      if (item.id) {
        deleteDoc(doc(db, "active_member_sessions", item.id)).catch(() => {});
      }
    });
  }

  // 최근 활동 시각 내림차순 정렬
  return active.sort((a, b) => {
    const aMs = toSafeDate(a.lastSeen)?.getTime() || a.expiresAt || 0;
    const bMs = toSafeDate(b.lastSeen)?.getTime() || b.expiresAt || 0;
    return bMs - aMs;
  });
}

/**
 * 모달 상단의 전체/회원/비회원 요약 스트립을 갱신합니다.
 */
function renderVisitorModalSummary() {
  const stripEl = document.getElementById("live-visitor-summary-strip");
  if (!stripEl) return;

  if (activeVisitorModalTab === "online") {
    const nowMs = Date.now();
    const activeAnon = cachedRawSessions.filter((s) => typeof s.expiresAt === "number" && s.expiresAt > nowMs);
    const totalOnline = activeAnon.length;
    const guestCount = activeAnon.filter((s) => !s.isMember).length;
    const onlineMembers = getActiveOnlineMembers();

    stripEl.innerHTML = `
      <span class="live-visitor-summary-pill">전체 현재 접속 <strong>${totalOnline.toLocaleString("ko-KR")}명</strong></span>
      <span class="live-visitor-summary-pill member">로그인 회원 아이디 <strong>${onlineMembers.length.toLocaleString("ko-KR")}명</strong></span>
      <span class="live-visitor-summary-pill guest">비회원(익명) <strong>${guestCount.toLocaleString("ko-KR")}명</strong></span>
    `;
  } else {
    const { todayKey } = getKstDayBoundaries();
    const totalUv = Number(cachedTodayStats?.visitors || 0);
    const loadedMembers = dailyMemberItems.length;
    const moreSuffix = dailyHasMore ? "+" : "";

    stripEl.innerHTML = `
      <span class="live-visitor-summary-pill">${escapeHtml(todayKey)} 총 접속(UV) <strong>${totalUv.toLocaleString("ko-KR")}명</strong></span>
      <span class="live-visitor-summary-pill member">확인된 회원 아이디 <strong>${loadedMembers.toLocaleString("ko-KR")}${moreSuffix}명</strong></span>
      <span class="live-visitor-summary-pill guest">비회원 포함 전체 집계 기준</span>
    `;
  }
}

/**
 * 모달 내 접속 회원 아이디 테이블과 더보기 버튼을 렌더링합니다.
 */
function renderVisitorModalContent() {
  const tbody = document.getElementById("live-visitor-tbody");
  const loadMoreBtn = document.getElementById("btn-load-more-daily-visitors");
  const colPage = document.getElementById("live-visitor-col-page");
  const colTime = document.getElementById("live-visitor-col-time");
  if (!tbody) return;

  renderVisitorModalSummary();

  if (colPage) {
    colPage.textContent = activeVisitorModalTab === "online" ? "현재 체류 페이지" : "최근 방문 페이지";
  }
  if (colTime) {
    colTime.textContent = activeVisitorModalTab === "online" ? "최근 활동" : "오늘 접속 시각";
  }

  const rawList = activeVisitorModalTab === "online" ? getActiveOnlineMembers() : dailyMemberItems;
  const keyword = visitorSearchKeyword.trim().toLowerCase();
  const filtered = keyword
    ? rawList.filter((item) => {
        const lid = String(item.loginId || "").toLowerCase();
        const nm = String(item.name || "").toLowerCase();
        return lid.includes(keyword) || nm.includes(keyword);
      })
    : rawList;

  if (loadMoreBtn) {
    if (activeVisitorModalTab === "today" && dailyHasMore) {
      loadMoreBtn.style.display = "inline-flex";
      loadMoreBtn.disabled = dailyLoading;
      loadMoreBtn.textContent = dailyLoading ? "불러오는 중..." : `더보기 (+${DAILY_VISITOR_PAGE_SIZE}명)`;
    } else {
      loadMoreBtn.style.display = "none";
    }
  }

  if (activeVisitorModalTab === "today" && dailyLoading && rawList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="live-visitor-empty">오늘 접속 회원 아이디를 불러오는 중입니다...</td></tr>`;
    return;
  }

  if (filtered.length === 0) {
    const emptyMsg = keyword
      ? `"${escapeHtml(visitorSearchKeyword.trim())}"에 일치하는 접속 회원 아이디가 없습니다.`
      : activeVisitorModalTab === "online"
        ? "현재 로그인 상태로 접속 중인 회원이 없습니다. (비회원만 접속 중이거나 대기 상태)"
        : "오늘 로그인 상태로 기록된 회원 접속 이력이 아직 없습니다.";
    tbody.innerHTML = `<tr><td colspan="5" class="live-visitor-empty">${emptyMsg}</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((item) => {
      const loginId = String(item.loginId || item.uid || "-");
      const name = String(item.name || "-");
      const pageKey = activeVisitorModalTab === "online" ? (item.page || "other") : (item.lastPage || item.page || "other");
      const pageLabel = PAGE_LABELS[pageKey] || pageKey;
      const langCode = item.lang || "ko";
      const langInfo = LANG_INFO_MAP[langCode] || {
        name: langCode.toUpperCase(),
        flag: "https://flagcdn.com/w80/kr.png"
      };
      const deviceLabel = item.device === "mobile" ? "모바일" : "PC";
      const timeInfo = formatKstTimeParts(item.lastSeen || item.firstSeen);

      return `
        <tr>
          <td>
            <button type="button" class="live-visitor-id-btn" data-copy-id="${escapeHtml(loginId)}" title="클릭하여 아이디 복사">
              <span>${escapeHtml(loginId)}</span>
            </button>
          </td>
          <td>${escapeHtml(name)}</td>
          <td><span class="live-page-tag">${escapeHtml(pageLabel)}</span></td>
          <td>
            <span class="live-visitor-meta-cell">
              <img src="${escapeHtml(langInfo.flag)}" alt="${escapeHtml(langInfo.name)}" class="live-lang-flag" loading="lazy">
              <span>${escapeHtml(langInfo.name)}</span>
              <span class="live-visitor-device-tag">${deviceLabel}</span>
            </span>
          </td>
          <td>
            <span>${escapeHtml(timeInfo.clock)}</span>
            ${timeInfo.relative ? `<span class="live-visitor-time-sub">${escapeHtml(timeInfo.relative)}</span>` : ""}
          </td>
        </tr>
      `;
    })
    .join("");
}

/**
 * 모달이 현재 접속자 탭으로 열렸을 때만 active_member_sessions 실시간 구독을 시작합니다.
 */
function startOnlineMembersSubscription() {
  if (!currentIsSuperAdmin) return;
  stopOnlineMembersSubscription();

  const tbody = document.getElementById("live-visitor-tbody");
  if (tbody && cachedOnlineMemberSessions.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="live-visitor-empty">실시간 접속 회원 아이디를 연결하는 중입니다...</td></tr>`;
  }

  try {
    unsubOnlineMembers = onSnapshot(
      collection(db, "active_member_sessions"),
      (snap) => {
        cachedOnlineMemberSessions = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (isVisitorModalOpen && activeVisitorModalTab === "online") {
          renderVisitorModalContent();
        }
      },
      (err) => {
        console.debug("[admin-live-stats] 현재 접속 회원 아이디 구독 오류:", err?.code || err?.message);
        if (tbody && isVisitorModalOpen && activeVisitorModalTab === "online") {
          tbody.innerHTML = `<tr><td colspan="5" class="live-visitor-empty">현재 접속 회원 아이디를 조회할 권한이 없거나 네트워크 오류가 발생했습니다.</td></tr>`;
        }
      }
    );
  } catch (err) {
    console.debug("[admin-live-stats] 현재 접속 회원 아이디 구독 시작 실패:", err?.message);
  }
}

/**
 * 오늘 총 접속 회원 아이디를 50명 단위 페이지네이션 및 60초 메모리 캐시로 지연 조회합니다.
 */
async function loadDailyMemberVisitors({ forceRefresh = false, append = false } = {}) {
  if (!currentIsSuperAdmin || dailyLoading) return;

  const { todayKey } = getKstDayBoundaries();
  const nowMs = Date.now();
  const isCacheValid =
    !forceRefresh &&
    !append &&
    dailyCachedDateKey === todayKey &&
    nowMs - dailyFetchedAt < DAILY_VISITOR_CACHE_TTL_MS &&
    dailyMemberItems.length > 0;

  if (isCacheValid) {
    renderVisitorModalContent();
    return;
  }

  if (!append) {
    dailyMemberItems = [];
    dailyLastVisibleDoc = null;
    dailyHasMore = false;
  }

  dailyLoading = true;
  renderVisitorModalContent();

  try {
    const membersColRef = collection(db, "daily_member_visits", todayKey, "members");
    const constraints = [orderBy("lastSeen", "desc"), limit(DAILY_VISITOR_PAGE_SIZE)];
    if (append && dailyLastVisibleDoc) {
      constraints.push(startAfter(dailyLastVisibleDoc));
    }

    const snap = await getDocs(query(membersColRef, ...constraints));
    const fetched = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

    if (append) {
      const existingIds = new Set(dailyMemberItems.map((item) => item.id));
      fetched.forEach((item) => {
        if (!existingIds.has(item.id)) {
          dailyMemberItems.push(item);
        }
      });
    } else {
      dailyMemberItems = fetched;
    }

    dailyLastVisibleDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : dailyLastVisibleDoc;
    dailyHasMore = snap.docs.length === DAILY_VISITOR_PAGE_SIZE;
    dailyCachedDateKey = todayKey;
    dailyFetchedAt = Date.now();
  } catch (err) {
    console.debug("[admin-live-stats] 오늘 접속 회원 아이디 조회 오류:", err?.code || err?.message);
    const tbody = document.getElementById("live-visitor-tbody");
    if (tbody && isVisitorModalOpen && activeVisitorModalTab === "today") {
      dailyLoading = false;
      tbody.innerHTML = `<tr><td colspan="5" class="live-visitor-empty">오늘 접속 회원 아이디를 조회할 수 없습니다. (최고 관리자 권한 및 보안 규칙을 확인해 주세요.)</td></tr>`;
      return;
    }
  } finally {
    dailyLoading = false;
  }

  if (isVisitorModalOpen && activeVisitorModalTab === "today") {
    renderVisitorModalContent();
  }
}

/**
 * 모달 탭(현재 접속자 / 오늘 총 접속자)을 전환하고 필요한 리소스만 지연 활성화합니다.
 */
function switchVisitorModalTab(tabKey, { forceRefresh = false } = {}) {
  activeVisitorModalTab = tabKey === "today" ? "today" : "online";

  const btnOnline = document.getElementById("btn-visitor-tab-online");
  const btnToday = document.getElementById("btn-visitor-tab-today");
  if (btnOnline) {
    const isActive = activeVisitorModalTab === "online";
    btnOnline.classList.toggle("active", isActive);
    btnOnline.setAttribute("aria-selected", String(isActive));
  }
  if (btnToday) {
    const isActive = activeVisitorModalTab === "today";
    btnToday.classList.toggle("active", isActive);
    btnToday.setAttribute("aria-selected", String(isActive));
  }

  if (activeVisitorModalTab === "online") {
    startOnlineMembersSubscription();
    renderVisitorModalContent();
  } else {
    // 오늘 접속자 탭으로 전환 시 현재 접속자 실시간 구독을 즉시 해제하여 읽기 비용 절감
    stopOnlineMembersSubscription();
    loadDailyMemberVisitors({ forceRefresh });
  }
}

/**
 * 최고 관리자 전용 접속자 아이디 조회 모달을 엽니다.
 */
function openLiveVisitorModal(initialTab = "online") {
  if (!currentIsSuperAdmin) return;
  const modal = document.getElementById("live-visitor-id-modal");
  if (!modal) return;

  isVisitorModalOpen = true;
  visitorSearchKeyword = "";
  const searchInput = document.getElementById("input-live-visitor-search");
  if (searchInput) searchInput.value = "";

  modal.style.display = "flex";
  switchVisitorModalTab(initialTab);
}

/**
 * 최고 관리자 전용 접속자 아이디 조회 모달을 닫고 실시간 구독을 즉시 해제합니다.
 */
function closeLiveVisitorModal() {
  const modal = document.getElementById("live-visitor-id-modal");
  if (modal) {
    modal.style.display = "none";
  }
  isVisitorModalOpen = false;
  stopOnlineMembersSubscription();
}

/**
 * 최고 관리자 전용 카드 클릭 및 모달 내부 인터랙션 이벤트를 1회 바인딩합니다.
 */
function bindSuperAdminVisitorModalEvents() {
  if (visitorModalEventsBound) return;
  visitorModalEventsBound = true;

  const onlineCard = document.getElementById("live-card-online");
  const todayCard = document.getElementById("live-card-today");
  const modal = document.getElementById("live-visitor-id-modal");
  const btnClose = document.getElementById("btn-close-live-visitor-modal");
  const btnTabOnline = document.getElementById("btn-visitor-tab-online");
  const btnTabToday = document.getElementById("btn-visitor-tab-today");
  const searchInput = document.getElementById("input-live-visitor-search");
  const btnRefresh = document.getElementById("btn-refresh-live-visitors");
  const btnLoadMore = document.getElementById("btn-load-more-daily-visitors");
  const tbody = document.getElementById("live-visitor-tbody");

  const attachCardTrigger = (cardEl, targetTab) => {
    if (!cardEl) return;
    cardEl.addEventListener("click", () => {
      if (!currentIsSuperAdmin) return;
      openLiveVisitorModal(targetTab);
    });
    cardEl.addEventListener("keydown", (e) => {
      if (!currentIsSuperAdmin) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openLiveVisitorModal(targetTab);
      }
    });
  };

  attachCardTrigger(onlineCard, "online");
  attachCardTrigger(todayCard, "today");

  if (btnClose) {
    btnClose.addEventListener("click", closeLiveVisitorModal);
  }
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        closeLiveVisitorModal();
      }
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isVisitorModalOpen) {
      closeLiveVisitorModal();
    }
  });

  if (btnTabOnline) {
    btnTabOnline.addEventListener("click", () => switchVisitorModalTab("online"));
  }
  if (btnTabToday) {
    btnTabToday.addEventListener("click", () => switchVisitorModalTab("today"));
  }
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      visitorSearchKeyword = e.target.value || "";
      renderVisitorModalContent();
    });
  }
  if (btnRefresh) {
    btnRefresh.addEventListener("click", () => {
      if (activeVisitorModalTab === "online") {
        startOnlineMembersSubscription();
      } else {
        loadDailyMemberVisitors({ forceRefresh: true });
      }
    });
  }
  if (btnLoadMore) {
    btnLoadMore.addEventListener("click", () => {
      loadDailyMemberVisitors({ append: true });
    });
  }

  // 아이디 버튼 클릭 시 클립보드 원클릭 복사 및 시각적 피드백 표시
  if (tbody) {
    tbody.addEventListener("click", async (e) => {
      const btn = e.target.closest(".live-visitor-id-btn");
      if (!btn) return;
      const copyId = btn.dataset.copyId || "";
      if (!copyId) return;

      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          await navigator.clipboard.writeText(copyId);
        }
        const originalHtml = btn.innerHTML;
        btn.classList.add("copied");
        btn.innerHTML = `<span>${escapeHtml(copyId)} ✓ 복사됨</span>`;
        setTimeout(() => {
          btn.classList.remove("copied");
          btn.innerHTML = originalHtml;
        }, 1200);
      } catch {
        // 클립보드 권한 차단 환경에서는 조용히 무시
      }
    });
  }
}

/**
 * 현재 로그인 관리자의 등급(userRole)에 따라 최고 관리자 전용 아이디 조회 UI를 동기화합니다.
 * @param {string} userRole - Firestore에서 검증된 사용자 등급 코드
 */
export function setAdminLiveStatsRole(userRole) {
  currentIsSuperAdmin = userRole === "super_admin";

  const onlineCard = document.getElementById("live-card-online");
  const todayCard = document.getElementById("live-card-today");
  const onlineBadge = document.getElementById("live-online-id-trigger");
  const todayBadge = document.getElementById("live-today-id-trigger");

  [onlineCard, todayCard].forEach((cardEl) => {
    if (!cardEl) return;
    cardEl.classList.toggle("live-card--clickable", currentIsSuperAdmin);
    if (currentIsSuperAdmin) {
      cardEl.setAttribute("role", "button");
      cardEl.setAttribute("tabindex", "0");
    } else {
      cardEl.removeAttribute("role");
      cardEl.removeAttribute("tabindex");
    }
  });

  if (onlineBadge) onlineBadge.style.display = currentIsSuperAdmin ? "inline-flex" : "none";
  if (todayBadge) todayBadge.style.display = currentIsSuperAdmin ? "inline-flex" : "none";

  // 최고 관리자 권한이 해제된 경우 열려 있던 모달과 구독을 즉시 종료
  if (!currentIsSuperAdmin && isVisitorModalOpen) {
    closeLiveVisitorModal();
  }
}

/**
 * 관리자 상단 실시간 대시보드(추천안 A) 구독 및 렌더링을 시작합니다.
 * @param {Object} permissions - 검증된 관리자 권한 객체
 * @param {string} userRole - 검증된 관리자 등급 코드 (예: "super_admin")
 */
export async function initAdminLiveStats(permissions, userRole = "") {
  const container = document.getElementById("admin-live-dashboard");
  if (!container) return;

  // 최고 관리자 전용 모달 이벤트 바인딩 및 등급별 UI 상태 즉시 반영 (초기 로딩 시 회원 아이디 조회는 수행하지 않음)
  bindSuperAdminVisitorModalEvents();
  if (userRole) {
    setAdminLiveStatsRole(userRole);
  }

  if (liveInitialized) return;
  liveInitialized = true;

  const { todayKey, yesterdayKey } = getKstDayBoundaries();

  // 1. 어제 방문자 수 1회 조회 (전일 대비 증감률 계산용)
  try {
    const ySnap = await getDoc(doc(db, "site_stats", yesterdayKey));
    cachedYesterdayVisitors = ySnap.exists() ? Number(ySnap.data().visitors || 0) : 0;
  } catch {
    cachedYesterdayVisitors = 0;
  }

  // 2. 오늘 일별 통계(site_stats/{todayKey}) 실시간 구독
  try {
    unsubTodayStats = onSnapshot(
      doc(db, "site_stats", todayKey),
      (snap) => {
        cachedTodayStats = snap.exists() ? snap.data() : { visitors: 0, pageViews: 0, hours: {}, langs: {}, devices: {} };
        renderTodayStatsUI();
      },
      (err) => {
        console.debug("[admin-live-stats] 오늘 통계 구독 오류:", err?.code || err?.message);
      }
    );
  } catch (err) {
    console.debug("[admin-live-stats] 오늘 통계 구독 시작 실패:", err?.message);
  }

  // 3. 실시간 접속 세션(active_sessions) 실시간 구독
  try {
    unsubSessions = onSnapshot(
      collection(db, "active_sessions"),
      (snap) => {
        cachedRawSessions = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderLivePresenceUI();
      },
      (err) => {
        console.debug("[admin-live-stats] 실시간 세션 구독 오류:", err?.code || err?.message);
      }
    );
  } catch (err) {
    console.debug("[admin-live-stats] 실시간 세션 구독 시작 실패:", err?.message);
  }

  // 4. 30초마다 만료 세션 재계산 (네트워크 트래픽 없이 클라이언트에서 즉시 차감)
  expiryRefreshTimer = setInterval(() => {
    renderLivePresenceUI();
  }, 30 * 1000);

  // 5. 오늘 신규 가입 및 초기 예약 실적 로드
  loadTodaySignupAndInitialRes(permissions);

  // 페이지 언로드 시 모든 리스너 정리
  window.addEventListener("beforeunload", () => {
    if (typeof unsubSessions === "function") unsubSessions();
    if (typeof unsubTodayStats === "function") unsubTodayStats();
    stopOnlineMembersSubscription();
    if (expiryRefreshTimer) clearInterval(expiryRefreshTimer);
  });
}
