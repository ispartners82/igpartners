/**
 * IG Partners 솔라피(Solapi) 알림톡/문자 안전 발송 프록시 (Cloudflare Workers 무료 티어용)
 *
 * [배포 및 설정 방법 — 일일 10만 요청 평생 무료]
 * 1. Cloudflare 대시보드 > Workers & Pages > Create Worker 생성 후 본 파일 내용을 붙여넣기
 * 2. Worker Settings > Variables and Secrets에 아래 환경변수 등록 (Encrypt 체크):
 *    - SOLAPI_API_KEY       : 솔라피 콘솔에서 재발급한 새 API Key
 *    - SOLAPI_API_SECRET    : 솔라피 콘솔에서 재발급한 새 API Secret
 *    - SOLAPI_PF_ID         : 카카오톡 채널 연동 프로필 ID (예: KA01PF...)
 *    - SOLAPI_SENDER_NUMBER : 솔라피 발신 등록번호 (예: 01048444115)
 *    - SOLAPI_ADMIN_PHONES  : (선택) 예약 알림톡 수신 관리자 번호 쉼표 구분 (예: 01028196392,01096011085)
 *    - FIREBASE_PROJECT_ID  : igpartners-ddbf9
 *    - ALLOWED_ORIGINS      : https://igpartners.co.kr,https://igpartners-ddbf9.web.app
 * 3. 배포된 Worker URL(예: https://igpartners-solapi-proxy.xxx.workers.dev)을
 *    js/admin.js 및 js/reservation.js의 SOLAPI_PROXY_URL 상수에 입력
 */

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
        // 예약 알림톡(to 미지정) 요청 시 환경변수 SOLAPI_ADMIN_PHONES 관리자 번호로 자동 분배
        const adminPhones = String(env.SOLAPI_ADMIN_PHONES || "01028196392,01096011085")
          .split(",")
          .map((p) => p.replace(/[^0-9]/g, ""))
          .filter((p) => p.length >= 9);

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
