/**
 * 15개 국어 공통 기준 데이터는 lang-config.js에서 단일 관리하며 하위 호환을 위해 재export합니다.
 */
import { LANG_LIST } from "./lang-config.js?v=261130_1";
export { LANG_LIST };

// 비모듈 일반 스크립트에서도 전역적으로 접근할 수 있도록 window 객체에 바인딩
if (typeof window !== "undefined") {
  window.GLOBAL_LANG_LIST = LANG_LIST;
}

/**
 * 상단 메뉴 항목별 15개국어 번역 딕셔너리 데이터베이스
 */
const MENU_TRANSLATIONS = {
  // 한국어 상단 메뉴 번역 - '제공 서비스'에서 '기업정보'로 명칭 및 전용 페이지 개편 반영
  ko: { langSelect: '언어선택', home: '홈', about: '회사소개', services: '기업정보', interpretation: '전문통역', booking: '진료 예약', partners: '협력업체', community: '커뮤니티', myRes: '📅 예약내역', admin: '👑 관리자', stats: '📊 예약통계', logout: '로그아웃', login: '로그인' },
  ja: { langSelect: '言語選択', home: 'ホーム', about: '会社紹介', services: '企業情報', interpretation: '専門通訳', booking: '診療予約', partners: 'パートナー', community: 'コミュニティ', myRes: '📅 予約履歴', admin: '👑 管理者', stats: '📊 予約統計', logout: 'ログアウト', login: 'ログイン' },
  vi: { langSelect: 'Chọn ngôn ngữ', home: 'Trang chủ', about: 'Giới thiệu', services: 'Thông tin DN', interpretation: 'Thông dịch chuyên nghiệp', booking: 'Đặt lịch khám', partners: 'Đối tác', community: 'Cộng đồng', myRes: '📅 Lịch đặt', admin: '👑 Quản trị', stats: '📊 Thống kê', logout: 'Đăng xuất', login: 'Đăng nhập' },
  en: { langSelect: 'Language', home: 'Home', about: 'About Us', services: 'Company Info', interpretation: 'Professional Interpretation', booking: 'Book Appointment', partners: 'Partners', community: 'Community', myRes: '📅 My Bookings', admin: '👑 Admin', stats: '📊 Stats', logout: 'Logout', login: 'Login' },
  zh: { langSelect: '选择语言', home: '首页', about: '公司介绍', services: '企业信息', interpretation: '专业翻译', booking: '预约诊疗', partners: '合作伙伴', community: '社区', myRes: '📅 预约记录', admin: '👑 管理员', stats: '📊 统计', logout: '退出', login: '登录' },
  ru: { langSelect: 'Выбор языка', home: 'Главная', about: 'О компании', services: 'Компании', interpretation: 'Проф. перевод', booking: 'Запись на прием', partners: 'Партнеры', community: 'Сообщество', myRes: '📅 Мои записи', admin: '👑 Админ', stats: '📊 Статистика', logout: 'Выйти', login: 'Войти' },
  my: { langSelect: 'ဘာသာစကား', home: 'ပင်မစာမျက်နှာ', about: 'ကုမ္ပဏီအကြောင်း', services: 'ကုမ္ပဏီအချက်အလက်', interpretation: 'ကျွမ်းကျင်စကားပြန်', booking: 'ရက်ချိန်းယူရန်', partners: 'မိတ်ဖက်များ', community: 'အသိုင်းအဝိုင်း', myRes: '📅 ရက်ချိန်းများ', admin: '👑 အဓိက', stats: '📊 စာရင်းအင်း', logout: 'ထွက်ရန်', login: 'ဝင်ရောက်ရန်' },
  km: { langSelect: 'ជ្រើសរើសភាសា', home: 'ទំព័រដើម', about: 'អំពីក្រុមហ៊ុន', services: 'ព័ត៌មានក្រុមហ៊ុន', interpretation: 'អ្នកបកប្រែជំនាញ', booking: 'កក់ការជួបពិភាក្សា', partners: 'ដៃគូ', community: 'សហគមន៍', myRes: '📅 ការកក់របស់ខ្ញុំ', admin: '👑 អ្នកគ្រប់គ្រង', stats: '📊 ស្ថិតិ', logout: 'ចាកចេញ', login: 'ចូល' },
  mn: { langSelect: 'Хэл сонгох', home: 'Нүүр', about: 'Компанийн тухай', services: 'Компанийн мэдээлэл', interpretation: 'Мэргэжлийн орчуулга', booking: 'Цаг захиалах', partners: 'Харилцагч', community: 'Бүлгэм', myRes: '📅 Миний захиалга', admin: '👑 Админ', stats: '📊 Статистик', logout: 'Гарах', login: 'Нэвтрэх' },
  th: { langSelect: 'เลือกภาษา', home: 'หน้าแรก', about: 'เกี่ยวกับเรา', services: 'ข้อมูลบริษัท', interpretation: 'ล่ามมืออาชีพ', booking: 'นัดหมายแพทย์', partners: 'พันธมิตร', community: 'ชุมชน', myRes: '📅 การนัดหมายของฉัน', admin: '👑 ผู้ดูแลระบบ', stats: '📊 สถิติ', logout: 'ออกจากระบบ', login: 'เข้าสู่ระบบ' },
  lo: { langSelect: 'ເລືອກພາສາ', home: 'ໜ້າທຳອິດ', about: 'ກ່ຽວກັບພວກເຮົາ', services: 'ຂໍ້ມູນບໍລິສັດ', interpretation: 'ລ່າມມືອາຊີບ', booking: 'ນັດໝາຍ', partners: 'ພັນທະມິດ', community: 'ຊຸມຊົນ', myRes: '📅 ການນັດໝາຍຂອງຂ້ອຍ', admin: '👑 ຜູ້ดูแลระบบ', stats: '📊 ສະຖິຕິ', logout: 'ອອກຈາກລະບົບ', login: 'ເຂົ້າสู่ລະບົບ' },
  ne: { langSelect: 'भाषा छान्नुहोस्', home: 'गृहपृष्ठ', about: 'हाम्रो बारेमा', services: 'कम्पनी जानकारी', interpretation: 'व्यावसायिक दोभाषे', booking: 'अपोइन्टमेन्ट', partners: 'भागीदारहरू', community: 'समुदाय', myRes: '📅 मेरो अपोइन्टमेन्ट', admin: '👑 प्रशासक', stats: '📊 तथ्याङ्क', logout: 'लगआउट', login: 'लगइन' },
  id: { langSelect: 'Pilih Bahasa', home: 'Beranda', about: 'Tentang Kami', services: 'Info Perusahaan', interpretation: 'Penerjemah Profesional', booking: 'Buat Janji', partners: 'Mitra', community: 'Komunitas', myRes: '📅 Janji Saya', admin: '👑 Admin', stats: '📊 Statistik', logout: 'Keluar', login: 'Masuk' },
  si: { langSelect: 'භාෂාව තෝරන්න', home: 'මුල් පිටුව', about: 'අප ගැන', services: 'සමාගම් තොරතුරු', interpretation: 'වෘත්තීය පරිවර්තක', booking: 'වෙන්කරවා ගැනීම', partners: 'පාර්ශවකරුවන්', community: 'ප්‍රජාව', myRes: '📅 මගේ වෙන්කිරීම්', admin: '👑 පරිපාලක', stats: '📊 සංඛ්‍යාලේඛන', logout: 'ලොග්අවුට්', login: 'ලොගින්' },
  bn: { langSelect: 'ভাষা নির্বাচন', home: 'হোম', about: 'আমাদের সম্পর্কে', services: 'কোম্পানির তথ্য', interpretation: 'পেশাদার দোভাষী', booking: 'অ্যাপয়েন্টমেন্ট', partners: 'পার্টনার', community: 'কম্যুনিটি', myRes: '📅 আমার বুকিং', admin: '👑 অ্যাডমিন', stats: '📊 পরিসংখ্যান', logout: 'লগআউট', login: 'লগইন' }
};

/**
 * 전역 언어 변경 및 상단 메뉴 텍스트 실시간 동적 번역 적용 함수]
 * @param {string} langCode 선택된 2글자 언어 코드 (ko, en, ja, vi 등)
 */
/**
 * 전역 언어 변경 및 상단 메뉴 텍스트 실시간 동적 번역 적용 함수]
 * @param {string} langCode 선택된 2글자 언어 코드 (ko, en, ja, vi 등)
 */
window.changeGlobalLanguage = function(langCode) {
  if (!langCode || !MENU_TRANSLATIONS[langCode]) langCode = 'ko';
  localStorage.setItem("app_selected_language", langCode);

  // 1. 메뉴 텍스트 및 국기/타이틀 실시간 다국어 번역 갱신
  applyNavTranslations(langCode);

  // 2. 15개국어 드롭다운 패널 내부의 선택 체크표시(✓) 및 active 스타일 이동
  bindLangDropdownList();

  // 3. 언어 선택 시 드롭다운 패널 자동 닫기
  const langPanel = document.getElementById("nav-lang-menu-panel");
  if (langPanel) {
    langPanel.classList.remove("show", "active");
  }
};

/**
 * 현재 선택된 언어에 맞춰 상단 네비게이션 메인 메뉴 DOM의 텍스트를 실시간으로 갱신하는 함수]
 * @param {string} langCode 선택된 언어 코드
 */
function applyNavTranslations(langCode) {
  const t = MENU_TRANSLATIONS[langCode] || MENU_TRANSLATIONS.ko;
  const currentLang = LANG_LIST.find(l => l.code === langCode) || LANG_LIST[0];

  // 0. 긴 다국어(미얀마, 스리랑카, 캄보디아, 라오스, 네팔, 태국, 방글라데시) 컴팩트 모드 클래스 토글
  const longLanguages = ['my', 'si', 'km', 'lo', 'ne', 'th', 'bn'];
  const globalHeader = document.getElementById("global-header");
  if (longLanguages.includes(langCode)) {
    if (globalHeader) globalHeader.classList.add("lang-compact-mode");
    document.body.classList.add("lang-compact-mode");
  } else {
    if (globalHeader) globalHeader.classList.remove("lang-compact-mode");
    document.body.classList.remove("lang-compact-mode");
  }

  // 1. 드롭다운 대표 텍스트 및 국기 아이콘 갱신
  const langTextEl = document.getElementById("nav-lang-selected-text");
  const langFlagEl = document.getElementById("nav-lang-selected-flag");
  if (langTextEl) langTextEl.textContent = t.langSelect;
  if (langFlagEl) langFlagEl.src = currentLang.flag;

  // 2. 메인 네비게이션 메뉴 텍스트 번역 적용
  const menuHome = document.querySelector("#nav-menu a[href='/index.html']:not(#btn-partners)");
  const menuAbout = document.querySelector("#nav-menu a[href='/about.html']:not([href*='#'])");
  // 신규 기업정보 페이지(companies.html) 및 구형 해시 링크 호환 셀렉터 매핑
  const menuServices = document.querySelector("#nav-menu a[href='/companies.html'], #nav-menu a[href='/about.html#services']:not(.btn-nav-booking)");
  const menuInterpretation = document.querySelector("#nav-menu a[href='/interpreters.html'], #nav-menu a[href='/about.html#services'].btn-nav-booking");
  const menuBooking = document.querySelector("#nav-menu a[href='/booking-lang.html']");
  // 신규 협력업체 페이지(partners.html) 및 기존 해시 링크 모두 지원하는 메뉴 셀렉터 매핑
  const menuPartners = document.querySelector("#nav-menu a[href='/partners.html'], #nav-menu a[href='/index.html#partners']");
  const menuCommunity = document.querySelector("#nav-menu a[href='/community.html']");

  if (menuHome) menuHome.textContent = t.home;
  if (menuAbout) menuAbout.textContent = t.about;
  if (menuServices) menuServices.textContent = t.services;
  if (menuInterpretation) menuInterpretation.textContent = t.interpretation;
  if (menuBooking) menuBooking.textContent = t.booking;
  if (menuPartners) menuPartners.textContent = t.partners;
  if (menuCommunity) menuCommunity.textContent = t.community;

  // 3. 모바일 상단 2단 가로 탭 바(시안 A) 텍스트 다국어 번역 동기화
  const qHome = document.querySelector("#nav-mobile-quick a[href='/index.html']");
  const qAbout = document.querySelector("#nav-mobile-quick a[href='/about.html']:not([href*='#'])");
  const qServices = document.querySelector("#nav-mobile-quick a[href='/companies.html'], #nav-mobile-quick a[href='/about.html#services']");
  const qInterpretation = document.querySelector("#nav-mobile-quick a[href='/interpreters.html']");
  const qBooking = document.querySelector("#nav-mobile-quick a[href='/booking-lang.html']");
  const qPartners = document.querySelector("#nav-mobile-quick a[href='/partners.html'], #nav-mobile-quick a[href='/index.html#partners']");
  const qCommunity = document.querySelector("#nav-mobile-quick a[href='/community.html']");
  const qMyRes = document.getElementById("quick-btn-my-reservations");
  const qAdmin = document.getElementById("quick-btn-admin-dashboard");
  const qStats = document.getElementById("quick-btn-stats-dashboard");
  const qLogin = document.getElementById("quick-btn-login");

  if (qHome) qHome.textContent = t.home;
  if (qAbout) qAbout.textContent = t.about;
  if (qServices) qServices.textContent = t.services;
  if (qInterpretation) qInterpretation.textContent = t.interpretation;
  if (qBooking) qBooking.textContent = t.booking;
  if (qPartners) qPartners.textContent = t.partners;
  if (qCommunity) qCommunity.textContent = t.community;
  if (qMyRes) qMyRes.textContent = t.myRes;
  if (qAdmin) qAdmin.textContent = t.admin;
  if (qStats) qStats.textContent = t.stats;
  if (qLogin) qLogin.textContent = t.login;

  // 4. 우측 인증 뱃지 및 액션 버튼 번역 적용
  const btnMyRes = document.getElementById("btn-my-reservations");
  const btnAdmin = document.getElementById("btn-admin-dashboard");
  const btnStats = document.getElementById("btn-stats-dashboard");
  const btnLogout = document.getElementById("btn-logout");
  const btnLogin = document.getElementById("btn-login");

  if (btnMyRes) btnMyRes.textContent = t.myRes;
  if (btnAdmin) btnAdmin.textContent = t.admin;
  if (btnStats) btnStats.textContent = t.stats;
  if (btnLogout) btnLogout.textContent = t.logout;
  if (btnLogin) btnLogin.textContent = t.login;

  // 5. 언어 변경 전역 이벤트 전파 (다른 컴포넌트 동기화용)
  window.dispatchEvent(new CustomEvent("appLanguageChanged", { detail: { lang: langCode, t: t } }));
}

/**
 * 15개 언어 세로 목록을 정적/동적 드롭다운 영역에 동적으로 렌더링하고 이벤트를 바인딩하는 함수
 */
function bindLangDropdownList() {
  const scrollList = document.getElementById("nav-lang-scroll-list");
  if (!scrollList) return;

  const currentLangCode = localStorage.getItem("app_selected_language") || "ko";

  let listHtml = "";
  LANG_LIST.forEach(l => {
    const isSelected = l.code === currentLangCode;
    listHtml += `
      <button class="lang-dropdown-item ${isSelected ? 'active' : ''}" data-lang="${l.code}" onclick="window.changeGlobalLanguage('${l.code}')" type="button">
        <img class="lang-dropdown-flag" src="${l.flag}" alt="${l.native}">
        <div class="lang-dropdown-name-group">
          <span class="lang-dropdown-native">${l.native}</span>
          <span class="lang-dropdown-ko">${l.koName}</span>
        </div>
        ${isSelected ? '<span class="lang-dropdown-check">✓</span>' : ''}
      </button>
    `;
  });
  scrollList.innerHTML = listHtml;

  // 이벤트 위임을 통한 클릭 확실 바인딩
  scrollList.onclick = function(e) {
    const btn = e.target.closest(".lang-dropdown-item");
    if (btn) {
      const code = btn.getAttribute("data-lang");
      if (code) {
        window.changeGlobalLanguage(code);
      }
    }
  };
}

// DOM 트리가 이미 로드되어 있거나 빠른 파싱 환경에서 0ms 만에 즉시 언어 목록 주입
try {
  bindLangDropdownList();
} catch (e) {}

/**
 * 언어 선택 드롭다운 패널 열기/닫기 토글 전용 전역 함수 (100% 무조건 작동 보장)]
 * @param {Event} e 클릭 이벤트 객체
 */
window.toggleLangDropdown = function(e) {
  if (e) {
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
  }
  const langPanel = document.getElementById("nav-lang-menu-panel");
  if (langPanel) {
    const isShowing = langPanel.classList.contains("show") || langPanel.classList.contains("active");
    if (isShowing) {
      langPanel.classList.remove("show", "active");
    } else {
      langPanel.classList.add("show", "active");
    }
  }
};

document.addEventListener("DOMContentLoaded", () => {
  // 공통 헤더 컨테이너 요소 조회
  const globalHeader = document.getElementById("global-header");
  if (!globalHeader) {
    console.warn("공통 헤더 컨테이너(#global-header)를 찾을 수 없습니다.");
    return;
  }

  // 15개 언어 목록 바인딩
  bindLangDropdownList();

  // 저장된 언어로 메뉴 번역 적용
  const savedLang = localStorage.getItem("app_selected_language") || "ko";
  applyNavTranslations(savedLang);

  // 데스크톱 및 모바일 퀵 메뉴 언어선택 버튼 클릭 토글 이벤트 안전 바인딩
  const langTrigger = document.getElementById("nav-lang-trigger");
  const quickLangTrigger = document.getElementById("quick-btn-lang");
  const langPanel = document.getElementById("nav-lang-menu-panel");

  if (langPanel) {
    if (langTrigger) {
      // 인라인 onclick과의 중복 이벤트를 예방하고 확실하게 토글 함수를 연결
      langTrigger.onclick = window.toggleLangDropdown;
    }

    if (quickLangTrigger) {
      quickLangTrigger.onclick = window.toggleLangDropdown;
    }

    // 언어 선택 패널 및 트리거 영역 외 외부 클릭 시 드롭다운 패널 자동으로 닫기 처리 (중복 리스너 등록 방지 가드)
    if (!window._navLangClickBound) {
      window._navLangClickBound = true;
      document.addEventListener("click", (e) => {
        const curLangTrigger = document.getElementById("nav-lang-trigger");
        const curQuickLangTrigger = document.getElementById("quick-btn-lang");
        const curLangPanel = document.getElementById("nav-lang-menu-panel");
        if (!curLangPanel) return;

        const target = e.target;
        const isInsideTrigger = curLangTrigger && curLangTrigger.contains(target);
        const isInsideQuick = curQuickLangTrigger && curQuickLangTrigger.contains(target);
        const isInsidePanel = curLangPanel && curLangPanel.contains(target);

        if (!isInsideTrigger && !isInsideQuick && !isInsidePanel) {
          curLangPanel.classList.remove("show", "active");
        }
      });
    }
  }

  // 무한 루프를 완전 차단하고 탭 active 하이라이트만 0.01초 만에 스마트 스위칭하는 독립 함수
  function updateActiveNavLinks(targetUrl) {
    // 경로와 해시 분리 가드 엔진 - targetUrl에 해시가 붙어오더라도 순수 경로와 해시를 완전 분리 판별해 매칭 오류 원천 차단
    const urlString = targetUrl || (window.location.pathname + window.location.hash);
    const [pathPart, hashPart] = urlString.split("#");

    const currentPath = pathPart;
    const currentHash = hashPart ? `#${hashPart}` : "";

    const isIndexPage = (currentPath === "/" || currentPath.endsWith("index.html"));
    const isPartnersPage = currentPath.includes("partners.html");
    const isPartnersHash = currentHash === "#partners";
    const isHomeActive = isIndexPage && !isPartnersHash;
    // 신규 협력업체 전용 페이지(partners.html) 진입 시 또는 인덱스 해시 진입 시 active 활성화
    const isPartnersActive = isPartnersPage || (isIndexPage && isPartnersHash);

    const isAboutPage = currentPath.includes("about.html");
    const isCompaniesPage = currentPath.includes("companies.html");
    const isServicesHash = currentHash === "#services";
    const isAboutActive = isAboutPage && !isServicesHash;
    const isServicesActive = isAboutPage && isServicesHash;
    const isBookingActive = currentPath.includes("booking-");

    const links = document.querySelectorAll(".common-navbar a");
    links.forEach(link => {
      const href = link.getAttribute("href");
      if (!href) return;

      let isActive = false;
      if (href === "/index.html" && isHomeActive) isActive = true;
      else if (href === "/about.html" && isAboutActive) isActive = true;
      else if (href === "/companies.html" && isCompaniesPage) isActive = true;
      else if (href === "/about.html#services" && isServicesActive) isActive = true;
      else if (href === "/booking-lang.html" && isBookingActive) isActive = true;
      else if ((href === "/partners.html" || href === "/index.html#partners") && isPartnersActive) isActive = true;
      else if (href === "/my-reservations.html" && currentPath.endsWith("my-reservations.html")) isActive = true;
      else if (href === "/admin.html" && currentPath.endsWith("admin.html")) isActive = true;
      else if (href === "/stats.html" && currentPath.endsWith("stats.html")) isActive = true;
      else if (href === "/community.html" && currentPath.includes("community.html")) isActive = true;

      if (link.classList.contains("nav-link") || link.classList.contains("quick-icon-btn") || link.classList.contains("btn-nav-action")) {
        link.classList.toggle("active", isActive);
      }
    });

    // 뷰 스위칭 시 우측 프로필/관리자 버튼 2개의 상태를 0.001초 만에 최적화 복원
    syncAuthBadgeInstantly();
  }

  // 0초 캐시 복원 엔진 - 페이지/뷰 스위칭 시 우측 관리자 버튼 2개 및 모바일 퀵메뉴가 0.1초 늦게 튀어나오며 발생하던 상단 메뉴 흔들림/사라짐 랙을 100% 원천 차단
  function syncAuthBadgeInstantly() {
    try {
      const authUserElem = document.getElementById("auth-user");
      const btnLoginElem = document.getElementById("btn-login");
      const btnAdminElem = document.getElementById("btn-admin-dashboard");
      const btnStatsElem = document.getElementById("btn-stats-dashboard");
      const userNameElem = document.getElementById("user-name");
      const userPhotoElem = document.getElementById("user-photo");

      // 모바일 전용 퀵 버튼 요소 추가 제어
      const quickBtnMyReservations = document.getElementById("quick-btn-my-reservations");
      const quickBtnAdminDashboard = document.getElementById("quick-btn-admin-dashboard");
      const quickBtnStatsDashboard = document.getElementById("quick-btn-stats-dashboard");
      const quickBtnLogin = document.getElementById("quick-btn-login");

      const userCacheStr = sessionStorage.getItem("auth_user_cache");
      if (userCacheStr) {
        const userObj = JSON.parse(userCacheStr);
        if (authUserElem) authUserElem.style.display = "flex";
        if (btnLoginElem) btnLoginElem.style.display = "none";
        if (userNameElem) userNameElem.textContent = userObj.displayName || "관리자";
        if (userPhotoElem && userObj.photoURL) userPhotoElem.src = userObj.photoURL;

        // 상단 사용자 프로필 캡슐 클릭 시 내 정보 관리(개인정보 수정) 모달 연동 준비
        const userCapsuleElem = document.querySelector(".user-capsule, #user-badge");
        if (userCapsuleElem) {
          userCapsuleElem.style.cursor = "pointer";
          userCapsuleElem.setAttribute("title", "내 정보 관리 (My Profile)");
        }

        // 로그인 세션 복원 시 모바일 퀵 버튼 상태도 동시에 즉시 0ms로 노출 조정
        if (quickBtnMyReservations) quickBtnMyReservations.style.setProperty("display", "inline-flex");
        if (quickBtnLogin) quickBtnLogin.style.setProperty("display", "none", "important");

        // 세션 캐시에 기록된 관리자 및 예약통계 권한 확인 후 0초 만에 인메모리 노출/숨김 제어
        const permCacheStr = sessionStorage.getItem(`admin_permissions_${userObj.uid}`);
        let isAdmin = false;
        let hasStats = false;
        if (permCacheStr) {
          try {
            const permObj = JSON.parse(permCacheStr);
            if (permObj && permObj.permissions) {
              const isSuper = (permObj.role === "super_admin");
              isAdmin = isSuper || !!permObj.permissions.isAdmin;
              hasStats = isSuper || !!permObj.permissions.hasStats;
            }
          } catch (e) { }
        }

        // 관리자 기능이 꺼져 있으면 관리자 버튼 숨김, 예약통계 기능이 꺼져 있으면 예약통계 버튼 숨김
        if (btnAdminElem) btnAdminElem.style.display = isAdmin ? "inline-block" : "none";
        if (btnStatsElem) btnStatsElem.style.display = hasStats ? "inline-block" : "none";

        // 모바일용 퀵 버튼 관리자/통계 상태 동시 0ms 제어 (미권한 시 !important 숨김 보장)
        if (quickBtnAdminDashboard) {
          if (isAdmin) {
            quickBtnAdminDashboard.style.setProperty("display", "inline-flex");
          } else {
            quickBtnAdminDashboard.style.setProperty("display", "none", "important");
          }
        }
        if (quickBtnStatsDashboard) {
          if (hasStats) {
            quickBtnStatsDashboard.style.setProperty("display", "inline-flex");
          } else {
            quickBtnStatsDashboard.style.setProperty("display", "none", "important");
          }
        }
      } else {
        // 로그인 세션 캐시가 없는 상태(비로그인)일 때의 모바일 퀵버튼 노출 상태 0ms 세팅
        if (quickBtnMyReservations) quickBtnMyReservations.style.setProperty("display", "none", "important");
        if (quickBtnAdminDashboard) quickBtnAdminDashboard.style.setProperty("display", "none", "important");
        if (quickBtnStatsDashboard) quickBtnStatsDashboard.style.setProperty("display", "none", "important");
        if (quickBtnLogin) quickBtnLogin.style.setProperty("display", "inline-flex");

        // 비로그인 상태일 때 데스크톱용 상단 네비게이션 로그인 바인딩 영역도 즉시 리셋하여 이전 사용자의 프로필, 예약내역 배지 등이 노출되는 버그를 예방함
        if (authUserElem) authUserElem.style.display = "none";
        if (btnLoginElem) {
          btnLoginElem.style.display = "block";
          btnLoginElem.disabled = false;
          btnLoginElem.textContent = "로그인";
        }
        if (userNameElem) userNameElem.textContent = "";
        if (userPhotoElem) userPhotoElem.src = "";
        if (btnAdminElem) btnAdminElem.style.display = "none";
        if (btnStatsElem) btnStatsElem.style.display = "none";
      }
    } catch (e) {
      console.warn("syncAuthBadgeInstantly warning:", e);
    }
    // 인증 상태 변경에 따라 퀵메뉴 아이콘 표시/숨김이 변경될 때 브랜드 텍스트 가시성 즉시 재계산
    if (typeof updateBrandTextVisibility === "function") {
      updateBrandTextVisibility();
    }
  }

  // 렌더링 즉시 0ms 장착
  syncAuthBadgeInstantly();

  // 모바일 햄버거 메뉴 및 서랍장 관련 요소 캐싱
  const navToggle = document.getElementById("nav-toggle");
  const navMenu = document.getElementById("nav-menu");
  const navContainer = document.querySelector(".nav-container");
  const authArea = document.getElementById("nav-auth-area");
  // 모바일 퀵메뉴 요소 사전 캐싱 (ResizeObserver 참조 오류 예방)
  const mobileQuick = document.querySelector(".nav-mobile-quick");

  // =========================================================================
  // 1. 화면 가로 크기(Breakpoint: 1024px)에 반응하는 동적 레이아웃 제어 로직
  // =========================================================================
  function handleResponsiveLayout() {
    if (!authArea || !navMenu || !navContainer) return;

    if (window.innerWidth <= 1024) {
      // 모바일/태블릿 모드: 인증 영역(로그인/로그아웃 뱃지)을 모바일 서랍 메뉴 내부 최하단으로 강제 병합
      if (!navMenu.contains(authArea)) {
        navMenu.appendChild(authArea);
        console.log("인증 영역이 모바일 서랍 메뉴 내부로 병합되었습니다.");
      }
    } else {
      // 데스크톱 모드: 인증 영역을 다시 상단 바 우측 원래의 위치로 원복
      if (!navContainer.contains(authArea)) {
        // 햄버거 토글 버튼 바로 앞 영역에 삽입
        navContainer.insertBefore(authArea, navToggle);
        console.log("인증 영역이 데스크톱 상단 우측으로 원복되었습니다.");
      }
    }

    // 레이아웃 재배치 후 브랜드 로고 텍스트 충돌 가시성 즉시 계산
    updateBrandTextVisibility();
  }

  /**
   * 상단 네비게이션 브랜드 텍스트 노출 가시성 제어 함수
   * 시안 A(2단 헤더)에서는 1행에 브랜드 로고와 햄버거 토글이 단독 배치되고, 퀵메뉴는 2행에 위치하므로
   * 1행 내에서 햄버거 버튼과 충돌하지 않는 한 브랜드 텍스트('IGPartners')를 항상 선명하게 노출합니다.
   */
  function updateBrandTextVisibility() {
    const brandText = document.querySelector(".nav-brand-text");
    const navLogo = document.querySelector(".nav-logo");
    const navToggle = document.getElementById("nav-toggle");
    if (!brandText || !navLogo) return;

    // 데스크톱 모드(1024px 초과)에서는 텍스트 항상 표시
    if (window.innerWidth > 1024) {
      brandText.classList.remove("brand-text-collapsed");
      return;
    }

    // 모바일 1행 내에서 로고와 햄버거 버튼 간의 물리적 충돌 여부 판별 (초소형 화면 대응)
    if (navToggle && window.getComputedStyle(navToggle).display !== "none") {
      const toggleLeft = navToggle.getBoundingClientRect().left;
      const textRight = brandText.getBoundingClientRect().right;
      if (toggleLeft <= textRight + 10) {
        brandText.classList.add("brand-text-collapsed");
        return;
      }
    }

    // 일반적인 모든 모바일 기기 화면에서 로고 텍스트 정상 노출
    brandText.classList.remove("brand-text-collapsed");
  }
  window.updateBrandTextVisibility = updateBrandTextVisibility;

  // 창 크기 조절 및 회전 이벤트 바인딩 및 즉시 1회 실행
  window.addEventListener("resize", handleResponsiveLayout);
  window.addEventListener("orientationchange", handleResponsiveLayout);
  handleResponsiveLayout();

  // ResizeObserver를 활용하여 픽셀 단위 크기 변경 시 실시간 초정밀 충돌 감지 연동
  if (window.ResizeObserver && navContainer) {
    const ro = new ResizeObserver(() => {
      updateBrandTextVisibility();
    });
    ro.observe(navContainer);
    if (mobileQuick) {
      ro.observe(mobileQuick);
    }
  }

  // 폰트 로드 완료 및 창 전체 로드 시 정확한 텍스트 바운딩 박스 크기 재계산
  if (document.fonts) {
    document.fonts.ready.then(() => {
      updateBrandTextVisibility();
    });
  }
  window.addEventListener("load", () => {
    updateBrandTextVisibility();
  });

  // =========================================================================
  // 2. 모바일 햄버거 메뉴 토글 기능
  // =========================================================================
  if (navToggle && navMenu) {
    // 햄버거 버튼 클릭 시 메뉴 토글 (이벤트 전파 방지 적용)
    navToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      navToggle.classList.toggle("active");
      navMenu.classList.toggle("active");
    });

    // 서랍 메뉴 내부 링크 클릭 시 모바일 메뉴 자동 닫힘 (해시 태그 스크롤링 및 페이지 이동 지원)
    const navLinks = document.querySelectorAll(".nav-link");
    navLinks.forEach(link => {
      link.addEventListener("click", () => {
        navToggle.classList.remove("active");
        navMenu.classList.remove("active");
      });
    });

    // 모바일 서랍 메뉴 외부 영역(배경) 클릭/터치 시 메뉴 자동 닫힘
    document.addEventListener("click", (e) => {
      if (navMenu.classList.contains("active")) {
        if (!navMenu.contains(e.target) && !navToggle.contains(e.target)) {
          navToggle.classList.remove("active");
          navMenu.classList.remove("active");
        }
      }
    });
  }

  // =========================================================================
  // 3. 스크롤 반응 네비게이션 제어
  // =========================================================================
  window.addEventListener("scroll", () => {
    const navbar = document.querySelector(".common-navbar");
    if (navbar) {
      if (window.scrollY > 50) {
        navbar.classList.add("navbar-scrolled");
      } else {
        navbar.classList.remove("navbar-scrolled");
      }
    }
  });

  // =========================================================================
  // 4. 공통 푸터(Footer) 동적 주입 로직
  // =========================================================================
  const globalFooter = document.getElementById("global-footer");
  if (globalFooter) {
    // 모든 페이지의 하단 정보를 단일 파일에서 제어할 수 있도록 동적으로 마크업을 주입합니다.
    globalFooter.innerHTML = `
      <div class="footer-container">
        <!-- 푸터 브랜드 설명 -->
        <div class="footer-brand">
          <span class="footer-logo-txt">IGPartners</span>
          <p class="footer-brand-desc">
            국내 최초의 글로벌 헬스케어 매칭 게이트웨이로서, 다국적 외국인 환자와 전문 의료진을 가장 안전하고 부드럽게 잇는 교두보가 되어 드리겠습니다.
          </p>
        </div>

        <!-- 푸터 내 퀵링크 그룹 -->
        <div class="footer-links">
          <div class="footer-link-group">
            <h4>서비스 안내</h4>
            <ul>
              <li><a href="/about.html">회사소개</a></li>
              <!-- 공통 푸터 내 기업정보 전용 페이지 연결 링크 -->
              <li><a href="/companies.html">기업정보</a></li>
              <!-- 공통 푸터 내 협력업체 전용 페이지 연결 링크 -->
              <li><a href="/partners.html">협력사 네트워크</a></li>
            </ul>
          </div>
          <div class="footer-link-group">
            <h4>진료 예약</h4>
            <ul>
              <li><a href="/booking-lang.html">예약신청 하기</a></li>
              <li><a href="/my-reservations.html">내 예약 조회</a></li>
            </ul>
          </div>
          <div class="footer-link-group">
            <h4>고객 지원</h4>
            <ul>
              <li><a href="#">개인정보처리방침</a></li>
              <li><a href="mailto:support@igpartners.co.kr">이메일 문의</a></li>
            </ul>
          </div>
        </div>
      </div>

      <!-- 푸터 라이선스 및 저작권 정보 -->
      <div class="footer-bottom">
        <p>&copy; 2026 IGPartners Inc. All rights reserved.</p>
        <!-- 캡처본 요구사항에 맞춰 일관성 있게 구성된 최신 법인명 및 법인등록번호 표기 -->
        <p>법인명: 주식회사 아이지파트너스 | 법인등록번호: 167-86-04055 | 대구 수성구 알파시티 1로 4길 8</p>
      </div>
    `;
  }

  // =========================================================================
  // 5. 개인정보 처리방침 모달 동적 주입 및 이벤트 바인딩
  // =========================================================================
  const privacyModalHtml = `
    <div id="privacy-policy-modal" class="modal-backdrop" style="display: none;">
      <div class="modal-content" style="max-width: 600px; border: 1px solid rgba(0, 243, 255, 0.25);">
        <!-- 모달 헤더: 닫기 X 버튼 배치 -->
        <div class="modal-header" style="border-bottom: 1px solid rgba(255, 255, 255, 0.08);">
          <h2 style="color: #ffffff; font-size: 1.3rem; font-weight: 700; margin: 0; display: flex; align-items: center; gap: 0.5rem;">🔒 개인정보 처리방침</h2>
          <button id="btn-close-privacy-modal-x" class="modal-close-x" style="color: rgba(255,255,255,0.6); font-size: 1.8rem; cursor: pointer; background: none; border: none;">&times;</button>
        </div>
        <!-- 모달 바디: 수집 목적 및 개인정보 규정 (스크롤 지원) -->
        <div class="modal-body" style="padding: 2rem; overflow-y: auto; max-height: 55vh; line-height: 1.6;">
          <h3 style="font-size: 1.1rem; color: #00f3ff; margin-top: 0; margin-bottom: 1rem; font-weight: 700;">📌 개인정보 수집 목적 및 중요성</h3>
          <p style="font-size: 0.9rem; color: rgba(255,255,255,0.8); margin-bottom: 1.25rem;">
            의료 안전 확보 및 한국 병원에서의 정확한 진료 접수 절차 이행을 위해 제공하는 정보는 다음과 같은 중대한 가치를 가집니다:
          </p>
          <ul style="list-style-type: disc; padding-left: 1.25rem; font-size: 0.85rem; color: rgba(255,255,255,0.9); display: flex; flex-direction: column; gap: 0.8rem; margin-bottom: 2rem;">
            <li><strong>성명 및 성별:</strong> 환자의 신원을 정확히 식별하고, 병원 전자의무기록(EMR)의 중복을 예방합니다.</li>
            <li><strong>생년월일 및 신원식별자(체류기간):</strong> 한국 의료법 및 출입국관리법에 따른 외국인 환자 진료 접수 시 필수적인 법적 본인 식별 정보입니다.</li>
            <li><strong>연락처 및 주소:</strong> 예약 확정 안내 송신, 병원 일정 변동에 대한 비상 소통용입니다.</li>
            <li><strong>현재 증상:</strong> 사전 진료 분과 배정 및 맞춤형 진료를 위한 중요 의료 정보로 보안 하에 전송됩니다.</li>
          </ul>

          <h3 style="font-size: 1.1rem; color: #00f3ff; margin-bottom: 1rem; font-weight: 700;">⚖️ 개인정보 처리방침 규정</h3>
          <ol style="list-style-type: decimal; padding-left: 1.25rem; font-size: 0.85rem; color: rgba(255,255,255,0.8); display: flex; flex-direction: column; gap: 0.8rem;">
            <li><strong>개인정보의 수집 및 이용 목적:</strong> 구글 계정을 이용한 회원가입 및 본인 인증, 한국 내 진료 대행 예약 신청, 예약 변경 및 안내 메시지 발송.</li>
            <li><strong>수집하는 개인정보 항목:</strong> [필수] 구글 이메일, 이름, 프로필 사진, 생년월일, 연락처, 주소, 현재 임상 증상.</li>
            <li><strong>개인정보의 보유 및 이용 기간:</strong> 회원 탈퇴 시 혹은 예약 목적 달성 후 1년 간 보관 후 안전하게 파기 (다만, 관계 법령에 규정이 있는 경우 법적 의무 기간 동안 별도 안전 보관).</li>
            <li><strong>동의를 거부할 권리 및 불이익:</strong> 이용자는 개인정보 수집 및 이용 동의를 거부할 수 있으나, 거부 시 회원가입 및 실시간 예약 대행 서비스의 전체 이용이 제한됩니다.</li>
          </ol>
        </div>
        <!-- 모달 푸터: 확인 버튼 -->
        <div class="modal-footer" style="padding: 1.25rem 2rem; border-top: 1px solid rgba(255, 255, 255, 0.08); display: flex; justify-content: center; gap: 1rem;">
          <button id="btn-close-privacy-modal" class="btn-close-privacy-btn" style="padding: 0.75rem 2.5rem; font-size: 0.95rem; font-weight: 700; color: #ffffff; background: linear-gradient(135deg, #6366f1 0%, #3b82f6 100%); border: none; border-radius: 10px; cursor: pointer; transition: all 0.3s ease;">확인</button>
        </div>
      </div>
    </div>
  `;

  // body 하단에 삽입
  document.body.insertAdjacentHTML("beforeend", privacyModalHtml);

  // 이벤트 대상 요소 캐싱
  const privacyLink = Array.from(document.querySelectorAll("a")).find(el => el.textContent.trim() === "개인정보처리방침");
  const privacyModal = document.getElementById("privacy-policy-modal");
  const btnClosePrivacyX = document.getElementById("btn-close-privacy-modal-x");
  const btnClosePrivacy = document.getElementById("btn-close-privacy-modal");

  if (privacyLink && privacyModal) {
    // 1. 개인정보처리방침 클릭 시 모달 노출
    privacyLink.addEventListener("click", (e) => {
      e.preventDefault();
      privacyModal.style.display = "flex";
      document.body.classList.add("modal-open"); // 배경 스크롤 잠금 효과
    });

    const closeModal = () => {
      privacyModal.style.display = "none";
      document.body.classList.remove("modal-open");
    };

    // 2. 닫기 트리거(X 버튼, 확인 버튼, 배경 클릭) 이벤트 연결
    btnClosePrivacyX.addEventListener("click", closeModal);
    btnClosePrivacy.addEventListener("click", closeModal);
    privacyModal.addEventListener("click", (e) => {
      if (e.target === privacyModal) closeModal();
    });
  }

  // 동일 페이지 내 해시 이동 시 스무스 스크롤 처리 (다른 페이지 이동은 브라우저 기본 고속 내비게이션 사용)
  document.addEventListener("click", (e) => {
    const anchor = e.target.closest("a");
    if (!anchor) return;

    const href = anchor.getAttribute("href");
    if (!href || href.startsWith("javascript:") || href.startsWith("tel:") || href.startsWith("mailto:")) return;

    // 외부 링크는 기본 동작 수행
    if (href.startsWith("http://") || href.startsWith("https://")) return;

    // 파싱된 경로 및 해시 분리
    const [pathPart, hashPart] = href.split("#");
    const targetPath = pathPart || window.location.pathname;
    const targetHash = hashPart ? `#${hashPart}` : "";

    // 1) 동일 페이지 해시 이동 처리
    if (targetPath === window.location.pathname || (targetPath === "/index.html" && window.location.pathname === "/") || (targetPath === "/" && window.location.pathname === "/index.html")) {
      if (targetHash) {
        e.preventDefault();
        history.pushState(null, null, targetHash);
        const targetElem = document.querySelector(targetHash);
        if (targetElem) {
          targetElem.scrollIntoView({ behavior: "smooth" });
        }
        window.dispatchEvent(new Event("hashchange"));
      } else {
        e.preventDefault();
        history.pushState(null, null, targetPath);
        window.scrollTo({ top: 0, behavior: "smooth" });
        window.dispatchEvent(new Event("hashchange"));
      }
      return;
    }

    // 2) 다른 HTML 페이지로 이동 시 브라우저 표준 고속 페이지 이동 수행 (페이지별 독립적인 body 클래스 및 DOM 구조 100% 보증)
    // 브라우저 기본 링크 이동 동작(native navigation)이 수행되도록 기본 이벤트를 방지하지 않습니다.
  });

  // auth.js 실시간 등급/권한 변경 이벤트 수신 시 네비게이션 뱃지 상태 0초 실시간 즉각 동기화
  window.addEventListener("rolePermissionsChanged", () => {
    syncAuthBadgeInstantly();
  });

  // 동일 페이지 해시 이동(pushState) 시에도 탭 하이라이트가 누락 없이 스마트 동기화되도록 전역 hashchange 이벤트 연결
  window.addEventListener("hashchange", () => {
    updateActiveNavLinks();
  });
});
