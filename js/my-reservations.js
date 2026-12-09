import { db, auth } from "./firebase-db.js?v=261209_4";
import { escapeHtml, formatFirestoreDate, formatInterpretationBadge } from "./common-utils.js?v=261209_4";
import { LANG_LABELS } from "./lang-config.js?v=261209_4";
import {
  collection,
  query,
  where,
  limit,
  onSnapshot,
  doc,
  updateDoc
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

// 안전한 타임스탬프 밀리초 추출 헬퍼 (Invalid Date 예외 방어)
function getSafeMillis(val) {
  if (!val) return 0;
  if (typeof val.toDate === "function") return val.toDate().getTime();
  if (typeof val === "object" && typeof val.seconds === "number") return val.seconds * 1000;
  const parsed = Date.parse(val);
  return isNaN(parsed) ? 0 : parsed;
}

function initPage() {
  const reservationList = document.getElementById("my-reservation-list");
  const btnRefresh = document.getElementById("btn-refresh");
  if (!reservationList) return;

  const statTotal = document.getElementById("stat-total");
  const statPending = document.getElementById("stat-pending");
  const statConfirmed = document.getElementById("stat-confirmed");
  const statCancelled = document.getElementById("stat-cancelled");

  let unsubscribe = null;
  let currentUser = null;
  let currentRenderedItems = [];

  // 페이지 이탈 시 실시간 리스너 메모리 누수 방지
  window.addEventListener(
    "beforeunload",
    () => {
      if (typeof unsubscribe === "function") {
        unsubscribe();
        unsubscribe = null;
      }
    },
    { once: true }
  );

  function updateStats(total, pending, confirmed, cancelled) {
    if (statTotal) statTotal.textContent = total;
    if (statPending) statPending.textContent = pending;
    if (statConfirmed) statConfirmed.textContent = confirmed;
    if (statCancelled) statCancelled.textContent = cancelled;
  }

  function renderReservations(items) {
    currentRenderedItems = Array.isArray(items) ? items : [];

    let totalCount = 0;
    let pendingCount = 0;
    let confirmedCount = 0;
    let cancelledCount = 0;

    if (currentRenderedItems.length === 0) {
      reservationList.innerHTML = `<tr><td colspan="16" class="table-empty">신청하신 예약 내역이 없습니다.</td></tr>`;
      updateStats(0, 0, 0, 0);
      return;
    }

    const fragment = document.createDocumentFragment();

    currentRenderedItems.forEach((data) => {
      const docId = data.id;
      totalCount++;
      if (data.status === "pending") pendingCount++;
      else if (data.status === "confirmed") confirmedCount++;
      else if (data.status === "cancelled") cancelledCount++;

      const tr = document.createElement("tr");
      tr.className = `status-${escapeHtml(data.status || "pending")}`;

      const dateStr = formatFirestoreDate(data.createdAt, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      });

      const displayLang = LANG_LABELS[data.lang] || (data.lang ? `🌐 ${escapeHtml(data.lang)}` : "-");

      const idInfo = [];
      if (data.alienNo) idInfo.push(`<div class="id-badge alien">외국인: ${escapeHtml(data.alienNo)}</div>`);
      if (data.passportNo) idInfo.push(`<div class="id-badge passport">여권: ${escapeHtml(data.passportNo)}</div>`);
      const idInfoHTML = idInfo.length > 0 ? idInfo.join("") : "-";

      let statusBadgeText = "대기중";
      let statusBadgeClass = "badge-pending";
      if (data.status === "confirmed") {
        statusBadgeText = "예약 확정";
        statusBadgeClass = "badge-confirmed";
      } else if (data.status === "cancelled") {
        statusBadgeText = "예약 취소";
        statusBadgeClass = "badge-cancelled";
      }

      let actionButtons = "-";
      if (data.status === "pending") {
        actionButtons = `<button class="btn-action cancel" data-id="${escapeHtml(docId)}">예약 취소</button>`;
      } else if (data.status === "confirmed") {
        actionButtons = `<small style="color:var(--text-secondary);">취소 불가 (확정됨)</small>`;
      } else if (data.status === "cancelled") {
        actionButtons = `<small style="color:#ef4444;">취소됨</small>`;
      }

      const interpBadgeHtml = formatInterpretationBadge(data.interpretationRequest);

      tr.innerHTML = `
        <td class="col-lang"><span class="lang-badge">${displayLang}</span></td>
        <td class="col-name font-bold">${escapeHtml(data.name) || "-"}</td>
        <td class="col-clinic"><span class="table-clinic-name">${escapeHtml(data.clinic) || "-"}</span></td>
        <td class="col-gender">${escapeHtml(data.gender) || "-"}</td>
        <td class="col-visa-type font-bold" style="color: #34d399;">${escapeHtml(data.visaType) || "-"}</td>
        <td class="col-dob">${escapeHtml(data.dob) || "-"}</td>
        <td class="col-id">${idInfoHTML}</td>
        <td class="col-visa-expiry text-accent">${escapeHtml(data.visaExpiry) || "-"}</td>
        <td class="col-phone">${escapeHtml(data.phone) || "-"}</td>
        <td class="col-interpretation">${interpBadgeHtml}</td>
        <td class="col-date">${escapeHtml(dateStr)}</td>
        <td class="col-res-date font-bold text-accent">${escapeHtml(data.reservationDate) || "-"}${data.reservationTime ? ` ${escapeHtml(data.reservationTime)}` : ""}</td>
        <td class="col-address">${escapeHtml(data.address) || "-"}</td>
        <td class="col-symptoms">${escapeHtml(data.symptoms) || "-"}</td>
        <td class="col-status"><span class="badge ${statusBadgeClass}">${statusBadgeText}</span></td>
        <td class="col-actions"><div class="action-wrapper">${actionButtons}</div></td>
      `;

      fragment.appendChild(tr);
    });

    reservationList.innerHTML = "";
    reservationList.appendChild(fragment);
    updateStats(totalCount, pendingCount, confirmedCount, cancelledCount);
  }

  // 본인 예약 내역 실시간 구독 (개인정보 보호를 위해 localStorage 평문 캐시 미사용, 최대 200건 제한)
  function loadMyReservations(user) {
    if (typeof unsubscribe === "function") {
      unsubscribe();
      unsubscribe = null;
    }

    const q = query(collection(db, "reservations"), where("uid", "==", user.uid), limit(200));
    reservationList.innerHTML = `<tr><td colspan="16" class="table-loading">예약 내역을 실시간으로 가져오는 중입니다...</td></tr>`;

    unsubscribe = onSnapshot(
      q,
      (querySnapshot) => {
        const items = [];
        querySnapshot.forEach((docSnap) => {
          items.push({ id: docSnap.id, ...docSnap.data() });
        });

        items.sort((a, b) => getSafeMillis(b.createdAt) - getSafeMillis(a.createdAt));
        renderReservations(items);
      },
      (error) => {
        console.error("Firestore 예약 내역 수신 오류:", error);
        reservationList.innerHTML = `<tr><td colspan="16" class="table-empty">예약 내역을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</td></tr>`;
      }
    );
  }

  // 예약 취소 버튼 이벤트 위임 바인딩
  reservationList.addEventListener("click", async (e) => {
    const target = e.target instanceof Element ? e.target.closest(".btn-action.cancel") : null;
    if (!target) return;

    const docId = target.dataset.id;
    if (!docId) return;

    const targetItem = currentRenderedItems.find((i) => i.id === docId);
    if (!targetItem || targetItem.status !== "pending") {
      alert("대기 중인 예약만 취소할 수 있습니다.");
      return;
    }

    if (!confirm("정말 이 예약을 취소하시겠습니까?\n(Are you sure you want to cancel this reservation?)")) {
      return;
    }

    target.disabled = true;
    target.textContent = "...";

    try {
      await updateDoc(doc(db, "reservations", docId), { status: "cancelled" });
      alert("예약이 취소되었습니다.\n(Your reservation has been cancelled.)");
    } catch (err) {
      console.error("Cancel reservation failed:", err);
      alert("예약 취소에 실패했습니다. 관리자에게 문의해 주세요.");
      target.disabled = false;
      target.textContent = "예약 취소";
    }
  });

  if (btnRefresh) {
    btnRefresh.addEventListener("click", () => {
      // 이미 실시간 onSnapshot이 최신 상태를 유지하므로 중복 구독 대신 현재 목록 재정렬/확인만 수행
      if (currentUser && !unsubscribe) {
        loadMyReservations(currentUser);
      } else {
        renderReservations(currentRenderedItems);
      }
    });
  }

  onAuthStateChanged(auth, (user) => {
    if (!user) {
      alert("로그인이 필요합니다. 메인 페이지로 이동합니다.");
      location.href = "/index.html";
      return;
    }
    currentUser = user;
    loadMyReservations(user);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPage);
} else {
  initPage();
}
