"""Writes the generated workbook of the whole-app comparison in the benchmark README: 100,000 rows of ten whole numbers,
a column K that sums each row and a column L that keeps a running total of K. L1 shows the last total, so a change to
any row shows on the first screen only once the whole chain is recalculated. The numbers come from a fixed seed, so
every copy is the same file. It uses the standard library only.

usage:
  python3 gen.py OUT.xlsx
"""

import random
import sys
import zipfile

ROWS = 100_000
COLUMNS = "ABCDEFGHIJ"
MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_RELATIONS = "http://schemas.openxmlformats.org/package/2006/relationships"
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'


def text(ref, value):
    return f'<c r="{ref}" t="inlineStr"><is><t>{value}</t></is></c>'


def sheet():
    random.seed(42)
    rows = []
    total = 0
    for r in range(2, ROWS + 2):
        values = [random.randint(1, 100) for _ in COLUMNS]
        total += sum(values)
        cells = "".join(f'<c r="{c}{r}"><v>{v}</v></c>' for c, v in zip(COLUMNS, values))
        running = f"L{r - 1}+K{r}" if r > 2 else f"K{r}"
        cells += f'<c r="K{r}"><f>SUM(A{r}:J{r})</f><v>{sum(values)}</v></c>'
        cells += f'<c r="L{r}"><f>{running}</f><v>{total}</v></c>'
        rows.append(f'<row r="{r}">{cells}</row>')
    header = "".join(text(f"{c}1", c) for c in COLUMNS) + text("K1", "Sum")
    header += f'<c r="L1"><f>L{ROWS + 1}</f><v>{total}</v></c>'
    rows.insert(0, f'<row r="1">{header}</row>')
    return f'{HEAD}<worksheet xmlns="{MAIN}"><sheetData>{"".join(rows)}</sheetData></worksheet>'


def parts():
    office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"
    worksheet = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
    types = "http://schemas.openxmlformats.org/package/2006/content-types"
    kinds = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    return {
        "[Content_Types].xml": f'{HEAD}<Types xmlns="{types}">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        f'<Override PartName="/xl/workbook.xml" ContentType="{kinds}.sheet.main+xml"/>'
        f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{kinds}.worksheet+xml"/></Types>',
        "_rels/.rels": f'{HEAD}<Relationships xmlns="{PACKAGE_RELATIONS}">'
        f'<Relationship Id="rId1" Type="{office}" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": f'{HEAD}<workbook xmlns="{MAIN}" xmlns:r="{RELATIONS}">'
        '<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'{HEAD}<Relationships xmlns="{PACKAGE_RELATIONS}">'
        f'<Relationship Id="rId1" Type="{worksheet}" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": sheet(),
    }


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as out:
        for name, body in parts().items():
            out.writestr(name, body)
