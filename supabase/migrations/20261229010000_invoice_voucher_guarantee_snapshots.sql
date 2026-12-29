alter table public.sales
  add column if not exists invoice_number text,
  add column if not exists store_tax_id_type_snapshot text not null default '',
  add column if not exists store_tax_id_snapshot text not null default '',
  add column if not exists store_address_snapshot text not null default '',
  add column if not exists voucher_status_snapshot text not null default 'sin_soporte',
  add column if not exists payment_reference_snapshot text not null default '',
  add column if not exists voucher_url_snapshot text not null default '';

update public.sales sale
set invoice_number = coalesce(sale.invoice_number, sale.sale_number)
where sale.invoice_number is null;

create or replace function public.snapshot_sale_invoice()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_store public.stores%rowtype;
begin
  select * into v_store
  from public.stores
  where id = new.store_id;
  new.invoice_number := coalesce(nullif(trim(coalesce(new.invoice_number,'')),''), new.sale_number);
  new.store_tax_id_type_snapshot := coalesce(v_store.tax_id_type,'');
  new.store_tax_id_snapshot := coalesce(v_store.tax_id,'');
  new.store_address_snapshot := coalesce(v_store.main_address,v_store.pickup_address,'');
  new.voucher_status_snapshot := case
    when new.payment_method in ('Efectivo','Crédito') then 'conciliado'
    else 'pendiente_verificacion'
  end;
  return new;
end;
$$;

drop trigger if exists sales_snapshot_invoice_before_insert on public.sales;
create trigger sales_snapshot_invoice_before_insert
before insert on public.sales
for each row execute function public.snapshot_sale_invoice();

notify pgrst, 'reload schema';
