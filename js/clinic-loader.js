import { db, auth } from "./firebase-db.js?v=261209_7";
import { escapeHtml, sanitizeUrl, getTtlCache, setTtlCache } from "./common-utils.js?v=261209_7";
import { collection, query, orderBy, getDocs } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const CACHE_KEY = "cached_clinics_list_v2";
const CACHE_TTL_MS = 5 * 60 * 1000; // 5분 TTL
// 동적 임포트 대상 8개국어 (그 외 7개 언어 선택 시 97KB 번역 모듈 다운로드를 완전히 생략)
const DYNAMIC_8_LANGS = new Set(["ja", "zh", "th", "lo", "ne", "id", "si", "bn"]);

// 기존 기본 PNG 경로를 경량 WebP(94% 용량 절감)로 자동 매핑하는 헬퍼
function toOptimizedClinicImg(imgUrl) {
  const safe = sanitizeUrl(imgUrl, "/img/clinic_1_dermatology.webp");
  if (/^\/img\/clinic_[1-6]_[a-z]+\.png$/i.test(safe)) {
    return safe.replace(/\.png$/i, ".webp");
  }
  return safe;
}

/**
 * 병원 선택 화면 UI 다국어 사전 (미사용 구형 모달 번역키 75개 제거 및 오타 교정 완료)
 */
const i18n = {
  ko: {
    loading: "병원 목록을 불러오는 중입니다...",
    empty: "등록된 병원이 없습니다.",
    selectBtn: "지금 예약하기",
    loginRequired: "예약을 진행하려면 먼저 로그인해 주세요.",
    pageTitle: "병원 선택",
    pageSubtitle: "진료 예약을 진행할 병원을 선택해 주세요.",
    changeLang: "언어 변경"
  },
  vi: {
    loading: "Đang tải danh sách bệnh viện...",
    empty: "Không có bệnh viện nào.",
    selectBtn: "Đặt lịch ngay",
    loginRequired: "Vui lòng đăng nhập trước khi đặt lịch.",
    pageTitle: "Chọn Bệnh Viện",
    pageSubtitle: "Vui lòng chọn bệnh viện mong muốn để tiến hành đặt lịch hẹn.",
    changeLang: "Thay đổi ngôn ngữ"
  },
  en: {
    loading: "Loading clinic list...",
    empty: "No clinics found.",
    selectBtn: "Book Now",
    loginRequired: "Please log in before booking.",
    pageTitle: "Select Clinic",
    pageSubtitle: "Please select a clinic to proceed with your booking.",
    changeLang: "Change Language"
  },
  ja: {
    loading: "病院リストを読み込んでいます...",
    empty: "登録された病院がありません。",
    selectBtn: "今すぐ予約",
    loginRequired: "予約を進めるにはログインしてください。",
    pageTitle: "病院選択",
    pageSubtitle: "予約を進める病院を選択してください。",
    changeLang: "言語変更"
  },
  zh: {
    loading: "正在加载医院列表...",
    empty: "没有注册的医院。",
    selectBtn: "立即预约",
    loginRequired: "请先登录以进行预约。",
    pageTitle: "选择医院",
    pageSubtitle: "请选择您要进行诊疗预约的医院。",
    changeLang: "更改语言"
  },
  ru: {
    loading: "Загрузка списка клиник...",
    empty: "Нет зарегистрированных клиник.",
    selectBtn: "Забронировать сейчас",
    loginRequired: "Пожалуйста, войдите в систему, чтобы продолжить бронирование.",
    pageTitle: "Выбор клиники",
    pageSubtitle: "Пожалуйста, выберите клинику для записи на прием.",
    changeLang: "Сменить язык"
  },
  my: {
    loading: "ဆေးရုံစာရင်းကို ဖွင့်နေပါသည်...",
    empty: "မှတ်ပုံတင်ထားသော ဆေးရုံမရှိပါ။",
    selectBtn: "ယခုပဲ ကြိုတင်ကတ်ပြားယူရန်",
    loginRequired: "ကြိုတင်ကတ်ပြားရယူရန် ကျေးဇူးပြု၍ အရင် လော့ဂ်အင်ဝင်ပေးပါ။",
    pageTitle: "ဆေးရုံရွေးချယ်ရန်",
    pageSubtitle: "ကုသမှုခံယူရန် ဆေးရုံကို ရွေးချယ်ပေးပါ။",
    changeLang: "ဘာသာစကားပြောင်းရန်"
  },
  km: {
    loading: "កំពុងផ្ទុកបញ្ជីមន្ទីរពេទ្យ...",
    empty: "មិនមានមន្ទីរពេទ្យដែលបានចុះឈ្មោះទេ។",
    selectBtn: "កក់ឥឡូវនេះ",
    loginRequired: "សូមចូលគណនីរបស់អ្នកជាមុនសិន ដើម្បីធ្វើការកក់ទុក។",
    pageTitle: "ជ្រើសរើសមន្ទីរពេទ្យ",
    pageSubtitle: "សូមជ្រើសរើសមន្ទីរពេទ្យដែលអ្នកចង់ទៅពិនិត្យ។",
    changeLang: "ផ្លាស់ប្តូរភាសា"
  },
  mn: {
    loading: "Эмнэлгийн жагсаалтыг ачаалж байна...",
    empty: "Бүртгэлтэй эмнэлэг байхгүй байна.",
    selectBtn: "Одоо захиалах",
    loginRequired: "Захиалга хийхийн тулд эхлээд нэвтэрнэ үү.",
    pageTitle: "Эмнэлэг сонгох",
    pageSubtitle: "Эмчилгээний захиалга хийх эмнэлгээ сонгоно уу.",
    changeLang: "Хэл өөрчлөх"
  },
  th: {
    loading: "กำลังโหลดรายชื่อโรงพยาบาล...",
    empty: "ไม่มีโรงพยาบาลที่ลงทะเบียนไว้",
    selectBtn: "จองเลย",
    loginRequired: "กรุณาเข้าสู่ระบบก่อนทำการจอง",
    pageTitle: "เลือกโรงพยาบาล",
    pageSubtitle: "กรุณาเลือกโรงพยาบาลที่คุณต้องการเข้ารับการรักษา",
    changeLang: "เปลี่ยนภาษา"
  },
  lo: {
    loading: "ກຳລັງໂຫລດລາຍຊື່ໂຮງໝໍ...",
    empty: "ບໍ່ມີໂຮງໝໍທີ່ລົງທະບຽນ.",
    selectBtn: "ຈອງຕອນນີ້",
    loginRequired: "ກະລຸນາເຂົ້າສູ່ລະບົບກ່ອນເພື່ອດຳເນີນການຈອງ.",
    pageTitle: "ເລືອກໂຮງໝໍ",
    pageSubtitle: "ກະລຸນາເລືອກໂຮງໝໍທີ່ທ່ານຕ້ອງການເຂົ້າຮັບການກວດ.",
    changeLang: "ປ່ຽນພາສາ"
  },
  ne: {
    loading: "अस्पतालहरूको सूची लोड हुँदैछ...",
    empty: "कुनै पनि अस्पताल दर्ता गरिएको छैन।",
    selectBtn: "अहिले नै बुक गर्नुहोस्",
    loginRequired: "कृपया बुकिङ जारी राख्न पहिले लगइन गर्नुहोस्।",
    pageTitle: "अस्पताल छनोट गर्नुहोस्",
    pageSubtitle: "कृपया उपचारको लागि अस्पताल छनोट गर्नुहोस्।",
    changeLang: "भाषा परिवर्तन गर्नुहोस्"
  },
  id: {
    loading: "Memuat daftar rumah sakit...",
    empty: "Tidak ada rumah sakit yang terdaftar.",
    selectBtn: "Pesan Sekarang",
    loginRequired: "Silakan masuk terlebih dahulu untuk melanjutkan pemesanan.",
    pageTitle: "Pilih Rumah Sakit",
    pageSubtitle: "Silakan pilih rumah sakit untuk melakukan reservasi medis.",
    changeLang: "Ubah Bahasa"
  },
  si: {
    loading: "රෝහල් ලැයිස්තුව පූරණය වෙමින් පවතී...",
    empty: "ලියාපදිංචි රෝහල් කිසිවක් නැත.",
    selectBtn: "දැන්ම වෙන්කරවා ගන්න",
    loginRequired: "වෙන්කරවා ගැනීම සඳහා කරුණාකර පළමුව ලොග් වන්න.",
    pageTitle: "රෝහල තෝරන්න",
    pageSubtitle: "කරුණාකර ප්‍රතිකාර සඳහා රෝහලක් තෝරාගන්න.",
    changeLang: "භාෂාව වෙනස් කරන්න"
  },
  bn: {
    loading: "হাসপাতালের তালিকা লোড হচ্ছে...",
    empty: "কোন নিবন্ধিত হাসপাতাল নেই।",
    selectBtn: "এখনই বুক করুন",
    loginRequired: "বুকিং করতে অনুগ্রহ করে প্রথমে লগইন করুন।",
    pageTitle: "হাসপাতাল নির্বাচন করুন",
    pageSubtitle: "চিকিৎসার জন্য অনুগ্রহ করে একটি হাসপাতাল নির্বাচন করুন।",
    changeLang: "ভাষা পরিবর্তন করুন"
  }
};

async function initClinicPage() {
  const container = document.getElementById("clinic-list-container");
  if (!container) return;

  let currentLang = "vi";
  try {
    currentLang = localStorage.getItem("selected_lang") || "vi";
  } catch {}
  const dict = i18n[currentLang] || i18n.vi;

  // 고정 UI 텍스트 언어팩 주입
  const pageTitle = document.getElementById("clinic-page-title");
  const pageSubtitle = document.getElementById("clinic-page-subtitle");
  const textChangeLang = document.getElementById("text-change-lang");

  if (pageTitle) pageTitle.textContent = dict.pageTitle;
  if (pageSubtitle) pageSubtitle.textContent = dict.pageSubtitle;
  if (textChangeLang) textChangeLang.textContent = dict.changeLang;

  // 필요할 때만(8개국어 선택 시에만) 97KB 보강 번역 모듈을 동적 로드
  let enrichFn = null;
  if (DYNAMIC_8_LANGS.has(currentLang)) {
    try {
      const mod = await import("./clinic-translations-8langs.js?v=261209_7");
      enrichFn = mod.enrichClinicWithMissing8Langs;
    } catch (e) {
      console.warn("8개국어 보강 번역 모듈 동적 로드 실패:", e);
    }
  }

  if (container.dataset.clinicSelectBound !== "true") {
    container.dataset.clinicSelectBound = "true";
    container.addEventListener("click", (e) => {
      const btn = e.target instanceof Element ? e.target.closest(".clinic-select-btn[data-eng-name]") : null;
      if (!btn) return;
      const engName = btn.getAttribute("data-eng-name") || "";
      const localName = btn.getAttribute("data-local-name") || "";
      window.selectClinic(engName, localName);
    });
  }

  function renderClinicsList(clinicsData, targetContainer, lang, dictionary) {
    if (!clinicsData || clinicsData.length === 0) {
      targetContainer.innerHTML = `<div class="table-empty" style="grid-column: span 3; text-align: center; padding: 3rem; color: #9ca3af;">${escapeHtml(dictionary.empty)}</div>`;
      return;
    }

    const fragment = document.createDocumentFragment();
    clinicsData.forEach((rawClinic, idx) => {
      const clinic = enrichFn ? enrichFn({ ...rawClinic }) : rawClinic;

      const clinicName = clinic[`name_${lang}`] || clinic.name || "";
      const clinicDesc = clinic[`desc_${lang}`] || clinic.desc || "";
      const clinicAddress = clinic[`address_${lang}`] || clinic.address || "";

      const safeName = escapeHtml(clinicName);
      const safeDesc = escapeHtml(clinicDesc);
      const safeAddress = escapeHtml(clinicAddress);
      const safeImg = toOptimizedClinicImg(clinic.image);

      const deptsForLang =
        Array.isArray(clinic[`depts_${lang}`]) && clinic[`depts_${lang}`].length > 0
          ? clinic[`depts_${lang}`]
          : clinic.depts || [];
      const deptBadges = deptsForLang.map((dept) => `<span class="dept-badge">${escapeHtml(dept)}</span>`).join("");

      const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(clinicAddress)}`;
      const engIdentifier = clinic.englishName || clinic.name || "";
      const lazyAttr = idx < 3 ? 'decoding="async"' : 'loading="lazy" decoding="async"';

      const card = document.createElement("article");
      card.className = "clinic-card";
      card.innerHTML = `
        <div class="clinic-img-wrapper">
          <img class="clinic-img" src="${safeImg}" alt="${safeName}" ${lazyAttr} onerror="this.src='/img/clinic_1_dermatology.webp'">
        </div>
        <div class="clinic-content">
          <h2 class="clinic-title">${safeName}</h2>
          <div class="clinic-depts">
            ${deptBadges}
          </div>
          <p class="clinic-desc">${safeDesc}</p>
          <a href="${googleMapsUrl}" target="_blank" rel="noopener noreferrer" class="clinic-address-link" style="text-decoration: none; color: inherit; display: block; margin-top: auto;">
            <div class="clinic-address">
              <svg class="address-icon" viewBox="0 0 24 24" width="14" height="14">
                <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
              </svg>
              <span style="display:inline-block; margin-left: 4px;">${safeAddress}</span>
            </div>
          </a>
          <button type="button" class="clinic-select-btn" data-eng-name="${escapeHtml(engIdentifier)}" data-local-name="${safeName}">${escapeHtml(dictionary.selectBtn)}</button>
        </div>
      `;
      fragment.appendChild(card);
    });

    targetContainer.innerHTML = "";
    targetContainer.appendChild(fragment);
  }

  // 1단계: 5분 TTL 로컬 캐시 즉시 렌더링
  const cached = getTtlCache(CACHE_KEY, CACHE_TTL_MS);
  const cachedData = cached && Array.isArray(cached.data) ? cached.data : null;
  const cachedStr = cachedData ? JSON.stringify(cachedData) : "";
  let hasRenderedFromCache = false;

  if (cachedData && cachedData.length > 0) {
    renderClinicsList(cachedData, container, currentLang, dict);
    hasRenderedFromCache = true;
    if (cached.isFresh) return;
  }

  if (!hasRenderedFromCache) {
    container.innerHTML = `<div class="table-loading" style="grid-column: span 3; text-align: center; padding: 3rem; color: #a5b4fc;">${escapeHtml(dict.loading)}</div>`;
  }

  // 2단계: 만료 시 백그라운드에서 Firestore 최신 병원 목록 조회
  try {
    const q = query(collection(db, "clinics"), orderBy("order", "asc"));
    const querySnapshot = await getDocs(q);

    const freshList = [];
    querySnapshot.forEach((docSnap) => {
      freshList.push({ id: docSnap.id, ...docSnap.data() });
    });

    const freshDataStr = JSON.stringify(freshList);
    setTtlCache(CACHE_KEY, freshList);

    if (!hasRenderedFromCache || freshDataStr !== cachedStr) {
      renderClinicsList(freshList, container, currentLang, dict);
    }
  } catch (err) {
    console.error("병원 목록 백그라운드 갱신 실패:", err);
    if (!hasRenderedFromCache) {
      container.innerHTML = `<div class="table-empty" style="grid-column: span 3; text-align: center; padding: 3rem; color: #9ca3af;">${escapeHtml(dict.empty)}</div>`;
    }
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initClinicPage);
} else {
  initClinicPage();
}

/**
 * 전역 병원 선택 핸들러 (로그인 인증 검증 후 예약 폼으로 이동)
 */
window.selectClinic = function (clinicEnglishName, clinicLocalizedName) {
  let currentLang = "vi";
  try {
    currentLang = localStorage.getItem("selected_lang") || "vi";
  } catch {}
  const dict = i18n[currentLang] || i18n.vi;

  // sessionStorage 위변조 방지를 위해 실제 Firebase Auth 상태 우선 확인
  const isUserAuthenticated = Boolean(window.isLoggedIn || (auth && auth.currentUser));
  if (!isUserAuthenticated) {
    if (typeof window.showAuthModal === "function") {
      window.showAuthModal("login");
    } else {
      alert(dict.loginRequired);
    }
    return;
  }

  try {
    localStorage.setItem("selected_clinic", clinicEnglishName);
    localStorage.setItem("selected_clinic_localized", clinicLocalizedName);
  } catch {}

  location.href = "./booking-form.html";
};
