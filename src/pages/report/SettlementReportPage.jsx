import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { toast } from '../../lib/utils';
import { STORE_MAP, STORE_NAMES, isSpecialSalesStore, isTestStore } from '../../lib/constants';
import { computeMonthlyLaborByBranch } from '../../lib/laborCost';

// 결산 리포트 집계 대상 — 원본 업무보고서와 동일하게 정식 백화점 7개 체인만 (그린푸드·특판 제외)
const REPORT_CHAINS = ['롯데백화점', '갤러리아백화점', 'AK백화점', '현대백화점', '신세계백화점', '농협_SHOP', '대동백화점'];

// ════════════════════════════════════════════════════════════════
// 결산 리포트 — 주간(지난주 금 ~ 금주 목) / 월간(구현 예정)
//   · 매출 = price × quantity, payment='구매이력' 제외, 반품(음수) 자동 반영
//   · 체인(백화점) 요약 + 체인별 점별 전개
//   · 컬럼: 당월 / 전월(동일날짜) / 전월대비 / 금주 / D-1~D-4주전
// ════════════════════════════════════════════════════════════════

// KST 달력일(UTC 자정 앵커)로 오늘을 구한다 — 브라우저 TZ 무관하게 일 단위 연산
function kstToday() {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()));
}
const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
// timestamptz(UTC) → KST 달력일 문자열
const saleKstDate = (ts) => new Date(new Date(ts).getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
const won = (n) => Math.round(Number(n) || 0).toLocaleString();
const mmdd = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;

export default function SettlementReportPage() {
  const [tab, setTab] = useState('weekly');
  return (
    <div>
      <div className="fbar" style={{ gap: 6, marginBottom: 12 }}>
        <button className={tab === 'weekly' ? 'btn btn-p' : 'btn-ghost'} onClick={() => setTab('weekly')}>주간</button>
        <button className={tab === 'monthly' ? 'btn btn-p' : 'btn-ghost'} onClick={() => setTab('monthly')}>월간</button>
        <button className={tab === 'buyers' ? 'btn btn-p' : 'btn-ghost'} onClick={() => setTab('buyers')}>구매자분석</button>
        <button className={tab === 'products' ? 'btn btn-p' : 'btn-ghost'} onClick={() => setTab('products')}>상품분석</button>
      </div>
      {tab === 'weekly' ? <WeeklyReport /> : tab === 'monthly' ? <MonthlyReport /> : tab === 'buyers' ? <BuyerAnalysisReport /> : <ProductAnalysisReport />}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════
// 월간 결산 리포트 — 월만 선택하여 조회 → 지점별 집계
//   컬럼: 매장명(지점) · 매출 · 판매건수 · 판매수량 · 원가 · 지출 · 매장인건비
//   · 매출 = price × quantity (반품 음수·증정/시식 0 자동), 구매이력·테스트매장 제외
//   · 원가 = 판매원가 + 증정원가 + 시식원가
//   · 지출 = store_expenses 월 합계,  매장인건비 = 급여관리와 동일 자동집계
//   · 당월 선택 시 '어제까지' 집계 (오늘 미완료분 제외) — 주간 리포트와 동일 규칙
// ════════════════════════════════════════════════════════════════
function MonthlyReport() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const curYear = now.getFullYear();
  const YEARS = useMemo(() => [curYear, curYear - 1, curYear - 2], [curYear]);

  const [year, setYear] = useState(curYear);
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [rows, setRows] = useState([]);
  const [totals, setTotals] = useState(null);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [cappedTo, setCappedTo] = useState(null);

  const pageAll = async (build) => {
    const acc = []; let start = 0; const PAGE = 1000;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { data, error } = await build(start, start + PAGE - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      acc.push(...data);
      if (data.length < PAGE) break;
      start += PAGE;
    }
    return acc;
  };

  const fetchSales = (from, to) => pageAll((s, e) =>
    supabase.from('sales')
      .select('store_name, branch_name, quantity, price, payment, unit_cost, product:products(cost)')
      .neq('payment', '구매이력')
      .neq('store_name', '테스트매장')
      .gte('sold_at', from).lte('sold_at', to)
      .order('id').range(s, e));

  const fetchExpenses = (from, to) => pageAll((s, e) =>
    supabase.from('store_expenses')
      .select('store_name, branch_name, amount')
      .neq('store_name', '테스트매장')
      .gte('expense_date', from).lte('expense_date', to)
      .order('id').range(s, e));

  const fetchBiz = (from, to) => pageAll((s, e) =>
    supabase.from('biz_sales')
      .select('company_name, quantity, supply_price, product:products(cost)')
      .gte('sold_at', from).lte('sold_at', to)
      .order('id').range(s, e));

  const search = useCallback(async () => {
    setLoading(true);
    try {
      const from = `${year}-${pad(month)}-01`;
      const fullTo = `${year}-${pad(month)}-${pad(new Date(year, month, 0).getDate())}`;
      const todayKst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
      const yestKst = new Date(Date.now() + 9 * 3600 * 1000 - 24 * 3600 * 1000).toISOString().slice(0, 10);
      const isCur = `${year}-${pad(month)}` === todayKst.slice(0, 7);
      const to = isCur ? (yestKst < from ? from : yestKst) : fullTo;
      setCappedTo(isCur ? to : null);

      const [sales, expenses, labor, biz] = await Promise.all([
        fetchSales(from, to),
        fetchExpenses(from, to),
        computeMonthlyLaborByBranch({ year, month, endDate: isCur ? to : null }),
        fetchBiz(from, to),
      ]);

      const map = new Map();
      const ensure = (store, branch) => {
        const key = `${store}|${branch}`;
        if (!map.has(key)) map.set(key, { key, store, branch, revenue: 0, count: 0, qty: 0, cost: 0, expense: 0, labor: 0 });
        return map.get(key);
      };

      for (const r of sales) {
        const g = ensure(r.store_name || '(미지정)', r.branch_name || '(미지정)');
        const q = Number(r.quantity) || 0;
        const price = Number(r.price) || 0;
        const cost = (r.unit_cost != null ? Number(r.unit_cost) : Number(r.product?.cost)) || 0;
        const isReturn = r.payment === '반품' || price < 0;
        const netQty = isReturn ? -q : q;
        g.revenue += price * q;                 // 반품 음수 · 증정/시식 0 자동
        if (r.payment === '증정' || r.payment === '시식') {
          g.cost += cost * q;                   // 증정/시식 원가는 판매수량/건수에서 제외
        } else {
          g.cost += cost * netQty;              // 판매원가 (반품은 음수 차감)
          g.qty += netQty;                      // 순 판매수량
          if (!isReturn) g.count += 1;          // 실판매 건수
        }
      }
      for (const b of biz) {
        const g = ensure('특판', b.company_name || '(미지정)');
        const q = Number(b.quantity) || 0;
        g.revenue += (Number(b.supply_price) || 0) * q;
        g.cost += (Number(b.product?.cost) || 0) * q;
        g.qty += q; g.count += 1;
      }
      for (const e of expenses) {
        ensure(e.store_name || '(미지정)', e.branch_name || '(미지정)').expense += e.amount || 0;
      }
      for (const [key, info] of labor.byBranch.entries()) {
        const [dept, branch] = key.split('|');
        ensure(dept, branch).labor += info.labor;
      }

      const rank = (s) => { const i = STORE_NAMES.indexOf(s); return i === -1 ? 999 : i; };
      const list = [...map.values()]
        .sort((a, b) => rank(a.store) - rank(b.store) || a.store.localeCompare(b.store, 'ko') || a.branch.localeCompare(b.branch, 'ko'));
      const sum = (k) => list.reduce((s, r) => s + r[k], 0);
      setRows(list);
      setTotals({
        revenue: sum('revenue'), count: sum('count'), qty: sum('qty'),
        cost: sum('cost'), expense: sum('expense'), labor: sum('labor'),
      });
      setSearched(true);
    } catch (err) {
      toast('조회 실패: ' + (err.message || err), 'err');
    }
    setLoading(false);
  }, [year, month]); // eslint-disable-line react-hooks/exhaustive-deps

  const storeLabel = (r) => (r.store === r.branch ? r.store : `${r.store} ${r.branch}`);

  return (
    <div className="card" style={{ padding: '16px 20px' }}>
      {/* 월 선택 + 조회 */}
      <div className="fbar" style={{ flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <select className="input" value={year} onChange={(e) => setYear(Number(e.target.value))} style={{ width: 100 }}>
          {YEARS.map((y) => <option key={y} value={y}>{y}년</option>)}
        </select>
        <select className="input" value={month} onChange={(e) => setMonth(Number(e.target.value))} style={{ width: 80 }}>
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m}월</option>)}
        </select>
        <button className="btn btn-p" onClick={search} disabled={loading} style={{ minWidth: 90 }}>
          {loading ? '조회중…' : '조회'}
        </button>
      </div>

      {/* 결과 */}
      {loading ? (
        <div className="empty" style={{ marginTop: 16 }}><span className="spinner" /></div>
      ) : !searched ? (
        <div className="empty" style={{ marginTop: 16, lineHeight: 1.8 }}>
          월을 선택한 뒤 <b>조회</b>를 눌러주세요.
        </div>
      ) : (
        <>
          <div style={{ marginTop: 14, fontWeight: 800, fontSize: 15 }}>
            {year}년 {month}월 결산 — 전체 합계
            {cappedTo && <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text3)', marginLeft: 8 }}>(1일~{cappedTo.slice(5)}, 당월 어제까지)</span>}
          </div>
          {totals && (
            <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
              {[
                { label: '매출', value: won(totals.revenue), unit: '원', accent: '#4f46e5' },
                { label: '판매건수', value: totals.count.toLocaleString(), unit: '건', accent: '#0891b2' },
                { label: '판매수량', value: totals.qty.toLocaleString(), unit: '개', accent: '#0891b2' },
                { label: '원가', value: won(totals.cost), unit: '원', accent: '#b45309' },
                { label: '지출', value: won(totals.expense), unit: '원', accent: '#b45309' },
                { label: '매장인건비', value: won(totals.labor), unit: '원', accent: '#be185d' },
              ].map((c) => (
                <div key={c.label} style={{
                  background: 'linear-gradient(180deg, #ffffff 0%, #f7f8ff 100%)',
                  border: '1px solid rgba(79,70,229,0.16)', borderRadius: 14, padding: '14px 16px',
                  boxShadow: '0 1px 3px rgba(16,18,23,0.04), 0 14px 34px rgba(79,70,229,0.08)',
                }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text3)' }}>{c.label}</div>
                  <div style={{ marginTop: 6, fontSize: 21, fontWeight: 800, color: c.accent, fontFamily: 'var(--mono)', lineHeight: 1.1 }}>
                    {c.value}<span style={{ fontSize: 12, marginLeft: 2, fontWeight: 600, color: 'var(--text3)' }}>{c.unit}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div style={{ marginTop: 18, fontWeight: 800, fontSize: 15 }}>매장별</div>
          <div className="twrap" style={{ marginTop: 10 }}>
            <table>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>매장명</th>
                  <th className="r">매출</th>
                  <th className="r">판매건수</th>
                  <th className="r">판매수량</th>
                  <th className="r">원가</th>
                  <th className="r">지출</th>
                  <th className="r">매장인건비</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={7} className="empty">해당 월 데이터가 없습니다</td></tr>
                ) : rows.map((r) => (
                  <tr key={r.key}>
                    <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{storeLabel(r)}</td>
                    <td className="r">{won(r.revenue)}</td>
                    <td className="r">{r.count.toLocaleString()}</td>
                    <td className="r">{r.qty.toLocaleString()}</td>
                    <td className="r">{won(r.cost)}</td>
                    <td className="r">{won(r.expense)}</td>
                    <td className="r">{won(r.labor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text3)', lineHeight: 1.7 }}>
            · 매출 = 단가 × 수량 (구매이력·테스트매장 제외, 반품은 음수 반영). 증정·시식은 매출 0, 판매건수·수량 제외(원가는 반영).<br />
            · 원가 = 판매원가 + 증정·시식 원가. 지출 = 매장 월 지출 합계. 매장인건비 = 급여관리 자동집계(회원가입 인센티브 포함).<br />
            · 지점별 집계이며, 특판은 매출·원가만 집계(지출·인건비 없음).
          </div>
        </>
      )}
    </div>
  );
}

function WeeklyReport() {
  // weekOffset: 0 = 가장 최근 완료주, -1 = 그 이전주 …
  const [weekOffset, setWeekOffset] = useState(0);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);

  // 기준 주 계산 — END = (오늘 이전의 가장 최근 목요일) + offset*7, START = END-6 (금)
  const { start, end, weeks, curM, prevM } = useMemo(() => {
    const today = kstToday();
    const dow = today.getUTCDay();              // 0 일 … 4 목 … 6 토
    const diff = (dow - 4 + 7) % 7;             // 직전(또는 당일) 목요일까지의 일수
    const baseThu = addDays(today, -diff);
    const END = addDays(baseThu, weekOffset * 7);
    const START = addDays(END, -6);
    // 금주(0) + D-1~D-4주전 윈도우
    const wk = [];
    for (let k = 0; k < 5; k++) {
      const e = addDays(END, -7 * k);
      const s = addDays(e, -6);
      wk.push({ s: ymd(s), e: ymd(e) });
    }
    // 당월/전월(동일날짜 기준) — END 기준
    const y = END.getUTCFullYear(), m = END.getUTCMonth(), day = END.getUTCDate();
    const curStart = new Date(Date.UTC(y, m, 1));
    const curEnd = END;
    const prevStart = new Date(Date.UTC(y, m - 1, 1));
    const prevMonthLastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const prevEnd = new Date(Date.UTC(y, m - 1, Math.min(day, prevMonthLastDay)));
    return {
      start: START, end: END, weeks: wk,
      curM: { s: ymd(curStart), e: ymd(curEnd) },
      prevM: { s: ymd(prevStart), e: ymd(prevEnd) },
    };
  }, [weekOffset]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    // 로드 범위: (금주-4주 시작)과 전월 1일 중 더 이른 날 ~ 금주 목
    const rangeStartStr = weeks[4].s < prevM.s ? weeks[4].s : prevM.s;
    const gte = `${rangeStartStr}T00:00:00+09:00`;
    const lte = `${ymd(end)}T23:59:59+09:00`;
    const acc = [];
    let from = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { data, error } = await supabase.from('sales')
        .select('store_name, branch_name, price, quantity, payment, sold_at')
        .neq('payment', '구매이력')
        .gte('sold_at', gte).lte('sold_at', lte)
        .order('id').range(from, from + 999);
      if (error) { toast('조회 실패: ' + error.message, 'err'); break; }
      acc.push(...(data || []));
      if (!data || data.length < 1000) break;
      from += 1000;
    }
    setRows(acc);
    setLoading(false);
  }, [weeks, prevM, end]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // 집계: buckets[chain][branch] = { w:[5], cur, prev }
  const { chains, grand } = useMemo(() => {
    const mkCell = () => ({ w: [0, 0, 0, 0, 0], cur: 0, prev: 0 });
    const map = {}; // chain -> { branches: {branch: cell}, total: cell }
    for (const r of rows) {
      const amt = (Number(r.price) || 0) * (Number(r.quantity) || 0);
      if (!amt) continue;
      const chain = r.store_name || '(미지정)';
      const branch = r.branch_name || '(미지정)';
      const d = saleKstDate(r.sold_at);
      if (!map[chain]) map[chain] = { branches: {}, total: mkCell() };
      if (!map[chain].branches[branch]) map[chain].branches[branch] = mkCell();
      const cell = map[chain].branches[branch];
      const ct = map[chain].total;
      for (let k = 0; k < 5; k++) {
        if (d >= weeks[k].s && d <= weeks[k].e) { cell.w[k] += amt; ct.w[k] += amt; }
      }
      if (d >= curM.s && d <= curM.e) { cell.cur += amt; ct.cur += amt; }
      if (d >= prevM.s && d <= prevM.e) { cell.prev += amt; ct.prev += amt; }
    }
    // 집계 대상: 정식 백화점 7개 체인만, 원본 순서대로. 지점: STORE_MAP 순 우선.
    const orderedChains = REPORT_CHAINS.filter(c => map[c]);
    const grand = mkCell();
    const chains = orderedChains.map(chain => {
      const { branches, total } = map[chain];
      const known = STORE_MAP[chain] || [];
      const bNames = [
        ...known.filter(b => branches[b]),
        ...Object.keys(branches).filter(b => !known.includes(b)),
      ];
      for (let k = 0; k < 5; k++) grand.w[k] += total.w[k];
      grand.cur += total.cur; grand.prev += total.prev;
      return { chain, total, branches: bNames.map(b => ({ name: b, cell: branches[b] })) };
    });
    return { chains, grand };
  }, [rows, weeks, curM, prevM]);

  const growth = (cur, prev) => {
    if (!prev) return null;
    return (cur - prev) / prev;
  };
  const GrowthCell = ({ cur, prev, tdStyle }) => {
    const g = growth(cur, prev);
    if (g === null) return <td className="r" style={{ color: 'var(--text3)', ...tdStyle }}>-</td>;
    const pos = g >= 0;
    return <td className="r" style={{ color: pos ? '#2e7d32' : 'var(--danger)', fontWeight: 700, ...tdStyle }}>
      {pos ? '+' : ''}{(g * 100).toFixed(1)}%
    </td>;
  };

  const periodLabel = `${mmdd(ymd(start))}~${mmdd(ymd(end))}`;
  const hCell = { fontSize: 12, fontWeight: 700, color: 'var(--text2)', padding: '8px 14px', background: 'var(--bg3, #eef1f6)', borderBottom: '1px solid var(--border)' };
  const hCellR = { ...hCell, textAlign: 'right' };
  const subRange = { display: 'block', fontSize: 10, fontWeight: 500, color: 'var(--text3)', fontFamily: 'var(--mono)', marginTop: 2 };
  const rangeOf = (s, e) => `${mmdd(s)}~${mmdd(e)}`;
  const COLS = [
    { l: '당월', r: rangeOf(curM.s, curM.e) },
    { l: '전월', r: rangeOf(prevM.s, prevM.e) },
    { l: '전월대비', r: '' },
    { l: '금주', r: rangeOf(weeks[0].s, weeks[0].e) },
    { l: 'D-1주전', r: rangeOf(weeks[1].s, weeks[1].e) },
    { l: 'D-2주전', r: rangeOf(weeks[2].s, weeks[2].e) },
    { l: 'D-3주전', r: rangeOf(weeks[3].s, weeks[3].e) },
    { l: 'D-4주전', r: rangeOf(weeks[4].s, weeks[4].e) },
  ];
  const BlockHeader = () => (
    <tr>
      <td style={hCell}>구분</td>
      {COLS.map(c => <td key={c.l} style={hCellR}>{c.l}{c.r && <span style={subRange}>{c.r}</span>}</td>)}
    </tr>
  );

  const Row = ({ label, cell, bold, indent, emphasis }) => {
    const bd = emphasis ? { borderTop: '2.5px solid var(--text)', borderBottom: '2.5px solid var(--text)' } : null;
    return (
      <tr style={{
        ...(bold ? { fontWeight: 700 } : null),
        ...(emphasis ? { background: 'var(--bg3, #eef1f6)' } : bold ? { background: 'var(--bg2, #f7f7f9)' } : null),
      }}>
        <td style={{ ...bd, paddingLeft: indent ? 24 : undefined, fontWeight: (bold || emphasis) ? 800 : 500, whiteSpace: 'nowrap' }}>{label}</td>
        <td className="r" style={{ ...bd }}>{won(cell.cur)}</td>
        <td className="r" style={{ ...bd, color: 'var(--text3)' }}>{won(cell.prev)}</td>
        <GrowthCell cur={cell.cur} prev={cell.prev} tdStyle={bd} />
        <td className="r" style={{ ...bd, fontWeight: 700 }}>{won(cell.w[0])}</td>
        <td className="r" style={{ ...bd, color: 'var(--text3)' }}>{won(cell.w[1])}</td>
        <td className="r" style={{ ...bd, color: 'var(--text3)' }}>{won(cell.w[2])}</td>
        <td className="r" style={{ ...bd, color: 'var(--text3)' }}>{won(cell.w[3])}</td>
        <td className="r" style={{ ...bd, color: 'var(--text3)' }}>{won(cell.w[4])}</td>
      </tr>
    );
  };

  const downloadExcel = async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('주간결산', { views: [{ showGridLines: false }] });
    // 원본 업무보고서 양식과 동일: 맑은 고딕 10 · 전체 테두리 · 회계형 #,##0 · 0.0% · 중앙정렬
    const FONT = { name: '맑은 고딕', size: 10 };
    const BORDER = { top: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' }, bottom: { style: 'thin' } };
    const ACC = '_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-';
    const PCT = '0.0%';
    const widths = [13.125, 12.625, 12.625, 8, 12.125, 12.125, 11.125, 11.125, 10.5];
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

    const rng = (s, e) => `${mmdd(s)}~${mmdd(e)}`;
    const hdr = (r) => {
      const labels = ['구분', `당월\n(${rng(curM.s, curM.e)})`, `전월\n(${rng(prevM.s, prevM.e)})`, '전월대비',
        `금주\n(${rng(weeks[0].s, weeks[0].e)})`, `D-1주전\n(${rng(weeks[1].s, weeks[1].e)})`,
        `D-2주전\n(${rng(weeks[2].s, weeks[2].e)})`, `D-3주전\n(${rng(weeks[3].s, weeks[3].e)})`,
        `D-4주전\n(${rng(weeks[4].s, weeks[4].e)})`];
      const row = ws.getRow(r); row.height = 30;
      labels.forEach((t, i) => {
        const c = row.getCell(i + 1);
        c.value = t; c.font = { ...FONT, bold: true };
        c.alignment = { horizontal: 'center', vertical: 'center', wrapText: true };
        c.border = BORDER;
      });
      return r + 1;
    };
    const dataRow = (r, label, cell, opt = {}) => {
      const { bold = false, indent = false } = opt;
      const row = ws.getRow(r); row.height = 17.25;
      const g = growth(cell.cur, cell.prev);
      const vals = [(indent ? '   ' : '') + label, cell.cur, cell.prev, (g === null ? '-' : g),
        cell.w[0], cell.w[1], cell.w[2], cell.w[3], cell.w[4]];
      vals.forEach((v, i) => {
        const c = row.getCell(i + 1);
        c.value = v; c.font = { ...FONT, bold }; c.border = BORDER;
        if (i === 0) c.alignment = { horizontal: 'left', vertical: 'center' };
        else if (i === 3) { c.numFmt = g === null ? 'General' : PCT; c.alignment = { horizontal: 'center', vertical: 'center' }; }
        else { c.numFmt = ACC; c.alignment = { horizontal: 'right', vertical: 'center' }; }
      });
      return r + 1;
    };
    const sectionRow = (r, text, size = 11) => {
      ws.getRow(r).getCell(1).value = text;
      ws.getRow(r).getCell(1).font = { ...FONT, bold: true, size };
      return r + 1;
    };

    let r = 1;
    r = sectionRow(r, `■ 결산 리포트(주간) ${periodLabel}`, 12);
    r += 1;
    r = sectionRow(r, '[ 전체 / 체인별 요약 ]');
    r = hdr(r);
    r = dataRow(r, '전체 합계', grand, { bold: true });
    for (const c of chains) r = dataRow(r, c.chain, c.total);
    r += 1;
    for (const c of chains) {
      r = sectionRow(r, `[ ${c.chain} ]`);
      r = hdr(r);
      r = dataRow(r, `${c.chain} 합계`, c.total, { bold: true });
      for (const b of c.branches) r = dataRow(r, b.name, b.cell, { indent: true });
      r += 1;
    }

    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `결산리포트_주간_${ymd(start)}~${ymd(end)}.xlsx`;
    a.click(); URL.revokeObjectURL(url);
  };

  return (
    <div className="card" style={{ padding: '16px 20px' }}>
      <div className="fbar" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button className="btn-ghost" onClick={() => setWeekOffset(o => o - 1)}>◀ 이전주</button>
        <div style={{ fontWeight: 800, fontSize: 16, minWidth: 150, textAlign: 'center' }}>
          {periodLabel}
          <span style={{ fontSize: 12, color: 'var(--text3)', marginLeft: 6 }}>
            ({ymd(start).slice(0, 4)}, 금~목)
          </span>
        </div>
        <button className="btn-ghost" disabled={weekOffset >= 0} onClick={() => setWeekOffset(o => Math.min(0, o + 1))}
          style={{ opacity: weekOffset >= 0 ? 0.4 : 1, cursor: weekOffset >= 0 ? 'not-allowed' : 'pointer' }}>다음주 ▶</button>
        <div className="fbar-right" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {weekOffset !== 0 && <button className="btn-ghost" onClick={() => setWeekOffset(0)}>최근주</button>}
          <button className="btn btn-p" onClick={downloadExcel} disabled={loading}>📥 엑셀 다운로드</button>
        </div>
      </div>

      {loading ? <div className="empty"><span className="spinner" /></div> : (
        <div className="twrap" style={{ marginTop: 12 }}>
          <table>
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}>구분</th>
                {COLS.map(c => <th key={c.l} className="r">{c.l}{c.r && <span style={subRange}>{c.r}</span>}</th>)}
              </tr>
            </thead>
            <tbody>
              {chains.length === 0
                ? <tr><td colSpan={9} className="empty">해당 기간 매출 데이터가 없습니다</td></tr>
                : (
                  <>
                    <Row label="전체 합계" cell={grand} emphasis />
                    {chains.map(c => <Row key={`sum-${c.chain}`} label={c.chain} cell={c.total} />)}
                    {chains.map(c => (
                      <React.Fragment key={`blk-${c.chain}`}>
                        <tr><td colSpan={9} style={{ height: 20, background: '#fff', border: 'none' }} /></tr>
                        <tr><td colSpan={9} style={{ background: 'var(--accent, #1565C0)', color: '#fff', fontWeight: 800, fontSize: 15, padding: '8px 12px', borderRadius: '6px 6px 0 0' }}>🏬 {c.chain}</td></tr>
                        <BlockHeader />
                        <Row label={`${c.chain} 합계`} cell={c.total} bold />
                        {c.branches.map(b => <Row key={`${c.chain}-${b.name}`} label={b.name} cell={b.cell} indent />)}
                      </React.Fragment>
                    ))}
                  </>
                )}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text3)', lineHeight: 1.7 }}>
        · 1주 = 금요일~목요일. 기본값은 가장 최근 완료주, [◀ 이전주/다음주 ▶]로 과거 주 조회.<br />
        · 매출 = 단가 × 수량, 구매이력 제외, 반품은 음수 반영. 당월·전월은 '동일 날짜(1일~금주 목요일)' 기준.<br />
        · 집계 대상: 정식 백화점 7개 체인(롯데·갤러리아·AK·현대·신세계·농협·대동). 그린푸드·특판은 제외(원본 업무보고서 기준).
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════
// 구매자분석 — 기간 내 매장매출을 회원(신규/재구매)·비회원으로 구분
//   · 분류: hq_sales_newrepeat RPC (회원 생애 최초 구매 1건=신규)
//   · 범위: 매출조회의 '매장매출'과 동일 (특판·강좌·테스트매장 제외, 그린푸드 포함)
// ════════════════════════════════════════════════════════════════
const CLR = { nw: '#2e7d32', rp: '#1565C0', gu: '#9e9e9e' };

function BuyerAnalysisReport() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const f = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const curYm = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;

  const [ym, setYm]             = useState(curYm);   // 선택 월 (YYYY-MM)
  const [rows, setRows]         = useState([]);      // 선택월: 일자×매장×결제×구분
  const [monthRows, setMonthRows] = useState([]);    // 5개월: 매장×월×구분 (추이/전월비교)
  const [trendMonths, setTrendMonths] = useState([]); // 추이 월축(YYYY-MM 5개)
  const [trendStore, setTrendStore] = useState('all'); // 추이 대상 매장(전체/개별)
  const [loading, setLoading]   = useState(false);
  const [searched, setSearched] = useState(false);
  const [applied, setApplied]   = useState({ from: '', to: '', prevYm: '' });
  const [show, setShow]         = useState({ nw: true, rp: false, gu: false }); // 건수 그래프 시리즈(단일 선택)
  const [showA, setShowA]       = useState({ nw: true, rp: false, gu: false }); // 매출액 그래프 시리즈(단일 선택)

  // 기간(from~to) RPC 전건 수집(1000행 제한 우회) + 매장매출만 필터
  const fetchRange = async (from, to) => {
    const PAGE = 1000;
    let all = [], start = 0;
    while (true) {
      const { data, error } = await supabase
        .rpc('hq_sales_newrepeat', { p_from: from, p_to: to })
        .range(start, start + PAGE - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      all.push(...data);
      if (data.length < PAGE) break;
      start += PAGE;
    }
    return all.filter(r =>
      !isTestStore(r.store_name) && !isSpecialSalesStore(r.store_name) && r.payment !== '강좌매출'
    );
  };

  // 월별(매장×월×구분) 집계 — 추이/전월비교용 (가벼움)
  const fetchMonthly = async (from, to) => {
    const PAGE = 1000;
    let all = [], start = 0;
    while (true) {
      const { data, error } = await supabase
        .rpc('hq_sales_newrepeat_monthly', { p_from: from, p_to: to })
        .range(start, start + PAGE - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      all.push(...data);
      if (data.length < PAGE) break;
      start += PAGE;
    }
    return all.filter(r => !isTestStore(r.store_name) && !isSpecialSalesStore(r.store_name));
  };

  const runSearch = useCallback(async (targetYm) => {
    const useYm = targetYm || ym;
    const [y, m] = useYm.split('-').map(Number);
    setLoading(true);
    try {
      // 선택월 포함 최근 5개월(YYYY-MM, 오래된→최신)
      const months = [4, 3, 2, 1, 0].map(off => { const d = new Date(y, m - 1 - off, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; });
      const fromAll = `${months[0]}-01`;
      const curFrom = `${y}-${pad(m)}-01`;
      const curTo   = `${y}-${pad(m)}-${pad(new Date(y, m, 0).getDate())}`;
      // 선택월 일자 상세 + 5개월 월별집계 병렬 조회
      const [curRows, mRows] = await Promise.all([
        fetchRange(curFrom, curTo),
        fetchMonthly(fromAll, curTo),
      ]);
      setRows(curRows);
      setMonthRows(mRows);
      setTrendMonths(months);
      setApplied({ from: curFrom, to: curTo, prevYm: months[months.length - 2] });
      setSearched(true);
    } catch (err) {
      toast('조회 실패: ' + (err.message || err), 'err');
    }
    setLoading(false);
  }, [ym]); // eslint-disable-line react-hooks/exhaustive-deps

  const shiftMonth = (delta) => {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    const nm = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    if (nm > curYm) return;
    setYm(nm); // 선택만 변경 — 결과는 '조회' 버튼으로
  };

  // 통합 집계
  const totals = useMemo(() => {
    let nw = 0, rp = 0, gu = 0;
    for (const r of rows) {
      const amt = Math.round(Number(r.amt) || 0);
      if (r.klass === 'new') nw += amt; else if (r.klass === 'guest') gu += amt; else rp += amt;
    }
    const member = nw + rp, total = member + gu;
    return { nw, rp, gu, member, total };
  }, [rows]);

  // 일자별 구매건수(nw/rp/gu)·매출액(nwA/rpA/guA) 집계 — 조회기간 전 일자 채움
  const emptyDay = (date) => ({ date, nw: 0, rp: 0, gu: 0, nwA: 0, rpA: 0, guA: 0 });
  const daily = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      const d = String(r.sold_at).slice(0, 10);
      if (!d) continue;
      const cnt = Number(r.cnt) || 0;
      const amt = Math.round(Number(r.amt) || 0);
      const g = m.get(d) || emptyDay(d);
      if (r.klass === 'new')        { g.nw += cnt; g.nwA += amt; }
      else if (r.klass === 'guest') { g.gu += cnt; g.guA += amt; }
      else                          { g.rp += cnt; g.rpA += amt; }
      m.set(d, g);
    }
    if (applied.from && applied.to) {
      const out = [];
      const end = applied.to;
      for (let dt = new Date(applied.from + 'T00:00:00'); f(dt) <= end; dt.setDate(dt.getDate() + 1)) {
        const key = f(dt);
        out.push(m.get(key) || emptyDay(key));
      }
      return out;
    }
    return Array.from(m.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [rows, applied]); // eslint-disable-line react-hooks/exhaustive-deps

  // 매장별 집계
  const byStore = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      const key = `${r.store_name || ''}|${r.branch_name || ''}`;
      const g = m.get(key) || { key, label: `${r.store_name || ''} ${r.branch_name || ''}`.trim() || '(미지정)', nw: 0, rp: 0, gu: 0 };
      const amt = Math.round(Number(r.amt) || 0);
      if (r.klass === 'new') g.nw += amt; else if (r.klass === 'guest') g.gu += amt; else g.rp += amt;
      m.set(key, g);
    }
    return Array.from(m.values())
      .map(g => ({ ...g, member: g.nw + g.rp, total: g.nw + g.rp + g.gu }))
      .sort((a, b) => b.total - a.total);
  }, [rows]);

  const pct = (part, whole) => (whole > 0 ? (part / whole * 100) : 0);
  const pctStr = (part, whole) => `${pct(part, whole).toFixed(1)}%`;

  // 재구매율 추이(선택 매장 반영) — 재구매건수 ÷ 회원건수(신규+재구매)
  const trend = useMemo(() => trendMonths.map(k => {
    let nw = 0, rp = 0;
    for (const r of monthRows) {
      if (r.ym !== k) continue;
      if (trendStore !== 'all' && `${r.store_name || ''}|${r.branch_name || ''}` !== trendStore) continue;
      const cnt = Number(r.cnt) || 0;
      if (r.klass === 'new') nw += cnt; else if (r.klass !== 'guest') rp += cnt;
    }
    const member = nw + rp;
    return { ym: k, nw, rp, member, rate: member > 0 ? rp / member * 100 : 0 };
  }), [monthRows, trendMonths, trendStore]);
  // 추이 매장 선택 옵션(5개월 내 등장 매장)
  const trendStores = useMemo(() => {
    const m = new Map();
    for (const r of monthRows) {
      const key = `${r.store_name || ''}|${r.branch_name || ''}`;
      if (!m.has(key)) m.set(key, `${r.store_name || ''} ${r.branch_name || ''}`.trim() || '(미지정)');
    }
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1], 'ko'));
  }, [monthRows]);
  const maxRate = Math.max(1, ...trend.map(t => t.rate)); // 추이 그래프 스케일

  // 그래프에 표시할 시리즈 (토글)
  const selKeys = ['nw', 'rp', 'gu'].filter(k => show[k]);
  const daySum = (d) => selKeys.reduce((s, k) => s + d[k], 0);
  const maxCount = useMemo(() => Math.max(1, ...daily.map(daySum)), [daily, show]); // eslint-disable-line react-hooks/exhaustive-deps
  // 매출액 그래프 시리즈
  const selKeysA = ['nw', 'rp', 'gu'].filter(k => showA[k]);
  const daySumA = (d) => selKeysA.reduce((s, k) => s + d[k + 'A'], 0);
  const maxAmt = useMemo(() => Math.max(1, ...daily.map(daySumA)), [daily, showA]); // eslint-disable-line react-hooks/exhaustive-deps
  const CHART_H = 180;

  const labelOf = (k) => (k === 'nw' ? '신규' : k === 'rp' ? '재구매' : '비회원');
  // 좁은 막대 위 축약 표기 (만/억)
  const wonShort = (v) => {
    if (!v) return '';
    if (v >= 100000000) return `${(v / 100000000).toFixed(v >= 1000000000 ? 0 : 1)}억`;
    if (v >= 10000) return `${Math.round(v / 10000).toLocaleString()}만`;
    return v.toLocaleString();
  };

  // 전월 매장별 집계(증감 비교용) — 월별집계(monthRows)의 전월분
  const prevMap = useMemo(() => {
    const m = new Map();
    for (const r of monthRows) {
      if (r.ym !== applied.prevYm) continue;
      const key = `${r.store_name || ''}|${r.branch_name || ''}`;
      const g = m.get(key) || { nw: 0, rp: 0, gu: 0 };
      const amt = Math.round(Number(r.amt) || 0);
      if (r.klass === 'new') g.nw += amt; else if (r.klass === 'guest') g.gu += amt; else g.rp += amt;
      m.set(key, g);
    }
    for (const g of m.values()) { g.member = g.nw + g.rp; g.total = g.nw + g.rp + g.gu; }
    return m;
  }, [monthRows, applied]);
  const prevTotals = useMemo(() => {
    let nw = 0, rp = 0, gu = 0;
    for (const r of monthRows) {
      if (r.ym !== applied.prevYm) continue;
      const amt = Math.round(Number(r.amt) || 0);
      if (r.klass === 'new') nw += amt; else if (r.klass === 'guest') gu += amt; else rp += amt;
    }
    return { nw, rp, gu, member: nw + rp, total: nw + rp + gu };
  }, [monthRows, applied]);
  const EMPTY_PREV = { nw: 0, rp: 0, gu: 0, member: 0, total: 0 };

  // 전월대비 증감 표기
  const Delta = ({ cur, prev }) => {
    const d = cur - prev;
    if (!d) return <span style={{ color: 'var(--text3)' }}>±0</span>;
    const up = d > 0;
    return (
      <span title={`전월대비 ${up ? '+' : '-'}${won(Math.abs(d))}원`}
        style={{ color: up ? '#2e7d32' : '#c62828', fontFamily: 'var(--mono)', whiteSpace: 'nowrap' }}>
        {up ? '▲' : '▼'}{wonShort(Math.abs(d))}
      </span>
    );
  };

  return (
    <div>
      {/* 월 선택 */}
      <div className="card">
        <div className="card-label">📅 월 선택</div>
        <div className="fbar" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button className="btn-ghost" onClick={() => shiftMonth(-1)} disabled={loading}>◀ 이전달</button>
          <input type="month" className="fsel" value={ym} max={curYm}
            onChange={e => { if (e.target.value) setYm(e.target.value); }} style={{ maxWidth: 170 }} />
          <button className="btn-ghost" onClick={() => shiftMonth(1)} disabled={loading || ym >= curYm}>다음달 ▶</button>
          <button className="btn btn-p" onClick={() => runSearch()} disabled={loading} style={{ minWidth: 90 }}>
            {loading ? <span className="spinner" /> : '🔍 조회'}
          </button>
        </div>
      </div>

      {!searched ? (
        <div className="card"><div className="empty" style={{ padding: '32px 0' }}>월을 선택하고 조회하세요</div></div>
      ) : rows.length === 0 ? (
        <div className="card"><div className="empty" style={{ padding: '32px 0' }}>해당 기간 매장매출이 없습니다</div></div>
      ) : (
        <>
          {/* 월별 재구매율 추이 (최근 3개월) */}
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
              <div className="card-label" style={{ padding: 0 }}>📈 월별 재구매율 추이</div>
              <span style={{ fontSize: 11, color: 'var(--text3)' }}>세로 = 재구매율 · 가로 = 월 (최근 5개월)</span>
              <select className="fsel" value={trendStore} onChange={e => setTrendStore(e.target.value)}
                style={{ height: 32, marginLeft: 'auto', maxWidth: 240 }} title="매장 선택">
                <option value="all">전체매장</option>
                {trendStores.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: 28, paddingTop: 8, minWidth: 'min-content' }}>
                {trend.map(t => {
                  const h = Math.round(t.rate / (maxRate * 1.15) * 150);
                  return (
                    <div key={t.ym} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
                      <div style={{ fontSize: 15, fontWeight: 700, color: CLR.rp, fontFamily: 'var(--mono)' }}>{t.rate.toFixed(1)}%</div>
                      <div style={{ width: 52, height: 150, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                        <div style={{ height: `${h}px`, background: CLR.rp, borderRadius: '4px 4px 0 0', minHeight: t.rate > 0 ? 3 : 0 }}
                          title={`재구매 ${t.rp.toLocaleString()}건 / 회원 ${t.member.toLocaleString()}건`} />
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>{Number(t.ym.slice(5))}월</div>
                      <div style={{ fontSize: 9, color: 'var(--text3)' }}>{t.ym.slice(0, 4)}</div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 6 }}>· 재구매율 = 재구매건수 ÷ 회원건수(신규+재구매)</div>
          </div>

          {/* 통합 요약 */}
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 4, flexWrap: 'wrap' }}>
              <div className="card-label" style={{ padding: 0 }}>🏬 전체매장 통합</div>
              <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)' }}>{applied.from} ~ {applied.to}</span>
              <span style={{ marginLeft: 'auto', fontFamily: 'var(--mono)', fontWeight: 700, fontSize: 18 }}>총 {won(totals.total)}원</span>
            </div>
            {/* 100% 비율 바 */}
            <div style={{ display: 'flex', height: 22, borderRadius: 6, overflow: 'hidden', margin: '10px 0 12px', border: '1px solid var(--border)' }}>
              <div style={{ width: `${pct(totals.nw, totals.total)}%`, background: CLR.nw }} title={`신규 ${pctStr(totals.nw, totals.total)}`} />
              <div style={{ width: `${pct(totals.rp, totals.total)}%`, background: CLR.rp }} title={`재구매 ${pctStr(totals.rp, totals.total)}`} />
              <div style={{ width: `${pct(totals.gu, totals.total)}%`, background: CLR.gu }} title={`비회원 ${pctStr(totals.gu, totals.total)}`} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 10 }}>
              {/* 회원매출 — 신규 / 재구매 */}
              <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '12px 14px', background: '#fafafa' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)' }}>🧑‍🤝‍🧑 회원매출</span>
                  <span style={{ fontSize: 18, fontWeight: 700, fontFamily: 'var(--mono)' }}>{won(totals.member)}원</span>
                  <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)' }}>전체 {pctStr(totals.member, totals.total)}</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div style={{ background: '#fff', border: `1px solid ${CLR.nw}44`, borderRadius: 'var(--radius)', padding: '10px 12px' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: CLR.nw, marginBottom: 4 }}>🆕 신규</div>
                    <div style={{ fontSize: 16, fontWeight: 700, fontFamily: 'var(--mono)', color: CLR.nw }}>{won(totals.nw)}원</div>
                    <div style={{ fontSize: 10.5, color: 'var(--text3)', marginTop: 2, fontFamily: 'var(--mono)' }}>전체 {pctStr(totals.nw, totals.total)} · 회원 중 {pctStr(totals.nw, totals.member)}</div>
                  </div>
                  <div style={{ background: '#fff', border: `1px solid ${CLR.rp}44`, borderRadius: 'var(--radius)', padding: '10px 12px' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: CLR.rp, marginBottom: 4 }}>🔁 재구매</div>
                    <div style={{ fontSize: 16, fontWeight: 700, fontFamily: 'var(--mono)', color: CLR.rp }}>{won(totals.rp)}원</div>
                    <div style={{ fontSize: 10.5, color: 'var(--text3)', marginTop: 2, fontFamily: 'var(--mono)' }}>전체 {pctStr(totals.rp, totals.total)} · 회원 중 {pctStr(totals.rp, totals.member)}</div>
                  </div>
                </div>
              </div>
              {/* 비회원매출 */}
              <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: '12px 14px', background: '#fafafa', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>👤 비회원매출</div>
                <div style={{ fontSize: 20, fontWeight: 700, fontFamily: 'var(--mono)', color: 'var(--text)' }}>{won(totals.gu)}원</div>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2, fontFamily: 'var(--mono)' }}>전체 {pctStr(totals.gu, totals.total)}</div>
              </div>
            </div>
          </div>

          {/* 일자별 구매건수 그래프 */}
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12, gap: 10, flexWrap: 'wrap' }}>
              <div className="card-label" style={{ padding: 0 }}>📊 일자별 구매건수</div>
              <span style={{ fontSize: 11, color: 'var(--text3)' }}>세로 = 구매건수 · 가로 = 일자</span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                {[{ k: 'nw', label: '🆕 신규', c: CLR.nw }, { k: 'rp', label: '🔁 재구매', c: CLR.rp }, { k: 'gu', label: '👤 비회원', c: CLR.gu }].map(s => (
                  <button key={s.k} type="button" onClick={() => setShow({ nw: false, rp: false, gu: false, [s.k]: true })}
                    style={{ height: 30, padding: '0 12px', borderRadius: 'var(--radius)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                      border: `2px solid ${show[s.k] ? s.c : 'var(--border)'}`, background: show[s.k] ? s.c : '#fff', color: show[s.k] ? '#fff' : 'var(--text3)' }}>
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            {selKeys.length === 0 ? (
              <div className="empty" style={{ padding: '24px 0' }}>표시할 항목(신규/재구매/비회원)을 선택하세요</div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 2, alignItems: 'flex-end', overflowX: 'auto', paddingBottom: 6 }}>
                  {daily.map(d => {
                    const sum = daySum(d);
                    const seg = (k, bg) => (show[k] && d[k] > 0)
                      ? <div key={k} style={{ height: `${Math.round(d[k] / maxCount * CHART_H)}px`, background: bg, minHeight: 2 }} title={`${d.date} · ${labelOf(k)} ${d[k]}건`} />
                      : null;
                    const dd = Number(d.date.slice(8, 10));
                    const xLabel = dd === 1 ? `${Number(d.date.slice(5, 7))}/1` : dd;
                    const dow = new Date(d.date + 'T00:00:00').getDay(); // 0=일,6=토
                    const weekend = dow === 0 || dow === 6;
                    return (
                      <div key={d.date} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, minWidth: 14, flex: '1 0 14px' }}>
                        <div style={{ fontSize: 9, fontFamily: 'var(--mono)', color: 'var(--text3)', height: 11 }}>{sum > 0 ? sum : ''}</div>
                        <div style={{ width: '100%', maxWidth: 24, height: CHART_H, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', borderRadius: 3, overflow: 'hidden', background: '#f4f4f4' }} title={`${d.date} · 합 ${sum}건`}>
                          {seg('nw', CLR.nw)}
                          {seg('rp', CLR.rp)}
                          {seg('gu', CLR.gu)}
                        </div>
                        <div style={{ fontSize: 9, color: weekend ? 'var(--danger)' : dd === 1 ? 'var(--accent)' : 'var(--text3)', fontWeight: (weekend || dd === 1) ? 700 : 400, whiteSpace: 'nowrap' }}>{xLabel}</div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 8 }}>
                  선택 항목 합계: <b style={{ fontFamily: 'var(--mono)' }}>{daily.reduce((s, d) => s + daySum(d), 0).toLocaleString()}</b>건
                  {' '}({selKeys.map(labelOf).join(' + ')})
                </div>
              </>
            )}
          </div>

          {/* 일자별 매출액 그래프 */}
          <div className="card">
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12, gap: 10, flexWrap: 'wrap' }}>
              <div className="card-label" style={{ padding: 0 }}>📊 일자별 매출액</div>
              <span style={{ fontSize: 11, color: 'var(--text3)' }}>세로 = 매출액 · 가로 = 일자</span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                {[{ k: 'nw', label: '🆕 신규', c: CLR.nw }, { k: 'rp', label: '🔁 재구매', c: CLR.rp }, { k: 'gu', label: '👤 비회원', c: CLR.gu }].map(s => (
                  <button key={s.k} type="button" onClick={() => setShowA({ nw: false, rp: false, gu: false, [s.k]: true })}
                    style={{ height: 30, padding: '0 12px', borderRadius: 'var(--radius)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                      border: `2px solid ${showA[s.k] ? s.c : 'var(--border)'}`, background: showA[s.k] ? s.c : '#fff', color: showA[s.k] ? '#fff' : 'var(--text3)' }}>
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            {selKeysA.length === 0 ? (
              <div className="empty" style={{ padding: '24px 0' }}>표시할 항목(신규/재구매/비회원)을 선택하세요</div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 2, alignItems: 'flex-end', overflowX: 'auto', paddingBottom: 6 }}>
                  {daily.map(d => {
                    const sum = daySumA(d);
                    const seg = (k, bg) => (showA[k] && d[k + 'A'] > 0)
                      ? <div key={k} style={{ height: `${Math.round(d[k + 'A'] / maxAmt * CHART_H)}px`, background: bg, minHeight: 2 }} title={`${d.date} · ${labelOf(k)} ${won(d[k + 'A'])}원`} />
                      : null;
                    const dd = Number(d.date.slice(8, 10));
                    const xLabel = dd === 1 ? `${Number(d.date.slice(5, 7))}/1` : dd;
                    const dow = new Date(d.date + 'T00:00:00').getDay();
                    const weekend = dow === 0 || dow === 6;
                    return (
                      <div key={d.date} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, minWidth: 18, flex: '1 0 18px' }}>
                        <div style={{ fontSize: 9, fontFamily: 'var(--mono)', color: 'var(--text3)', height: 11, whiteSpace: 'nowrap' }}>{sum > 0 ? wonShort(sum) : ''}</div>
                        <div style={{ width: '100%', maxWidth: 24, height: CHART_H, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', borderRadius: 3, overflow: 'hidden', background: '#f4f4f4' }} title={`${d.date} · 합 ${won(sum)}원`}>
                          {seg('nw', CLR.nw)}
                          {seg('rp', CLR.rp)}
                          {seg('gu', CLR.gu)}
                        </div>
                        <div style={{ fontSize: 9, color: weekend ? 'var(--danger)' : dd === 1 ? 'var(--accent)' : 'var(--text3)', fontWeight: (weekend || dd === 1) ? 700 : 400, whiteSpace: 'nowrap' }}>{xLabel}</div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 8 }}>
                  선택 항목 합계: <b style={{ fontFamily: 'var(--mono)' }}>{won(daily.reduce((s, d) => s + daySumA(d), 0))}</b>원
                  {' '}({selKeysA.map(labelOf).join(' + ')})
                </div>
              </>
            )}
          </div>

          {/* 매장별 */}
          <div className="card" style={{ padding: 0 }}>
            <div className="card-label" style={{ padding: '16px 20px 8px' }}>🏬 매장별 회원/비회원 매출 ({byStore.length}곳) <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text3)' }}>· 금액 아래 전월({applied.prevYm}) 대비 증감</span></div>
            <div className="twrap">
              <table>
                <thead>
                  <tr>
                    <th rowSpan={2}>매장 / 지점</th>
                    <th className="r" colSpan={3} style={{ textAlign: 'center' }}>🧑‍🤝‍🧑 회원매출</th>
                    <th className="r" rowSpan={2} style={{ color: CLR.gu }}>👤 비회원</th>
                    <th className="r" rowSpan={2}>총매출</th>
                    <th rowSpan={2} style={{ width: 160 }}>구성비</th>
                  </tr>
                  <tr>
                    <th className="r" style={{ color: CLR.nw }}>🆕 신규</th>
                    <th className="r" style={{ color: CLR.rp }}>🔁 재구매</th>
                    <th className="r">합계</th>
                  </tr>
                </thead>
                <tbody>
                  {byStore.map(g => {
                    const pv = prevMap.get(g.key) || EMPTY_PREV;
                    return (
                    <tr key={g.key}>
                      <td style={{ fontWeight: 600 }}>{g.label}</td>
                      <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.nw }}>
                        {won(g.nw)}<div style={{ fontSize: 10, marginTop: 1 }}><Delta cur={g.nw} prev={pv.nw} /></div>
                      </td>
                      <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.rp }}>
                        {won(g.rp)}<div style={{ fontSize: 10, marginTop: 1 }}><Delta cur={g.rp} prev={pv.rp} /></div>
                      </td>
                      <td className="r" style={{ fontFamily: 'var(--mono)', fontWeight: 700 }}>
                        {won(g.member)}
                        <div style={{ fontSize: 10, marginTop: 1 }}>
                          <span style={{ color: 'var(--text3)' }}>{pctStr(g.member, g.total)}</span> <Delta cur={g.member} prev={pv.member} />
                        </div>
                      </td>
                      <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.gu }}>
                        {won(g.gu)}
                        <div style={{ fontSize: 10, marginTop: 1 }}>
                          <span style={{ color: 'var(--text3)' }}>{pctStr(g.gu, g.total)}</span> <Delta cur={g.gu} prev={pv.gu} />
                        </div>
                      </td>
                      <td className="r" style={{ fontFamily: 'var(--mono)', fontWeight: 700 }}>
                        {won(g.total)}<div style={{ fontSize: 10, marginTop: 1 }}><Delta cur={g.total} prev={pv.total} /></div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', height: 12, borderRadius: 3, overflow: 'hidden', border: '1px solid var(--border)' }}>
                          <div style={{ width: `${pct(g.nw, g.total)}%`, background: CLR.nw }} />
                          <div style={{ width: `${pct(g.rp, g.total)}%`, background: CLR.rp }} />
                          <div style={{ width: `${pct(g.gu, g.total)}%`, background: CLR.gu }} />
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                  <tr style={{ background: '#fafafa', fontWeight: 700 }}>
                    <td style={{ textAlign: 'right' }}>합계</td>
                    <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.nw }}>{won(totals.nw)}<div style={{ fontSize: 10, marginTop: 1 }}><Delta cur={totals.nw} prev={prevTotals.nw} /></div></td>
                    <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.rp }}>{won(totals.rp)}<div style={{ fontSize: 10, marginTop: 1 }}><Delta cur={totals.rp} prev={prevTotals.rp} /></div></td>
                    <td className="r" style={{ fontFamily: 'var(--mono)' }}>{won(totals.member)}<div style={{ fontSize: 10, marginTop: 1 }}><span style={{ color: 'var(--text3)' }}>{pctStr(totals.member, totals.total)}</span> <Delta cur={totals.member} prev={prevTotals.member} /></div></td>
                    <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.gu }}>{won(totals.gu)}<div style={{ fontSize: 10, marginTop: 1 }}><span style={{ color: 'var(--text3)' }}>{pctStr(totals.gu, totals.total)}</span> <Delta cur={totals.gu} prev={prevTotals.gu} /></div></td>
                    <td className="r" style={{ fontFamily: 'var(--mono)' }}>{won(totals.total)}<div style={{ fontSize: 10, marginTop: 1 }}><Delta cur={totals.total} prev={prevTotals.total} /></div></td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text3)', lineHeight: 1.7 }}>
            · 신규 = 각 회원의 생애 최초 구매 1건(전체 이력·과거 구매이력 포함 판정), 그 외 회원 구매는 재구매.<br />
            · 비회원 = 회원 연결 없는 판매. 매출 = 단가 × 수량, 구매이력 제외.<br />
            · 집계 범위는 매출조회의 '매장매출'과 동일 (특판·강좌·테스트매장 제외).
          </div>
        </>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════
// 상품분석 — 기간(월) 내 상품별 판매순위·재구매율·급증급감
//   · 판매집계: hq_product_sales_monthly (매장×월×상품 수량/매출, 선택월+전월)
//   · 재구매율: hq_product_repurchase (상품×구분 건수, 선택월)
//   · 범위: 매출조회 '매장매출'과 동일 (특판·강좌·테스트매장 제외, 그린푸드 포함)
// ════════════════════════════════════════════════════════════════
function ProductAnalysisReport() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const curYm = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;

  const [ym, setYm]         = useState(curYm);
  const [prodRows, setProdRows] = useState([]); // 매장×월×상품 (선택월+전월)
  const [repRows, setRepRows]   = useState([]); // 매장×상품×구분 (선택월)
  const [loading, setLoading]   = useState(false);
  const [searched, setSearched] = useState(false);
  const [applied, setApplied]   = useState({ curYm: '', prevYm: '', from: '', to: '' });
  const [rankBy, setRankBy]     = useState('amt'); // 'amt' | 'qty' — 판매순위 정렬 기준
  const [storeKey, setStoreKey] = useState('');    // 매장별 순위 대상
  const [minMember, setMinMember] = useState(10);  // 재구매율 순위 최소 회원건수
  const TOP = 30, TOP_SD = 10;

  // 좁은 셀 축약(만/억)
  const wonShort = (v) => {
    const a = Math.abs(v);
    if (a >= 100000000) return `${(v / 100000000).toFixed(a >= 1000000000 ? 0 : 1)}억`;
    if (a >= 10000) return `${Math.round(v / 10000).toLocaleString()}만`;
    return v.toLocaleString();
  };

  const pageRpc = async (fn, args, storeFilter) => {
    const PAGE = 1000;
    let all = [], start = 0;
    while (true) {
      const { data, error } = await supabase.rpc(fn, args).range(start, start + PAGE - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      all.push(...data);
      if (data.length < PAGE) break;
      start += PAGE;
    }
    return all.filter(r => !isTestStore(r.store_name) && !isSpecialSalesStore(r.store_name) && (!storeFilter || storeFilter(r)));
  };

  const runSearch = useCallback(async (targetYm) => {
    const useYm = targetYm || ym;
    const [y, m] = useYm.split('-').map(Number);
    setLoading(true);
    try {
      const curFrom = `${y}-${pad(m)}-01`;
      const curTo   = `${y}-${pad(m)}-${pad(new Date(y, m, 0).getDate())}`;
      const pd = new Date(y, m - 2, 1); // 전월 1일
      const prevFrom = `${pd.getFullYear()}-${pad(pd.getMonth() + 1)}-01`;
      const curYmStr = `${y}-${pad(m)}`;
      const prevYmStr = `${pd.getFullYear()}-${pad(pd.getMonth() + 1)}`;
      const [pRows, rRows] = await Promise.all([
        pageRpc('hq_product_sales_monthly', { p_from: prevFrom, p_to: curTo }),
        pageRpc('hq_product_repurchase', { p_from: curFrom, p_to: curTo }),
      ]);
      setProdRows(pRows);
      setRepRows(rRows);
      setApplied({ curYm: curYmStr, prevYm: prevYmStr, from: curFrom, to: curTo });
      setSearched(true);
    } catch (err) {
      toast('조회 실패: ' + (err.message || err), 'err');
    }
    setLoading(false);
  }, [ym]); // eslint-disable-line react-hooks/exhaustive-deps

  const shiftMonth = (delta) => {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    const nm = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    if (nm > curYm) return;
    setYm(nm);
  };

  // 상품별 집계(선택월 cur / 전월 prev) — prodRows 전체(두 달)
  const prodAgg = useMemo(() => {
    const m = new Map();
    for (const r of prodRows) {
      const key = String(r.product_id);
      const g = m.get(key) || { key, name: r.product_name || '(상품명 없음)', curQty: 0, curAmt: 0, prevQty: 0, prevAmt: 0 };
      const qty = Number(r.qty) || 0, amt = Math.round(Number(r.amt) || 0);
      if (r.ym === applied.curYm)      { g.curQty += qty; g.curAmt += amt; }
      else if (r.ym === applied.prevYm) { g.prevQty += qty; g.prevAmt += amt; }
      m.set(key, g);
    }
    return Array.from(m.values());
  }, [prodRows, applied]);

  // 매장 옵션
  const storeOptions = useMemo(() => {
    const m = new Map();
    for (const r of prodRows) {
      const key = `${r.store_name || ''}|${r.branch_name || ''}`;
      if (!m.has(key)) m.set(key, `${r.store_name || ''} ${r.branch_name || ''}`.trim() || '(미지정)');
    }
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1], 'ko'));
  }, [prodRows]);
  useEffect(() => {
    if (storeOptions.length && !storeOptions.some(o => o[0] === storeKey)) setStoreKey(storeOptions[0][0]);
  }, [storeOptions]); // eslint-disable-line react-hooks/exhaustive-deps

  // 선택 매장 상품별 집계
  const storeAgg = useMemo(() => {
    const m = new Map();
    for (const r of prodRows) {
      if (`${r.store_name || ''}|${r.branch_name || ''}` !== storeKey) continue;
      const key = String(r.product_id);
      const g = m.get(key) || { key, name: r.product_name || '(상품명 없음)', curQty: 0, curAmt: 0, prevQty: 0, prevAmt: 0 };
      const qty = Number(r.qty) || 0, amt = Math.round(Number(r.amt) || 0);
      if (r.ym === applied.curYm)       { g.curQty += qty; g.curAmt += amt; }
      else if (r.ym === applied.prevYm) { g.prevQty += qty; g.prevAmt += amt; }
      m.set(key, g);
    }
    return Array.from(m.values());
  }, [prodRows, storeKey, applied]);

  // 재구매율(상품별)
  const repAgg = useMemo(() => {
    const m = new Map();
    for (const r of repRows) {
      const key = String(r.product_id);
      const g = m.get(key) || { key, name: r.product_name || '(상품명 없음)', nw: 0, rp: 0, gu: 0 };
      const cnt = Number(r.cnt) || 0;
      if (r.klass === 'new') g.nw += cnt; else if (r.klass === 'guest') g.gu += cnt; else g.rp += cnt;
      m.set(key, g);
    }
    return Array.from(m.values()).map(g => {
      const member = g.nw + g.rp;
      return { ...g, member, total: member + g.gu, rate: member > 0 ? g.rp / member * 100 : 0 };
    });
  }, [repRows]);

  const valOf = (g, kind) => (rankBy === 'amt' ? g[kind + 'Amt'] : g[kind + 'Qty']);
  const rankSort = (arr) => [...arr].filter(g => valOf(g, 'cur') > 0).sort((a, b) => valOf(b, 'cur') - valOf(a, 'cur'));
  const overallRank = useMemo(() => rankSort(prodAgg).slice(0, TOP), [prodAgg, rankBy]); // eslint-disable-line react-hooks/exhaustive-deps
  const storeRank   = useMemo(() => rankSort(storeAgg).slice(0, TOP), [storeAgg, rankBy]); // eslint-disable-line react-hooks/exhaustive-deps
  const repRank = useMemo(() => repAgg.filter(g => g.member >= minMember).sort((a, b) => b.rate - a.rate || b.member - a.member).slice(0, TOP), [repAgg, minMember]);

  // 급증/급감 (매출액 전월대비)
  const surge = useMemo(() => prodAgg.map(g => ({ ...g, d: g.curAmt - g.prevAmt }))
    .filter(g => g.d > 0 && g.curAmt > 0).sort((a, b) => b.d - a.d).slice(0, TOP_SD), [prodAgg]);
  const drop = useMemo(() => prodAgg.map(g => ({ ...g, d: g.curAmt - g.prevAmt }))
    .filter(g => g.d < 0 && g.prevAmt > 0).sort((a, b) => a.d - b.d).slice(0, TOP_SD), [prodAgg]);

  const DeltaV = ({ cur, prev, money }) => {
    const d = (cur || 0) - (prev || 0);
    if (!d) return <span style={{ color: 'var(--text3)' }}>±0</span>;
    const up = d > 0;
    return <span style={{ color: up ? '#2e7d32' : '#c62828', fontFamily: 'var(--mono)', whiteSpace: 'nowrap' }}>
      {up ? '▲' : '▼'}{money ? wonShort(Math.abs(d)) : Math.abs(d).toLocaleString()}
    </span>;
  };

  // 공통 판매순위 테이블
  const RankTable = ({ list }) => (
    <div className="twrap">
      <table>
        <thead>
          <tr>
            <th style={{ width: 44 }}>순위</th>
            <th style={{ textAlign: 'left' }}>상품명</th>
            <th className="r" style={{ background: rankBy === 'qty' ? 'rgba(21,101,192,0.08)' : undefined }}>수량</th>
            <th className="r" style={{ width: 70 }}>전월대비</th>
            <th className="r" style={{ background: rankBy === 'amt' ? 'rgba(21,101,192,0.08)' : undefined }}>매출액</th>
            <th className="r" style={{ width: 70 }}>전월대비</th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 ? (
            <tr><td colSpan={6} className="empty">판매 데이터가 없습니다</td></tr>
          ) : list.map((g, i) => (
            <tr key={g.key}>
              <td style={{ textAlign: 'center', fontWeight: 700, color: i < 3 ? 'var(--accent)' : 'var(--text3)', fontFamily: 'var(--mono)' }}>{i + 1}</td>
              <td style={{ fontWeight: 600 }}>{g.name}</td>
              <td className="r" style={{ fontFamily: 'var(--mono)', fontWeight: rankBy === 'qty' ? 700 : 500 }}>{g.curQty.toLocaleString()}</td>
              <td className="r" style={{ fontSize: 11 }}><DeltaV cur={g.curQty} prev={g.prevQty} /></td>
              <td className="r" style={{ fontFamily: 'var(--mono)', fontWeight: rankBy === 'amt' ? 700 : 500 }}>{won(g.curAmt)}</td>
              <td className="r" style={{ fontSize: 11 }}><DeltaV cur={g.curAmt} prev={g.prevAmt} money /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const SortToggle = () => (
    <div style={{ display: 'flex', gap: 6 }}>
      {[{ k: 'amt', label: '매출액순' }, { k: 'qty', label: '수량순' }].map(s => (
        <button key={s.k} type="button" onClick={() => setRankBy(s.k)}
          style={{ height: 30, padding: '0 12px', borderRadius: 'var(--radius)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
            border: `2px solid ${rankBy === s.k ? 'var(--accent)' : 'var(--border)'}`, background: rankBy === s.k ? 'var(--accent)' : '#fff', color: rankBy === s.k ? '#fff' : 'var(--text3)' }}>
          {s.label}
        </button>
      ))}
    </div>
  );

  return (
    <div>
      {/* 월 선택 */}
      <div className="card">
        <div className="card-label">📅 월 선택</div>
        <div className="fbar" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button className="btn-ghost" onClick={() => shiftMonth(-1)} disabled={loading}>◀ 이전달</button>
          <input type="month" className="fsel" value={ym} max={curYm}
            onChange={e => { if (e.target.value) setYm(e.target.value); }} style={{ maxWidth: 170 }} />
          <button className="btn-ghost" onClick={() => shiftMonth(1)} disabled={loading || ym >= curYm}>다음달 ▶</button>
          <button className="btn btn-p" onClick={() => runSearch()} disabled={loading} style={{ minWidth: 90 }}>
            {loading ? <span className="spinner" /> : '🔍 조회'}
          </button>
        </div>
      </div>

      {!searched ? (
        <div className="card"><div className="empty" style={{ padding: '32px 0' }}>월을 선택하고 조회하세요</div></div>
      ) : prodRows.length === 0 ? (
        <div className="card"><div className="empty" style={{ padding: '32px 0' }}>해당 기간 판매 데이터가 없습니다</div></div>
      ) : (
        <>
          {/* 전체매장 판매순위 */}
          <div className="card" style={{ padding: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '16px 20px 10px' }}>
              <div className="card-label" style={{ padding: 0 }}>🏆 전체매장 판매순위</div>
              <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)' }}>{applied.curYm} · 상위 {TOP}</span>
              <div style={{ marginLeft: 'auto' }}><SortToggle /></div>
            </div>
            <RankTable list={overallRank} />
          </div>

          {/* 매장별 판매순위 */}
          <div className="card" style={{ padding: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '16px 20px 10px' }}>
              <div className="card-label" style={{ padding: 0 }}>🏬 매장별 판매순위</div>
              <select className="fsel" value={storeKey} onChange={e => setStoreKey(e.target.value)}
                style={{ height: 32, maxWidth: 240 }} title="매장 선택">
                {storeOptions.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <span style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)' }}>상위 {TOP}</span>
              <div style={{ marginLeft: 'auto' }}><SortToggle /></div>
            </div>
            <RankTable list={storeRank} />
          </div>

          {/* 재구매율 순위 */}
          <div className="card" style={{ padding: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '16px 20px 10px' }}>
              <div className="card-label" style={{ padding: 0 }}>🔁 재구매율 순위</div>
              <span style={{ fontSize: 11, color: 'var(--text3)' }}>재구매건수 ÷ 회원건수 · {applied.curYm}</span>
              <label style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text3)', display: 'flex', alignItems: 'center', gap: 6 }}>
                최소 회원건수
                <select className="fsel" value={minMember} onChange={e => setMinMember(Number(e.target.value))} style={{ height: 30, width: 72 }}>
                  {[5, 10, 20, 30, 50].map(n => <option key={n} value={n}>{n}건</option>)}
                </select>
              </label>
            </div>
            <div className="twrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 44 }}>순위</th>
                    <th style={{ textAlign: 'left' }}>상품명</th>
                    <th className="r">회원건수</th>
                    <th className="r" style={{ color: CLR.rp }}>재구매</th>
                    <th className="r" style={{ color: CLR.nw }}>신규</th>
                    <th className="r" style={{ width: 150 }}>재구매율</th>
                  </tr>
                </thead>
                <tbody>
                  {repRank.length === 0 ? (
                    <tr><td colSpan={6} className="empty">최소 회원건수({minMember}건) 이상 상품이 없습니다</td></tr>
                  ) : repRank.map((g, i) => (
                    <tr key={g.key}>
                      <td style={{ textAlign: 'center', fontWeight: 700, color: i < 3 ? 'var(--accent)' : 'var(--text3)', fontFamily: 'var(--mono)' }}>{i + 1}</td>
                      <td style={{ fontWeight: 600 }}>{g.name}</td>
                      <td className="r" style={{ fontFamily: 'var(--mono)' }}>{g.member.toLocaleString()}</td>
                      <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.rp }}>{g.rp.toLocaleString()}</td>
                      <td className="r" style={{ fontFamily: 'var(--mono)', color: CLR.nw }}>{g.nw.toLocaleString()}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <div style={{ flex: 1, height: 10, background: '#eee', borderRadius: 3, overflow: 'hidden' }}>
                            <div style={{ width: `${g.rate}%`, height: '100%', background: CLR.rp }} />
                          </div>
                          <span style={{ fontFamily: 'var(--mono)', fontWeight: 700, color: CLR.rp, minWidth: 48, textAlign: 'right' }}>{g.rate.toFixed(1)}%</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* 판매 급증 / 급감 */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
            {[
              { title: '📈 판매 급증', data: surge, color: '#2e7d32' },
              { title: '📉 판매 급감', data: drop, color: '#c62828' },
            ].map(sec => (
              <div key={sec.title} className="card" style={{ padding: 0 }}>
                <div className="card-label" style={{ padding: '16px 20px 10px' }}>
                  {sec.title} <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text3)' }}>· 전월({applied.prevYm}) 대비 매출액</span>
                </div>
                <div className="twrap">
                  <table>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left' }}>상품명</th>
                        <th className="r">전월</th>
                        <th className="r">당월</th>
                        <th className="r">증감액</th>
                        <th className="r" style={{ width: 64 }}>증감률</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sec.data.length === 0 ? (
                        <tr><td colSpan={5} className="empty">해당 상품이 없습니다</td></tr>
                      ) : sec.data.map(g => {
                        const rate = g.prevAmt > 0 ? (g.d / g.prevAmt * 100) : null;
                        return (
                          <tr key={g.key}>
                            <td style={{ fontWeight: 600 }}>{g.name}</td>
                            <td className="r" style={{ fontFamily: 'var(--mono)', color: 'var(--text3)' }}>{won(g.prevAmt)}</td>
                            <td className="r" style={{ fontFamily: 'var(--mono)', fontWeight: 700 }}>{won(g.curAmt)}</td>
                            <td className="r" style={{ fontFamily: 'var(--mono)', fontWeight: 700, color: sec.color }}>{g.d > 0 ? '+' : '-'}{wonShort(Math.abs(g.d))}</td>
                            <td className="r" style={{ fontFamily: 'var(--mono)', color: sec.color, fontWeight: 700 }}>
                              {rate === null ? '신규' : `${rate > 0 ? '+' : ''}${rate.toFixed(0)}%`}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text3)', lineHeight: 1.7 }}>
            · 매출액 = 단가 × 수량(반품 음수 반영, 증정·시식 0). 수량 = 판매수량(증정·시식 제외, 반품 음수).<br />
            · 재구매율 = 재구매건수 ÷ 회원건수(신규+재구매), 생애 최초 구매 1건만 신규로 판정. 최소 회원건수 미만 상품은 제외.<br />
            · 급증·급감은 전월대비 매출액 증감 기준 상위 {TOP_SD}개. 집계 범위는 매출조회 '매장매출'과 동일(특판·강좌·테스트매장 제외).
          </div>
        </>
      )}
    </div>
  );
}
