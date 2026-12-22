-- 본사 매출조회 — 매장매출 신규/재구매/비회원 구분 집계
-- 판정 기준: 각 회원의 "생애 최초 구매 1건"(전체 sales 이력, 과거 구매이력 포함)만 신규,
--            그 외 회원 구매는 재구매, 회원 연결이 없는 판매는 비회원.
-- 반환: 조회기간 내 매출(구매이력 제외)을 매장/지점/일자/결제/구분별로 집계.
--       매장/특판/강좌/테스트매장 분리는 프런트에서 기존 로직대로 처리한다.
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
as $$
  with ranked as (
    select
      s.id,
      s.customer_id,
      s.sold_at,
      s.store_name,
      s.branch_name,
      s.payment,
      (coalesce(s.price, 0) * coalesce(s.quantity, 0))::numeric as line_amt,
      case
        when s.customer_id is null then 0
        -- 회원별 전체 이력(구매이력 포함) 상 최초 거래 = 신규
        else row_number() over (
          partition by s.customer_id
          order by s.sold_at asc, s.id asc
        )
      end as rn
    from public.sales s
  )
  select
    r.store_name,
    r.branch_name,
    (r.sold_at::date)::text as sold_at,
    r.payment,
    case
      when r.customer_id is null then 'guest'
      when r.rn = 1 then 'new'
      else 'repeat'
    end as klass,
    count(*)::bigint as cnt,
    sum(r.line_amt) as amt
  from ranked r
  where r.sold_at::date >= p_from::date
    and r.sold_at::date <= p_to::date
    and r.payment is distinct from '구매이력'
  group by
    r.store_name,
    r.branch_name,
    (r.sold_at::date)::text,
    r.payment,
    case
      when r.customer_id is null then 'guest'
      when r.rn = 1 then 'new'
      else 'repeat'
    end
  -- 페이지네이션(range) 안정성을 위해 정렬 고정
  order by
    r.store_name,
    r.branch_name,
    (r.sold_at::date)::text,
    r.payment,
    case
      when r.customer_id is null then 'guest'
      when r.rn = 1 then 'new'
      else 'repeat'
    end
$$;

-- 호출 권한 (PostgREST 경유)
grant execute on function public.hq_sales_newrepeat(text, text) to anon, authenticated;
