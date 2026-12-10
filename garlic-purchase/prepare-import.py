
"""Review a local purchase workbook or stream its transactional import SQL to stdout."""

import argparse
from collections import Counter
from datetime import date
import base64
import json
import sys
from uuid import NAMESPACE_URL, uuid5

from openpyxl import load_workbook


def read_workbook(path):
    workbook = load_workbook(path, data_only=True, read_only=True)
    suppliers = {}
    receipts = {}
    try:
        master = workbook["仕入先一覧表"]
        if [master[key].value for key in ("A5", "B5", "D5", "E5", "F5")] != [
            "№", "仕入先名", "№", "仕入先名", "担当"
        ]:
            raise ValueError("仕入先一覧表の見出しを確認してください。")
        for row_no, (farm_no, farm, _, vendor_no, vendor, contact) in enumerate(
            master.iter_rows(min_row=6, max_col=6, values_only=True), start=6
        ):
            for kind, code, name, handler in (
                ("農家", farm_no, farm, None), ("業者", vendor_no, vendor, contact)
            ):
                if name is None or not str(name).strip():
                    continue
                key = (kind, code)
                maximum = 999 if kind == "農家" else 99
                if type(code) is not int or not 1 <= code <= maximum or key in suppliers:
                    raise ValueError(f"仕入先一覧表の{row_no}行目の番号を確認してください。")
                suppliers[key] = dict(kind=kind, code=code, name=name, contact=handler or "", active=True)

        sheet = workbook["にんにく仕入管理"]
        headers = ["№", "年", "月", "日", "管理番号", "農家/業者", "仕入先名",
                   "エイト／青幸", "規格", "数量", "価格(下)", "価格(上)", "糖度", "管理番号",
                   "仕入れ値", None, "仕切書番号", "担当"]
        if list(next(sheet.iter_rows(min_row=3, max_row=3, min_col=2, max_col=19, values_only=True))) != headers:
            raise ValueError("にんにく仕入管理の見出しを確認してください。")
        for row_no, row in enumerate(sheet.iter_rows(min_row=4, min_col=2, max_col=19, values_only=True), start=4):
            (serial, year, month, day, code, kind, cached_name, company, grade, quantity, low, high,
             brix, cached_number, purchase_value, _, statement, handler) = row
            if code is None and not any(value is not None for value in (month, day, grade, quantity)):
                continue
            master_record = suppliers.get((kind, code))
            if not master_record or master_record["name"] != cached_name:
                raise ValueError(f"にんにく仕入管理の{row_no}行目の仕入先を確認してください。")
            try:
                purchase_date = date(2018 + year, month, day)
            except (TypeError, ValueError):
                raise ValueError(f"にんにく仕入管理の{row_no}行目の仕入日を確認してください。") from None
            expected_number = f"{year}{code:03}" if kind == "農家" else f"{year}{month:02}{day:02}{code:02}"
            key = (purchase_date.year, serial)
            if expected_number != str(cached_number) or type(serial) is not int or serial < 1 or key in receipts:
                raise ValueError(f"にんにく仕入管理の{row_no}行目の番号を確認してください。")
            receipt_id = str(uuid5(NAMESPACE_URL, f"garlic-purchase:{purchase_date.year}:{serial}"))
            receipts[key] = dict(
                id=receipt_id, receipt_date=purchase_date.isoformat(), entry_no=serial, harvest_year=2018 + year,
                supplier_kind=kind, supplier_code=code, supplier_name=cached_name, company=company, grade=grade,
                quantity=quantity, quantity_unit="", price_low=low, price_high=high, brix=brix,
                purchase_value=purchase_value, statement_no="" if statement is None else str(statement), handler=handler or "", mark="",
            )
    finally:
        workbook.close()
    if not suppliers or not receipts:
        raise ValueError("仕入先または仕入明細が見つかりません。")
    return list(suppliers.values()), list(receipts.values())


def sql_payload(rows):
    encoded = base64.b64encode(json.dumps(rows, ensure_ascii=False, allow_nan=False).encode()).decode()
    return f"convert_from(decode('{encoded}', 'base64'), 'UTF8')::jsonb"


def make_sql(suppliers, receipts):
    # Row-by-row field comparisons include both blanks and zero. Any conflict cancels the entire import.
    return f"""begin;
set local search_path = pg_catalog, garlic_purchase_private;
lock table public.producers, receipts, suppliers, masters in share row exclusive mode;

create temp table import_suppliers on commit drop as
select * from jsonb_populate_recordset(null::suppliers, {sql_payload(suppliers)});
create temp table import_receipts on commit drop as
select * from jsonb_populate_recordset(null::receipts, {sql_payload(receipts)});

insert into public.producers (producer_source, producer_no, producer_name, active)
select 'A', lpad(code::text, 3, '0'), name, active from import_suppliers where kind = '農家'
on conflict (producer_source, producer_no) do nothing;

insert into suppliers (kind, code, name, contact, active)
select kind, code, name, contact, active from import_suppliers where kind = '業者'
on conflict (kind, code) do nothing;

insert into masters (kind, name)
select 'handler', handler from import_receipts where btrim(handler, ' 　') <> ''
union
select 'grade', grade from import_receipts
on conflict (kind, name) do nothing;

insert into receipts (id, receipt_date, harvest_year, entry_no, supplier_kind, supplier_code, supplier_name, company, grade, quantity,
  quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, mark)
select id, receipt_date, harvest_year, entry_no, supplier_kind, supplier_code, supplier_name, company, grade, quantity,
  quantity_unit, price_low, price_high, brix, purchase_value, statement_no, handler, mark from import_receipts
on conflict (harvest_year, entry_no) do nothing;

do $check$
begin
  if exists (
    select 1 from import_suppliers i left join suppliers s using (kind, code)
    where i.kind = '業者' and (i.kind, i.code, i.name, i.contact, i.active) is distinct from (s.kind, s.code, s.name, s.contact, s.active)
  ) then raise exception '既存の仕入先と内容が異なるため取り込みを中断しました。'; end if;
  if exists (
    select 1 from import_receipts i left join receipts r on r.harvest_year = i.harvest_year and r.entry_no = i.entry_no
    where (to_jsonb(i) - array['id','management_no','updated_at','updated_by','shared_producer_source','shared_producer_no','legacy_supplier_kind'])
          is distinct from (to_jsonb(r) - array['id','management_no','updated_at','updated_by','shared_producer_source','shared_producer_no','legacy_supplier_kind'])
  ) then raise exception '既存の仕入明細と内容が異なるため取り込みを中断しました。'; end if;
end $check$;
commit;
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook")
    parser.add_argument("--sql", action="store_true", help="Write sensitive import SQL to stdout")
    args = parser.parse_args()
    try:
        suppliers, receipts = read_workbook(args.workbook)
        counts = Counter(row["kind"] for row in suppliers)
        print(f"農家 {counts['農家']}件 / 業者 {counts['業者']}件 / 仕入明細 {len(receipts)}件", file=sys.stderr)
        if args.sql:
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stdout.write(make_sql(suppliers, receipts))
    except ValueError as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
