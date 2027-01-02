# Independent Excel inputs

These unmodified Excel-authored comparison workbooks are from XlsxWriter commit
`af5927c110cf01571046a3138600f63b256ea89a`,
`xlsxwriter/test/comparison/xlsx_files/`. The corresponding comparison tests
identify them as reference files created in Excel. The upstream BSD-2-Clause
notice is included in LICENSE. No individual author claim is made.

- tutorial03.xlsx: 7,964 bytes, SHA-256 `4824d5c85b2bc94ffefd34d43fff1f90af3a333cffa2e08fb8a39404549aae8e`.
  Rent/Gas/Food/Gym costs 1000/100/300/50; SUM(C2:C5) cached1450,
  date serial41287, bold headings and currency/date formats, B width15.7109375.
- set_row01.xlsx: 7,069 bytes, SHA-256 `5254362c76dc7fafe5ad410e1fa4296e9dee9a5a51117c5cade5769bf145e06c`.
  Empty sheet with independent row heights; row2=1.5pt, row22=16.5pt.
- table05.xlsx: 10,802 bytes, SHA-256 `0f75c74a1e9ca82ff58c8adbec3a43dab1451614809d64978d2825fb1402f34e`.
  One sheet with a link in A1, a table in C3:F3, a picture and a comment with
  its VML drawing; columns C to F are 11 wide.

Immutable upstream: https://github.com/jmcnamara/XlsxWriter/tree/af5927c110cf01571046a3138600f63b256ea89a/xlsxwriter/test/comparison
