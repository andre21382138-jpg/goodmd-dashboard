-- 본사 매출조회 — 매장매출 신규/재구매/비회원 구분 집계
-- 판정 기준: 각 회원의 "생애 최초 구매 1건"(전체 sales 이력, 과거 구매이력 포함)만 신규,
--            그 외 회원 구매는 재구매, 회원 연결이 없는 판매는 비회원.
-- 반환: 조회기간 내 매출(구매이력 제외)을 매장/지점/일자/결제/구분별로 집계.
--       매장/특판/강좌/테스트매장 분리는 프런트에서 기존 로직대로 처리한다.
--
-- 성능: 과거엔 sales 전체에 윈도우(row_number)를 돌려 느렸음.
--       → 조회기간 구매회원만 대상으로 각자의 최초 구매를 인덱스(distinct on)로 찾도록 개선.
--       정렬 고정(order by)으로 range 페이지네이션 안정성 확보.
create or replace function public.hq_sales_newrepeat(p_from text, p_to text)
returns table (
  store_name  text,
  branch_name text,
  sold_at     text,
  payment     text,
  klass       text,   -- 'new' | 'repeat' | 'guest'
  cnt         bigint,
  amt         numeric
)
language sql
stable
security definer           -- 함수 내부 sales 조회 시 RLS 우회(회원별 최초구매 반복조회 비용 폭증 방지). HQ 전용 집계.
set search_path = public
as $$
  with period as (
    -- 조회기간 매출(구매이력 제외)
    select
      s.id, s.customer_id, s.store_name, s.branch_name, s.payment,
      (s.sold_at::date)::text as d,
      (coalesce(s.price, 0) * coalesce(s.quantity, 0))::numeric as line_amt
    from public.sales s
    where s.sold_at::date >= p_from::date
      and s.sold_at::date <= p_to::date
      and s.payment is distinct from '구매이력'
  ),
  cust as (
    select distinct customer_id from period where customer_id is not null
  ),
  firsts as (
    -- 기간 내 구매회원들의 "생애 최초 구매"(전체 이력·구매이력 포함) 1건만
    -- 상관 서브쿼리 + 인덱스(customer_id, sold_at, id)로 회원당 1행만 조회(전체 이력 스캔 회피)
    select c.customer_id,
      (select f.id from public.sales f
         where f.customer_id = c.customer_id
         order by f.sold_at asc, f.id asc
         limit 1) as first_id
    from cust c
  )
  select
    p.store_name,
    p.branch_name,
    p.d as sold_at,
    p.payment,
    case
      when p.customer_id is null then 'guest'
      when p.id = fr.first_id then 'new'
      else 'repeat'
    end as klass,
    count(*)::bigint as cnt,
    sum(p.line_amt) as amt
  from period p
  left join firsts fr on fr.customer_id = p.customer_id
  group by 1, 2, 3, 4, 5
  order by 1, 2, 3, 4, 5
$$;

-- 호출 권한 (PostgREST 경유)
-- 로그인 사용자만 호출(SECURITY DEFINER 이므로 anon 차단)
revoke execute on function public.hq_sales_newrepeat(text, text) from anon;
grant execute on function public.hq_sales_newrepeat(text, text) to authenticated;
