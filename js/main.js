// Firebase Auth 및 15개국어 공통 기준 데이터 임포트
import { auth } from "./firebase-db.js?v=261209_3";
import { LANG_LIST } from "./lang-config.js?v=261209_3";

/**
 * 언어 선택 시 호출되는 액션 함수 (로그인 세션 검증 후 병원 선택 화면으로 이동)
 * @param {string} langCode 선택한 언어 코드 (ko, ja, vi, en 등)
 */
function selectLanguage(langCode) {
  // 실제 Firebase Auth 인증 상태 우선 확인
  const isUserAuthenticated = Boolean(window.isLoggedIn || (auth && auth.currentUser));
  if (!isUserAuthenticated) {
    if (typeof window.showAuthModal === "function") {
      window.showAuthModal("login");
    } else {
      alert("로그인을 먼저 해주세요.\n(Please log in first.)");
    }
    return;
  }

  // 프라이빗 모드 등 스토리지 차단 환경 예외 방어
  try {
    localStorage.setItem("selected_lang", langCode);
  } catch {
    // 스토리지 저장 불가 시에도 페이지 이동 진행
  }

  const supportedLanguages = Array.isArray(LANG_LIST)
    ? LANG_LIST.map((l) => l.code)
    : ["vi", "ko", "ja", "en", "zh", "ru", "my", "km", "mn", "th", "lo", "ne", "id", "si", "bn"];

  if (supportedLanguages.includes(langCode)) {
    location.href = "/booking-clinic.html";
  } else {
    alert("Dịch vụ này hiện đang được chuẩn bị cho các ngôn ngữ khác. (본 서비스는 다른 언어로 제공될 예정입니다.)");
  }
}

// HTML onclick 이벤트에서 접근할 수 있도록 전역 등록
window.selectLanguage = selectLanguage;
