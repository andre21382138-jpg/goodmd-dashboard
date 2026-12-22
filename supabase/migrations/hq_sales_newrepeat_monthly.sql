-- 구매자분석 성능 개선
-- 1) 회원별 최초 구매 탐색용 복합 인덱스 (firsts: distinct on 가속)
create index if not exists idx_sales_customer_soldat_id
  on public.sales (customer_id, sold_at, id);

-- 2) 월별(매장×월×구분) 집계 함수 — 재구매율 추이/전월비교 전용(가벼움)
--    판정 기준은 hq_sales_newrepeat 와 동일(회원 생애 최초 구매 1건 = 신규).
--    구매이력·강좌매출 제외. 매장/특판/테스트 분리는 프런트에서 store_name 으로 처리.
create or replace function public.hq_sales_newrepeat_monthly(p_from text, p_to text)
returns table (store_name text, branch_name text, ym text, klass text, cnt bigint, amt numeric)
language sql
stable
security definer           -- 함수 내부 sales 조회 시 RLS 우회. HQ 전용 집계.
set search_path = public
as $$
  with period as (
    select
      s.id, s.customer_id, s.store_name, s.branch_name,
      to_char(s.sold_at::date, 'YYYY-MM') as ym,
      (coalesce(s.price, 0) * coalesce(s.quantity, 0))::numeric as line_amt
    from public.sales s
    where s.sold_at::date >= p_from::date and s.sold_at::date <= p_to::date
      and s.payment is distinct from '구매이력'
      and s.payment is distinct from '강좌매출'
  ),
  cust as (select distinct customer_id from period where customer_id is not null),
  firsts as (
    -- 상관 서브쿼리 + 인덱스로 회원당 1행만 조회(전체 이력 스캔 회피)
    select c.customer_id,
      (select f.id from public.sales f
         where f.customer_id = c.customer_id
         order by f.sold_at asc, f.id asc
         limit 1) as first_id
    from cust c
  )
  select
    p.store_name, p.branch_name, p.ym,
    case when p.customer_id is null then 'guest'
         when p.id = fr.first_id then 'new'
         else 'repeat' end as klass,
    count(*)::bigint as cnt,
    sum(p.line_amt) as amt
  from period p
  left join firsts fr on fr.customer_id = p.customer_id
  group by 1, 2, 3, 4
  order by 1, 2, 3, 4
$$;

-- 로그인 사용자만 호출(SECURITY DEFINER 이므로 anon 차단)
revoke execute on function public.hq_sales_newrepeat_monthly(text, text) from anon;
grant execute on function public.hq_sales_newrepeat_monthly(text, text) to authenticated;
