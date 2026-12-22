-- 상품분석 — 매장×월×상품 판매 집계(수량/매출액)
-- 용도: 전체매장/매장별 판매순위, 전월대비 증감, 판매 급증·급감.
--   · 선택월 + 전월(2개월) 범위를 한 번에 집계해 프런트에서 월별로 분해.
--   · klass(신규/재구매) 분류가 없어 가벼움(단순 group by). 분류는 hq_product_repurchase 에서 별도 처리.
--   · 매출 = price × quantity (반품 음수 price 로 자연 차감, 증정/시식 0).
--   · 수량 = 증정/시식 제외, 반품은 음수, 그 외 +quantity (월간결산 '판매수량'과 동일 규칙).
--   · 구매이력·강좌매출 제외. 매장/특판/테스트 분리는 프런트에서 store_name 으로 처리.
create or replace function public.hq_product_sales_monthly(p_from text, p_to text)
returns table (
  store_name   text,
  branch_name  text,
  ym           text,
  product_id   text,
  product_name text,
  qty          numeric,
  amt          numeric
)
language sql
stable
security definer           -- 함수 내부 sales 조회 시 RLS 우회. HQ 전용 집계.
set search_path = public
as $$
  select
    s.store_name,
    s.branch_name,
    to_char(s.sold_at::date, 'YYYY-MM') as ym,
    s.product_id::text as product_id,
    p.name as product_name,
    sum(
      case
        when s.payment in ('증정', '시식') then 0
        when s.payment = '반품' or s.price < 0 then -coalesce(s.quantity, 0)
        else coalesce(s.quantity, 0)
      end
    )::numeric as qty,
    sum(coalesce(s.price, 0) * coalesce(s.quantity, 0))::numeric as amt
  from public.sales s
  join public.products p on p.id = s.product_id
  where s.sold_at::date >= p_from::date
    and s.sold_at::date <= p_to::date
    and s.payment is distinct from '구매이력'
    and s.payment is distinct from '강좌매출'
  group by 1, 2, 3, 4, 5
  order by 1, 2, 3, 4
$$;

-- 로그인 사용자만 호출(SECURITY DEFINER 이므로 anon 차단)
revoke execute on function public.hq_product_sales_monthly(text, text) from anon;
grant execute on function public.hq_product_sales_monthly(text, text) to authenticated;
