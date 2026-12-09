import { auth, db } from "/js/firebase-db.js?v=261209_2";
import { escapeHtml, formatInterpretationBadge, sanitizeExcelCell, renderPaginationControls } from "/js/common-utils.js?v=261209_2";
import { LANG_LIST, LANG_SHORT_LABELS, LANG_PLAIN_NAMES } from "/js/lang-config.js?v=261209_2";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { collection, query, orderBy, limit, onSnapshot, doc, getDoc, getDocs } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// SPA 및 일반 로드 환경 모두에서 정상 구동되도록 통계 페이지 초기화 메인 함수 정의
function initPage() {
  // 1. DOM 요소 취득
  const filterLang = document.getElementById("filter-lang");
  const filterClinic = document.getElementById("filter-clinic"); // 신설: 선택 병원 필터
  const filterGender = document.getElementById("filter-gender");
  const filterInflow = document.getElementById("filter-inflow"); // 신설: 유입경로 검색 필터 엘리먼트 취득
  
  const filterExpiryStart = document.getElementById("filter-expiry-start");
  const filterExpiryEnd = document.getElementById("filter-expiry-end");
  
  const filterRegStart = document.getElementById("filter-reg-start");
  const filterRegEnd = document.getElementById("filter-reg-end");
  
  const filterHopeStart = document.getElementById("filter-hope-start");
  const filterHopeEnd = document.getElementById("filter-hope-end");
  
  const btnStatsQuery = document.getElementById("btn-stats-query");
  const btnStatsReset = document.getElementById("btn-stats-reset");
  const btnStatsPrint = document.getElementById("btn-stats-print");
  const btnStatsExcel = document.getElementById("btn-stats-excel"); // 신설: 엑셀 다운로드 버튼
  
  // 엑셀 미리보기 모달 DOM 요소 취득
  const excelPreviewModal = document.getElementById("excel-preview-modal");
  const excelPreviewTbody = document.getElementById("excel-preview-tbody");
  const previewTotalCount = document.getElementById("preview-total-count");
  const btnClosePreview = document.getElementById("btn-close-preview");
  const btnCancelExcel = document.getElementById("btn-cancel-excel");
  const btnConfirmExcel = document.getElementById("btn-confirm-excel");
  
  const btnQuickWeek = document.getElementById("btn-quick-week");
  const btnQuickMonth = document.getElementById("btn-quick-month");
  const btnQuickYear = document.getElementById("btn-quick-year");
  const btnQuickResetDate = document.getElementById("btn-quick-reset-date");

  const statsTotalCount = document.getElementById("stats-total-count");
  const statsPendingCount = document.getElementById("stats-pending-count");
  const statsConfirmedCount = document.getElementById("stats-confirmed-count");
  const statsCancelledCount = document.getElementById("stats-cancelled-count");

  const statsResultList = document.getElementById("stats-result-list");

  // 2. 글로벌 상태 변수
  let allReservations = [];
  let currentFilteredReservations = [];
  let unsubscribe = null;
  let currentStatsPage = 1;
  const STATS_ITEMS_PER_PAGE = 50;

  // 페이지 이탈 시 실시간 리스너 정리로 메모리 누수 및 중복 과금 방지
  window.addEventListener("beforeunload", () => {
    if (typeof unsubscribe === "function") {
      unsubscribe();
      unsubscribe = null;
    }
  }, { once: true });

  // 병원 필터링을 위한 현재 운영 병원, 레거시 병원 및 별칭(한글명/영문명/다국어명) 매핑 상태 관리
  let activeClinicsDocs = [];
  let legacyClinicsDocs = [];
  const clinicAliasMap = new Map();
  const SUPPORTED_LANG_CODES = LANG_LIST.filter((l) => l.code !== "ko").map((l) => l.code);

  // 공백 및 대소문자 차이를 무시하고 병원명을 비교하기 위한 정규화 헬퍼 함수
  function normalizeClinicStr(str) {
    return String(str || "").replace(/\s+/g, "").toLowerCase();
  }

  // 단일 병원 문서에서 한글 표시명, 영문 예약 식별명, 14개 다국어 병원명을 모두 추출하여 정규화 배열로 반환하는 함수
  function extractClinicAliases(clinicData) {
    if (!clinicData) return [];
    const aliases = [];
    if (clinicData.name) aliases.push(normalizeClinicStr(clinicData.name));
    if (clinicData.englishName) aliases.push(normalizeClinicStr(clinicData.englishName));
    SUPPORTED_LANG_CODES.forEach(code => {
      const localized = clinicData[`name_${code}`];
      if (localized) aliases.push(normalizeClinicStr(localized));
    });
    return aliases.filter(Boolean);
  }

  // 현재 예약 가능 병원(clinics)과 과거 예약 내역에만 존재하는 병원(reservations + legacy)을 구분하여 드롭다운 옵션을 구성하는 함수
  function buildClinicFilterOptions() {
    if (!filterClinic) return;

    const prevSelected = filterClinic.value || "all";
    clinicAliasMap.clear();

    // 1단계: 현재 예약 가능 병원 목록 구성 (중복 이름 제거 및 다국어/영문 별칭 통합)
    const activeEntries = [];
    const findMatchingEntry = (entries, aliasesToCheck) => {
      for (const entry of entries) {
        for (const alias of aliasesToCheck) {
          if (entry.aliasSet.has(alias)) {
            return entry;
          }
        }
      }
      return null;
    };

    activeClinicsDocs.forEach(docData => {
      const displayName = (docData.name || docData.englishName || "").trim();
      if (!displayName) return;

      const aliases = extractClinicAliases(docData);
      const existing = findMatchingEntry(activeEntries, aliases);
      if (existing) {
        aliases.forEach(a => existing.aliasSet.add(a));
      } else {
        activeEntries.push({
          key: displayName,
          label: displayName,
          aliasSet: new Set(aliases)
        });
      }
    });

    // 레거시 병원 문서 중 현재 운영 중인 병원과 이름이 일치하는 경우 과거 영문명/다국어명 별칭만 현재 병원에 병합
    const remainingLegacyDocs = [];
    legacyClinicsDocs.forEach(docData => {
      const aliases = extractClinicAliases(docData);
      const matchedActive = findMatchingEntry(activeEntries, aliases);
      if (matchedActive) {
        aliases.forEach(a => matchedActive.aliasSet.add(a));
      } else {
        remainingLegacyDocs.push(docData);
      }
    });

    // 현재 예약 가능한 모든 병원의 정규화 별칭 전체 집합 생성
    const allActiveAliases = new Set();
    activeEntries.forEach(entry => {
      entry.aliasSet.forEach(a => allActiveAliases.add(a));
    });

    // 2단계: 과거 예약 병원 (현재 선택 불가) 목록 구성
    const pastEntries = [];

    // (2-1) 현재 운영 목록에서 제외된 레거시 병원 문서 반영 (중복 제거)
    remainingLegacyDocs.forEach(docData => {
      const displayName = (docData.name || docData.englishName || "").trim();
      if (!displayName) return;

      const aliases = extractClinicAliases(docData);
      const existingPast = findMatchingEntry(pastEntries, aliases);
      if (existingPast) {
        aliases.forEach(a => existingPast.aliasSet.add(a));
      } else {
        pastEntries.push({
          key: displayName,
          label: displayName,
          aliasSet: new Set(aliases)
        });
      }
    });

    // (2-2) 실제 전체 예약 데이터(allReservations)에 기록된 병원 중 현재 예약 가능 병원에 속하지 않는 병원 추출
    allReservations.forEach(resItem => {
      const rawClinic = (resItem.clinic || "").trim();
      if (!rawClinic || rawClinic === "-") return;

      const normClinic = normalizeClinicStr(rawClinic);
      if (!normClinic) return;

      // 현재 예약 가능한 병원의 한글명/영문명/다국어명 중 하나라도 일치하면 이미 현재 병원 그룹에 포함됨
      if (allActiveAliases.has(normClinic)) return;

      // 과거 예약 병원 목록에 이미 등록된 별칭인지 확인 후 없으면 새로 추가
      const existingPast = findMatchingEntry(pastEntries, [normClinic]);
      if (!existingPast) {
        pastEntries.push({
          key: rawClinic,
          label: rawClinic,
          aliasSet: new Set([normClinic])
        });
      }
    });

    // 3단계: 드롭다운 HTML 옵션 및 별칭 조회 맵(clinicAliasMap) 생성
    let optionsHTML = `<option value="all">전체보기</option>`;

    optionsHTML += `<optgroup label="🟢 현재 예약 가능 병원">`;
    if (activeEntries.length > 0) {
      activeEntries.forEach(entry => {
        clinicAliasMap.set(entry.key, entry.aliasSet);
        const escapedKey = escapeHtml(entry.key);
        optionsHTML += `<option value="${escapedKey}">${escapeHtml(entry.label)}</option>`;
      });
    } else {
      optionsHTML += `<option value="" disabled>등록된 병원 없음</option>`;
    }
    optionsHTML += `</optgroup>`;

    optionsHTML += `<optgroup label="⚪ 과거 예약 병원 (현재 선택 불가)">`;
    if (pastEntries.length > 0) {
      pastEntries.forEach(entry => {
        clinicAliasMap.set(entry.key, entry.aliasSet);
        const escapedKey = escapeHtml(entry.key);
        optionsHTML += `<option value="${escapedKey}">${escapeHtml(entry.label)}</option>`;
      });
    } else {
      optionsHTML += `<option value="" disabled>해당 병원 없음</option>`;
    }
    optionsHTML += `</optgroup>`;

    filterClinic.innerHTML = optionsHTML;

    // 기존 선택값이 새 옵션 목록에도 존재하면 선택 상태 유지
    if (prevSelected === "all" || clinicAliasMap.has(prevSelected)) {
      filterClinic.value = prevSelected;
    } else {
      filterClinic.value = "all";
    }
  }

  // 등록된 병원 목록을 Firestore에서 로드하여 현재 운영 병원과 구버전 병원을 분류한 뒤 셀렉트박스 빌드
  async function loadClinicsFilter() {
    if (!filterClinic) return;
    try {
      const querySnapshot = await getDocs(collection(db, "clinics"));
      const withOrder = [];
      const withoutOrder = [];

      querySnapshot.forEach(docSnap => {
        const data = docSnap.data();
        // 예약 페이지(clinic-loader.js) 및 관리자 병원관리(admin.js)와 동일하게 order 필드가 존재하는 병원이 현재 예약 가능 병원임
        if (typeof data.order === "number") {
          withOrder.push(data);
        } else {
          withoutOrder.push(data);
        }
      });

      // 관리자 설정 순서(order 오름차순)대로 정렬
      withOrder.sort((a, b) => a.order - b.order);

      activeClinicsDocs = withOrder.length > 0 ? withOrder : withoutOrder;
      legacyClinicsDocs = withOrder.length > 0 ? withoutOrder : [];

      buildClinicFilterOptions();
      // 병원 별칭 매핑 완료 후 현재 필터 조건으로 즉시 재렌더링
      if (allReservations.length > 0) {
        applyFiltersAndRender(allReservations);
      }
    } catch (e) {
      console.error("Failed to load clinics for filter:", e);
      buildClinicFilterOptions();
    }
  }

  // =========================================================================
  // 3. 권한 및 세션 검증
  // =========================================================================
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      alert("로그인이 필요합니다. 관리자 계정으로 로그인해 주세요.");
      window.location.href = "/index.html";
      return;
    }
    
    try {
      // 역할 확인
      const userDocRef = doc(db, "users", user.uid);
      const userDocSnap = await getDoc(userDocRef);
      if (userDocSnap.exists()) {
        const role = userDocSnap.data().role || "user";
        
        // 등급 권한 관리에서 설정한 예약통계 권한 실시간 체크
        let hasStats = false;
        try {
          const roleDocRef = doc(db, "roles", role);
          const roleDocSnap = await getDoc(roleDocRef);
          if (roleDocSnap.exists()) {
            hasStats = roleDocSnap.data().hasStats !== undefined ? roleDocSnap.data().hasStats : ["super_admin", "admin", "admin_user", "top_manager", "res_manager"].includes(role);
          } else {
            hasStats = ["super_admin", "admin", "admin_user", "top_manager", "res_manager"].includes(role);
          }
        } catch (e) {
          console.error("사용자 등급별 통계 권한 확인 실패:", e);
          hasStats = ["super_admin", "admin", "admin_user", "top_manager", "res_manager"].includes(role);
        }

        if (!hasStats) {
          alert("예약 통계 페이지에 접근할 권한이 없습니다.");
          window.location.href = "/index.html";
          return;
        }
        
        // 정상 권한 확인 시 실시간 데이터 구독 시작
        startRealtimeSubscription();
      } else {
        alert("사용자 정보를 찾을 수 없습니다.");
        window.location.href = "/index.html";
      }
    } catch (e) {
      console.error("인증 권한 검사 오류:", e);
      window.location.href = "/index.html";
    }
  });

  // =========================================================================
  // 4. 데이터 실시간 수신 (개인정보 보호를 위해 localStorage 평문 PII 저장 제거)
  // =========================================================================
  function startRealtimeSubscription() {
    if (typeof unsubscribe === "function") {
      unsubscribe();
      unsubscribe = null;
    }

    loadClinicsFilter();

    // 과도한 풀스캔 및 무료 한도 소모를 막기 위해 최신 1,000건 상한 적용
    const q = query(collection(db, "reservations"), orderBy("createdAt", "desc"), limit(1000));
    statsResultList.innerHTML = `<tr><td colspan="16" class="table-loading">실시간 데이터를 동기화하는 중입니다...</td></tr>`;

    unsubscribe = onSnapshot(q, (snapshot) => {
      const serverItems = [];
      snapshot.forEach((docSnap) => {
        let dateStr = "";
        const data = docSnap.data();
        if (data.createdAt) {
          if (typeof data.createdAt.toDate === "function") {
            dateStr = data.createdAt.toDate().toISOString();
          } else {
            const parsed = new Date(data.createdAt);
            if (!isNaN(parsed.getTime())) dateStr = parsed.toISOString();
          }
        }
        serverItems.push({
          id: docSnap.id,
          ...data,
          createdAt: dateStr
        });
      });

      allReservations = serverItems;
      currentStatsPage = 1;
      buildClinicFilterOptions();
      applyFiltersAndRender(allReservations);
    }, (error) => {
      console.error("Firestore loading error:", error);
      statsResultList.innerHTML = `<tr><td colspan="16" class="table-empty">데이터를 불러오는 중 오류가 발생했습니다.</td></tr>`;
    });
  }

  // =========================================================================
  // 5. 다각도 복합 필터링 로직 및 통계 산출
  // =========================================================================
  function applyFiltersAndRender(items) {
    if (!items || items.length === 0) {
      // 통역요청 컬럼 추가에 따른 colspan을 16으로 수정
      statsResultList.innerHTML = `<tr><td colspan="16" class="table-empty">조회할 데이터가 존재하지 않습니다.</td></tr>`;
      updateStatsCounters(0, 0, 0, 0);
      currentFilteredReservations = [];
      return;
    }

    const langVal = filterLang.value;
    const clinicVal = filterClinic ? filterClinic.value : "all"; // 병원 필터 선택값
    const genderVal = filterGender.value;
    const inflowVal = filterInflow ? filterInflow.value.trim().toLowerCase() : ""; // 유입경로 입력 검색어 획득
    
    const expStartVal = filterExpiryStart.value;
    const expEndVal = filterExpiryEnd.value;
    
    const regStartVal = filterRegStart.value;
    const regEndVal = filterRegEnd.value;
    
    const hopeStartVal = filterHopeStart.value;
    const hopeEndVal = filterHopeEnd.value;

    // 선택된 병원의 별칭(한글명, 영문 예약 식별명, 14개 다국어 병원명) 집합 조회
    const selectedClinicAliases = clinicVal !== "all" ? clinicAliasMap.get(clinicVal) : null;
    const normSelectedClinic = clinicVal !== "all" ? normalizeClinicStr(clinicVal) : "";

    // 필터 연산 수행
    const filtered = items.filter(item => {
      // A. 선택 언어 필터
      if (langVal !== "all" && item.lang !== langVal) return false;

      // 선택 병원 필터 적용 (한글 표시명, 영문 식별명, 다국어 병원명 및 공백 정규화 통합 매칭)
      if (clinicVal !== "all") {
        const normItemClinic = normalizeClinicStr(item.clinic);
        if (!normItemClinic) return false;
        if (selectedClinicAliases && selectedClinicAliases.size > 0) {
          if (!selectedClinicAliases.has(normItemClinic)) return false;
        } else {
          if (normItemClinic !== normSelectedClinic) return false;
        }
      }

      // B. 성별 필터
      if (genderVal !== "all") {
        if (!item.gender || item.gender.trim() !== genderVal) return false;
      }

      // B-2. 유입경로 검색 필터 (입력어가 포함된 유입경로 매칭 체크)
      if (inflowVal) {
        if (!item.inflow || !item.inflow.toLowerCase().includes(inflowVal)) return false;
      }

      // C. 체류만료일 기간 필터 (로컬 시간대 기준 파싱으로 UTC 9시간 시차 경계일 누락 방지)
      if (expStartVal || expEndVal) {
        if (!item.visaExpiry) return false;
        const itemDateStr = String(item.visaExpiry).trim().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(itemDateStr)) return false;
        if (expStartVal && itemDateStr < expStartVal) return false;
        if (expEndVal && itemDateStr > expEndVal) return false;
      }

      // D. 예약시간(접수일) 기간 필터 (로컬 KST 기준)
      if (regStartVal || regEndVal) {
        if (!item.createdAt) return false;
        const itemDate = new Date(item.createdAt);
        if (isNaN(itemDate.getTime())) return false;

        if (regStartVal && itemDate < new Date(regStartVal + "T00:00:00")) return false;
        if (regEndVal && itemDate > new Date(regEndVal + "T23:59:59.999")) return false;
      }

      // E. 희망진료일 기간 필터 (YYYY-MM-DD 로컬 문자열 비교로 시차 오차 제거)
      if (hopeStartVal || hopeEndVal) {
        if (!item.reservationDate) return false;
        const hopeDateStr = String(item.reservationDate).trim().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(hopeDateStr)) return false;
        if (hopeStartVal && hopeDateStr < hopeStartVal) return false;
        if (hopeEndVal && hopeDateStr > hopeEndVal) return false;
      }

      return true;
    });

    // 화면 렌더링
    renderTable(filtered);
  }

  // =========================================================================
  // 6. 통계 건수 카드 갱신
  // =========================================================================
  function updateStatsCounters(total, pending, confirmed, cancelled) {
    if (statsTotalCount) statsTotalCount.textContent = total;
    if (statsPendingCount) statsPendingCount.textContent = pending;
    if (statsConfirmedCount) statsConfirmedCount.textContent = confirmed;
    if (statsCancelledCount) statsCancelledCount.textContent = cancelled;
  }

  // =========================================================================
  // 7. 테이블 및 통계 화면 렌더링
  // =========================================================================
  function renderTable(items) {
    currentFilteredReservations = items;

    let total = 0;
    let pending = 0;
    let confirmed = 0;
    let cancelled = 0;

    items.forEach((data) => {
      total++;
      if (data.status === "confirmed") confirmed++;
      else if (data.status === "cancelled") cancelled++;
      else pending++;
    });

    updateStatsCounters(total, pending, confirmed, cancelled);

    const paginationEl = document.getElementById("stats-pagination");
    if (items.length === 0) {
      statsResultList.innerHTML = `<tr><td colspan="16" class="table-empty">조회 조건에 만족하는 예약 내역이 없습니다.</td></tr>`;
      if (paginationEl) paginationEl.innerHTML = "";
      return;
    }

    const totalPages = Math.ceil(items.length / STATS_ITEMS_PER_PAGE) || 1;
    if (currentStatsPage > totalPages) currentStatsPage = totalPages;
    if (currentStatsPage < 1) currentStatsPage = 1;

    const startIdx = (currentStatsPage - 1) * STATS_ITEMS_PER_PAGE;
    const pageItems = items.slice(startIdx, startIdx + STATS_ITEMS_PER_PAGE);
    const fragment = document.createDocumentFragment();

    pageItems.forEach((data) => {
      const tr = document.createElement("tr");
      tr.className = `status-${escapeHtml(data.status || "pending")}`;

      let regDateStr = "-";
      if (data.createdAt) {
        const jsDate = new Date(data.createdAt);
        regDateStr = isNaN(jsDate.getTime())
          ? "-"
          : jsDate.toLocaleDateString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit" }) +
            " " +
            jsDate.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
      }

      const displayLang = LANG_SHORT_LABELS[data.lang] || (data.lang ? `🌐 ${escapeHtml(data.lang)}` : "-");

      const idInfo = [];
      if (data.alienNo) idInfo.push(`외국인: ${escapeHtml(data.alienNo)}`);
      if (data.passportNo) idInfo.push(`여권: ${escapeHtml(data.passportNo)}`);
      const idInfoText = idInfo.length > 0 ? idInfo.join("<br>") : "-";

      let statusBadgeText = "대기중";
      let statusBadgeClass = "badge-pending";
      if (data.status === "confirmed") {
        statusBadgeText = "예약 확정";
        statusBadgeClass = "badge-confirmed";
      } else if (data.status === "cancelled") {
        statusBadgeText = "예약 취소";
        statusBadgeClass = "badge-cancelled";
      }

      const safeAddress = escapeHtml(data.address || "");
      const safeSymptoms = escapeHtml(data.symptoms || "");
      const interpBadgeHtml = formatInterpretationBadge(data.interpretationRequest);

      tr.innerHTML = `
        <td class="col-lang"><span class="lang-badge">${displayLang}</span></td>
        <td class="col-name font-bold">${escapeHtml(data.name) || "-"}</td>
        <td class="col-clinic"><span class="table-clinic-name">${escapeHtml(data.clinic) || "-"}</span></td>
        <td class="col-gender">${escapeHtml(data.gender) || "-"}</td>
        <td class="col-visa-type font-bold" style="color: #34d399;">${escapeHtml(data.visaType) || "-"}</td>
        <td class="col-dob">${escapeHtml(data.dob) || "-"}</td>
        <td class="col-id" style="font-size:0.8rem; line-height:1.2;">${idInfoText}</td>
        <td class="col-visa-expiry text-accent">${escapeHtml(data.visaExpiry) || "-"}</td>
        <td class="col-phone">${escapeHtml(data.phone) || "-"}</td>
        <td class="col-interpretation">${interpBadgeHtml}</td>
        <td class="col-date">${escapeHtml(regDateStr)}</td>
        <td class="col-res-date font-bold text-accent">${escapeHtml(data.reservationDate) || "-"}${data.reservationTime ? ` ${escapeHtml(data.reservationTime)}` : ""}</td>
        <td class="col-address" style="max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${safeAddress}">${safeAddress || "-"}</td>
        <td class="col-symptoms" style="max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${safeSymptoms}">${safeSymptoms || "-"}</td>
        <td class="col-inflow font-bold text-accent">${escapeHtml(data.inflow) || "-"}</td>
        <td class="col-status"><span class="badge ${statusBadgeClass}">${statusBadgeText}</span></td>
      `;

      fragment.appendChild(tr);
    });

    statsResultList.innerHTML = "";
    statsResultList.appendChild(fragment);

    if (paginationEl) {
      renderPaginationControls(paginationEl, {
        totalItems: items.length,
        itemsPerPage: STATS_ITEMS_PER_PAGE,
        currentPage: currentStatsPage,
        infoPrefix: "조회 결과",
        unitLabel: "건",
        onPageChange: (nextPage) => {
          currentStatsPage = nextPage;
          renderTable(currentFilteredReservations);
        }
      });
    }
  }

  // =========================================================================
  // 8. 캘린더 퀵 설정 로직
  // =========================================================================
  function setQuickRegRange(days) {
    const today = new Date();
    const targetDate = new Date();
    targetDate.setDate(today.getDate() - days);

    // 날짜 값 포맷팅 (YYYY-MM-DD)
    const formatDate = (date) => {
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, "0");
      const day = String(date.getDate()).padStart(2, "0");
      return `${year}-${month}-${day}`;
    };

    filterRegStart.value = formatDate(targetDate);
    filterRegEnd.value = formatDate(today);
  }

  if (btnQuickWeek) {
    btnQuickWeek.addEventListener("click", () => setQuickRegRange(7));
  }
  if (btnQuickMonth) {
    btnQuickMonth.addEventListener("click", () => setQuickRegRange(30));
  }
  if (btnQuickYear) {
    btnQuickYear.addEventListener("click", () => setQuickRegRange(365));
  }
  if (btnQuickResetDate) {
    btnQuickResetDate.addEventListener("click", () => {
      filterRegStart.value = "";
      filterRegEnd.value = "";
    });
  }

  // =========================================================================
  // 9. 조회 및 초기화 제어 리스너
  // =========================================================================
  if (btnStatsQuery) {
    btnStatsQuery.addEventListener("click", () => {
      applyFiltersAndRender(allReservations);
    });
  }

  // 드롭다운(선택 언어, 선택 병원, 성별) 값 변경 시 즉시 필터링 결과 갱신
  if (filterLang) {
    filterLang.addEventListener("change", () => applyFiltersAndRender(allReservations));
  }
  if (filterClinic) {
    filterClinic.addEventListener("change", () => applyFiltersAndRender(allReservations));
  }
  if (filterGender) {
    filterGender.addEventListener("change", () => applyFiltersAndRender(allReservations));
  }
  if (filterInflow) {
    filterInflow.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyFiltersAndRender(allReservations);
      }
    });
  }

  if (btnStatsReset) {
    btnStatsReset.addEventListener("click", () => {
      filterLang.value = "all";
      if (filterClinic) filterClinic.value = "all";
      filterGender.value = "all";
      if (filterInflow) filterInflow.value = ""; // 신설: 필터 리셋 시 유입경로 입력란도 비우기 처리
      filterExpiryStart.value = "";
      filterExpiryEnd.value = "";
      filterRegStart.value = "";
      filterRegEnd.value = "";
      filterHopeStart.value = "";
      filterHopeEnd.value = "";
      applyFiltersAndRender(allReservations);
    });
  }

  // 프린트 기능 지원
  if (btnStatsPrint) {
    btnStatsPrint.addEventListener("click", () => {
      window.print();
    });
  }

  // =========================================================================
  // 10. 엑셀 다운로드 미리보기 모달 제어 및 ExcelJS 고품질 저장 기능
  // =========================================================================

  // 엑셀 미리보기 모달 닫기 함수
  function closeExcelPreview() {
    if (excelPreviewModal) {
      excelPreviewModal.classList.remove("active");
    }
  }

  // 엑셀 미리보기 화면을 구성하고 모달을 띄우는 함수
  function openExcelPreview() {
    if (!currentFilteredReservations || currentFilteredReservations.length === 0) {
      alert("다운로드할 데이터가 없습니다. 먼저 조회 조건 필터를 이용해 예약 내역을 조회해 주세요.");
      return;
    }

    // 미리보기 테이블 본문 비우기
    excelPreviewTbody.innerHTML = "";
    previewTotalCount.textContent = currentFilteredReservations.length;

    // 필터된 전체 목록을 순회하며 미리보기 간이 테이블 구성
    currentFilteredReservations.forEach(data => {
      const tr = document.createElement("tr");

      const displayLang = LANG_PLAIN_NAMES[data.lang] || (data.lang ? escapeHtml(data.lang) : "-");

      const idInfo = [];
      if (data.alienNo) idInfo.push(`외국인: ${escapeHtml(data.alienNo)}`);
      if (data.passportNo) idInfo.push(`여권: ${escapeHtml(data.passportNo)}`);
      const idInfoText = idInfo.length > 0 ? idInfo.join(", ") : "-";

      let statusText = "대기중";
      if (data.status === "confirmed") statusText = "예약 확정";
      else if (data.status === "cancelled") statusText = "예약 취소";

      let regDateStr = "-";
      if (data.createdAt) {
        const jsDate = new Date(data.createdAt);
        regDateStr = isNaN(jsDate.getTime()) ? "-" : jsDate.toLocaleDateString("ko-KR", {
          year: "numeric", month: "2-digit", day: "2-digit"
        }) + " " + jsDate.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
      }

      tr.innerHTML = `
        <td>${displayLang}</td>
        <td style="font-weight: bold;">${escapeHtml(data.name) || "-"}</td>
        <td>${escapeHtml(data.clinic) || "-"}</td>
        <td>${escapeHtml(data.gender) || "-"}</td>
        <td>${escapeHtml(data.visaType) || "-"}</td>
        <td>${escapeHtml(data.dob) || "-"}</td>
        <td style="font-size: 0.8rem;">${idInfoText}</td>
        <td>${escapeHtml(data.visaExpiry) || "-"}</td>
        <td>${escapeHtml(data.phone) || "-"}</td>
        <td>${escapeHtml(data.interpretationRequest) || "-"}</td>
        <td>${escapeHtml(regDateStr)}</td>
        <td>${escapeHtml(data.reservationDate) || "-"}${data.reservationTime ? ` ${escapeHtml(data.reservationTime)}` : ""}</td>
        <!-- 엑셀 미리보기 테이블 컬럼 일치화를 위한 주소 및 증상 td 셀 추가 -->
        <td>${escapeHtml(data.address) || "-"}</td>
        <td>${escapeHtml(data.symptoms) || "-"}</td>
        <!-- 엑셀 미리보기 모달 테이블에 유입경로 데이터 추가 -->
        <td>${escapeHtml(data.inflow) || "-"}</td>
        <td>${statusText}</td>
      `;
      excelPreviewTbody.appendChild(tr);
    });

    // 모달 활성화
    excelPreviewModal.classList.add("active");
  }

  // ExcelJS 라이브러리를 이용하여 고도로 디자인된 엑셀 파일을 빌드하고 내보내는 핵심 함수
  async function downloadStyledExcel() {
    if (!currentFilteredReservations || currentFilteredReservations.length === 0) {
      alert("다운로드할 예약 데이터가 존재하지 않습니다.");
      return;
    }

    try {
      // 1) 워크북 및 시트 인스턴스 생성
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet("예약통계 리스트");

      // 2) 눈금선(Gridlines) 보이게 설정
      worksheet.views = [{ showGridLines: true }];

      // 3) 대형 타이틀 셀 병합 및 스타일링 (총 16개 컬럼 A~P열 정확 일치)
      worksheet.mergeCells("A1:P2");
      const titleCell = worksheet.getCell("A1");
      titleCell.value = "IGPartners 예약 상세 통계 리스트";
      titleCell.font = {
        name: "Malgun Gothic",
        size: 16,
        bold: true,
        color: { argb: "FFFFFFFF" } // 흰색 글꼴
      };
      titleCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF0F172A" } // 어두운 슬레이트 블루 (#0f172a)
      };
      titleCell.alignment = { vertical: "middle", horizontal: "center" };

      // 4) 요약 정보 기재 (4행)
      const now = new Date();
      const printDateStr = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0") + " " + String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
      
      let total = currentFilteredReservations.length;
      let confirmed = currentFilteredReservations.filter(i => i.status === "confirmed").length;
      let cancelled = currentFilteredReservations.filter(i => i.status === "cancelled").length;
      let pending = total - (confirmed + cancelled);

      worksheet.mergeCells("A4:E4");
      const dateCell = worksheet.getCell("A4");
      dateCell.value = `출력 일시: ${printDateStr}`;
      dateCell.font = { name: "Malgun Gothic", size: 10, bold: true, color: { argb: "FF475569" } };
      dateCell.alignment = { vertical: "middle", horizontal: "left" };

      // 총 16열(P열)까지 병합 범위 확장
      worksheet.mergeCells("F4:P4");
      const summaryCell = worksheet.getCell("F4");
      summaryCell.value = `상태 통계 요약:  총 ${total}건  [ 예약 확정: ${confirmed}건 | 예약 취소: ${cancelled}건 | 대기중: ${pending}건 ]`;
      summaryCell.font = { name: "Malgun Gothic", size: 10, bold: true, color: { argb: "FF1E293B" } };
      summaryCell.alignment = { vertical: "middle", horizontal: "right" };

      // 요약 줄 스타일링 테두리 및 옅은 배경
      const summaryRow = worksheet.getRow(4);
      summaryRow.height = 24;
      // 컬럼 16개(A~P열) 전체에 배경 및 테두리 적용
      for (let c = 1; c <= 16; c++) {
        const cell = summaryRow.getCell(c);
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF1F5F9" } // 연한 그레이색 백그라운드 (#f1f5f9)
        };
        cell.border = {
          top: { style: "thin", color: { argb: "FFCBD5E1" } },
          bottom: { style: "thin", color: { argb: "FFCBD5E1" } }
        };
      }

      // 5) 테이블 헤더 정의 (6행)
      // 엑셀 파일 내의 컬럼 헤더 목록에 연락처 오른쪽으로 통역요청 추가 (총 16개 컬럼)
      const headers = [
        "선택언어", "이 름", "선택 병원", "성 별", "비자타입", 
        "생년월일", "신원정보 (외국인등록번호/여권)", "체류만료일", "연락처", "통역요청",
        "접수시간", "희망진료일", "주 소", "증 상", "유입경로", "상 태"
      ];
      
      const headerRow = worksheet.getRow(6);
      headerRow.height = 28;
      
      headers.forEach((headerText, index) => {
        const cell = headerRow.getCell(index + 1);
        cell.value = headerText;
        cell.font = { name: "Malgun Gothic", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF10B981" } // 에메랄드 그린 핵심 색상 (#10b981)
        };
        cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
        cell.border = {
          top: { style: "medium", color: { argb: "FF047857" } },
          bottom: { style: "medium", color: { argb: "FF047857" } },
          left: { style: "thin", color: { argb: "FFCBD5E1" } },
          right: { style: "thin", color: { argb: "FFCBD5E1" } }
        };
      });

      // 6) 데이터 로우 삽입 (7행부터 시작)
      currentFilteredReservations.forEach((item, rIdx) => {
        const dataRowNumber = 7 + rIdx;
        const row = worksheet.getRow(dataRowNumber);
        row.height = 24;

        // 접수시간(createdAt) 포맷 가공
        let regDateStr = "";
        if (item.createdAt) {
          const jsDate = new Date(item.createdAt);
          regDateStr = isNaN(jsDate.getTime()) ? "" : jsDate.toLocaleDateString("ko-KR", {
            year: "numeric", month: "2-digit", day: "2-digit"
          }) + " " + jsDate.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
        }

        // 신원정보 텍스트 조립
        const idInfo = [];
        if (item.alienNo) idInfo.push(`외국인: ${item.alienNo}`);
        if (item.passportNo) idInfo.push(`여권: ${item.passportNo}`);
        const idInfoText = idInfo.length > 0 ? idInfo.join(" / ") : "-";

        // 예약 상태 다국어 -> 한국어 명칭 변환
        let statusText = "대기중";
        let statusBgColor = "FFFFF3C7"; // 대기중: 연한 옐로우 (#fef3c7)
        if (item.status === "confirmed") {
          statusText = "예약 확정";
          statusBgColor = "FFD1FAE5"; // 확정: 연한 에메랄드 (#d1fae5)
        } else if (item.status === "cancelled") {
          statusText = "예약 취소";
          statusBgColor = "FFFEE2E2"; // 취소: 연한 핑크적색 (#fee2e2)
        }

        // 값들 배열에 배치
        // 엑셀 파일 내부 행 데이터에 연락처 오른쪽으로 통역요청(interpretationRequest) 연동 추가
        const rowValues = [
          LANG_PLAIN_NAMES[item.lang] || item.lang || "-",
          item.name || "-",
          item.clinic || "-",
          item.gender || "-",
          item.visaType || "-",
          item.dob || "-",
          idInfoText,
          item.visaExpiry || "-",
          item.phone || "-",
          item.interpretationRequest || "-",
          regDateStr,
          (item.reservationDate || "-") + (item.reservationTime ? ` ${item.reservationTime}` : ""), // 예약희망일 및 시간 결합
          item.address || "-",
          item.symptoms || "-",
          item.inflow || "-",
          statusText
        ];

        // 각 셀에 수식 인젝션 방어(sanitizeExcelCell) 적용 후 값 입력
        rowValues.forEach((val, cIdx) => {
          const cell = row.getCell(cIdx + 1);
          cell.value = sanitizeExcelCell(val);
          cell.font = { name: "Malgun Gothic", size: 10, color: { argb: "FF334155" } };
          
          // 공통 테두리 스타일 적용
          cell.border = {
            top: { style: "thin", color: { argb: "FFE2E8F0" } },
            bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
            left: { style: "thin", color: { argb: "FFE2E8F0" } },
            right: { style: "thin", color: { argb: "FFE2E8F0" } }
          };

          // 데이터 정렬 정밀 세팅
          // 텍스트 길이나 컬럼 특성에 맞춰 정렬
          // 통역요청 컬럼(10번째) 추가에 따라 상태 열 인덱스가 15에서 16으로 확장되어 가운데 정렬 목록 수정
          if ([1, 4, 5, 6, 8, 9, 10, 11, 12, 16].includes(cIdx + 1)) {
            // 언어, 성별, 비자, 생일, 만료일, 연락처, 통역요청, 접수일, 진료희망일, 상태는 가운데 정렬
            cell.alignment = { vertical: "middle", horizontal: "center" };
          } else {
            // 이름, 병원명, 신원정보, 주소, 증상, 유입경로는 왼쪽 정렬 및 텍스트 래핑 허용
            cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
          }

          // 통역요청 추가에 따라 상태 열(16번째 컬럼) 고유 배경 하이라이트 맵핑 수정
          if (cIdx + 1 === 16) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: statusBgColor }
            };
            cell.font = { name: "Malgun Gothic", size: 10, bold: true, color: { argb: "FF1E293B" } };
          }
        });
      });

      // 7) 컬럼 너비 자동 맞춤(Auto-fit Columns Width) 알고리즘 적용
      worksheet.columns.forEach((column) => {
        let maxLen = 10;
        column.eachCell({ includeEmpty: true }, (cell) => {
          if (cell.row > 5) { // 헤더 및 데이터 라인 기준으로 길이 측정
            const valStr = cell.value ? String(cell.value) : "";
            // 한글 및 다국어 폰트는 바이트 기준 폭 보정을 위해 글자당 가중치 2 적용
            let charCount = 0;
            for (let i = 0; i < valStr.length; i++) {
              if (valStr.charCodeAt(i) > 127) {
                charCount += 1.8;
              } else {
                charCount += 1.0;
              }
            }
            if (charCount > maxLen) {
              maxLen = charCount;
            }
          }
        });
        // 텍스트 래핑이 있는 긴 주소나 증상은 너무 무한히 커지는 것을 방지하기 위해 최대 너비 제한 35로 설정
        column.width = Math.min(Math.max(maxLen + 3, 12), 35);
      });

      // 8) ExcelJS를 사용하여 buffer 획득 및 다운로드 처리 (FileSaver 연동)
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      
      // 한국(로컬) 시간 기준 YYYYMMDD 파일명 생성 (UTC 시차로 인한 전날 날짜 오류 방지)
      const todayStr =
        String(now.getFullYear()) +
        String(now.getMonth() + 1).padStart(2, "0") +
        String(now.getDate()).padStart(2, "0");
      saveAs(blob, `IGPartners_예약분석_${todayStr}.xlsx`);

      // 9) 완료 시 미리보기 모달 닫기
      closeExcelPreview();

    } catch (error) {
      console.error("엑셀 파일 빌드 및 내보내기 실패:", error);
      alert("디자인 엑셀 다운로드 중 오류가 발생했습니다. 개발자 도구의 콘솔을 확인해 주세요.");
    }
  }

  // 11. 이벤트 바인딩 설정
  if (btnStatsExcel) {
    btnStatsExcel.addEventListener("click", openExcelPreview);
  }
  if (btnClosePreview) {
    btnClosePreview.addEventListener("click", closeExcelPreview);
  }
  if (btnCancelExcel) {
    btnCancelExcel.addEventListener("click", closeExcelPreview);
  }
  if (btnConfirmExcel) {
    btnConfirmExcel.addEventListener("click", downloadStyledExcel);
  }
}

// 최초 하드 로딩 시점에는 DOMContentLoaded를 대기하고, SPA 뷰 전환 시점에는 즉시 실행되도록 readyState 감지 분기 처리
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPage);
} else {
  initPage();
}

