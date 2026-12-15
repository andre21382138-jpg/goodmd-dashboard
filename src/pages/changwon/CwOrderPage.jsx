import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../../lib/supabase';
import { toast } from '../../lib/utils';

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fmtDate = (s) => (s ? String(s).slice(0, 10).replace(/-/g, '.').slice(5) : '');
const norm = (v) => String(v ?? '').trim();

const STORE_NAME = '창원지점';

const statusBadge = (s) => {
  const map = {
    pending:       { t: '⏳ 요청대기',   bg: '#fff3e0', c: '#E65100' },
    scm_requested: { t: '🚚 발송준비',   bg: '#e3f2fd', c: '#1565C0' },
    shipped:       { t: '📦 발송완료',   bg: '#f3e5f5', c: '#6a1b9a' },
    received:      { t: '✅ 입고완료',   bg: '#e8f5e9', c: '#2e7d32' },
    ordered:       { t: '📦 발주진행중', bg: '#f3e5f5', c: '#6a1b9a' },
    fulfilled:     { t: '✅ 자체완료',   bg: '#e8f5e9', c: '#2e7d32' },
    rejected:      { t: '본사반려',      bg: '#ffebee', c: '#c62828' },
  };
  const m = map[s] || { t: s, bg: '#f5f5f5', c: '#666' };
  return <span style={{ padding: '2px 8px', borderRadius: 4, fontSize: 11, fontWeight: 600, background: m.bg, color: m.c }}>{m.t}</span>;
};

export default function CwOrderPage({ profile }) {
  const [date, setDate]         = useState(todayStr());
  const [products, setProducts] = useState([]);
  const [loading, setLoading]   = useState(true);
  const [items, setItems]       = useState([]);   // [{ product, qty }]
  const [barcode, setBarcode]   = useState('');
  const [search, setSearch]     = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting]   = useState(false);
  const [recent, setRecent]     = useState([]);
  const barcodeRef = useRef(null);

  // 본사 상품마스터(판매중) + 바코드 맵
  const codeMap = useMemo(() => {
    const m = new Map();
    for (const p of products) {
      if (p.code)     m.set(norm(p.code), p);
      if (p.erp_code) m.set(norm(p.erp_code), p);
    }
    return m;
  }, [products]);

  const loadProducts = useCallback(async () => {
    const prods = [];
    let start = 0; const PAGE = 1000;
    while (true) {
      const { data, error } = await supabase.from('products')
        .select('id, code, erp_code, brand_id, name, is_sales_stopped, brand:brands(name)')
        .order('id').range(start, start + PAGE - 1);
      if (error) break;
      if (!data || data.length === 0) break;
      prods.push(...data);
      if (data.length < PAGE) break;
      start += PAGE;
    }
    setProducts(prods.filter(p => !p.is_sales_stopped));
  }, []);

  const loadRecent = useCallback(async () => {
    const { data } = await supabase.from('order_requests')
      .select('id, quantity, status, request_date, created_at, batch_id, product:products(name, code, erp_code)')
      .eq('store_name', STORE_NAME)
      .order('created_at', { ascending: false }).limit(60);
    setRecent(data || []);
  }, []);

  useEffect(() => {
    (async () => { setLoading(true); await Promise.all([loadProducts(), loadRecent()]); setLoading(false); })();
  }, [loadProducts, loadRecent]);

  // 품목 추가(있으면 수량 가산)
  const addItem = (product, addQty = 1) => {
    if (!product) return;
    setItems(prev => {
      const i = prev.findIndex(r => String(r.product.id) === String(product.id));
      if (i === -1) return [...prev, { product, qty: addQty }];
      const next = prev.slice();
      next[i] = { ...next[i], qty: (Number(next[i].qty) || 0) + addQty };
      return next;
    });
  };
  const setQty    = (id, v) => setItems(prev => prev.map(r => String(r.product.id) === String(id) ? { ...r, qty: v } : r));
  const removeItem = (id)   => setItems(prev => prev.filter(r => String(r.product.id) !== String(id)));

  // 바코드 입력 → Enter
  const onBarcodeEnter = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = norm(barcode);
    if (!code) return;
    const p = codeMap.get(code);
    if (!p) { toast(`바코드 [${code}] 상품을 찾을 수 없습니다`, 'err'); return; }
    addItem(p, 1);
    setBarcode('');
    barcodeRef.current?.focus();
  };

  // 검색 결과
  const matches = useMemo(() => {
    const toks = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!toks.length) return [];
    return products
      .filter(p => {
        const hay = `${p.name || ''} ${p.code || ''} ${p.erp_code || ''}`.toLowerCase();
        return toks.every(t => hay.includes(t));
      })
      .slice(0, 20);
  }, [products, search]);

  const totalQty  = items.reduce((s, r) => s + (Number(r.qty) || 0), 0);
  const validItems = items.filter(r => (Number(r.qty) || 0) > 0);

  const openConfirm = () => {
    if (!validItems.length) { toast('수량이 있는 발주 품목을 추가하세요', 'err'); return; }
    if (!date) { toast('발주 날짜를 선택하세요', 'err'); return; }
    setConfirmOpen(true);
  };

  const submit = async () => {
    if (submitting) return;
    if (!validItems.length) { toast('발주 품목이 없습니다', 'err'); return; }
    setSubmitting(true);
    const batchId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
    const payload = validItems.map(r => ({
      store_name:  STORE_NAME,
      branch_name: STORE_NAME,
      brand_id:    r.product.brand_id ? Number(r.product.brand_id) : null,
      product_id:  Number(r.product.id),
      quantity:    Number(r.qty),
      status:      'pending',
      batch_id:    batchId,
      request_date: date,
      safety_qty:  0,
      current_qty: 0,
      created_by:  profile?.id || null,
      requested_by: profile?.id || null,
    }));
    const { error } = await supabase.from('order_requests').insert(payload);
    setSubmitting(false);
    if (error) { toast('발주요청 실패: ' + error.message, 'err'); return; }
    toast(`${payload.length}개 품목 발주요청 완료`, 'ok');
    setItems([]); setConfirmOpen(false);
    loadRecent();
  };

  // 요청대기(pending) 건 취소
  const cancelRecent = async (r) => {
    if (!window.confirm('이 발주요청을 취소(삭제)하시겠습니까?')) return;
    const { error } = await supabase.from('order_requests').delete().eq('id', r.id).eq('status', 'pending');
    if (error) { toast('취소 실패: ' + error.message, 'err'); return; }
    toast('발주요청 취소 완료', 'ok');
    loadRecent();
  };

  const num = (n) => (n || 0).toLocaleString();

  return (
    <div>
      <div className="card">
        <div className="card-label">발주 요청</div>

        <div className="form-group">
          <label>발주 날짜</label>
          <input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} style={{ maxWidth: 200 }} />
        </div>

        <div className="form-group">
          <label>바코드 스캔 / 입력 (Enter로 추가)</label>
          <input ref={barcodeRef} className="input" value={barcode} autoCapitalize="none"
            placeholder="바코드를 스캔하거나 입력 후 Enter"
            onChange={e => setBarcode(e.target.value)} onKeyDown={onBarcodeEnter} />
        </div>

        <div className="form-group" style={{ position: 'relative' }}>
          <label>상품 검색으로 추가</label>
          <input className="input" value={search} autoCapitalize="none"
            placeholder="상품명·코드 입력"
            onChange={e => { setSearch(e.target.value); setSearchOpen(true); }}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => setTimeout(() => setSearchOpen(false), 150)} />
          {searchOpen && search.trim() && (
            <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, marginTop: 4,
              background: '#fff', border: '1px solid var(--border2)', borderRadius: 'var(--radius)',
              boxShadow: '0 6px 24px rgba(0,0,0,0.13)', maxHeight: 280, overflowY: 'auto' }}>
              {matches.length === 0 ? (
                <div style={{ padding: '12px 14px', fontSize: 13, color: 'var(--text3)' }}>검색 결과가 없습니다</div>
              ) : matches.map(p => (
                <button key={p.id} type="button" className="flyout-item"
                  onMouseDown={() => { addItem(p, 1); setSearch(''); setSearchOpen(false); }}
                  style={{ width: '100%', background: '#fff' }}>
                  <span style={{ display: 'block', width: '100%' }}>
                    <span style={{ fontWeight: 600 }}>{p.name || '(이름없음)'}</span>
                    <span style={{ marginLeft: 6, fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text3)' }}>{p.code || p.erp_code || '-'}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 발주 품목 목록 */}
        <div className="twrap" style={{ border: '1px solid var(--border2)', borderRadius: 8, marginTop: 6 }}>
          <table>
            <thead>
              <tr>
                <th>상품</th>
                <th style={{ width: 110 }}>코드</th>
                <th className="r" style={{ width: 90 }}>수량</th>
                <th style={{ width: 52 }}></th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr><td colSpan={4} className="empty">바코드/검색으로 발주 품목을 추가하세요</td></tr>
              ) : items.map(r => (
                <tr key={r.product.id}>
                  <td style={{ fontWeight: 600 }}>{r.product.name || '(이름없음)'}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{r.product.code || r.product.erp_code || '-'}</td>
                  <td className="r">
                    <input className="input" type="number" min={0} value={r.qty}
                      onChange={e => setQty(r.product.id, e.target.value)}
                      style={{ width: 76, textAlign: 'right', padding: '6px 8px' }} />
                  </td>
                  <td>
                    <button className="btn-danger" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => removeItem(r.product.id)}>✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, gap: 10 }}>
          <div style={{ fontSize: 13, color: 'var(--text2)' }}>
            품목 <b>{validItems.length}</b> · 총수량 <b>{num(totalQty)}</b>
          </div>
          <button className="btn btn-p" style={{ height: 42, minWidth: 160, justifyContent: 'center' }}
            onClick={openConfirm} disabled={validItems.length === 0}>📦 발주요청</button>
        </div>
      </div>

      {/* 최근 발주요청 내역 */}
      <div className="card" style={{ padding: 0 }}>
        <div className="card-label" style={{ padding: '16px 20px 10px' }}>최근 발주요청 내역</div>
        <div className="twrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 70 }}>요청일</th>
                <th>상품</th>
                <th className="r" style={{ width: 60 }}>수량</th>
                <th style={{ width: 90 }}>상태</th>
                <th style={{ width: 60 }}></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={5} className="empty"><span className="spinner" /></td></tr>
              ) : recent.length === 0 ? (
                <tr><td colSpan={5} className="empty">발주요청 내역이 없습니다</td></tr>
              ) : recent.map(r => (
                <tr key={r.id}>
                  <td className="mono">{fmtDate(r.request_date || r.created_at)}</td>
                  <td style={{ fontWeight: 600 }}>{r.product?.name || r.product?.code || '-'}</td>
                  <td className="r">{num(r.quantity)}</td>
                  <td>{statusBadge(r.status)}</td>
                  <td>
                    {r.status === 'pending' &&
                      <button className="btn-danger" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => cancelRecent(r)}>취소</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 발주 확인 팝업 */}
      {confirmOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 600, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.45)' }} onClick={() => !submitting && setConfirmOpen(false)} />
          <div style={{ position: 'relative', background: '#fff', borderRadius: 12, width: 'min(460px, 94vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column', padding: '20px 20px', boxShadow: '0 8px 40px rgba(0,0,0,0.25)' }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>발주 내용 확인</div>
            <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 12 }}>발주일 {date} · 품목 {validItems.length} · 총수량 {num(totalQty)}</div>
            <div className="twrap" style={{ border: '1px solid var(--border2)', borderRadius: 8, overflow: 'auto', flex: 1 }}>
              <table>
                <thead>
                  <tr><th>상품</th><th style={{ width: 100 }}>코드</th><th className="r" style={{ width: 60 }}>수량</th></tr>
                </thead>
                <tbody>
                  {validItems.map(r => (
                    <tr key={r.product.id}>
                      <td style={{ fontWeight: 600, fontSize: 13 }}>{r.product.name || '(이름없음)'}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{r.product.code || r.product.erp_code || '-'}</td>
                      <td className="r" style={{ fontWeight: 700 }}>{num(Number(r.qty))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
              <button className="btn btn-s" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setConfirmOpen(false)} disabled={submitting}>취소</button>
              <button className="btn btn-p" style={{ flex: 2, justifyContent: 'center' }} onClick={submit} disabled={submitting}>
                {submitting ? '요청 중…' : '✅ 요청하기'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
