/**
 * 관리자 페이지 상단 실시간 라이브 관제 대시보드(추천안 A: 4분할 글래스 카드 + 미니 그래프) 모듈
 * - 카드 1: 현재 실시간 접속자(LIVE 펄스, 회원/비회원, 모바일/PC 비율)
 * - 카드 2: 오늘 총 접속자(UV, 전일 대비 증감률, PV, 시간대별 네온 SVG 스파크라인)
 * - 카드 3: 오늘 신규 실적(오늘 신규 예약 건수, 미처리 대기 뱃지, 오늘 신규 가입자 수)
 * - 카드 4: 실시간 접속 언어 TOP 3(국기 + 비율 바) & 현재 인기 체류 페이지
 */
import { db } from "./firebase-db.js?v=261210_2";
import { LANG_LIST } from "./lang-config.js?v=261209_7";
import { getKstDateParts } from "./presence-tracker.js?v=261210_2";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  deleteDoc,
  onSnapshot,
  query,
  where,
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
 * 관리자 상단 실시간 대시보드(추천안 A) 구독 및 렌더링을 시작합니다.
 * @param {Object} permissions - 검증된 관리자 권한 객체
 */
export async function initAdminLiveStats(permissions) {
  const container = document.getElementById("admin-live-dashboard");
  if (!container || liveInitialized) return;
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

  // 페이지 언로드 시 리스너 정리
  window.addEventListener("beforeunload", () => {
    if (typeof unsubSessions === "function") unsubSessions();
    if (typeof unsubTodayStats === "function") unsubTodayStats();
    if (expiryRefreshTimer) clearInterval(expiryRefreshTimer);
  });
}
