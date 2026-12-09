/**
 * 상단 공통 네비게이션 및 로그인 버튼 초기 렌더링(FOUC 방지) 스크립트
 * HTML 파싱 직후 세션 스토리지 캐시(auth_user_cache, admin_permissions_*)를 확인하여
 * 로그인 상태 및 관리자·통계 버튼을 지연 없이 선반영합니다.
 */
(function () {
  function isSafePhotoUrl(url) {
    if (!url || typeof url !== "string") return false;
    var trimmed = url.trim();
    return (
      trimmed.indexOf("https://") === 0 ||
      trimmed.indexOf("http://") === 0 ||
      (trimmed.indexOf("/") === 0 && trimmed.indexOf("//") !== 0)
    );
  }

  function applyHeaderAuthCache() {
    try {
      var cachedUserStr = sessionStorage.getItem("auth_user_cache");
      var authUser = document.getElementById("auth-user");
      var btnLogin = document.getElementById("btn-login");
      var quickBtnLogin = document.getElementById("quick-btn-login");
      var quickBtnMyRes = document.getElementById("quick-btn-my-reservations");
      var heroBtnLogin = document.getElementById("hero-btn-login");

      if (cachedUserStr) {
        var u = JSON.parse(cachedUserStr);
        if (authUser) authUser.style.display = "flex";
        if (btnLogin) btnLogin.style.display = "none";

        var nameEl = document.getElementById("user-name");
        var photoEl = document.getElementById("user-photo");
        if (nameEl && u && u.displayName) nameEl.textContent = u.displayName;
        if (photoEl && u && isSafePhotoUrl(u.photoURL)) photoEl.src = u.photoURL;

        if (quickBtnLogin) quickBtnLogin.style.display = "none";
        if (quickBtnMyRes) quickBtnMyRes.style.display = "inline-flex";
        if (heroBtnLogin) heroBtnLogin.style.display = "none";

        // 관리자 및 예약통계 버튼 권한 캐시 즉시 반영 (표시 전용, 실제 접근은 Firestore 재검증)
        var permStr = u && u.uid ? sessionStorage.getItem("admin_permissions_" + u.uid) : null;
        if (permStr) {
          var perm = JSON.parse(permStr);
          if (perm && perm.permissions) {
            var isAdm = !!(perm.role === "super_admin" || perm.permissions.isAdmin);
            var isSt = !!(perm.role === "super_admin" || perm.permissions.hasStats);

            var adm = document.getElementById("btn-admin-dashboard");
            if (adm) adm.style.display = isAdm ? "inline-flex" : "none";
            var st = document.getElementById("btn-stats-dashboard");
            if (st) st.style.display = isSt ? "inline-flex" : "none";

            var qAdm = document.getElementById("quick-btn-admin-dashboard");
            if (qAdm) qAdm.style.display = isAdm ? "inline-flex" : "none";
            var qSt = document.getElementById("quick-btn-stats-dashboard");
            if (qSt) qSt.style.display = isSt ? "inline-flex" : "none";
          }
        }
      } else {
        if (btnLogin) {
          btnLogin.style.display = "block";
          btnLogin.disabled = false;
        }
        if (heroBtnLogin) {
          heroBtnLogin.style.display = "inline-flex";
        }
      }
    } catch {
      // 세션 스토리지 접근이 차단된 환경에서는 기본 UI를 유지
    }
  }

  window.initHeaderAuthUI = applyHeaderAuthCache;
  applyHeaderAuthCache();
})();
