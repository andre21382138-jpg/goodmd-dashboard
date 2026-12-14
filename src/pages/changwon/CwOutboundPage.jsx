import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { toast } from '../../lib/utils';
import ProductPicker from './ProductPicker';

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fmtDate = (s) => (s ? String(s).slice(0, 10).replace(/-/g, '.').slice(5) : '');

// 코드 정규화 — 공백 제거 + 숫자로 읽혀 ".0"이 붙은 경우 제거
const normCode = (v) => String(v ?? '').trim().replace(/\.0+$/, '');
// 접미사(_N) 제거한 기본 코드
const baseCode = (v) => normCode(v).split('_')[0].trim();
// YYYYMMDD(또는 2026-12-02 등) → YYYY-MM-DD
const parseYmd = (v) => {
  const s = String(v ?? '').trim().replace(/[^0-9]/g, '');
  if (s.length !== 8) return '';
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
};

export default function CwOutboundPage({ profile }) {
  const [tab, setTab]           = useState('manual'); // 'manual' | 'excel'
  const [products, setProducts] = useState([]);
  const [stores, setStores]     = useState([]);
  const [recent, setRecent]     = useState([]);
  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);

  const [date, setDate]         = useState(todayStr()); // 기록일(기본 오늘)
  const [pid, setPid]           = useState('');
  const [storeId, setStoreId]   = useState('');
  const [qty, setQty]           = useState('');
  const [bonus, setBonus]       = useState('');   // 증정(덤)
  const [disposal, setDisposal] = useState('');   // 폐기
  const [memo, setMemo]         = useState('');

  // ── 엑셀등록 상태 ──
  const [exFrom, setExFrom]     = useState(todayStr()); // 기간 시작(포함)
  const [exTo, setExTo]         = useState(todayStr()); // 기간 종료(포함) = 등록일자
  const [exBusy, setExBusy]     = useState(false);
  const [exParsed, setExParsed] = useState(null); // {rows, existingStores:Set, maxSort, sheetName, minDate, maxDate}
  const [umNames, setUmNames]   = useState({});   // 미등록 품목 상품명 편집값 {code: name}
  const exFileRef = useRef(null);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    const [{ data: prods }, { data: st }, { data: outs }] = await Promise.all([
      supabase.from('cw_products').select('id, erp_code, product_name').eq('active', true).order('sort_no'),
      supabase.from('cw_stores').select('id, name').eq('active', true).order('sort_no'),
      supabase.from('cw_outbound').select('id, qty, bonus, disposal, memo, entry_date, created_at, product:cw_products(product_name, erp_code), store:cw_stores(name)')
        .order('entry_date', { ascending: false }).order('created_at', { ascending: false }).limit(50),
    ]);
    setProducts(prods || []);
    setStores((st || []).slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko')));  // 매장 가나다순
    setRecent(outs || []);
    setLoading(false);
  }, []);
  useEffect(() => { fetchAll(); }, [fetchAll]);

  const save = async () => {
    if (saving) return;
    if (!pid) { toast('제품을 선택하세요', 'err'); return; }
    if (!storeId) { toast('매장을 선택하세요', 'err'); return; }
    const q = Number(qty) || 0, b = Number(bonus) || 0, d = Number(disposal) || 0;
    if (q + b + d <= 0) { toast('출고·증정·폐기 중 하나 이상 입력하세요', 'err'); return; }
    if (!date) { toast('날짜를 선택하세요', 'err'); return; }
    setSaving(true);
    const { error } = await supabase.from('cw_outbound').insert({
      product_id: Number(pid), store_id: Number(storeId), qty: q, bonus: b, disposal: d,
      memo: memo.trim() || null, entry_date: date, created_by: profile?.id || null,
    });
    setSaving(false);
    if (error) { toast('저장 실패: ' + error.message, 'err'); return; }
    toast('출고 등록 완료', 'ok');
    setPid(''); setQty(''); setBonus(''); setDisposal(''); setMemo('');
    fetchAll();
  };

  const remove = async (r) => {
    if (!window.confirm('이 출고 기록을 삭제하시겠습니까?')) return;
    const { error } = await supabase.from('cw_outbound').delete().eq('id', r.id);
    if (error) { toast('삭제 실패: ' + error.message, 'err'); return; }
    toast('삭제 완료', 'ok');
    fetchAll();
  };

  // 제품 매칭기 — erp_code / out_code (각각 정확 + 접미사 제거 기본코드)
  const buildMatcher = async () => {
    const { data: prods } = await supabase.from('cw_products')
      .select('id, erp_code, out_code, product_name').eq('active', true);
    const erpExact = new Map(), outExact = new Map(), erpBase = new Map(), outBase = new Map();
    for (const p of (prods || [])) {
      const erp = normCode(p.erp_code), out = normCode(p.out_code);
      if (erp) { if (!erpExact.has(erp)) erpExact.set(erp, p); const b = baseCode(erp); if (b && !erpBase.has(b)) erpBase.set(b, p); }
      if (out) { if (!outExact.has(out)) outExact.set(out, p); const b = baseCode(out); if (b && !outBase.has(b)) outBase.set(b, p); }
    }
    return (code) => {
      const b = baseCode(code);
      return erpExact.get(code) || outExact.get(code) || erpBase.get(code) || outBase.get(code)
        || erpBase.get(b) || outBase.get(b) || null;
    };
  };

  // ── 엑셀 파싱(미리보기) — '집계데이터' 시트, 상품코드 기준 매칭, 일자는 행별 ──
  const handleExcelFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setExBusy(true); setExParsed(null); setUmNames({});
    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', codepage: 949 });
      const norm = v => String(v ?? '').replace(/\s/g, '');
      const sheetName = wb.SheetNames.find(n => norm(n) === '집계데이터') || wb.SheetNames[0];
      const ws = wb.Sheets[sheetName];
      const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

      // 헤더 행 탐지 — '상품코드' 포함 행
      let hi = -1;
      for (let i = 0; i < Math.min(data.length, 15); i++) {
        if ((data[i] || []).some(c => norm(c) === '상품코드')) { hi = i; break; }
      }
      if (hi === -1) { toast("헤더(상품코드 컬럼)를 찾지 못했습니다 — '집계데이터' 시트가 맞는지 확인해주세요", 'err'); setExBusy(false); return; }
      const header = data[hi].map(norm);
      const col = (...names) => { for (const n of names) { const idx = header.findIndex(h => h === norm(n)); if (idx !== -1) return idx; } return -1; };
      const cDate  = col('일자', '날짜');
      const cStore = col('사업장명', '사업장');
      const cCode  = col('상품코드');
      const cName  = col('상품명', '품명');
      const cQty   = col('매입수량', '수량', '출고수량');
      if (cCode === -1 || cQty === -1) { toast('상품코드 또는 매입수량 컬럼을 찾지 못했습니다', 'err'); setExBusy(false); return; }
      if (cDate === -1) { toast('일자 컬럼을 찾지 못했습니다', 'err'); setExBusy(false); return; }

      // 유효 행 추출 (수량 0/빈칸·일자 없는 행 제외, 음수는 그대로 유지)
      const raw = [];
      for (let i = hi + 1; i < data.length; i++) {
        const r = data[i] || [];
        const dt    = parseYmd(r[cDate]);
        const store = cStore !== -1 ? String(r[cStore] ?? '').trim() : '';
        const code  = normCode(r[cCode]);
        const name  = cName !== -1 ? String(r[cName] ?? '').trim() : '';
        const q     = Number(r[cQty]);
        if (!dt || !code || !store) continue;
        if (!Number.isFinite(q) || q === 0) continue;
        raw.push({ date: dt, store, code, name, qty: q });
      }
      if (!raw.length) { toast('등록 가능한 데이터 행이 없습니다', 'err'); setExBusy(false); return; }

      const findP = await buildMatcher();

      // 기존 매장
      const { data: st } = await supabase.from('cw_stores').select('id, name, sort_no');
      const existingStores = new Set((st || []).map(s => String(s.name).trim()));
      const maxSort = Math.max(0, ...(st || []).map(s => s.sort_no || 0));

      const rows = raw.map(r => {
        const p = findP(r.code);
        return { ...r, product: p, matched: !!p };
      });
      const dates = rows.map(r => r.date).sort();
      setExParsed({ rows, existingStores, maxSort, sheetName, minDate: dates[0], maxDate: dates[dates.length - 1] });
      // 기간은 사용자가 먼저 고른 값 유지(덮어쓰지 않음)
    } catch (err) {
      toast('파일 처리 오류: ' + (err.message || err), 'err');
    } finally {
      setExBusy(false);
    }
  };

  // 제품 재매칭 (미등록 품목 등록 후 호출)
  const rematch = async () => {
    const findP = await buildMatcher();
    setExParsed(prev => prev
      ? { ...prev, rows: prev.rows.map(r => { const p = findP(r.code); return { ...r, product: p, matched: !!p }; }) }
      : prev);
  };

  // 미등록 품목 제품마스터 등록 (1건 또는 여러 건)
  const registerProducts = async (items) => {
    if (exBusy || !items.length) return;
    setExBusy(true);
    try {
      const { data: mx } = await supabase.from('cw_products').select('sort_no').order('sort_no', { ascending: false }).limit(1);
      let nextSort = ((mx && mx[0] && mx[0].sort_no) || 0) + 1;
      const payload = items.map(it => ({
        erp_code: it.code,
        product_name: ((umNames[it.code] ?? it.name) || '').trim() || it.code,
        sort_no: nextSort++,
      }));
      const { error } = await supabase.from('cw_products').insert(payload);
      if (error) { toast('제품 등록 실패: ' + error.message, 'err'); setExBusy(false); return; }
      toast(`${payload.length}개 제품 등록 완료 — 재매칭합니다`, 'ok');
      await rematch();
      fetchAll();
    } catch (err) {
      toast('제품 등록 오류: ' + (err.message || err), 'err');
    } finally {
      setExBusy(false);
    }
  };

  // 기간 필터 적용 결과(미리보기/커밋 공용)
  const exView = useMemo(() => {
    if (!exParsed) return null;
    const inRange = (d) => (!exFrom || d >= exFrom) && (!exTo || d <= exTo);
    const rows = exParsed.rows.filter(r => inRange(r.date));
    const matched = rows.filter(r => r.matched);
    const newStores = [...new Set(matched.map(r => r.store).filter(s => !exParsed.existingStores.has(s)))];
    const um = new Map();
    for (const r of rows) {
      if (r.matched) continue;
      const e = um.get(r.code) || { code: r.code, name: r.name, count: 0, qty: 0 };
      e.count += 1; e.qty += r.qty; um.set(r.code, e);
    }
    return {
      rows,
      matchedCount: matched.length,
      unmatchedCount: rows.length - matched.length,
      totalQty: rows.reduce((a, r) => a + r.qty, 0),
      excluded: exParsed.rows.length - rows.length,
      newStores,
      unmatchedList: [...um.values()],
    };
  }, [exParsed, exFrom, exTo]);

  // ── 엑셀 등록 커밋 ──
  const commitExcel = async () => {
    if (!exParsed || !exView || exBusy) return;
    if (!exTo) { toast('종료일(등록일자)을 선택하세요', 'err'); return; }
    const toInsert = exView.rows.filter(r => r.matched);
    if (!toInsert.length) { toast('기간 내 매칭된 행이 없습니다', 'err'); return; }
    if (!window.confirm(
      `${exFrom} ~ ${exTo} 기간의 매칭 ${toInsert.length}건을 모두 ${exTo}자 출고로 등록합니다.` +
      (exView.newStores.length ? `\n신규 매장 ${exView.newStores.length}곳이 생성됩니다.` : '') +
      (exView.unmatchedCount ? `\n미매칭 ${exView.unmatchedCount}건은 제외됩니다.` : '') +
      `\n\n※ 같은 데이터를 두 번 올리면 중복 등록되니 주의하세요.\n계속하시겠습니까?`
    )) return;

    setExBusy(true);
    try {
      // 1) 신규 매장 생성
      if (exView.newStores.length) {
        const payload = exView.newStores.map((name, i) => ({ name, sort_no: exParsed.maxSort + i + 1 }));
        const { error: se } = await supabase.from('cw_stores').upsert(payload, { onConflict: 'name', ignoreDuplicates: true });
        if (se) { toast('매장 생성 실패: ' + se.message, 'err'); setExBusy(false); return; }
      }
      // 2) 매장 id 재조회
      const { data: st } = await supabase.from('cw_stores').select('id, name');
      const storeMap = new Map((st || []).map(s => [String(s.name).trim(), s.id]));

      // 3) 출고 insert 구성 (entry_date = 종료일)
      const inserts = [];
      for (const r of toInsert) {
        const sid = storeMap.get(r.store);
        if (!sid) continue;
        inserts.push({
          product_id: r.product.id, store_id: sid,
          qty: r.qty, bonus: 0, disposal: 0,
          memo: null, entry_date: exTo, created_by: profile?.id || null,
        });
      }

      // 4) 배치 insert
      let ok = 0, fail = 0;
      const BATCH = 100;
      for (let i = 0; i < inserts.length; i += BATCH) {
        const slice = inserts.slice(i, i + BATCH);
        const { error } = await supabase.from('cw_outbound').insert(slice);
        if (error) fail += slice.length; else ok += slice.length;
      }
      toast(`출고 등록 완료 — 성공 ${ok}건${fail ? `, 실패 ${fail}건` : ''}`, fail ? 'err' : 'ok');
      setExParsed(null); setUmNames({});
      fetchAll();
    } catch (err) {
      toast('등록 오류: ' + (err.message || err), 'err');
    } finally {
      setExBusy(false);
    }
  };

  const num = (n) => (n || 0).toLocaleString();

  return (
    <div>
      <div className="tabs">
        <button className={`tab ${tab === 'manual' ? 'on' : ''}`} onClick={() => setTab('manual')}>출고등록</button>
        <button className={`tab ${tab === 'excel' ? 'on' : ''}`} onClick={() => setTab('excel')}>📑 엑셀등록</button>
      </div>

      {/* ── 출고등록 탭 ── */}
      {tab === 'manual' && (
        <div className="card">
          <div className="card-label">출고 등록</div>
          <div className="form-group">
            <label>날짜</label>
            <input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} style={{ maxWidth: 200 }} />
          </div>
          <div className="form-group">
            <label>제품 검색</label>
            <ProductPicker products={products} value={pid} onChange={(id) => setPid(id)} />
          </div>
          <div className="form-group">
            <label>매장 선택</label>
            <select className="input" value={storeId} onChange={e => setStoreId(e.target.value)}>
              <option value="">— 매장을 선택하세요 —</option>
              {stores.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div className="form-group" style={{ flex: '1 1 90px' }}>
              <label>출고 수량</label>
              <input className="input" type="number" value={qty} onChange={e => setQty(e.target.value)} placeholder="0" />
            </div>
            <div className="form-group" style={{ flex: '1 1 90px' }}>
              <label>증정</label>
              <input className="input" type="number" value={bonus} onChange={e => setBonus(e.target.value)} placeholder="0" />
            </div>
            <div className="form-group" style={{ flex: '1 1 90px' }}>
              <label>폐기</label>
              <input className="input" type="number" value={disposal} onChange={e => setDisposal(e.target.value)} placeholder="0" />
            </div>
          </div>
          <div className="form-group">
            <label>메모 (선택)</label>
            <input className="input" value={memo} onChange={e => setMemo(e.target.value)} placeholder="비고" />
          </div>
          <button className="btn btn-p" style={{ width: '100%', justifyContent: 'center', height: 42 }} onClick={save} disabled={saving}>
            {saving ? '저장 중…' : '📤 출고 등록'}
          </button>
        </div>
      )}

      {/* ── 엑셀등록 탭 ── */}
      {tab === 'excel' && (
        <div className="card">
          <div className="card-label">엑셀 일괄 출고 등록</div>
          <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 14, lineHeight: 1.6 }}>
            ① 먼저 <b>기간(시작일~종료일)</b>을 고르고 ② 납품 집계 엑셀의 <b>'집계데이터'</b> 시트를 업로드하세요.
            <b>상품코드</b>로 제품을 매칭하고, <b>사업장명</b>은 매장으로 자동 등록(없으면 생성), <b>매입수량</b>이 출고 수량으로 들어갑니다
            (음수는 반품으로 재고 복원). 기간 내 출고는 모두 <b>종료일자</b>로 등록됩니다.
          </div>

          {/* 1. 기간(날짜) 선택 — 먼저 */}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 14 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>시작일</label>
              <input className="input" type="date" value={exFrom} onChange={e => setExFrom(e.target.value)} style={{ maxWidth: 170 }} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>종료일 (= 등록일자)</label>
              <input className="input" type="date" value={exTo} onChange={e => setExTo(e.target.value)} style={{ maxWidth: 170 }} />
            </div>
          </div>

          {/* 2. 파일 선택 */}
          <input ref={exFileRef} type="file" accept=".xls,.xlsx" style={{ display: 'none' }} onChange={handleExcelFile} />
          <button className="btn btn-s" onClick={() => exFileRef.current?.click()} disabled={exBusy}>
            {exBusy ? '처리 중…' : '📂 엑셀 파일 선택 / 업로드'}
          </button>

          {exParsed && exView && (
            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                파일 전체 기간: <b>{exParsed.minDate}</b> ~ <b>{exParsed.maxDate}</b>
                <button className="btn btn-s" style={{ fontSize: 11, padding: '3px 8px' }}
                  onClick={() => { setExFrom(exParsed.minDate); setExTo(exParsed.maxDate); }}>이 기간으로 설정</button>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 13, marginBottom: 10 }}>
                <span className="badge">시트 {exParsed.sheetName}</span>
                <span className="badge" style={{ background: '#e8f5e9', color: '#2e7d32' }}>매칭 {num(exView.matchedCount)}건</span>
                {exView.unmatchedCount > 0 &&
                  <span className="badge" style={{ background: '#fdecea', color: 'var(--danger)' }}>미매칭 {num(exView.unmatchedCount)}건</span>}
                {exView.excluded > 0 &&
                  <span className="badge" style={{ background: 'var(--bg3)', color: 'var(--text2)' }}>기간외 제외 {num(exView.excluded)}건</span>}
                {exView.newStores.length > 0 &&
                  <span className="badge badge-store">신규매장 {exView.newStores.length}곳</span>}
                <span className="badge">합계수량 {num(exView.totalQty)}</span>
                {exTo && <span className="badge" style={{ background: '#eef4ff', color: '#1d4ed8' }}>등록일자 {exTo}</span>}
              </div>

              {exView.newStores.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 8 }}>
                  <b>신규 생성 매장:</b> {exView.newStores.join(', ')}
                </div>
              )}

              <div className="twrap" style={{ maxHeight: 340, overflow: 'auto', border: '1px solid var(--border2)', borderRadius: 8 }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 70 }}>일자</th>
                      <th style={{ width: 120 }}>매장(사업장)</th>
                      <th style={{ width: 110 }}>상품코드</th>
                      <th>매칭 제품</th>
                      <th className="r" style={{ width: 56 }}>수량</th>
                      <th style={{ width: 64 }}>상태</th>
                    </tr>
                  </thead>
                  <tbody>
                    {exView.rows.length === 0 ? (
                      <tr><td colSpan={6} className="empty">선택한 기간에 데이터가 없습니다</td></tr>
                    ) : exView.rows.map((r, i) => (
                      <tr key={i} style={!r.matched ? { background: '#fdecea' } : undefined}>
                        <td className="mono" style={{ fontSize: 12 }}>{fmtDate(r.date)}</td>
                        <td style={{ fontSize: 12 }}>{r.store}</td>
                        <td className="mono" style={{ fontSize: 12 }}>{r.code}</td>
                        <td style={{ fontSize: 12, fontWeight: 600 }}>
                          {r.matched ? r.product.product_name : <span style={{ color: 'var(--text3)' }}>{r.name || '-'}</span>}
                        </td>
                        <td className="r" style={{ color: r.qty < 0 ? 'var(--danger)' : 'var(--text)' }}>{num(r.qty)}</td>
                        <td>
                          {r.matched
                            ? <span style={{ color: '#2e7d32', fontSize: 12 }}>매칭</span>
                            : <span style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 700 }}>미매칭</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* 미등록(미매칭) 품목 → 제품마스터 등록 */}
              {exView.unmatchedList.length > 0 && (
                <div style={{ marginTop: 12, border: '1px solid var(--border2)', borderRadius: 8, padding: 12, background: '#fff8f6' }}>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8, color: 'var(--danger)' }}>
                    미등록 품목 {exView.unmatchedList.length}개 — 제품마스터에 없어 매칭 실패
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text2)', marginBottom: 10 }}>
                    아래 품목을 등록하면 자동 재매칭됩니다. 상품명은 수정 가능하며, 기초재고 0으로 생성됩니다.
                  </div>
                  {exView.unmatchedList.map(it => (
                    <div key={it.code} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                      <span className="mono" style={{ fontSize: 12, minWidth: 110 }}>{it.code}</span>
                      <input className="input" style={{ flex: '1 1 200px', fontSize: 12 }}
                        value={umNames[it.code] ?? it.name}
                        onChange={e => setUmNames(prev => ({ ...prev, [it.code]: e.target.value }))}
                        placeholder="상품명" />
                      <span style={{ fontSize: 11, color: 'var(--text3)', whiteSpace: 'nowrap' }}>{it.count}건 · {num(it.qty)}</span>
                      <button className="btn btn-s" style={{ fontSize: 11 }} disabled={exBusy}
                        onClick={() => registerProducts([it])}>등록</button>
                    </div>
                  ))}
                  <button className="btn btn-s" style={{ marginTop: 4 }} disabled={exBusy}
                    onClick={() => registerProducts(exView.unmatchedList)}>
                    미등록 {exView.unmatchedList.length}개 모두 등록
                  </button>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button className="btn btn-s" style={{ flex: 1, justifyContent: 'center' }} onClick={() => { setExParsed(null); setUmNames({}); }} disabled={exBusy}>취소</button>
                <button className="btn btn-p" style={{ flex: 2, justifyContent: 'center' }} onClick={commitExcel} disabled={exBusy || exView.matchedCount === 0}>
                  {exBusy ? '등록 중…' : `📤 ${exTo || '종료일'}자로 매칭 ${num(exView.matchedCount)}건 출고 등록`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── 최근 출고 내역 (공통) ── */}
      <div className="card" style={{ padding: 0 }}>
        <div className="card-label" style={{ padding: '16px 20px 10px' }}>최근 출고 내역</div>
        <div className="twrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 70 }}>날짜</th>
                <th>제품</th>
                <th>매장</th>
                <th className="r">출고</th>
                <th className="r">증정</th>
                <th className="r">폐기</th>
                <th>메모</th>
                <th style={{ width: 60 }}></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={8} className="empty"><span className="spinner" /></td></tr>
              ) : recent.length === 0 ? (
                <tr><td colSpan={8} className="empty">출고 내역이 없습니다</td></tr>
              ) : recent.map(r => (
                <tr key={r.id}>
                  <td className="mono">{fmtDate(r.entry_date)}</td>
                  <td style={{ fontWeight: 600 }}>{r.product?.product_name || r.product?.erp_code || '-'}</td>
                  <td><span className="badge badge-store">{r.store?.name || '-'}</span></td>
                  <td className="r" style={{ color: 'var(--accent)' }}>{r.qty ? `${r.qty < 0 ? '+' : '-'}${Math.abs(r.qty).toLocaleString()}` : ''}</td>
                  <td className="r" style={{ color: 'var(--text3)' }}>{r.bonus || ''}</td>
                  <td className="r" style={{ color: 'var(--danger)' }}>{r.disposal || ''}</td>
                  <td style={{ color: 'var(--text2)', fontSize: 12 }}>{r.memo || ''}</td>
                  <td><button className="btn-danger" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => remove(r)}>삭제</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
