// ════════════════════════════════════════════════════════
// 점포/지점 목록
// ════════════════════════════════════════════════════════
export const STORE_MAP = {
  '롯데백화점':    ['건대스타시티점','영등포점','관악점','센텀시티점','부산본점','청량리점','울산점','포항점','광복점','구리점','대전점','동래점','미아점','일산점'],
  '신세계백화점':  ['마산점','경기점','의정부점'],
  '현대백화점':    ['충청점'],
  'AK백화점':     ['평택점','수원점'],
  '갤러리아백화점': ['타임월드점','센터시티점','광교점','진주점'],
  '그린푸드':     ['더현대서울점','현대 천호점','현대 신촌점','현대 목동점','현대 울산점','현대 대구점','현대 미아점','현대 디큐브시티','현대 킨텍스점','현대 중동점','현대판교점'],
  '농협_SHOP':   ['남창원점'],
  '대동백화점':   ['대동백화점'],
  '특판':        ['특판_와이비팜_한용수','특판_와이비팜_김성현','특판_파마스퀘어','특판_사러가','국군복지단','영남실업','동화상사','창원지점(박경원님)','중소기업명품마루대구점','중소기업명품마루서울역점'],
  '테스트매장':   ['테스트점'],
};
export const STORE_NAMES = Object.keys(STORE_MAP);

// 테스트 전용 매장 — 모든 회사 매출/실적 집계에서 제외(업데이트 테스트용). 드롭다운에서는 선택 가능.
export const TEST_STORES = ['테스트매장'];
export const isTestStore = (s) => !!s && TEST_STORES.includes(s);

// 고객 클레임 유형 (반품접수·클레임조회 공용)
// '단순변심'은 기본값(빈 사유)으로 처리 → 클레임 현황에 기록하지 않음
export const CLAIM_TYPES = ['품질불만(맛)', '품질불만(냄새)', '품질불만(캡슐터짐)', '품질불만(분말굳음)', '효능불만', '가격불만', '섭취후이상', '직접입력'];

// 정식 백화점/매장 (매출조회에서 '매장매출'로 집계)
export const RETAIL_STORES = ['롯데백화점','신세계백화점','현대백화점','AK백화점','갤러리아백화점','그린푸드','농협_SHOP','대동백화점'];
// 위 정식 매장이 아닌 store_name(특판/영남실업/동화상사/창원지점/중소기업명품마루 등,
// 표기 편차 포함)은 모두 '특판매출'로 집계한다.
export const isSpecialSalesStore = (storeName) => !!storeName && !RETAIL_STORES.includes(storeName);
// 하위호환: 명시적 특판 store_name 목록 (참고용)
export const SPECIAL_SALES_STORES = ['특판', '영남실업', '동화상사', '창원지점(박경원님)', '중소기업명품마루'];

// ════════════════════════════════════════════════════════
// 안전재고 엑셀 파싱 상수
// ════════════════════════════════════════════════════════
export const SC = { DEPT:1, STORE:2, CODE:3, NAME:4, STOCK:14, SALES:32 };
export const S_DATA_START = 10;
export const S_PERIOD_ROW = 2;

// ════════════════════════════════════════════════════════
// 회원 등급 테이블
// ════════════════════════════════════════════════════════
export const GRADE_TABLE = [
  { grade:'VVIP',   min:10000000, rate:0.07, color:'#6a1b9a', bg:'#f3e5f5' },
  { grade:'VIP',    min:3000000,  rate:0.06, color:'#c62828', bg:'#ffebee' },
  { grade:'로얄',   min:1000000,  rate:0.05, color:'#1565C0', bg:'#e3f2fd' },
  { grade:'골드',   min:300000,   rate:0.04, color:'#E65100', bg:'#fff3e0' },
  { grade:'실버',   min:100000,   rate:0.03, color:'#455a64', bg:'#eceff1' },
  { grade:'패밀리', min:0,        rate:0.02, color:'#2e7d32', bg:'#e8f5e9' },
];

// ════════════════════════════════════════════════════════
// 사이드바 메뉴
// ════════════════════════════════════════════════════════
export const HQ_MENUS = [
  { key: 'product_mgmt', icon: '🛍️', label: '상품관리', sub: [
    { key: 'product_add', icon: '➕', label: '상품추가' },
  ]},
  { key: 'stock_mgmt', icon: '📦', label: '재고관리', sub: [
    { key: 'stock_center',    icon: '🏭', label: '센터재고' },
    { key: 'stock_store',     icon: '🏬', label: '매장재고' },
    { key: 'stock_transfers', icon: '🔁', label: '재고이동 내역' },
    { key: 'store_info',      icon: '📍', label: '매장주소정보' },
  ]},
  { key: 'sales_view',     icon: '📋', label: '매출조회' },
  { key: 'sales_settlement', icon: '🧮', label: '매출확인' },
  { key: 'attendance_mgmt',icon: '🗓️', label: '근태관리' },
  { key: 'incentive',      icon: '💰', label: '급여관리' },
  { key: 'member_mgmt', icon: '👥', label: '고객관리', sub: [
    { key: 'member_mgmt',          icon: '🔍', label: '회원 조회' },
    { key: 'sms_history',          icon: '📨', label: '문자 내역' },
    { key: 'sms_unsubscribe_sync', icon: '🚫', label: '수신거부 동기화' },
    { key: 'qr_print_all',         icon: '🖨️', label: '매장 QR 인쇄' },
    { key: 'consent_qr_print',     icon: '🔁', label: '재동의 QR 인쇄' },
    { key: 'attend_qr_print',      icon: '🎁', label: '출석체크 QR 인쇄' },
    { key: 'attend_event_stats',   icon: '📊', label: '출석 이벤트 현황' },
  ]},
  { key: 'settlement_report', icon: '📊', label: '결산 리포트' },
  { key: 'order_request_hq', icon: '📦', label: '매장 발주요청' },
  { key: 'store_returns_hq', icon: '↩️', label: '매장 반품신청' },
  { key: 'hq_delivery_request', icon: '📦', label: '고객 택배요청' },
  { key: 'biz_delivery_request', icon: '🏭', label: '특판 발주요청' },
  { key: 'scm_shipping',   icon: '🚚', label: '매장 발주요청' },
  { key: 'daily_checklist_hq', icon: '📋', label: '매장 일일 체크' },
  { key: 'claim_intake',       icon: '📣', label: '고객 클레임 현황' },
];
export const MANAGER_MENUS = [
  { key: 'home',           icon: '🏠', label: '홈 대시보드' },
  { key: 'sales_input',    icon: '🛒', label: '판매 입력' },
  { key: 'expense_input',  icon: '💸', label: '지출 입력' },
  { key: 'sales_return',   icon: '↩️', label: '반품 접수' },
  { key: 'stock_request', icon: '📦', label: '발주 요청' },
  { key: 'store_delivery_status', icon: '🚚', label: '고객 택배' },
  { key: 'customer_reg',   icon: '👤', label: '회원 관리', sub: [
    { key: 'customer_qr',    icon: '📱', label: 'QR 가입' },
    { key: 'customer_doc',   icon: '📝', label: '서류 가입' },
    { key: 'my_members',     icon: '📋', label: '회원 목록' },
    { key: 'consent_renewal',icon: '🔁', label: '수신 재동의' },
  ]},
  { key: 'mgr_sales_view', icon: '📊', label: '매출 조회' },
  { key: 'attendance',     icon: '🗓️', label: '근태 관리', sub: [
    { key: 'my_attendance', icon: '📊', label: '근무 현황' },
    { key: 'leave_plan',    icon: '📅', label: '휴무 신청' },
    { key: 'store_closure', icon: '🏪', label: '휴점 등록' },
  ]},
  { key: 'daily_checklist', icon: '📋', label: '일일 체크리스트' },
  { key: 'claim_intake',    icon: '📣', label: '고객 클레임 현황' },
];
export const ADMIN_MENUS = [
  { key: 'admin',  icon: '🔐', label: '사용자 관리' },
  { key: 'notice', icon: '📢', label: '공지 사항' },
];
// 창원지점 재고 수불장 전용 메뉴 (role='changwon')
export const CHANGWON_MENUS = [
  { key: 'cw_home',     icon: '🏠', label: '대시보드' },
  { key: 'cw_products', icon: '📋', label: '제품현황' },
  { key: 'cw_inbound',  icon: '📥', label: '입고입력' },
  { key: 'cw_outbound', icon: '📤', label: '출고입력' },
  { key: 'cw_stock',    icon: '📦', label: '재고현황' },
  { key: 'cw_order',    icon: '🧾', label: '발주요청' },
  { key: 'cw_vendors',  icon: '🏢', label: '거래처관리' },
];
// 입고 구분 (수불장 기준)
export const CHANGWON_INBOUND_TYPES = ['물류센터입고', '구매입고', '매장반품입고', '매장반품교환'];

// ════════════════════════════════════════════════════════
// 발주서 양식 상수
// ════════════════════════════════════════════════════════
export const ORDER_CONSTANTS = {
  TRACKING_LABEL: '유통2팀',
  CHANNEL: '기타_유통2팀_매장발주',
  ORDERER_NAME: '한국생활건강(팔레오본사)',
  ORDERER_PHONE: '070-5117-5677',
};
