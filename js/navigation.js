/**
 * 15개 국어 공통 기준 데이터는 lang-config.js에서 단일 관리하며 하위 호환을 위해 재export합니다.
 */
import { LANG_LIST } from "./lang-config.js?v=261209_7";
import { initPresenceTracker, syncPresenceMetaNow } from "./presence-tracker.js?v=261210_2";
export { LANG_LIST };

// 비모듈 일반 스크립트에서도 전역적으로 접근할 수 있도록 window 객체에 바인딩
if (typeof window !== "undefined") {
  window.GLOBAL_LANG_LIST = LANG_LIST;
}

// 스토리지 차단 환경에서도 안전하게 언어를 조회/저장하는 헬퍼
function safeGetSavedLang() {
  try {
    return localStorage.getItem("app_selected_language") || "ko";
  } catch {
    return "ko";
  }
}

function safeSetSavedLang(langCode) {
  try {
    localStorage.setItem("app_selected_language", langCode);
  } catch {
    // 프라이빗 모드 등 스토리지 차단 환경에서는 무시
  }
}

/**
 * 상단 메뉴 항목별 15개국어 번역 딕셔너리
 */
const MENU_TRANSLATIONS = {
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
  lo: { langSelect: 'ເລືອກພາສາ', home: 'ໜ້າທຳອິດ', about: 'ກ່ຽວກັບພວກເຮົາ', services: 'ຂໍ້ມູນບໍລິສັດ', interpretation: 'ລ່າມມືອາຊີບ', booking: 'ນັດໝາຍ', partners: 'ພັນທະມິດ', community: 'ຊຸມຊົນ', myRes: '📅 ການນັດໝາຍຂອງຂ້ອຍ', admin: '👑 ຜູ້ດູແລລະບົບ', stats: '📊 ສະຖິຕິ', logout: 'ອອກຈາກລະບົບ', login: 'ເຂົ້າສູ່ລະບົບ' },
  ne: { langSelect: 'भाषा छान्नुहोस्', home: 'गृहपृष्ठ', about: 'हाम्रो बारेमा', services: 'कम्पनी जानकारी', interpretation: 'व्यावसायिक दोभाषे', booking: 'अपोइन्टमेन्ट', partners: 'भागीदारहरू', community: 'समुदाय', myRes: '📅 मेरो अपोइन्टमेन्ट', admin: '👑 प्रशासक', stats: '📊 तथ्याङ्क', logout: 'लगआउट', login: 'लगइन' },
  id: { langSelect: 'Pilih Bahasa', home: 'Beranda', about: 'Tentang Kami', services: 'Info Perusahaan', interpretation: 'Penerjemah Profesional', booking: 'Buat Janji', partners: 'Mitra', community: 'Komunitas', myRes: '📅 Janji Saya', admin: '👑 Admin', stats: '📊 Statistik', logout: 'Keluar', login: 'Masuk' },
  si: { langSelect: 'භාෂාව තෝරන්න', home: 'මුල් පිටුව', about: 'අප ගැන', services: 'සමාගම් තොරතුරු', interpretation: 'වෘත්තීය පරිවර්තක', booking: 'වෙන්කරවා ගැනීම', partners: 'පාර්ශවකරුවන්', community: 'ප්‍රජාව', myRes: '📅 මගේ වෙන්කිරීම්', admin: '👑 පරිපාලක', stats: '📊 සංඛ්‍යාලේඛන', logout: 'ලොග්අවුට්', login: 'ලොගින්' },
  bn: { langSelect: 'ভাষা নির্বাচন', home: 'হোম', about: 'আমাদের সম্পর্কে', services: 'কোম্পানির তথ্য', interpretation: 'পেশাদার দোভাষী', booking: 'অ্যাপয়েন্টমেন্ট', partners: 'পার্টনার', community: 'কম্যুনিটি', myRes: '📅 আমার বুকিং', admin: '👑 অ্যাডমিন', stats: '📊 পরিসংখ্যান', logout: 'লগআউট', login: 'লগইন' }
};

/**
 * 현재 선택된 언어의 로그인 버튼 번역 텍스트를 반환합니다.
 */
window.getTranslatedLoginLabel = function () {
  const code = safeGetSavedLang();
  return (MENU_TRANSLATIONS[code] || MENU_TRANSLATIONS.ko).login;
};

/**
 * 전역 언어 변경 및 상단 메뉴 텍스트 실시간 동적 번역 적용 함수
 * @param {string} langCode 선택된 2글자 언어 코드 (ko, en, ja, vi 등)
 */
window.changeGlobalLanguage = function (langCode) {
  if (!langCode || !MENU_TRANSLATIONS[langCode]) langCode = "ko";
  safeSetSavedLang(langCode);

  applyNavTranslations(langCode);
  bindLangDropdownList();

  const langPanel = document.getElementById("nav-lang-menu-panel");
  if (langPanel) {
    langPanel.classList.remove("show", "active");
  }

  // 실시간 접속자 세션의 현재 선택 언어 메타데이터 즉시 동기화
  syncPresenceMetaNow();
};

/**
 * 현재 선택된 언어에 맞춰 상단 네비게이션 메인 메뉴 DOM 텍스트를 실시간으로 갱신합니다.
 * @param {string} langCode 선택된 언어 코드
 */
function applyNavTranslations(langCode) {
  const t = MENU_TRANSLATIONS[langCode] || MENU_TRANSLATIONS.ko;
  const currentLang = LANG_LIST.find((l) => l.code === langCode) || LANG_LIST[0];

  // 긴 다국어(미얀마, 스리랑카, 캄보디아, 라오스, 네팔, 태국, 방글라데시) 컴팩트 모드 클래스 토글
  const longLanguages = ["my", "si", "km", "lo", "ne", "th", "bn"];
  const globalHeader = document.getElementById("global-header");
  const isCompact = longLanguages.includes(langCode);
  if (globalHeader) globalHeader.classList.toggle("lang-compact-mode", isCompact);
  document.body.classList.toggle("lang-compact-mode", isCompact);

  const langTextEl = document.getElementById("nav-lang-selected-text");
  const langFlagEl = document.getElementById("nav-lang-selected-flag");
  if (langTextEl) langTextEl.textContent = t.langSelect;
  if (langFlagEl) langFlagEl.src = currentLang.flag;

  // 메인 네비게이션 메뉴 텍스트 번역 적용
  const menuHome = document.querySelector("#nav-menu a[href='/index.html']:not(#btn-partners)");
  const menuAbout = document.querySelector("#nav-menu a[href='/about.html']:not([href*='#'])");
  const menuServices = document.querySelector("#nav-menu a[href='/companies.html'], #nav-menu a[href='/about.html#services']:not(.btn-nav-booking)");
  const menuInterpretation = document.querySelector("#nav-menu a[href='/interpreters.html'], #nav-menu a[href='/about.html#services'].btn-nav-booking");
  const menuBooking = document.querySelector("#nav-menu a[href='/booking-lang.html']");
  const menuPartners = document.querySelector("#nav-menu a[href='/partners.html'], #nav-menu a[href='/index.html#partners']");
  const menuCommunity = document.querySelector("#nav-menu a[href='/community.html']");

  if (menuHome) menuHome.textContent = t.home;
  if (menuAbout) menuAbout.textContent = t.about;
  if (menuServices) menuServices.textContent = t.services;
  if (menuInterpretation) menuInterpretation.textContent = t.interpretation;
  if (menuBooking) menuBooking.textContent = t.booking;
  if (menuPartners) menuPartners.textContent = t.partners;
  if (menuCommunity) menuCommunity.textContent = t.community;

  // 모바일 상단 2단 가로 탭 바 텍스트 동기화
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

  // 우측 인증 배지 및 액션 버튼 번역 적용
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

  window.dispatchEvent(new CustomEvent("appLanguageChanged", { detail: { lang: langCode, t } }));
}

/**
 * 15개 언어 세로 목록을 드롭다운 영역에 렌더링하고 이벤트 위임으로 단일 바인딩합니다.
 */
function bindLangDropdownList() {
  const scrollList = document.getElementById("nav-lang-scroll-list");
  if (!scrollList) return;

  const currentLangCode = safeGetSavedLang();

  let listHtml = "";
  LANG_LIST.forEach((l) => {
    const isSelected = l.code === currentLangCode;
    listHtml += `
      <button class="lang-dropdown-item ${isSelected ? "active" : ""}" data-lang="${l.code}" type="button">
        <img class="lang-dropdown-flag" src="${l.flag}" alt="${l.native}" loading="lazy" decoding="async">
        <div class="lang-dropdown-name-group">
          <span class="lang-dropdown-native">${l.native}</span>
          <span class="lang-dropdown-ko">${l.koName}</span>
        </div>
        ${isSelected ? '<span class="lang-dropdown-check">✓</span>' : ""}
      </button>
    `;
  });
  scrollList.innerHTML = listHtml;

  // 인라인 onclick을 제거하고 이벤트 위임 1회만 등록하여 2중 실행 방지
  if (!scrollList.dataset.langClickBound) {
    scrollList.dataset.langClickBound = "true";
    scrollList.addEventListener("click", (e) => {
      const btn = e.target instanceof Element ? e.target.closest(".lang-dropdown-item") : null;
      if (btn) {
        const code = btn.getAttribute("data-lang");
        if (code) {
          window.changeGlobalLanguage(code);
        }
      }
    });
  }
}

/**
 * 언어 선택 드롭다운 패널 열기/닫기 토글 전용 전역 함수
 * @param {Event} e 클릭 이벤트 객체
 */
window.toggleLangDropdown = function (e) {
  if (e) {
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
  }
  const langPanel = document.getElementById("nav-lang-menu-panel");
  if (langPanel) {
    const isShowing = langPanel.classList.contains("show") || langPanel.classList.contains("active");
    langPanel.classList.toggle("show", !isShowing);
    langPanel.classList.toggle("active", !isShowing);
  }
};

document.addEventListener("DOMContentLoaded", () => {
  const globalHeader = document.getElementById("global-header");
  if (!globalHeader) return;

  // 15개 언어 목록 단일 바인딩 및 저장된 언어 적용
  bindLangDropdownList();
  applyNavTranslations(safeGetSavedLang());

  const langTrigger = document.getElementById("nav-lang-trigger");
  const quickLangTrigger = document.getElementById("quick-btn-lang");
  const langPanel = document.getElementById("nav-lang-menu-panel");

  if (langPanel) {
    if (langTrigger) langTrigger.onclick = window.toggleLangDropdown;
    if (quickLangTrigger) quickLangTrigger.onclick = window.toggleLangDropdown;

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

  // 현재 경로 및 해시에 맞춰 상단 탭 active 하이라이트를 갱신하는 함수
  function updateActiveNavLinks(targetUrl) {
    const urlString = targetUrl || window.location.pathname + window.location.hash;
    const [pathPart, hashPart] = urlString.split("#");

    const currentPath = pathPart;
    const currentHash = hashPart ? `#${hashPart}` : "";

    const isIndexPage = currentPath === "/" || currentPath.endsWith("index.html");
    const isPartnersPage = currentPath.includes("partners.html");
    const isPartnersHash = currentHash === "#partners";
    const isHomeActive = isIndexPage && !isPartnersHash;
    const isPartnersActive = isPartnersPage || (isIndexPage && isPartnersHash);

    const isAboutPage = currentPath.includes("about.html");
    const isCompaniesPage = currentPath.includes("companies.html");
    const isInterpretersPage = currentPath.includes("interpreters.html");
    const isServicesHash = currentHash === "#services";
    const isAboutActive = isAboutPage && !isServicesHash;
    const isServicesActive = isAboutPage && isServicesHash;
    const isBookingActive = currentPath.includes("booking-");

    const links = document.querySelectorAll(".common-navbar a");
    links.forEach((link) => {
      const href = link.getAttribute("href");
      if (!href) return;

      let isActive = false;
      if (href === "/index.html" && isHomeActive) isActive = true;
      else if (href === "/about.html" && isAboutActive) isActive = true;
      else if (href === "/companies.html" && isCompaniesPage) isActive = true;
      else if (href === "/interpreters.html" && isInterpretersPage) isActive = true;
      else if (href === "/about.html#services" && isServicesActive) isActive = true;
      else if (href === "/booking-lang.html" && isBookingActive) isActive = true;
      else if ((href === "/partners.html" || href === "/index.html#partners") && isPartnersActive) isActive = true;
      else if (href === "/my-reservations.html" && currentPath.endsWith("my-reservations.html")) isActive = true;
      else if (href === "/admin.html" && currentPath.endsWith("admin.html")) isActive = true;
      else if (href === "/stats.html" && currentPath.endsWith("stats.html")) isActive = true;
      else if (href === "/community.html" && currentPath.includes("community.html")) isActive = true;

      if (
        link.classList.contains("nav-link") ||
        link.classList.contains("quick-icon-btn") ||
        link.classList.contains("btn-nav-action")
      ) {
        link.classList.toggle("active", isActive);
      }
    });

    syncAuthBadgeInstantly();
  }

  // 세션 캐시 기반 상단 프로필/관리자 버튼 즉시 동기화
  function syncAuthBadgeInstantly() {
    try {
      const authUserElem = document.getElementById("auth-user");
      const btnLoginElem = document.getElementById("btn-login");
      const btnAdminElem = document.getElementById("btn-admin-dashboard");
      const btnStatsElem = document.getElementById("btn-stats-dashboard");
      const userNameElem = document.getElementById("user-name");
      const userPhotoElem = document.getElementById("user-photo");

      const quickBtnMyReservations = document.getElementById("quick-btn-my-reservations");
      const quickBtnAdminDashboard = document.getElementById("quick-btn-admin-dashboard");
      const quickBtnStatsDashboard = document.getElementById("quick-btn-stats-dashboard");
      const quickBtnLogin = document.getElementById("quick-btn-login");

      const userCacheStr = sessionStorage.getItem("auth_user_cache");
      if (userCacheStr) {
        const userObj = JSON.parse(userCacheStr);
        if (authUserElem) authUserElem.style.display = "flex";
        if (btnLoginElem) btnLoginElem.style.display = "none";
        if (userNameElem) userNameElem.textContent = userObj.displayName || "회원";
        if (userPhotoElem && userObj.photoURL) userPhotoElem.src = userObj.photoURL;

        const userCapsuleElem = document.querySelector(".user-capsule, #user-badge");
        if (userCapsuleElem) {
          userCapsuleElem.style.cursor = "pointer";
          userCapsuleElem.setAttribute("title", "내 정보 관리 (My Profile)");
        }

        if (quickBtnMyReservations) quickBtnMyReservations.style.setProperty("display", "inline-flex");
        if (quickBtnLogin) quickBtnLogin.style.setProperty("display", "none", "important");

        const permCacheStr = sessionStorage.getItem(`admin_permissions_${userObj.uid}`);
        let isAdmin = false;
        let hasStats = false;
        if (permCacheStr) {
          try {
            const permObj = JSON.parse(permCacheStr);
            if (permObj && permObj.permissions) {
              const isSuper = permObj.role === "super_admin";
              isAdmin = isSuper || !!permObj.permissions.isAdmin;
              hasStats = isSuper || !!permObj.permissions.hasStats;
            }
          } catch {
            // 손상된 캐시 무시
          }
        }

        if (btnAdminElem) btnAdminElem.style.display = isAdmin ? "inline-flex" : "none";
        if (btnStatsElem) btnStatsElem.style.display = hasStats ? "inline-flex" : "none";

        if (quickBtnAdminDashboard) {
          quickBtnAdminDashboard.style.setProperty("display", isAdmin ? "inline-flex" : "none", isAdmin ? "" : "important");
        }
        if (quickBtnStatsDashboard) {
          quickBtnStatsDashboard.style.setProperty("display", hasStats ? "inline-flex" : "none", hasStats ? "" : "important");
        }
      } else {
        if (quickBtnMyReservations) quickBtnMyReservations.style.setProperty("display", "none", "important");
        if (quickBtnAdminDashboard) quickBtnAdminDashboard.style.setProperty("display", "none", "important");
        if (quickBtnStatsDashboard) quickBtnStatsDashboard.style.setProperty("display", "none", "important");
        if (quickBtnLogin) quickBtnLogin.style.setProperty("display", "inline-flex");

        if (authUserElem) authUserElem.style.display = "none";
        if (btnLoginElem) {
          btnLoginElem.style.display = "block";
          btnLoginElem.disabled = false;
          btnLoginElem.textContent = window.getTranslatedLoginLabel();
        }
        if (userNameElem) userNameElem.textContent = "";
        if (userPhotoElem) userPhotoElem.src = "";
        if (btnAdminElem) btnAdminElem.style.display = "none";
        if (btnStatsElem) btnStatsElem.style.display = "none";
      }
    } catch {
      // 스토리지 차단 환경 무시
    }
    scheduleBrandVisibilityUpdate();
  }

  // 모바일 햄버거 메뉴 및 반응형 레이아웃 제어 요소 사전 캐싱 (TDZ 오류 방지)
  const navToggle = document.getElementById("nav-toggle");
  const navMenu = document.getElementById("nav-menu");
  const navContainer = document.querySelector(".nav-container");
  const authArea = document.getElementById("nav-auth-area");
  const mobileQuick = document.querySelector(".nav-mobile-quick");
  const brandTextEl = document.querySelector(".nav-brand-text");
  const navLogoEl = document.querySelector(".nav-logo");

  let brandRafId = null;
  function updateBrandTextVisibility() {
    if (!brandTextEl || !navLogoEl) return;

    if (window.innerWidth > 1024) {
      brandTextEl.classList.remove("brand-text-collapsed");
      return;
    }

    if (navToggle && window.getComputedStyle(navToggle).display !== "none") {
      const toggleLeft = navToggle.getBoundingClientRect().left;
      const textRight = brandTextEl.getBoundingClientRect().right;
      if (toggleLeft <= textRight + 10) {
        brandTextEl.classList.add("brand-text-collapsed");
        return;
      }
    }

    brandTextEl.classList.remove("brand-text-collapsed");
  }

  function scheduleBrandVisibilityUpdate() {
    if (brandRafId !== null) return;
    brandRafId = window.requestAnimationFrame(() => {
      brandRafId = null;
      updateBrandTextVisibility();
    });
  }
  window.updateBrandTextVisibility = scheduleBrandVisibilityUpdate;

  // 초기 진입 시 현재 경로 탭 하이라이트 및 인증 배지 즉시 반영
  updateActiveNavLinks();

  function handleResponsiveLayout() {
    if (!authArea || !navMenu || !navContainer) return;

    if (window.innerWidth <= 1024) {
      if (!navMenu.contains(authArea)) {
        navMenu.appendChild(authArea);
      }
    } else if (!navContainer.contains(authArea)) {
      navContainer.insertBefore(authArea, navToggle);
    }

    scheduleBrandVisibilityUpdate();
  }

  let resizeTimer = null;
  const onResizeDebounced = () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(handleResponsiveLayout, 80);
  };

  window.addEventListener("resize", onResizeDebounced, { passive: true });
  window.addEventListener("orientationchange", handleResponsiveLayout);
  handleResponsiveLayout();

  if (window.ResizeObserver && navContainer) {
    const ro = new ResizeObserver(() => {
      scheduleBrandVisibilityUpdate();
    });
    ro.observe(navContainer);
    if (mobileQuick) ro.observe(mobileQuick);
  }

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(scheduleBrandVisibilityUpdate);
  }
  window.addEventListener("load", scheduleBrandVisibilityUpdate);

  // 모바일 햄버거 메뉴 토글 기능
  if (navToggle && navMenu) {
    navToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      navToggle.classList.toggle("active");
      navMenu.classList.toggle("active");
    });

    document.querySelectorAll(".nav-link").forEach((link) => {
      link.addEventListener("click", () => {
        navToggle.classList.remove("active");
        navMenu.classList.remove("active");
      });
    });

    document.addEventListener("click", (e) => {
      if (navMenu.classList.contains("active")) {
        if (!navMenu.contains(e.target) && !navToggle.contains(e.target)) {
          navToggle.classList.remove("active");
          navMenu.classList.remove("active");
        }
      }
    });
  }

  // 스크롤 반응 네비게이션 제어 (passive 리스너 및 DOM 요소 사전 캐싱으로 리플로우 최소화)
  const navbarElem = document.querySelector(".common-navbar");
  if (navbarElem) {
    let lastScrolled = false;
    window.addEventListener(
      "scroll",
      () => {
        const isScrolled = window.scrollY > 50;
        if (isScrolled !== lastScrolled) {
          lastScrolled = isScrolled;
          navbarElem.classList.toggle("navbar-scrolled", isScrolled);
        }
      },
      { passive: true }
    );
  }

  // 공통 푸터(Footer) 동적 주입
  const globalFooter = document.getElementById("global-footer");
  if (globalFooter) {
    globalFooter.innerHTML = `
      <div class="footer-container">
        <div class="footer-brand">
          <span class="footer-logo-txt">IGPartners</span>
          <p class="footer-brand-desc">
            국내 최초의 글로벌 헬스케어 매칭 게이트웨이로서, 다국적 외국인 환자와 전문 의료진을 가장 안전하고 부드럽게 잇는 교두보가 되어 드리겠습니다.
          </p>
        </div>

        <div class="footer-links">
          <div class="footer-link-group">
            <h4>서비스 안내</h4>
            <ul>
              <li><a href="/about.html">회사소개</a></li>
              <li><a href="/companies.html">기업정보</a></li>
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
              <li><a href="#privacy-policy" id="footer-privacy-link">개인정보처리방침</a></li>
              <li><a href="mailto:support@igpartners.co.kr">이메일 문의</a></li>
            </ul>
          </div>
        </div>
      </div>

      <div class="footer-bottom">
        <p>&copy; 2026 IGPartners Inc. All rights reserved.</p>
        <p>법인명: 주식회사 아이지파트너스 | 법인등록번호: 167-86-04055 | 대구 수성구 알파시티 1로 4길 8</p>
      </div>
    `;
  }

  // 푸터 개인정보처리방침 클릭 시 auth.js의 단일 최신 개인정보처리방침 모달 호출 (DOM ID 충돌 원천 제거)
  const footerPrivacyLink = document.getElementById("footer-privacy-link");
  if (footerPrivacyLink) {
    footerPrivacyLink.addEventListener("click", (e) => {
      e.preventDefault();
      if (typeof window.showPrivacyPolicyModal === "function") {
        window.showPrivacyPolicyModal();
      }
    });
  }

  // 동일 페이지 내 해시 이동 시 스무스 스크롤 처리 (새 탭/다운로드/# 링크는 가로채지 않음)
  document.addEventListener("click", (e) => {
    const anchor = e.target instanceof Element ? e.target.closest("a") : null;
    if (!anchor) return;
    if (anchor.id === "footer-privacy-link" || anchor.target === "_blank" || anchor.hasAttribute("download")) return;

    const href = anchor.getAttribute("href");
    if (!href || href === "#" || href.startsWith("javascript:") || href.startsWith("tel:") || href.startsWith("mailto:")) return;
    if (href.startsWith("http://") || href.startsWith("https://")) return;

    const [pathPart, hashPart] = href.split("#");
    const targetPath = pathPart || window.location.pathname;
    const targetHash = hashPart ? `#${hashPart}` : "";

    if (
      targetPath === window.location.pathname ||
      (targetPath === "/index.html" && window.location.pathname === "/") ||
      (targetPath === "/" && window.location.pathname === "/index.html")
    ) {
      if (targetHash) {
        let targetElem = null;
        try {
          targetElem = document.querySelector(targetHash);
        } catch {
          return;
        }
        e.preventDefault();
        history.pushState(null, "", targetHash);
        if (targetElem) {
          targetElem.scrollIntoView({ behavior: "smooth" });
        }
        window.dispatchEvent(new Event("hashchange"));
      } else {
        e.preventDefault();
        history.pushState(null, "", targetPath);
        window.scrollTo({ top: 0, behavior: "smooth" });
        window.dispatchEvent(new Event("hashchange"));
      }
    }
  });

  window.addEventListener("rolePermissionsChanged", () => {
    syncAuthBadgeInstantly();
  });

  window.addEventListener("hashchange", () => {
    updateActiveNavLinks();
  });

  // 전 페이지 공통 실시간 방문자·접속자 추적기 초기화
  initPresenceTracker();
});
