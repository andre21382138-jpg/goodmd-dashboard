import React, { useState, useEffect, useCallback, useRef } from 'react';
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
  const [exDate, setExDate]     = useState(todayStr());
  const [exBusy, setExBusy]     = useState(false);
  const [exParsed, setExParsed] = useState(null); // {rows, newStoreNames, matched, unmatched, totalQty, maxSort}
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

  // ── 엑셀 파싱(미리보기) — '집계데이터' 시트, 상품코드 기준 매칭 ──
  const handleExcelFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setExBusy(true); setExParsed(null);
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
      const cStore = col('사업장명', '사업장');
      const cCode  = col('상품코드');
      const cName  = col('상품명', '품명');
      const cQty   = col('매입수량', '수량', '출고수량');
      if (cCode === -1 || cQty === -1) { toast('상품코드 또는 매입수량 컬럼을 찾지 못했습니다', 'err'); setExBusy(false); return; }

      // 유효 행 추출 (수량 0/빈칸 제외, 음수는 그대로 유지)
      const raw = [];
      for (let i = hi + 1; i < data.length; i++) {
        const r = data[i] || [];
        const store = cStore !== -1 ? String(r[cStore] ?? '').trim() : '';
        const code  = normCode(r[cCode]);
        const name  = cName !== -1 ? String(r[cName] ?? '').trim() : '';
        const q     = Number(r[cQty]);
        if (!code || !store) continue;
        if (!Number.isFinite(q) || q === 0) continue;
        raw.push({ store, code, name, qty: q });
      }
      if (!raw.length) { toast('등록 가능한 데이터 행이 없습니다', 'err'); setExBusy(false); return; }

      // 제품 매칭 맵 — erp_code / out_code (각각 정확 + 접미사 제거 기본코드)
      const { data: prods } = await supabase.from('cw_products')
        .select('id, erp_code, out_code, product_name').eq('active', true);
      const erpExact = new Map(), outExact = new Map(), erpBase = new Map(), outBase = new Map();
      for (const p of (prods || [])) {
        const erp = normCode(p.erp_code), out = normCode(p.out_code);
        if (erp) { if (!erpExact.has(erp)) erpExact.set(erp, p); const b = baseCode(erp); if (b && !erpBase.has(b)) erpBase.set(b, p); }
        if (out) { if (!outExact.has(out)) outExact.set(out, p); const b = baseCode(out); if (b && !outBase.has(b)) outBase.set(b, p); }
      }
      const findP = (code) => {
        const b = baseCode(code);
        return erpExact.get(code) || outExact.get(code) || erpBase.get(code) || outBase.get(code)
          || erpBase.get(b) || outBase.get(b) || null;
      };

      // 기존 매장
      const { data: st } = await supabase.from('cw_stores').select('id, name, sort_no');
      const storeSet = new Set((st || []).map(s => String(s.name).trim()));
      const newStoreNames = [...new Set(raw.map(r => r.store).filter(s => !storeSet.has(s)))];
      const maxSort = Math.max(0, ...(st || []).map(s => s.sort_no || 0));

      let matched = 0, unmatched = 0, totalQty = 0;
      const rows = raw.map(r => {
        const p = findP(r.code);
        if (p) matched++; else unmatched++;
        totalQty += r.qty;
        return { ...r, product: p, matched: !!p };
      });
      setExParsed({ rows, newStoreNames, matched, unmatched, totalQty, maxSort, sheetName });
    } catch (err) {
      toast('파일 처리 오류: ' + (err.message || err), 'err');
    } finally {
      setExBusy(false);
    }
  };

  // ── 엑셀 등록 커밋 ──
  const commitExcel = async () => {
    if (!exParsed || exBusy) return;
    if (!exDate) { toast('날짜를 선택하세요', 'err'); return; }
    const toInsert = exParsed.rows.filter(r => r.matched);
    if (!toInsert.length) { toast('매칭된 행이 없습니다', 'err'); return; }
    if (!window.confirm(
      `매칭된 ${toInsert.length}건을 ${exDate} 출고로 등록합니다.` +
      (exParsed.newStoreNames.length ? `\n신규 매장 ${exParsed.newStoreNames.length}곳이 생성됩니다.` : '') +
      (exParsed.unmatched ? `\n미매칭 ${exParsed.unmatched}건은 제외됩니다.` : '') +
      `\n\n※ 같은 파일을 두 번 올리면 중복 등록되니 주의하세요.\n계속하시겠습니까?`
    )) return;

    setExBusy(true);
    try {
      // 1) 신규 매장 생성
      if (exParsed.newStoreNames.length) {
        const payload = exParsed.newStoreNames.map((name, i) => ({ name, sort_no: exParsed.maxSort + i + 1 }));
        const { error: se } = await supabase.from('cw_stores').upsert(payload, { onConflict: 'name', ignoreDuplicates: true });
        if (se) { toast('매장 생성 실패: ' + se.message, 'err'); setExBusy(false); return; }
      }
      // 2) 매장 id 재조회
      const { data: st } = await supabase.from('cw_stores').select('id, name');
      const storeMap = new Map((st || []).map(s => [String(s.name).trim(), s.id]));

      // 3) 출고 insert 구성
      const inserts = [];
      for (const r of exParsed.rows) {
        if (!r.matched) continue;
        const sid = storeMap.get(r.store);
        if (!sid) continue;
        inserts.push({
          product_id: r.product.id, store_id: sid,
          qty: r.qty, bonus: 0, disposal: 0,
          memo: null, entry_date: exDate, created_by: profile?.id || null,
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
      setExParsed(null);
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
            납품 집계 엑셀의 <b>'집계데이터'</b> 시트를 그대로 업로드합니다. <b>상품코드</b>로 제품을 매칭하고,
            엑셀의 <b>사업장명</b>은 매장으로 자동 등록(없으면 생성)되며, <b>매입수량</b>이 출고 수량으로 들어갑니다
            (음수는 반품으로 재고 복원). 날짜는 아래에서 선택한 날짜가 전체에 적용됩니다.
          </div>
          <div className="form-group">
            <label>출고 기록일</label>
            <input className="input" type="date" value={exDate} onChange={e => setExDate(e.target.value)} style={{ maxWidth: 200 }} />
          </div>
          <input ref={exFileRef} type="file" accept=".xls,.xlsx" style={{ display: 'none' }} onChange={handleExcelFile} />
          <button className="btn btn-s" onClick={() => exFileRef.current?.click()} disabled={exBusy}>
            {exBusy ? '처리 중…' : '📂 엑셀 파일 선택'}
          </button>

          {exParsed && (
            <div style={{ marginTop: 16 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 13, marginBottom: 10 }}>
                <span className="badge">시트 {exParsed.sheetName}</span>
                <span className="badge">인식 {num(exParsed.rows.length)}건</span>
                <span className="badge" style={{ background: 'var(--ok-bg, #e8f5e9)', color: 'var(--ok, #2e7d32)' }}>매칭 {num(exParsed.matched)}건</span>
                {exParsed.unmatched > 0 &&
                  <span className="badge" style={{ background: '#fdecea', color: 'var(--danger)' }}>미매칭 {num(exParsed.unmatched)}건</span>}
                {exParsed.newStoreNames.length > 0 &&
                  <span className="badge badge-store">신규매장 {exParsed.newStoreNames.length}곳</span>}
                <span className="badge">합계수량 {num(exParsed.totalQty)}</span>
              </div>

              {exParsed.newStoreNames.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 8 }}>
                  <b>신규 생성 매장:</b> {exParsed.newStoreNames.join(', ')}
                </div>
              )}

              <div className="twrap" style={{ maxHeight: 360, overflow: 'auto', border: '1px solid var(--border2)', borderRadius: 8 }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 120 }}>매장(사업장)</th>
                      <th style={{ width: 120 }}>상품코드</th>
                      <th>매칭 제품</th>
                      <th className="r" style={{ width: 60 }}>수량</th>
                      <th style={{ width: 70 }}>상태</th>
                    </tr>
                  </thead>
                  <tbody>
                    {exParsed.rows.map((r, i) => (
                      <tr key={i} style={!r.matched ? { background: '#fdecea' } : undefined}>
                        <td style={{ fontSize: 12 }}>{r.store}</td>
                        <td className="mono" style={{ fontSize: 12 }}>{r.code}</td>
                        <td style={{ fontSize: 12, fontWeight: 600 }}>
                          {r.matched ? r.product.product_name : <span style={{ color: 'var(--text3)' }}>{r.name || '-'}</span>}
                        </td>
                        <td className="r" style={{ color: r.qty < 0 ? 'var(--danger)' : 'var(--text)' }}>{num(r.qty)}</td>
                        <td>
                          {r.matched
                            ? <span style={{ color: 'var(--ok, #2e7d32)', fontSize: 12 }}>매칭</span>
                            : <span style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 700 }}>미매칭</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button className="btn btn-s" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setExParsed(null)} disabled={exBusy}>취소</button>
                <button className="btn btn-p" style={{ flex: 2, justifyContent: 'center' }} onClick={commitExcel} disabled={exBusy || exParsed.matched === 0}>
                  {exBusy ? '등록 중…' : `📤 매칭 ${num(exParsed.matched)}건 출고 등록`}
                </button>
              </div>
              {exParsed.unmatched > 0 && (
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 8 }}>
                  미매칭 {exParsed.unmatched}건(빨간 행)은 창원 제품마스터에 해당 코드가 없어 제외됩니다. 필요하면 제품현황에서 먼저 등록 후 다시 업로드하세요.
                </div>
              )}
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
