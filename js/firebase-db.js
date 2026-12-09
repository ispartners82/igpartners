// Firebase App, Firestore 및 Auth SDK CDN 임포트 (미사용 Analytics SDK 로딩 제거로 초기 로딩 경량화)
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

// Firebase 프로젝트 환경설정 객체
const firebaseConfig = {
  apiKey: "AIzaSyD8V6mVYsjHsw8Gcuv909d7bppo1DQNX1M",
  authDomain: "igpartners-ddbf9.firebaseapp.com",
  projectId: "igpartners-ddbf9",
  storageBucket: "igpartners-ddbf9.firebasestorage.app",
  messagingSenderId: "217909826370",
  appId: "1:217909826370:web:69e559a57b2d8a70bd6edb",
  measurementId: "G-2RG951Y39M"
};

// 중복 초기화 방지를 위한 싱글톤(Singleton) 패턴 적용
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
const db = getFirestore(app);
const auth = getAuth(app);

export { app, db, auth };
