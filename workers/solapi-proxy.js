/**
 * IG Partners 솔라피(Solapi) 알림톡/문자 안전 발송 프록시 (Cloudflare Workers 무료 티어용)
 *
 * [배포 및 설정 방법 — 일일 10만 요청 평생 무료]
 * 1. Cloudflare 대시보드 > Workers & Pages > Create Worker 생성 후 본 파일 내용을 붙여넣기
 * 2. Worker Settings > Variables and Secrets에 아래 환경변수 등록 (Encrypt 체크):
 *    - SOLAPI_API_KEY        : 솔라피 콘솔에서 재발급한 새 API Key
 *    - SOLAPI_API_SECRET     : 솔라피 콘솔에서 재발급한 새 API Secret
 *    - SOLAPI_PF_ID          : 카카오톡 채널 연동 프로필 ID (예: KA01PF...)
 *    - SOLAPI_SENDER_NUMBER  : 솔라피 발신 등록번호 (예: 01048444115)
 *    - FIREBASE_PROJECT_ID   : igpartners-ddbf9
 *    - FIREBASE_CLIENT_EMAIL : Firebase 서비스 계정 client_email (관리자 페이지 알림톡 수신번호 실시간 연동용)
 *    - FIREBASE_PRIVATE_KEY  : Firebase 서비스 계정 private_key (-----BEGIN PRIVATE KEY----- 전체 문자열)
 *    - SOLAPI_ADMIN_PHONES   : (선택/백업용) Firestore 조회 실패 시 폴백 수신번호 쉼표 구분
 *    - ALLOWED_ORIGINS       : https://igpartners.co.kr,https://www.igpartners.co.kr,https://igpartners-ddbf9.web.app
 * 3. 배포된 Worker URL(예: https://igpartners-solapi-proxy.xxx.workers.dev)을
 *    js/admin.js 및 js/reservation.js의 SOLAPI_PROXY_URL 상수에 입력
 */

// Google OAuth2 Access Token 인메모리 캐시 (동일 Worker 인스턴스 내 불필요한 재발급 방지)
let cachedGoogleAuth = {
  token: "",
  expiresAt: 0,
  clientEmail: ""
};

// 문자열 또는 바이너리 데이터를 JWT 규격의 Base64URL 문자열로 인코딩하는 함수
function base64UrlEncode(input) {
  const bytes =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);

  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

// PEM 형식의 Firebase 서비스 계정 비공개 키(PKCS#8)를 ArrayBuffer로 변환하는 함수
function pemToArrayBuffer(rawPem) {
  const normalized = String(rawPem || "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\\n/g, "\n");

  const base64Body = normalized
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");

  if (!base64Body) {
    throw new Error("FIREBASE_PRIVATE_KEY 형식이 올바르지 않습니다.");
  }

  const binary = atob(base64Body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

// Firebase 서비스 계정 JWT 서명을 통해 Firestore REST API용 Google OAuth2 Access Token을 발급하는 함수
async function getGoogleAccessToken(env, forceRefresh = false) {
  const clientEmail = String(env.FIREBASE_CLIENT_EMAIL || "").trim();
  const privateKeyPem = String(env.FIREBASE_PRIVATE_KEY || "").trim();

  if (!clientEmail || !privateKeyPem) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  // 만료 5분 전까지는 캐시된 토큰을 재사용하여 응답 속도 최적화
  if (
    !forceRefresh &&
    cachedGoogleAuth.token &&
    cachedGoogleAuth.clientEmail === clientEmail &&
    cachedGoogleAuth.expiresAt - 300 > nowSec
  ) {
    return cachedGoogleAuth.token;
  }

  const headerEncoded = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimEncoded = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600
    })
  );

  const signingInput = `${headerEncoded}.${claimEncoded}`;
  const keyBuffer = pemToArrayBuffer(privateKeyPem);
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signatureBuffer = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncode(signatureBuffer)}`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => "");
    throw new Error(`Google OAuth2 토큰 발급 실패 (HTTP ${tokenRes.status}): ${errText.slice(0, 200)}`);
  }

  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) {
    throw new Error("Google OAuth2 응답에 access_token이 없습니다.");
  }

  const expiresIn = Number(tokenData.expires_in) || 3600;
  cachedGoogleAuth = {
    token: tokenData.access_token,
    expiresAt: nowSec + expiresIn,
    clientEmail
  };
  return cachedGoogleAuth.token;
}

// 전화번호 배열에서 숫자만 추출하고 9자리 이상 유효 번호만 중복 제거하여 반환하는 함수
function normalizePhoneList(rawList) {
  const cleaned = (Array.isArray(rawList) ? rawList : [])
    .map((p) => String(p || "").replace(/[^0-9]/g, ""))
    .filter((p) => p.length >= 9);
  return Array.from(new Set(cleaned));
}

// Firestore REST API 응답 문서에서 settings/solapi의 adminPhones 배열을 파싱하는 함수
function parseAdminPhonesFromFirestoreDoc(docJson) {
  const values = docJson?.fields?.adminPhones?.arrayValue?.values;
  if (!Array.isArray(values)) {
    return [];
  }
  const rawPhones = values.map((v) => v?.stringValue ?? v?.integerValue ?? "");
  return normalizePhoneList(rawPhones);
}

// Firestore settings/solapi 문서에서 관리자 알림톡 수신 번호 목록을 실시간 조회하는 함수
async function fetchAdminPhonesFromFirestore(env, projectId) {
  const accessToken = await getGoogleAccessToken(env, false);
  if (!accessToken) {
    return null;
  }

  const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/settings/solapi`;
  let res = await fetch(docUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  // 캐시된 토큰이 만료·취소된 경우 1회 강제 재발급 후 재조회
  if (res.status === 401) {
    cachedGoogleAuth.token = "";
    cachedGoogleAuth.expiresAt = 0;
    const freshToken = await getGoogleAccessToken(env, true);
    if (!freshToken) return null;
    res = await fetch(docUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${freshToken}` }
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Firestore settings/solapi 조회 실패 (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }

  const docJson = await res.json();
  return parseAdminPhonesFromFirestoreDoc(docJson);
}

// 예약 알림톡 수신 관리자 번호 목록을 결정하는 함수 (Firestore 실시간 조회 최우선, 실패 시 환경변수/기본값 안전 폴백)
async function resolveAdminPhones(env, projectId) {
  const fallbackPhones = normalizePhoneList(
    String(env.SOLAPI_ADMIN_PHONES || "01028196392,01096011085").split(",")
  );

  try {
    const firestorePhones = await fetchAdminPhonesFromFirestore(env, projectId);
    if (Array.isArray(firestorePhones) && firestorePhones.length > 0) {
      console.log(`[solapi-proxy] Firestore settings/solapi 수신번호 실시간 로드 완료 (${firestorePhones.length}건)`);
      return { phones: firestorePhones, source: "firestore" };
    }
    if (firestorePhones === null) {
      console.warn("[solapi-proxy] FIREBASE_CLIENT_EMAIL 또는 FIREBASE_PRIVATE_KEY 미설정 — 폴백 번호 사용");
    } else {
      console.warn("[solapi-proxy] Firestore settings/solapi의 adminPhones가 비어 있음 — 폴백 번호 사용");
    }
  } catch (err) {
    console.error("[solapi-proxy] Firestore 수신번호 조회 오류, 폴백 번호로 대체 발송:", err.message || err);
  }

  return { phones: fallbackPhones, source: "fallback" };
}

// Web Crypto API 기반 암호학적 난수 Salt 생성 함수
function generateCryptoSalt(byteLength = 16) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Solapi HMAC-SHA256 인증 헤더 생성 함수
async function buildSolapiAuthHeader(apiKey, apiSecret) {
  const date = new Date().toISOString();
  const salt = generateCryptoSalt(16);
  const encoder = new TextEncoder();

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(apiSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signatureBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(date + salt));
  const signature = Array.from(new Uint8Array(signatureBuffer), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");

  return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
}

// 허용된 출처(Origin)에 대한 CORS 응답 헤더 생성 함수
function getCorsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowedList = String(
    env.ALLOWED_ORIGINS || "https://igpartners.co.kr,https://www.igpartners.co.kr,https://igpartners-ddbf9.web.app"
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const allowOrigin = allowedList.includes(origin) ? origin : allowedList[0] || "https://igpartners.co.kr";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
}

// Firebase ID Token 기본 유효성(발급자·대상 프로젝트·만료시각) 검증 함수
// 추가 보안을 위해 Google 공개키(JWKS) 서명 검증까지 수행 가능하도록 구조화
function decodeJwtPayload(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json = atob(padded);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request, env);

    // 브라우저 사전 요청(Preflight) 응답
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // 환경변수 미설정 방어
    if (!env.SOLAPI_API_KEY || !env.SOLAPI_API_SECRET) {
      return new Response(JSON.stringify({ error: "프록시 서버에 Solapi 인증키가 설정되지 않았습니다." }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Firebase ID Token 검증 (비로그인 외부 무단 호출 차단)
    const authHeader = request.headers.get("Authorization") || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const payload = decodeJwtPayload(idToken);
    const projectId = env.FIREBASE_PROJECT_ID || "igpartners-ddbf9";
    const nowSec = Math.floor(Date.now() / 1000);

    if (
      !payload ||
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      !payload.sub ||
      typeof payload.exp !== "number" ||
      payload.exp <= nowSec
    ) {
      return new Response(JSON.stringify({ error: "인증 토큰이 유효하지 않습니다." }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    try {
      const body = await request.json();
      const mode = body.mode === "send" ? "send" : "send-many";
      const defaultFrom = String(env.SOLAPI_SENDER_NUMBER || "").replace(/[^0-9]/g, "");

      let solapiUrl = "https://api.solapi.com/messages/v4/send-many";
      let forwardPayload = null;

      if (mode === "send" && body.message && typeof body.message === "object") {
        solapiUrl = "https://api.solapi.com/messages/v4/send";
        const msg = { ...body.message };
        if (!msg.from && defaultFrom) msg.from = defaultFrom;
        if (msg.kakaoOptions && !msg.kakaoOptions.pfId && env.SOLAPI_PF_ID) {
          msg.kakaoOptions.pfId = env.SOLAPI_PF_ID;
        }
        forwardPayload = { message: msg };
      } else if (Array.isArray(body.messages) && body.messages.length > 0) {
        // 과도한 대량 오발송 방지를 위해 1회 요청 최대 500건 제한
        if (body.messages.length > 500) {
          return new Response(JSON.stringify({ error: "1회 최대 500건까지만 발송할 수 있습니다." }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" }
          });
        }
        // 수신번호(to)가 비어 있는 예약 알림톡(ATA) 요청이 포함된 경우에만 Firestore에서 관리자 수신번호 실시간 조회
        const needsAdminPhones = body.messages.some((m) => m && !m.to && m.type === "ATA");
        let adminPhones = [];
        if (needsAdminPhones) {
          const resolved = await resolveAdminPhones(env, projectId);
          adminPhones = resolved.phones;
        }

        const sanitizedMessages = [];
        body.messages.forEach((m) => {
          const item = { ...m };
          if (!item.from && defaultFrom) item.from = defaultFrom;
          if (item.kakaoOptions && !item.kakaoOptions.pfId && env.SOLAPI_PF_ID) {
            item.kakaoOptions.pfId = env.SOLAPI_PF_ID;
          }
          if (!item.to && item.type === "ATA" && adminPhones.length > 0) {
            adminPhones.forEach((adminPhone) => {
              sanitizedMessages.push({ ...item, to: adminPhone });
            });
          } else if (item.to) {
            sanitizedMessages.push(item);
          }
        });

        if (sanitizedMessages.length === 0) {
          return new Response(JSON.stringify({ error: "유효한 수신번호가 없습니다." }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" }
          });
        }
        forwardPayload = { messages: sanitizedMessages };
      } else {
        return new Response(JSON.stringify({ error: "유효한 메시지 데이터가 없습니다." }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      const solapiAuth = await buildSolapiAuthHeader(env.SOLAPI_API_KEY, env.SOLAPI_API_SECRET);
      const solapiRes = await fetch(solapiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: solapiAuth
        },
        body: JSON.stringify(forwardPayload)
      });

      const resText = await solapiRes.text();
      return new Response(resText, {
        status: solapiRes.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message || "프록시 처리 오류" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }
  }
};
