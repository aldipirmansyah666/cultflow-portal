#!/usr/bin/env python3
"""
Baca file Excel Binary (.xlsb) menggunakan pyxlsb dan normalisasi
ke format matriks baris yang konsisten dengan parser di aplikasi.

Library: pyxlsb (pip install pyxlsb)
"""

import sys
import json
import os


def read_xlsb_file(filepath: str) -> dict:
    """
    Baca file .xlsb dan return dict berisi:
    - sheetNames: daftar nama sheet
    - sheetsData: list of {name, rows} di setiap sheet
      rows berupa list of list of cell values.

    Setiap cell value adalah tipe data primitif Python (str, int, float, None).
    """
    sheets_data = []
    sheet_names = []

    # pyxlsb membuka workbook binary dan mengiterasi sheet
    from pyxlsb import open_workbook_as_rows

    with open_workbook_as_rows(filepath) as workbook:
        for sheet in workbook:
            sheet_names.append(sheet.name)
            rows = []
            for row in sheet:
                # row.cells berisi objek Cell
                row_data = []
                for cell in row.cells:
                    # nilai cell ada di cell.v (value)
                    # bisa berupa int, float, str, atau None
                    row_data.append(cell.v)
                rows.append(row_data)
            sheets_data.append({
                "name": sheet.name,
                "rows": rows,
            })

    return {
        "sheetNames": sheet_names,
        "sheetsData": sheets_data,
    }


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No file path provided"}))
        sys.exit(1)

    filepath = sys.argv[1]

    # Validasi file exists
    if not os.path.exists(filepath):
        print(json.dumps({"error": f"File not found: {filepath}"}))
        sys.exit(1)

    # Validasi ekstensi .xlsb
    if not filepath.lower().endswith(".xlsb"):
        print(json.dumps({"error": f"File bukan ekstensi .xlsb: {filepath}"}))
        sys.exit(1)

    try:
        result = read_xlsb_file(filepath)
        print(json.dumps(result))
    except Exception as e:
        print(json.dumps({"error": f"Python error: {str(e)}"}))
        sys.exit(1)


if __name__ == "__main__":
    main()