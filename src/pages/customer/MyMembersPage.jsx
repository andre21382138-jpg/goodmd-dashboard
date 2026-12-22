import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { GradeBadge, toast } from '../../lib/utils';
import { GRADE_TABLE } from '../../lib/constants';

const PAGE_SIZE = 100;

function consentStatus(c) {
  if (!c.sms_consent_at) {
    return { label: c.sms_consent ? '동의 (만료일 미설정)' : '미동의', color:'#666', tone:'gray' };
  }
  const consentDate = new Date(c.sms_consent_at);
  const expiry = new Date(consentDate); expiry.setFullYear(expiry.getFullYear() + 1);
  const today = new Date();
  const daysToExpiry = Math.ceil((expiry - today) / (1000*60*60*24));
  if (!c.sms_consent) {
    return { label: '🚫 거부', color:'#c62828', tone:'red', expireStr: expiry.toISOString().slice(0,10), daysToExpiry };
  }
  if (daysToExpiry <= 14 && daysToExpiry > 0) {
    return { label: `⏳ ${daysToExpiry}일 후 만료`, color:'#e65100', tone:'orange', expireStr: expiry.toISOString().slice(0,10), daysToExpiry };
  }
  if (daysToExpiry <= 0) {
    return { label: '만료됨', color:'#c62828', tone:'red', expireStr: expiry.toISOString().slice(0,10), daysToExpiry };
  }
  return { label: `✅ 동의`, color:'#2e7d32', tone:'green', expireStr: expiry.toISOString().slice(0,10), daysToExpiry };
}

export default function MyMembersPage({ profile }) {
  const [members,  setMembers]  = useState([]);
  const [salesAgg, setSalesAgg] = useState({}); // 집계컬럼 0인데 판매가 있는 회원 보정값 {custId:{cnt,qty,amt}}
  const [loading,  setLoading]  = useState(true);
  const [selected, setSelected] = useState(null);
  const [purchases,setPurchases]= useState([]);
  const [loadingP, setLoadingP] = useState(false);
  const [fSearch,  setFSearch]  = useState('');
  const [fMine,    setFMine]    = useState(false);
  const [fGrade,   setFGrade]   = useState(''); // '' = 전체 등급
  const [page,     setPage]     = useState(0);
  // 상품명으로 회원검색
  const [fProduct,   setFProduct]   = useState('');
  const [prodMatch,  setProdMatch]  = useState(null); // null=비활성 / { map:{custId:최신구매일}, kw }
  const [prodLoading,setProdLoading]= useState(false);
  // 회원 메모
  const [memoText,   setMemoText]   = useState('');
  const [memoSaving, setMemoSaving] = useState(false);

  // Supabase 1000행 제한 우회 — 전체 조회
  const fetchMembers = useCallback(async () => {
    setLoading(true);
    const CHUNK = 1000;
    let all = [];
    let from = 0;
    while (true) {
      const { data, error } = await supabase.from('customers')
        .select('*')
        .eq('store_name', profile.department)
        .eq('branch_name', profile.branch)
        .order('joined_at', { ascending: false })
        .range(from, from + CHUNK - 1);
      if (error) break;
      if (!data?.length) break;
      all = all.concat(data);
      if (data.length < CHUNK) break;
      from += CHUNK;
    }
    setMembers(all);
    setLoading(false);

    // 무음 집계실패 보정: 집계컬럼이 0인데 실제 sales가 있는 회원은 sales에서 직접 계산(상세 모달과 동일 기준)
    const zeroIds = all.filter(m => (m.purchase_count || 0) === 0 && (m.total_purchase || 0) === 0).map(m => m.id);
    if (zeroIds.length) {
      const agg = {};
      const CH = 200;
      for (let i = 0; i < zeroIds.length; i += CH) {
        const slice = zeroIds.slice(i, i + CH);
        const { data: sData } = await supabase.from('sales')
          .select('customer_id, price, quantity, returned_qty')
          .in('customer_id', slice);
        for (const s of (sData || [])) {
          const eff = Math.max(0, (s.quantity || 0) - (s.returned_qty || 0));
          const a = agg[s.customer_id] || (agg[s.customer_id] = { cnt: 0, qty: 0, amt: 0 });
          a.cnt += 1; a.qty += eff; a.amt += (s.price || 0) * eff;
        }
      }
      setSalesAgg(agg);
    } else {
      setSalesAgg({});
    }
  }, [profile.department, profile.branch]);

  useEffect(() => { fetchMembers(); }, [fetchMembers]);

  const fetchPurchases = async (customerId) => {
    setLoadingP(true);
    const { data } = await supabase.from('sales')
      .select('*, brand:brands(name), product:products(name)')
      .eq('customer_id', customerId)
      .order('sold_at', { ascending: false });
    setPurchases(data || []);
    setLoadingP(false);
  };

  const handleSelect = (m) => { setSelected(m); setMemoText(m.memo || ''); fetchPurchases(m.id); };

  // 상품명으로 회원검색 — 현재 매장+지점의 sales 중 상품명 포함 건을 산 회원만, 최신 구매순
  const runProductSearch = useCallback(async () => {
    const kw = fProduct.trim();
    if (!kw) { setProdMatch(null); setPage(0); return; }
    setProdLoading(true);
    const CHUNK = 1000;
    let from = 0;
    const map = {}; // custId -> 최신 sold_at
    while (true) {
      const { data, error } = await supabase.from('sales')
        .select('customer_id, sold_at, products!inner(name)')
        .eq('store_name', profile.department)
        .eq('branch_name', profile.branch)
        .not('customer_id', 'is', null)
        .ilike('products.name', `%${kw}%`)
        .order('sold_at', { ascending: false })
        .range(from, from + CHUNK - 1);
      if (error) { toast('상품검색 실패: ' + error.message, 'err'); break; }
      if (!data?.length) break;
      for (const s of data) {
        if (!s.customer_id) continue;
        if (!map[s.customer_id] || String(s.sold_at) > String(map[s.customer_id])) map[s.customer_id] = s.sold_at;
      }
      if (data.length < CHUNK) break;
      from += CHUNK;
    }
    setProdMatch({ map, kw });
    setPage(0);
    setProdLoading(false);
  }, [fProduct, profile.department, profile.branch]);

  const clearProductSearch = () => { setProdMatch(null); setFProduct(''); setPage(0); };

  // 메모 저장/삭제
  const saveMemo = async () => {
    if (!selected || memoSaving) return;
    setMemoSaving(true);
    const val = memoText.trim() || null;
    const { error } = await supabase.from('customers').update({ memo: val }).eq('id', selected.id);
    setMemoSaving(false);
    if (error) { toast('메모 저장 실패: ' + error.message, 'err'); return; }
    toast('메모 저장 완료', 'ok');
    setSelected(s => (s ? { ...s, memo: val } : s));
    setMembers(ms => ms.map(m => m.id === selected.id ? { ...m, memo: val } : m));
  };
  const deleteMemo = async () => {
    if (!selected || memoSaving) return;
    if (!window.confirm('메모를 삭제하시겠습니까?')) return;
    setMemoSaving(true);
    const { error } = await supabase.from('customers').update({ memo: null }).eq('id', selected.id);
    setMemoSaving(false);
    if (error) { toast('메모 삭제 실패: ' + error.message, 'err'); return; }
    toast('메모 삭제 완료', 'ok');
    setMemoText('');
    setSelected(s => (s ? { ...s, memo: null } : s));
    setMembers(ms => ms.map(m => m.id === selected.id ? { ...m, memo: null } : m));
  };

  const filtered = useMemo(() => {
    let r = members;
    if (fMine) r = r.filter(m => m.manager_name === profile.name);
    if (fGrade) r = r.filter(m => (m.grade || '패밀리') === fGrade);
    if (prodMatch) {
      r = r.filter(m => prodMatch.map[m.id]);
      // 해당 상품 최신 구매순
      r = r.slice().sort((a, b) => String(prodMatch.map[b.id] || '').localeCompare(String(prodMatch.map[a.id] || '')));
    }
    if (fSearch) {
      const q = fSearch.toLowerCase();
      r = r.filter(m => m.name.toLowerCase().includes(q) || m.phone.includes(q));
    }
    return r;
  }, [members, fSearch, fMine, fGrade, prodMatch, profile.name]);

  useEffect(() => { setPage(0); }, [fSearch, fMine, fGrade]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageMembers = useMemo(
    () => filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
    [filtered, page]
  );

  const mineCount = useMemo(() => members.filter(m => m.manager_name === profile.name).length, [members, profile.name]);
  const effQty = (r) => Math.max(0, (r.quantity||0) - (r.returned_qty||0));
  const totalAmt = useMemo(() => purchases.reduce((s,r) => s + r.price * effQty(r), 0), [purchases]);
  const totalQty = useMemo(() => purchases.reduce((s,r) => s + effQty(r), 0), [purchases]);
  const consentCount = useMemo(() => members.filter(m => m.sms_consent).length, [members]);
  const gradeCounts = useMemo(() => {
    const base = members.filter(m => !fMine || m.manager_name === profile.name);
    const cnt = {};
    for (const m of base) { const g = m.grade || '패밀리'; cnt[g] = (cnt[g] || 0) + 1; }
    return cnt;
  }, [members, fMine, profile.name]);

  return (
    <div>
      {/* 요약 */}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:12, marginBottom:16 }}>
        {[
          { label:'매장 전체 회원',  value: members.length + '명' },
          { label:'내 담당 회원',    value: mineCount + '명' },
          { label:'SMS 동의',        value: consentCount + '명' },
          { label:'미동의',          value: (members.length - consentCount) + '명' },
        ].map(s => (
          <div key={s.label} style={{ background:'#fff', border:'1px solid var(--border)', borderRadius:'var(--radius)', padding:'14px 18px' }}>
            <div style={{ fontSize:10, fontWeight:600, color:'var(--text3)', textTransform:'uppercase', letterSpacing:1, marginBottom:8 }}>{s.label}</div>
            <div style={{ fontSize:22, fontWeight:700, color:'var(--accent)', fontFamily:'var(--mono)' }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* 회원 목록 (테이블) */}
      <div className="card" style={{ padding:'16px 20px' }}>
        <div style={{ display:'flex', gap:8, marginBottom:10 }}>
          <input className="finput" value={fSearch} onChange={e => setFSearch(e.target.value)}
            placeholder="이름 또는 연락처 검색" style={{ flex:1, maxWidth:300 }}/>
          {fSearch && <button className="btn-ghost" onClick={() => setFSearch('')}>✕</button>}
          <select className="fsel" value={fGrade} onChange={e => setFGrade(e.target.value)}
            style={{ height:34, borderColor: fGrade ? 'var(--accent)' : 'var(--border)', fontWeight: fGrade ? 700 : 400, color: fGrade ? 'var(--accent)' : 'var(--text2)' }}
            title="등급별 조회">
            <option value="">전체 등급</option>
            {GRADE_TABLE.map(g => <option key={g.grade} value={g.grade}>{g.grade} ({gradeCounts[g.grade] || 0})</option>)}
          </select>
          <div style={{marginLeft:'auto', display:'flex', gap:6}}>
            <button type="button" onClick={() => setFMine(false)}
              style={{ height:34, padding:'0 14px', border:'1px solid', cursor:'pointer', borderRadius:'var(--radius)', fontSize:12, fontWeight:700,
                borderColor: !fMine ? 'var(--accent)' : 'var(--border)',
                background: !fMine ? '#fff3e0' : '#fff',
                color: !fMine ? 'var(--accent)' : 'var(--text2)' }}>
              🏬 매장 전체 ({members.length})
            </button>
            <button type="button" onClick={() => setFMine(true)}
              style={{ height:34, padding:'0 14px', border:'1px solid', cursor:'pointer', borderRadius:'var(--radius)', fontSize:12, fontWeight:700,
                borderColor: fMine ? 'var(--accent)' : 'var(--border)',
                background: fMine ? '#fff3e0' : '#fff',
                color: fMine ? 'var(--accent)' : 'var(--text2)' }}>
              👤 내 담당 ({mineCount})
            </button>
          </div>
        </div>

        {/* 상품명으로 회원검색 */}
        <div style={{ display:'flex', gap:8, marginBottom:10, flexWrap:'wrap', alignItems:'center' }}>
          <span style={{ fontSize:12, fontWeight:700, color:'var(--text3)' }}>🛒 상품 구매자</span>
          <input className="finput" value={fProduct} onChange={e => setFProduct(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') runProductSearch(); }}
            placeholder="상품명 입력 후 Enter (예: 산양유)" style={{ flex:1, maxWidth:280 }}/>
          <button type="button" onClick={runProductSearch} disabled={prodLoading}
            style={{ height:34, padding:'0 16px', border:'1px solid var(--accent)', borderRadius:'var(--radius)',
              background:'var(--accent)', color:'#fff', fontWeight:700, fontSize:12, cursor:'pointer', opacity: prodLoading ? 0.6 : 1 }}>
            {prodLoading ? '검색중…' : '검색'}
          </button>
          {prodMatch && (
            <>
              <button type="button" className="btn-ghost" onClick={clearProductSearch}>✕ 해제</button>
              <span style={{ fontSize:12, fontWeight:700, color:'var(--accent)' }}>
                '{prodMatch.kw}' 구매회원 {filtered.length.toLocaleString()}명 (최신순)
              </span>
            </>
          )}
        </div>

        {loading ? <div className="empty"><span className="spinner"/></div>
          : filtered.length === 0 ? <div className="empty">등록된 회원이 없습니다</div>
          : <>
            <div style={{fontSize:11, color:'var(--text3)', marginBottom:6, textAlign:'right'}}>
              {filtered.length.toLocaleString()}명 중 {page*PAGE_SIZE+1}-{Math.min((page+1)*PAGE_SIZE, filtered.length)}
            </div>
            <div className="twrap">
              <table>
                <thead>
                  <tr>
                    <th>이름</th>
                    <th>등급</th>
                    <th>휴대폰번호</th>
                    <th className="r">구매횟수</th>
                    <th className="r">총 구매금액</th>
                    <th className="r">사용가능 적립금</th>
                    <th>회원가입일</th>
                    <th>담당매니저</th>
                    <th style={{textAlign:'center'}}>SMS</th>
                  </tr>
                </thead>
                <tbody>
                  {pageMembers.map(m => {
                    const ov = salesAgg[m.id]; // 집계컬럼 0 보정값(있으면 sales 기준)
                    const dispCnt = ov ? ov.cnt : (m.purchase_count || 0);
                    const dispAmt = ov ? ov.amt : (m.total_purchase || 0);
                    return (
                    <tr key={m.id} style={{cursor:'pointer'}} onClick={() => handleSelect(m)}>
                      <td><strong style={{fontSize:13}}>{m.name}</strong>{m.memo && <span title={m.memo} style={{marginLeft:4, cursor:'help'}}>📝</span>}</td>
                      <td><GradeBadge grade={m.grade || '패밀리'}/></td>
                      <td className="mono" style={{fontSize:12}}>{m.phone}</td>
                      <td className="r" style={{fontFamily:'var(--mono)', fontSize:12}}>{dispCnt.toLocaleString()}건</td>
                      <td className="r" style={{fontFamily:'var(--mono)', fontSize:12, fontWeight:600}}>{dispAmt.toLocaleString()}원</td>
                      <td className="r" style={{fontFamily:'var(--mono)', fontSize:12, color:(m.total_points||0)>0?'var(--success)':'var(--text3)', fontWeight:700}}>{(m.total_points||0).toLocaleString()}원</td>
                      <td className="mono" style={{fontSize:11, color:'var(--text3)'}}>{m.joined_at}</td>
                      <td style={{fontSize:12}}>
                        {m.manager_name === profile.name
                          ? <span style={{fontWeight:700, color:'var(--accent)'}}>👤 내 담당</span>
                          : m.manager_name
                            ? <span style={{color:'var(--text2)'}}>{m.manager_name}</span>
                            : <span style={{color:'var(--text3)'}}>미지정</span>
                        }
                      </td>
                      <td style={{textAlign:'center'}}>
                        {(() => {
                          const st = consentStatus(m);
                          return (
                            <span style={{
                              display:'inline-block', padding:'2px 6px', borderRadius:4, fontSize:10, fontWeight:700,
                              background: st.tone==='green' ? '#e8f5e9' : st.tone==='orange' ? '#fff3e0' : st.tone==='red' ? '#ffebee' : '#f5f5f5',
                              color: st.color,
                              border: `1px solid ${st.tone==='green' ? '#a5d6a7' : st.tone==='orange' ? '#ffcc80' : st.tone==='red' ? '#ef9a9a' : '#ddd'}`,
                            }} title={st.expireStr ? `만료일: ${st.expireStr}` : ''}>
                              {st.label}
                            </span>
                          );
                        })()}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* 페이지네이션 */}
            {totalPages > 1 && (() => {
              const delta = 4;
              let start = Math.max(0, page - delta);
              let end   = Math.min(totalPages-1, page + delta);
              if (end - start < delta*2) { start = Math.max(0, end - delta*2); end = Math.min(totalPages-1, start + delta*2); }
              const pages = []; for (let i=start; i<=end; i++) pages.push(i);
              const btn = (active, disabled) => ({
                height: 30, minWidth: 30, padding:'0 8px', border:'1px solid', borderRadius:'var(--radius)',
                fontSize: 12, fontWeight: active ? 700 : 400, cursor: disabled ? 'default' : 'pointer',
                borderColor: active ? 'var(--accent)' : 'var(--border)',
                background: active ? '#fff3e0' : '#fff',
                color: active ? 'var(--accent)' : disabled ? 'var(--text3)' : 'var(--text2)',
                opacity: disabled ? 0.5 : 1,
              });
              return (
                <div style={{display:'flex', alignItems:'center', justifyContent:'center', gap:4, padding:'14px 0', borderTop:'1px solid var(--border)', marginTop:8, flexWrap:'wrap'}}>
                  <button style={btn(false, page===0)} disabled={page===0} onClick={() => setPage(0)}>«</button>
                  <button style={btn(false, page===0)} disabled={page===0} onClick={() => setPage(page-1)}>‹</button>
                  {start > 0 && <span style={{padding:'0 4px', color:'var(--text3)'}}>...</span>}
                  {pages.map(p => <button key={p} style={btn(p===page)} onClick={() => setPage(p)}>{p+1}</button>)}
                  {end < totalPages-1 && <span style={{padding:'0 4px', color:'var(--text3)'}}>...</span>}
                  <button style={btn(false, page===totalPages-1)} disabled={page===totalPages-1} onClick={() => setPage(page+1)}>›</button>
                  <button style={btn(false, page===totalPages-1)} disabled={page===totalPages-1} onClick={() => setPage(totalPages-1)}>»</button>
                  <span style={{fontSize:11, color:'var(--text3)', marginLeft:8}}>{page+1} / {totalPages}페이지</span>
                </div>
              );
            })()}
          </>
        }
      </div>

      {/* 회원 상세 모달 */}
      {selected && (
        <div style={{position:'fixed', inset:0, zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center'}}
          onClick={() => setSelected(null)}>
          <div style={{position:'absolute', inset:0, background:'rgba(0,0,0,0.45)'}}/>
          <div style={{position:'relative', background:'#fff', borderRadius:16, width:'min(900px,95vw)', maxHeight:'90vh', overflowY:'auto', boxShadow:'0 8px 40px rgba(0,0,0,0.2)'}}
            onClick={e => e.stopPropagation()}>
            {/* 헤더 */}
            <div style={{padding:'20px 24px 16px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:10, flexWrap:'wrap'}}>
              <div style={{fontSize:18, fontWeight:700}}>{selected.name}</div>
              <GradeBadge grade={selected.grade || '패밀리'}/>
              <div style={{fontFamily:'var(--mono)', fontSize:13, color:'var(--text2)'}}>{selected.phone}</div>
              {selected.birthday && <div style={{fontSize:12, color:'var(--text3)'}}>🎂 {selected.birthday}</div>}
              {selected.sms_consent
                ? <span style={{ fontSize:11, color:'var(--success)', fontWeight:700 }}>✅ SMS동의</span>
                : <span style={{ fontSize:11, color:'var(--text3)' }}>SMS미동의</span>
              }
              <button onClick={() => setSelected(null)}
                style={{marginLeft:'auto', background:'none', border:'none', fontSize:22, cursor:'pointer', color:'#999', lineHeight:1}}>✕</button>
            </div>

            <div style={{padding:'16px 24px'}}>
              {/* 정보 */}
              <div style={{display:'flex', flexWrap:'wrap', gap:8, fontSize:12, marginBottom:14, paddingBottom:14, borderBottom:'1px solid var(--border)'}}>
                <span style={{color:'var(--text3)'}}>가입일</span><strong>{selected.joined_at}</strong>
                <span style={{color:'var(--border2)'}}>|</span>
                <span className="badge badge-dept">{selected.store_name}</span>
                <span className="badge badge-store">{selected.branch_name}</span>
                {selected.manager_name && <>
                  <span style={{color:'var(--border2)'}}>|</span>
                  <span style={{color:'var(--text3)'}}>담당</span>
                  <strong style={{color:'var(--accent)'}}>{selected.manager_name}</strong>
                </>}
              </div>

              {/* 통계 카드 - 사용가능 적립금 추가 */}
              <div style={{ display:'flex', gap:10, marginBottom:16, flexWrap:'wrap' }}>
                {[
                  { label:'구매건수',        value: purchases.length + '건' },
                  { label:'구매수량',        value: totalQty + '개' },
                  { label:'총 결제금액',     value: totalAmt.toLocaleString() + '원' },
                  { label:'사용가능 적립금', value: (selected.total_points||0).toLocaleString() + '원', color:'var(--success)' },
                ].map(s => (
                  <div key={s.label} style={{ flex:1, minWidth:140, background:'#fff3e0', border:'1px solid #ffcc80', borderRadius:'var(--radius)', padding:'10px 14px', textAlign:'center' }}>
                    <div style={{ fontSize:10, fontWeight:600, color:'var(--text2)' }}>{s.label}</div>
                    <div style={{ fontSize:16, fontWeight:700, color: s.color || 'var(--accent)', fontFamily:'var(--mono)', marginTop:4 }}>{s.value}</div>
                  </div>
                ))}
              </div>

              {/* 회원 메모 */}
              <div style={{ marginBottom:16, paddingBottom:16, borderBottom:'1px solid var(--border)' }}>
                <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8 }}>
                  <div style={{ fontSize:13, fontWeight:700, color:'var(--text)' }}>📝 메모 (특이사항)</div>
                  <div style={{ marginLeft:'auto', display:'flex', gap:6 }}>
                    <button type="button" onClick={saveMemo} disabled={memoSaving}
                      style={{ height:30, padding:'0 14px', border:'1px solid var(--accent)', borderRadius:'var(--radius)',
                        background:'var(--accent)', color:'#fff', fontWeight:700, fontSize:12, cursor:'pointer', opacity: memoSaving ? 0.6 : 1 }}>
                      {memoSaving ? '저장중…' : '저장'}
                    </button>
                    <button type="button" onClick={deleteMemo} disabled={memoSaving || !(selected.memo)}
                      style={{ height:30, padding:'0 12px', border:'1px solid var(--border)', borderRadius:'var(--radius)',
                        background:'#fff', color:'var(--danger)', fontWeight:700, fontSize:12, cursor: (selected.memo) ? 'pointer' : 'default', opacity: (selected.memo) ? 1 : 0.4 }}>
                      삭제
                    </button>
                  </div>
                </div>
                <textarea value={memoText} onChange={e => setMemoText(e.target.value)}
                  placeholder="이 회원의 특이사항을 입력하세요 (예: 산양유 알레르기, 재구매 주기 등)"
                  style={{ width:'100%', minHeight:72, resize:'vertical', padding:'10px 12px', fontSize:13, lineHeight:1.5,
                    border:'1px solid var(--border)', borderRadius:'var(--radius)', fontFamily:'inherit', boxSizing:'border-box' }}/>
              </div>

              {/* 구매 이력 */}
              <div style={{fontSize:13, fontWeight:700, color:'var(--text)', marginBottom:10}}>구매 이력</div>
              {loadingP ? <div className="empty"><span className="spinner"/></div> : (
                <div className="twrap">
                  <table>
                    <thead>
                      <tr><th>구매일</th><th>브랜드</th><th>상품명</th><th className="r">수량</th><th className="r">판매가</th><th className="r">합계</th><th className="r">적립금사용</th><th>결제</th></tr>
                    </thead>
                    <tbody>
                      {purchases.length === 0
                        ? <tr><td colSpan={8} className="empty">구매 이력이 없습니다</td></tr>
                        : purchases.map(p => {
                          const fully = (p.returned_qty||0) >= (p.quantity||0);
                          const partial = (p.returned_qty||0) > 0 && !fully;
                          const eff = effQty(p);
                          const strike = fully ? { textDecoration:'line-through', color:'var(--text3)' } : {};
                          return (
                          <tr key={p.id} style={fully?{background:'#fafafa'}:{}}>
                            <td className="mono" style={strike}>{p.sold_at}</td>
                            <td style={strike}>{p.brand?.name||'-'}</td>
                            <td style={{fontSize:12, ...strike}}>
                              {p.product?.name||'-'}
                              {fully   && <span style={{marginLeft:6, fontSize:10, fontWeight:700, color:'var(--danger)', background:'#fce4ec', border:'1px solid #f48fb1', padding:'1px 6px', borderRadius:3}}>반품됨</span>}
                              {partial && <span style={{marginLeft:6, fontSize:10, fontWeight:700, color:'#6a1b9a', background:'#f3e5f5', border:'1px solid #ce93d8', padding:'1px 6px', borderRadius:3}}>부분반품 {p.returned_qty}</span>}
                            </td>
                            <td className="r" style={strike}>{eff}</td>
                            <td className="r" style={strike}>{Number(p.price).toLocaleString()}</td>
                            <td className="r" style={{fontWeight:600,color:'var(--accent)', ...strike}}>{(p.price*eff).toLocaleString()}</td>
                            <td className="r" style={{color: (p.points_used||0) > 0 ? '#6a1b9a' : 'var(--text3)', fontWeight: (p.points_used||0) > 0 ? 700 : 400, fontFamily:'var(--mono)', ...(fully?{opacity:0.5}:{})}}>
                              {(p.points_used||0) > 0 ? `-${Number(p.points_used).toLocaleString()}` : '-'}
                            </td>
                            <td><span className="badge" style={{background:'#e3f2fd',color:'#1565C0',border:'1px solid #90caf9',fontSize:11, ...(fully?{opacity:0.5}:{})}}>{p.payment}</span></td>
                          </tr>
                        )})
                      }
                    </tbody>
                  </table>
                </div>
              )}
              <div style={{marginTop:12, fontSize:12, color:'var(--text3)', fontFamily:'var(--mono)', textAlign:'right'}}>
                총 {purchases.length}건 · {totalAmt.toLocaleString()}원
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
