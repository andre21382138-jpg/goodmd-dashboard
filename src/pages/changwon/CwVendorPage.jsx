import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../../lib/supabase';
import { toast } from '../../lib/utils';

// 거래처관리 — cw_stores(사업장) + ERP출고창고 매핑 CRUD
export default function CwVendorPage({ profile }) {
  const [list, setList]       = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy]       = useState(false);
  const [q, setQ]             = useState('');

  const [newName, setNewName] = useState('');
  const [newErp, setNewErp]   = useState('');
  const [edits, setEdits]     = useState({}); // { [id]: { name?, erp? } }
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    const { data } = await supabase.from('cw_stores')
      .select('id, name, erp_warehouse, sort_no, active')
      .order('sort_no', { ascending: true });
    setList((data || []).slice().sort((a, b) => (a.sort_no || 0) - (b.sort_no || 0) || (a.name || '').localeCompare(b.name || '', 'ko')));
    setEdits({});
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return list;
    return list.filter(s => `${s.name || ''} ${s.erp_warehouse || ''}`.toLowerCase().includes(t));
  }, [list, q]);

  const rowVal = (s, field) => {
    const e = edits[s.id];
    if (e && e[field] !== undefined) return e[field];
    return field === 'name' ? (s.name || '') : (s.erp_warehouse || '');
  };
  const setEdit = (id, field, v) => setEdits(prev => ({ ...prev, [id]: { ...prev[id], [field]: v } }));
  const dirty = (s) => {
    const e = edits[s.id];
    if (!e) return false;
    const n = e.name !== undefined ? e.name.trim() : (s.name || '');
    const w = e.erp  !== undefined ? e.erp.trim()  : (s.erp_warehouse || '');
    return n !== (s.name || '') || w !== (s.erp_warehouse || '');
  };

  // 신규 추가
  const addVendor = async () => {
    const name = newName.trim();
    if (!name) { toast('사업명을 입력하세요', 'err'); return; }
    if (busy) return;
    setBusy(true);
    const { data: mx } = await supabase.from('cw_stores').select('sort_no').order('sort_no', { ascending: false }).limit(1);
    const nextSort = ((mx && mx[0] && mx[0].sort_no) || 0) + 1;
    const { error } = await supabase.from('cw_stores')
      .insert({ name, erp_warehouse: newErp.trim() || null, sort_no: nextSort, active: true });
    setBusy(false);
    if (error) { toast('추가 실패: ' + error.message, 'err'); return; }
    toast('거래처 추가 완료', 'ok');
    setNewName(''); setNewErp('');
    load();
  };

  // 행 저장
  const saveRow = async (s) => {
    const name = rowVal(s, 'name').trim();
    const erp  = rowVal(s, 'erp').trim();
    if (!name) { toast('사업명은 비울 수 없습니다', 'err'); return; }
    if (busy) return;
    setBusy(true);
    const { error } = await supabase.from('cw_stores')
      .update({ name, erp_warehouse: erp || null }).eq('id', s.id);
    setBusy(false);
    if (error) { toast('저장 실패: ' + error.message, 'err'); return; }
    toast('저장 완료', 'ok');
    load();
  };

  // 활성/비활성 토글
  const toggleActive = async (s) => {
    if (busy) return;
    setBusy(true);
    const { error } = await supabase.from('cw_stores').update({ active: !s.active }).eq('id', s.id);
    setBusy(false);
    if (error) { toast('변경 실패: ' + error.message, 'err'); return; }
    load();
  };

  // 삭제 (출고기록 참조 시 비활성 대체)
  const delVendor = async (s) => {
    if (!window.confirm(`'${s.name}' 거래처를 삭제하시겠습니까?`)) return;
    if (busy) return;
    setBusy(true);
    const { error } = await supabase.from('cw_stores').delete().eq('id', s.id);
    setBusy(false);
    if (error) {
      if (window.confirm('삭제할 수 없습니다 (출고 기록이 연결되어 있을 수 있음).\n대신 비활성 처리할까요?')) {
        const { error: e2 } = await supabase.from('cw_stores').update({ active: false }).eq('id', s.id);
        if (e2) { toast('비활성 실패: ' + e2.message, 'err'); return; }
        toast('비활성 처리 완료', 'ok'); load();
      }
      return;
    }
    toast('삭제 완료', 'ok'); load();
  };

  // Sheet1 엑셀 업로드 → 사업명+ERP출고창고 일괄 반영
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', codepage: 949 });
      const norm = v => String(v ?? '').replace(/\s/g, '');

      // 사업명/ERP출고창고 헤더가 있는 시트 탐지
      let rowsArr = null, ci = null;
      for (const nm of wb.SheetNames) {
        const d = XLSX.utils.sheet_to_json(wb.Sheets[nm], { header: 1, defval: '' });
        for (let i = 0; i < Math.min(d.length, 10); i++) {
          const h = (d[i] || []).map(norm);
          const n = h.findIndex(x => x === '사업명' || x === '사업장명' || x === '사업장');
          const w = h.findIndex(x => x === 'ERP출고창고' || x === '출고창고' || x === 'ERP창고');
          if (n !== -1 && w !== -1) { rowsArr = d.slice(i + 1); ci = { n, w }; break; }
        }
        if (ci) break;
      }
      if (!ci) { toast("'사업명'·'ERP출고창고' 헤더가 있는 시트를 찾지 못했습니다", 'err'); setBusy(false); return; }

      const pairs = [], seen = new Set();
      for (const r of rowsArr) {
        const name = String(r[ci.n] ?? '').trim();
        const erp  = String(r[ci.w] ?? '').trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        pairs.push({ name, erp });
      }
      if (!pairs.length) { toast('데이터 행이 없습니다', 'err'); setBusy(false); return; }

      const { data: cur } = await supabase.from('cw_stores').select('id, name, sort_no');
      const existing = new Map((cur || []).map(s => [String(s.name).trim(), s]));
      let maxSort = Math.max(0, ...(cur || []).map(s => s.sort_no || 0));
      const inserts = [], updates = [];
      for (const p of pairs) {
        const ex = existing.get(p.name);
        if (ex) updates.push({ id: ex.id, erp_warehouse: p.erp || null });
        else inserts.push({ name: p.name, erp_warehouse: p.erp || null, sort_no: ++maxSort, active: true });
      }

      let okIns = 0, okUpd = 0;
      if (inserts.length) {
        const { error } = await supabase.from('cw_stores').insert(inserts);
        if (error) { toast('신규 등록 실패: ' + error.message, 'err'); setBusy(false); return; }
        okIns = inserts.length;
      }
      if (updates.length) {
        const results = await Promise.all(updates.map(u =>
          supabase.from('cw_stores').update({ erp_warehouse: u.erp_warehouse }).eq('id', u.id)));
        okUpd = results.filter(r => !r.error).length;
      }
      toast(`거래처 반영 완료 — 신규 ${okIns}, 갱신 ${okUpd}`, 'ok');
      load();
    } catch (err) {
      toast('파일 처리 오류: ' + (err.message || err), 'err');
    } finally {
      setBusy(false);
    }
  };

  const activeCount = list.filter(s => s.active).length;

  return (
    <div>
      {/* 신규 추가 + 엑셀 업로드 */}
      <div className="card">
        <div className="card-label">거래처 추가</div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="form-group" style={{ flex: '1 1 200px', margin: 0 }}>
            <label>사업명</label>
            <input className="input" value={newName} onChange={e => setNewName(e.target.value)} placeholder="예) 성내점" />
          </div>
          <div className="form-group" style={{ flex: '1 1 160px', margin: 0 }}>
            <label>ERP출고창고</label>
            <input className="input" value={newErp} onChange={e => setNewErp(e.target.value)}
              placeholder="예) 가진커머스" onKeyDown={e => { if (e.key === 'Enter') addVendor(); }} />
          </div>
          <button className="btn btn-p" style={{ height: 42, minWidth: 90, justifyContent: 'center' }} onClick={addVendor} disabled={busy}>추가</button>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
          <input ref={fileRef} type="file" accept=".xls,.xlsx" style={{ display: 'none' }} onChange={onFile} />
          <button className="btn btn-s" onClick={() => fileRef.current?.click()} disabled={busy}>
            {busy ? '처리 중…' : '📂 엑셀 일괄 업로드 (Sheet1)'}
          </button>
          <span style={{ fontSize: 12, color: 'var(--text3)' }}>
            '사업명 · ERP출고창고' 헤더 시트를 올리면 신규는 추가, 기존은 ERP출고창고가 갱신됩니다.
          </span>
        </div>
      </div>

      {/* 목록 */}
      <div className="card" style={{ padding: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px 10px', gap: 10, flexWrap: 'wrap' }}>
          <div className="card-label" style={{ padding: 0 }}>거래처 목록 (총 {list.length} · 활성 {activeCount})</div>
          <input className="input" value={q} onChange={e => setQ(e.target.value)} placeholder="사업명·창고 검색"
            style={{ maxWidth: 240, height: 36 }} />
        </div>
        <div className="twrap">
          <table>
            <thead>
              <tr>
                <th>사업명</th>
                <th style={{ width: 180 }}>ERP출고창고</th>
                <th style={{ width: 70 }}>상태</th>
                <th style={{ width: 150 }}></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={4} className="empty"><span className="spinner" /></td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={4} className="empty">거래처가 없습니다</td></tr>
              ) : filtered.map(s => (
                <tr key={s.id} style={!s.active ? { opacity: 0.5 } : undefined}>
                  <td>
                    <input className="input" style={{ height: 34, fontSize: 13 }}
                      value={rowVal(s, 'name')} onChange={e => setEdit(s.id, 'name', e.target.value)} />
                  </td>
                  <td>
                    <input className="input" style={{ height: 34, fontSize: 13 }}
                      value={rowVal(s, 'erp')} onChange={e => setEdit(s.id, 'erp', e.target.value)} placeholder="-" />
                  </td>
                  <td>
                    <button className="btn btn-s" style={{ padding: '3px 8px', fontSize: 11 }} onClick={() => toggleActive(s)} disabled={busy}>
                      {s.active ? '활성' : '비활성'}
                    </button>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button className="btn btn-p" style={{ padding: '4px 10px', fontSize: 11 }}
                        onClick={() => saveRow(s)} disabled={busy || !dirty(s)}>저장</button>
                      <button className="btn-danger" style={{ padding: '4px 8px', fontSize: 11 }}
                        onClick={() => delVendor(s)} disabled={busy}>삭제</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
