/**
 * 관리자 전용 기존 가입 회원 보안 매핑(usernames / account_recovery) 일괄 동기화 모듈
 * users 컬렉션 비공개화 이후 기존 회원의 아이디 로그인 및 아이디 찾기를 100% 호환 보장합니다.
 */
import { db } from "./firebase-db.js?v=261209_4";
import { sha256Hex } from "./common-utils.js?v=261209_4";
import { collection, getDocs, doc, writeBatch } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

function normalizeName(val) {
  return String(val || "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * 전체 users 문서를 순회하며 usernames 및 account_recovery 문서를 400건 단위 writeBatch로 일괄 생성합니다.
 * @param {Function} [onProgress] - 진행률 콜백 (done, total)
 * @returns {Promise<{ totalUsers: number, syncedUsers: number }>}
 */
export async function syncAllUsersPublicMappings(onProgress) {
  const snap = await getDocs(collection(db, "users"));
  const docs = snap.docs;
  const totalUsers = docs.length;
  let syncedUsers = 0;

  let batch = writeBatch(db);
  let opCount = 0;

  const flushBatch = async () => {
    if (opCount === 0) return;
    await batch.commit();
    batch = writeBatch(db);
    opCount = 0;
  };

  for (let i = 0; i < docs.length; i++) {
    const d = docs[i];
    const data = d.data() || {};
    const uid = d.id;
    const cleanEmail = String(data.email || "").trim().toLowerCase();
    const cleanLoginId = String(data.loginId || "").trim();
    const normalizedName = normalizeName(data.name);
    const createdStr = data.createdAt || new Date().toISOString();

    if (cleanLoginId && cleanEmail) {
      const nameHash = normalizedName ? await sha256Hex(normalizedName) : "";
      batch.set(
        doc(db, "usernames", cleanLoginId.toLowerCase()),
        { uid, loginId: cleanLoginId, email: cleanEmail, nameHash, createdAt: createdStr },
        { merge: true }
      );
      opCount++;
    }

    if (normalizedName && (cleanLoginId || cleanEmail)) {
      const targetIdVal = cleanLoginId || cleanEmail;
      if (cleanEmail) {
        const emailHashKey = await sha256Hex(`${normalizedName}|${cleanEmail}`);
        batch.set(
          doc(db, "account_recovery", emailHashKey),
          { uid, loginId: targetIdVal, createdAt: createdStr },
          { merge: true }
        );
        opCount++;
      }
      const phoneDigits = String(data.phone || "").replace(/\D/g, "");
      if (phoneDigits.length >= 7) {
        const phoneHashKey = await sha256Hex(`${normalizedName}|${phoneDigits}`);
        batch.set(
          doc(db, "account_recovery", phoneHashKey),
          { uid, loginId: targetIdVal, createdAt: createdStr },
          { merge: true }
        );
        opCount++;
      }
    }

    syncedUsers++;
    if (opCount >= 400) {
      await flushBatch();
    }
    if (typeof onProgress === "function") {
      onProgress(syncedUsers, totalUsers);
    }
  }

  await flushBatch();
  return { totalUsers, syncedUsers };
}
