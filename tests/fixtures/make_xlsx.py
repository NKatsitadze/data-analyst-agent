# Builds tests/fixtures/sales.xlsx (two sheets, a real date column) for the UI test.
# Run: uv run --with openpyxl python3 tests/fixtures/make_xlsx.py
import datetime
import pathlib

import openpyxl

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Sales"
ws.append(["region", "sold_on", "amount"])
ws.append(["North", datetime.date(2024, 5, 1), 10.5])
ws.append(["South", datetime.date(2024, 5, 2), 7])
notes = wb.create_sheet("Notes")
notes.append(["note"])
notes.append(["hello"])
wb.save(pathlib.Path(__file__).with_name("sales.xlsx"))
