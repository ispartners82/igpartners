// Firebase DB, Auth 및 공용 유틸리티 모듈 임포트
import { db, auth } from "./firebase-db.js?v=261209_4";
import { sendViaSolapiProxy } from "./common-utils.js?v=261209_4";
import { collection, addDoc, serverTimestamp, doc, updateDoc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { i18n, privacyContents } from "./i18n-reservation.js?v=261209_4";

function initReservationPage() {
  // Cloudflare Workers 솔라피 보안 프록시 URL (시크릿 키는 Workers 환경변수에서만 안전하게 관리)
  const SOLAPI_PROXY_URL = "https://igpartners-solapi-proxy.ispartners82.workers.dev";
  const SOLAPI_TEMPLATE_ID = "KA01TP261120064136307HSLukzL5DRR";

  // Cloudflare Workers 프록시를 통해 등록된 관리자 휴대폰으로 예약 알림톡을 전송하는 비동기 함수
  const sendSolapiAlimtalk = async (
    lang,
    name,
    clinicName,
    gender,
    visaType,
    dob,
    reservationDate,
    reservationTime,
    symptoms,
    address,
    phone,
    interpretationRequest
  ) => {
    if (!SOLAPI_PROXY_URL) {
      return { status: "proxy_not_configured", error: "SOLAPI_PROXY_URL 미설정" };
    }

    const messageText =
      "[새로운 병원 진료 예약 접수 알림]\n" +
      "• 예약언어: " + lang + "\n" +
      "• 환자이름: " + name + "\n" +
      "• 신청병원: " + clinicName + "\n" +
      "• 성별: " + gender + "\n" +
      "• 비자타입: " + visaType + "\n" +
      "• 생년월일: " + dob + "\n" +
      "• 예약희망일: " + reservationDate + "\n" +
      "• 예약희망시간: " + (reservationTime || "-") + "\n" +
      "• 증상: " + symptoms + "\n" +
      "• 주소: " + address + "\n" +
      "• 연락처: " + phone + "\n" +
      "• 통역요청: " + (interpretationRequest || "-");

    const templateVariables = {
      "#{선택언어}": lang,
      "#{이름}": name,
      "#{선택병원}": clinicName,
      "#{성별}": gender,
      "#{비자타입}": visaType,
      "#{생년월일}": dob,
      "#{예약희망일}": reservationDate,
      "#{예약희망시간}": reservationTime || "-",
      "#{증상}": symptoms,
      "#{주소}": address,
      "#{연락처}": phone,
      "#{통역요청}": interpretationRequest || "-"
    };

    // 프록시 서버에서 관리자 수신번호 및 발신번호·pfId를 안전하게 바인딩하여 발송
    const result = await sendViaSolapiProxy(SOLAPI_PROXY_URL, auth, {
      mode: "send-many",
      messages: [
        {
          type: "ATA",
          text: messageText,
          kakaoOptions: {
            templateId: SOLAPI_TEMPLATE_ID,
            variables: templateVariables
          }
        }
      ]
    });

    if (!result.ok) {
      return { status: "fail", error: result.error || "알림톡 발송 실패" };
    }
    return { status: "success" };
  };

  const clinicNameText = document.getElementById("clinic-name-text");
  const reservationForm = document.getElementById("reservation-form");
  const btnBack = document.getElementById("btn-back");

  // 1. 현재 로컬스토리지에 설정된 언어셋 확인
  let currentLang = "vi";
  let selectedClinic = "";
  let selectedClinicLocalized = "";
  try {
    currentLang = localStorage.getItem("selected_lang") || "vi";
    selectedClinic = localStorage.getItem("selected_clinic") || "";
    selectedClinicLocalized = localStorage.getItem("selected_clinic_localized") || "";
  } catch {}
  const dict = i18n[currentLang] || i18n.vi;

  if (!selectedClinic) {
    alert(dict.noClinic);
    location.href = "/booking-clinic.html";
    return;
  }

  if (clinicNameText) {
    clinicNameText.textContent = selectedClinicLocalized || selectedClinic;
  }

  // 2. UI 폼 텍스트 다국어 주입
  const formTitle = document.getElementById("form-page-title");
  const formSubtitle = document.getElementById("form-page-subtitle");
  const bookingBadgeLabel = document.getElementById("booking-badge-label");

  if (formTitle) formTitle.textContent = dict.formTitle;
  if (formSubtitle) formSubtitle.textContent = dict.formSubtitle;
  if (bookingBadgeLabel) bookingBadgeLabel.textContent = dict.bookingAt;

  // 폼 라벨 및 플레이스홀더 동적 매핑 (사전에 이미 포함된 끝 '*' 제거 후 필수 항목에만 단일 '*' 표시)
  const mapTextAndPlaceholder = (elId, textVal, placeholderVal = null, isRequired = true) => {
    const el = document.getElementById(elId);
    if (el) {
      const cleanLabel = String(textVal || "").replace(/\s*\*$/, "").trim();
      if (el.tagName === "LABEL") {
        el.textContent = cleanLabel;
        if (isRequired) {
          const star = document.createElement("span");
          star.className = "required";
          star.textContent = " *";
          el.appendChild(star);
        }
      } else {
        el.textContent = cleanLabel;
      }
    }
    if (placeholderVal) {
      const inputEl = document.getElementById(elId.replace("label-", "input-"));
      if (inputEl) inputEl.placeholder = placeholderVal;
    }
  };

  mapTextAndPlaceholder("label-name", dict.labelName, dict.placeholderName, true);
  mapTextAndPlaceholder("label-gender", dict.labelGender, null, true);
  mapTextAndPlaceholder("label-visa-type", dict.labelVisaType, dict.placeholderVisaType, true);
  mapTextAndPlaceholder("label-alien-no", dict.labelAlienNo, dict.placeholderAlienNo, false);
  mapTextAndPlaceholder("label-visa-expiry", dict.labelVisaExpiry, null, true);
  mapTextAndPlaceholder("label-dob", dict.labelDob, null, true);
  mapTextAndPlaceholder("label-date", dict.labelDate, null, true);
  mapTextAndPlaceholder("label-time", dict.labelTime, null, true);
  mapTextAndPlaceholder("label-address", dict.labelAddress, dict.placeholderAddress, true);
  mapTextAndPlaceholder("label-symptoms", dict.labelSymptoms, dict.placeholderSymptoms, true);
  mapTextAndPlaceholder("label-phone", dict.labelPhone, dict.placeholderPhone, true);
  mapTextAndPlaceholder("label-interpretation", dict.labelInterpretation, null, true);

  // 예약일 최소값(오늘) 및 생년월일 최대값(오늘) 지정
  const todayLocal = new Date();
  const todayStr = `${todayLocal.getFullYear()}-${String(todayLocal.getMonth() + 1).padStart(2, "0")}-${String(todayLocal.getDate()).padStart(2, "0")}`;
  const inputDateEl = document.getElementById("input-date");
  const inputDobEl = document.getElementById("input-dob");
  if (inputDateEl) inputDateEl.min = todayStr;
  if (inputDobEl) inputDobEl.max = todayStr;

  const interpPlaceholder = document.getElementById("interpretation-placeholder");
  const interpYes = document.getElementById("interpretation-yes");
  const interpNo = document.getElementById("interpretation-no");
  if (interpPlaceholder) interpPlaceholder.textContent = dict.interpretationPlaceholder || "선택해 주세요";
  if (interpYes) interpYes.textContent = dict.interpretationYes || "네";
  if (interpNo) interpNo.textContent = dict.interpretationNo || "아니오";

  const genderPlaceholder = document.getElementById("gender-placeholder");
  const genderMale = document.getElementById("gender-male");
  const genderFemale = document.getElementById("gender-female");
  if (genderPlaceholder) genderPlaceholder.textContent = dict.genderPlaceholder;
  if (genderMale) genderMale.textContent = dict.genderMale;
  if (genderFemale) genderFemale.textContent = dict.genderFemale;

  // 30분 간격 48개 시간대 옵션을 DocumentFragment로 일괄 삽입
  const inputTimeEl = document.getElementById("input-time");
  if (inputTimeEl && inputTimeEl.options.length <= 1) {
    const frag = document.createDocumentFragment();
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, "0");
      for (const mm of ["00", "30"]) {
        const opt = document.createElement("option");
        opt.value = `${hh}:${mm}`;
        opt.textContent = `${hh}:${mm}`;
        frag.appendChild(opt);
      }
    }
    inputTimeEl.appendChild(frag);
  }
  const timePlaceholder = document.getElementById("time-placeholder");
  if (timePlaceholder) timePlaceholder.textContent = dict.timePlaceholder;

  // 개인정보 동의 문구 및 상세보기 주입
  const agreementLabelText = document.getElementById("agreement-label-text");
  if (agreementLabelText) {
    agreementLabelText.innerHTML = `
      ${dict.agreementLabel}
      <a href="#" id="open-privacy-modal" style="color: #a5b4fc; text-decoration: underline; margin-left: 5px; font-weight: 700;">${dict.openPrivacy}</a>
      <span class="required">*</span>
    `;
  }

  if (btnBack) {
    btnBack.textContent = dict.btnBack;
    btnBack.addEventListener("click", () => {
      location.href = "/booking-clinic.html";
    });
  }
  const btnSubmit = document.getElementById("btn-submit");
  if (btnSubmit) btnSubmit.textContent = dict.btnSubmit;

  // Firebase Auth 초기 복원 완료 상태 추적
  let authInitialized = false;
  onAuthStateChanged(auth, async (user) => {
    authInitialized = true;
    if (user) {
      try {
        const userDocSnap = await getDoc(doc(db, "users", user.uid));
        if (userDocSnap.exists()) {
          const uData = userDocSnap.data();
          const inputName = document.getElementById("input-name");
          const inputVisaType = document.getElementById("input-visa-type");
          const inputAlienNo = document.getElementById("input-alien-no");
          const inputVisaExpiry = document.getElementById("input-visa-expiry");
          const inputDob = document.getElementById("input-dob");
          const inputAddress = document.getElementById("input-address");
          const inputPhone = document.getElementById("input-phone");

          if (inputName && uData.name && !inputName.value) inputName.value = uData.name;
          if (inputVisaType && uData.visaType && !inputVisaType.value) inputVisaType.value = uData.visaType;
          if (inputAlienNo && uData.alienNo && !inputAlienNo.value) inputAlienNo.value = uData.alienNo;
          if (inputVisaExpiry && uData.visaExpiry && !inputVisaExpiry.value) inputVisaExpiry.value = uData.visaExpiry;
          if (inputDob && uData.dob && !inputDob.value) inputDob.value = uData.dob;
          if (inputAddress && uData.address && !inputAddress.value) inputAddress.value = uData.address;
          if (inputPhone && uData.phone && !inputPhone.value) inputPhone.value = uData.phone;
        }
      } catch (err) {
        console.error("예약 폼 프로필 정보 자동 채우기 중 예외 발생:", err);
      }
    }
  });

  // 개인정보 동의 모달 팝업 제어
  const privacyModal = document.getElementById("privacy-modal");
  const openPrivacyModalBtn = document.getElementById("open-privacy-modal");
  const btnCloseModalX = document.getElementById("btn-close-modal-x");
  const btnCloseModal = document.getElementById("btn-close-modal");
  const privacyModalTitle = document.getElementById("privacy-modal-title");
  const privacyModalBody = document.getElementById("privacy-modal-body-content");

  if (openPrivacyModalBtn && privacyModal) {
    openPrivacyModalBtn.addEventListener("click", (e) => {
      e.preventDefault();
      if (privacyModalTitle) privacyModalTitle.textContent = dict.privacyTitle;
      if (privacyModalBody) privacyModalBody.innerHTML = privacyContents[currentLang] || privacyContents.vi;
      privacyModal.style.display = "flex";
    });
  }

  const hideModal = () => {
    if (privacyModal) privacyModal.style.display = "none";
  };

  if (btnCloseModalX) btnCloseModalX.addEventListener("click", hideModal);
  if (btnCloseModal) btnCloseModal.addEventListener("click", hideModal);
  window.addEventListener("click", (e) => {
    if (e.target === privacyModal) hideModal();
  });

  // 예약 폼 제출 이벤트 핸들러
  if (!reservationForm) return;
  let isSubmitting = false;

  reservationForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!authInitialized && !auth.currentUser) {
      alert("로그인 세션을 확인 중입니다. 잠시 후 다시 시도해 주세요.");
      return;
    }

    const currentUser = auth.currentUser;
    if (!currentUser) {
      if (typeof window.showAuthModal === "function") {
        window.showAuthModal("login");
      } else {
        alert(dict.loginRequired);
        location.href = "/index.html";
      }
      return;
    }

    const name = (document.getElementById("input-name")?.value || "").trim().slice(0, 100);
    const gender = document.getElementById("input-gender")?.value || "";
    const alienNo = (document.getElementById("input-alien-no")?.value || "").trim().slice(0, 30);
    const visaType = (document.getElementById("input-visa-type")?.value || "").trim().slice(0, 50);
    const visaExpiry = document.getElementById("input-visa-expiry")?.value || "";
    const dob = document.getElementById("input-dob")?.value || "";
    const reservationDate = document.getElementById("input-date")?.value || "";
    const reservationTime = document.getElementById("input-time")?.value || "";
    const address = (document.getElementById("input-address")?.value || "").trim().slice(0, 300);
    const symptoms = (document.getElementById("input-symptoms")?.value || "").trim().slice(0, 2000);
    const phone = (document.getElementById("input-phone")?.value || "").trim().slice(0, 30);
    const interpretationRequest = document.getElementById("input-interpretation")?.value || "";
    const isAgreed = Boolean(document.getElementById("agreement-check")?.checked);

    if (!isAgreed) {
      alert(dict.agreeRequired);
      return;
    }

    // 기본 날짜·연락처 유효성 검증
    if (reservationDate && reservationDate < todayStr) {
      alert("예약 희망일은 오늘 이후 날짜로 선택해 주세요.");
      return;
    }
    if (dob && dob > todayStr) {
      alert("생년월일은 오늘 이전 날짜로 입력해 주세요.");
      return;
    }
    if (phone.replace(/\D/g, "").length < 7) {
      alert("올바른 연락처를 입력해 주세요.");
      return;
    }

    isSubmitting = true;
    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.textContent = dict.submitting;
    }

    try {
      // 1. Firestore에 예약 문서를 먼저 즉시 저장하여 외부 알림톡 지연이 예약 접수를 막지 않도록 개선
      const reservationPayload = {
        uid: currentUser.uid,
        clinic: selectedClinic.slice(0, 120),
        name,
        gender,
        alienNo,
        visaType,
        visaExpiry,
        dob,
        reservationDate,
        reservationTime,
        address,
        symptoms,
        inflow: "",
        phone,
        interpretationRequest,
        lang: currentLang,
        status: "pending",
        alimtalkStatus: SOLAPI_PROXY_URL ? "sending" : "proxy_not_configured",
        alimtalkError: null,
        createdAt: serverTimestamp()
      };

      const docRef = await addDoc(collection(db, "reservations"), reservationPayload);

      // 2. 프록시가 설정된 경우에만 알림톡 발송 및 결과 1회 기록 (실패해도 예약 접수는 완료 유지)
      if (SOLAPI_PROXY_URL) {
        try {
          const alimtalkResult = await sendSolapiAlimtalk(
            currentLang,
            name,
            selectedClinicLocalized || selectedClinic,
            gender,
            visaType,
            dob,
            reservationDate,
            reservationTime,
            symptoms,
            address,
            phone,
            interpretationRequest
          );
          await updateDoc(doc(db, "reservations", docRef.id), {
            alimtalkStatus: alimtalkResult.status || "fail",
            alimtalkError: alimtalkResult.error || null
          });
        } catch {
          // 알림톡 부가 기록 실패는 예약 완료 흐름을 방해하지 않음
        }
      }

      alert(dict.submitSuccess);
      location.href = "/my-reservations.html";
    } catch (error) {
      console.error("Error adding reservation:", error);
      alert(dict.submitError);
      isSubmitting = false;
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.textContent = dict.btnSubmit;
      }
    }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initReservationPage);
} else {
  initReservationPage();
}
