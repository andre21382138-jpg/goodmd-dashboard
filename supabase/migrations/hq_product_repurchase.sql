-- 상품분석 — 상품별 신규/재구매/비회원 건수 집계(재구매율 순위)
-- 판정 기준은 hq_sales_newrepeat 와 동일: 각 회원의 "생애 최초 구매 1건"(전체 이력·구매이력 포함)만 신규,
--   그 외 회원 구매는 재구매, 회원 연결이 없으면 비회원.
--   · 상품별 재구매율 = 재구매건수 ÷ 회원건수(신규+재구매). 건수(판매 line) 기준.
--   · 구매이력·강좌매출 제외. 매장/특판/테스트 분리는 프런트에서 store_name 으로 처리.
create or replace function public.hq_product_repurchase(p_from text, p_to text)
returns table (
  store_name   text,
  branch_name  text,
  product_id   text,
  product_name text,
  klass        text,   -- 'new' | 'repeat' | 'guest'
  cnt          bigint
)
language sql
stable
security definer           -- 함수 내부 sales 조회 시 RLS 우회(회원별 최초구매 반복조회 비용 폭증 방지). HQ 전용 집계.
set search_path = public
as $$
  with period as (
    select
      s.id, s.customer_id, s.store_name, s.branch_name,
      s.product_id::text as pid, p.name as pname
    from public.sales s
    join public.products p on p.id = s.product_id
    where s.sold_at::date >= p_from::date
      and s.sold_at::date <= p_to::date
      and s.payment is distinct from '구매이력'
      and s.payment is distinct from '강좌매출'
  ),
  cust as (
    select distinct customer_id from period where customer_id is not null
  ),
  firsts as (
    -- 상관 서브쿼리 + 인덱스(customer_id, sold_at, id)로 회원당 1행만 조회(전체 이력 스캔 회피)
    select c.customer_id,
      (select f.id from public.sales f
         where f.customer_id = c.customer_id
         order by f.sold_at asc, f.id asc
         limit 1) as first_id
    from cust c
  )
  select
    p.store_name, p.branch_name, p.pid as product_id, p.pname as product_name,
    case
      when p.customer_id is null then 'guest'
      when p.id = fr.first_id then 'new'
      else 'repeat'
    end as klass,
    count(*)::bigint as cnt
  from period p
  left join firsts fr on fr.customer_id = p.customer_id
  group by 1, 2, 3, 4, 5
  order by 1, 2, 3, 4, 5
$$;

-- 로그인 사용자만 호출(SECURITY DEFINER 이므로 anon 차단)
revoke execute on function public.hq_product_repurchase(text, text) from anon;
grant execute on function public.hq_product_repurchase(text, text) to authenticated;
