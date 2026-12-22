-- 상품분석 — 상품 '재구매율' 순위 (상품 단위 재구매)
-- 정의: 재구매 = 같은 회원이 "그 상품을 과거에도 구매한 적 있고" 다시 산 것.
--        신규 = 그 회원이 해당 상품을 생애 처음 구매한 건.
--        → 재구매율 = 재구매건수 ÷ 회원구매건수(신규+재구매). 비회원 제외.
--   · (회원, 상품) 쌍별로 전체 이력(구매이력 포함) 중 최초 구매 1건을 신규로 판정.
--   · 조회기간 집계 대상은 구매이력·강좌매출 제외. 매장/특판/테스트 분리는 프런트에서 처리.

-- (회원, 상품) 최초구매 탐색 가속용 복합 인덱스
create index if not exists idx_sales_cust_prod_soldat_id
  on public.sales (customer_id, product_id, sold_at, id);

create or replace function public.hq_product_repurchase(p_from text, p_to text)
returns table (
  store_name   text,
  branch_name  text,
  product_id   text,
  product_name text,
  klass        text,   -- 'new'(상품 첫구매) | 'repeat'(상품 재구매)
  cnt          bigint
)
language sql
stable
security definer           -- 함수 내부 sales 조회 시 RLS 우회. HQ 전용 집계.
set search_path = public
as $$
  with period as (
    -- 조회기간 '회원'의 상품 구매(구매이력·강좌 제외)
    select
      s.id, s.customer_id, s.store_name, s.branch_name,
      s.product_id, s.product_id::text as pid, p.name as pname
    from public.sales s
    join public.products p on p.id = s.product_id
    where s.sold_at::date >= p_from::date
      and s.sold_at::date <= p_to::date
      and s.payment is distinct from '구매이력'
      and s.payment is distinct from '강좌매출'
      and s.customer_id is not null
  ),
  pairs as (
    select distinct customer_id, product_id from period
  ),
  firsts as (
    -- (회원, 상품)별 최초 구매(전체 이력·구매이력 포함) 1건 — 인덱스로 회원당 1행만 조회
    select pr.customer_id, pr.product_id,
      (select f.id from public.sales f
         where f.customer_id = pr.customer_id
           and f.product_id = pr.product_id
         order by f.sold_at asc, f.id asc
         limit 1) as first_id
    from pairs pr
  )
  select
    p.store_name, p.branch_name, p.pid as product_id, p.pname as product_name,
    case when p.id = fr.first_id then 'new' else 'repeat' end as klass,
    count(*)::bigint as cnt
  from period p
  join firsts fr on fr.customer_id = p.customer_id and fr.product_id = p.product_id
  group by 1, 2, 3, 4, 5
  order by 1, 2, 3, 4, 5
$$;

-- 로그인 사용자만 호출(SECURITY DEFINER 이므로 anon 차단)
revoke execute on function public.hq_product_repurchase(text, text) from anon;
grant execute on function public.hq_product_repurchase(text, text) to authenticated;
