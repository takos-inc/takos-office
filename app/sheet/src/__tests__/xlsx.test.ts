import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { exportXlsx, importXlsx } from "../lib/xlsx.ts";
import { readOfficePackage, isOfficeRelationship } from "../../../shared/lib/office-package.ts";
import { readOfficeArchive, writeOfficeArchive } from "../../../shared/lib/office-archive.ts";
import { applyNumberFormat } from "../lib/number-format.ts";
import ExcelJS from "exceljs";

const fixture = (name: string) => readFile(new URL(`./fixtures/xlsx/${name}`, import.meta.url));

test("a valid workbook without optional book views opens its first sheet", async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("First").getCell("A1").value = 10;
  workbook.addWorksheet("Second").getCell("A1").value = { formula: "First!A1", result: 10 };
  const { spreadsheet } = await importXlsx(new Uint8Array(await workbook.xlsx.writeBuffer()));
  expect(spreadsheet.sheets.map(sheet => sheet.name)).toEqual(["First", "Second"]);
  expect(spreadsheet.activeSheetId).toBe(spreadsheet.sheets[0].id);
  expect(spreadsheet.sheets[1].cells.A1.value).toBe("=First!A1");
});

async function withCells(rows: string, date1904 = false) {
  const parts = await readOfficeArchive(new Uint8Array(await fixture("tutorial03.xlsx")));
  const name = "xl/worksheets/sheet1.xml", xml = new TextDecoder().decode(parts.get(name));
  parts.set(name, new TextEncoder().encode(xml.replace(/<sheetData>[\s\S]*?<\/sheetData>/, `<sheetData>${rows}</sheetData>`)));
  if (date1904) {
    const workbook = new TextDecoder().decode(parts.get("xl/workbook.xml"));
    parts.set("xl/workbook.xml", new TextEncoder().encode(workbook.replace(/<workbookPr[^>]*\/>/, '<workbookPr date1904="1"/>')));
  }
  return writeOfficeArchive(parts);
}

test("typed literals and shared-formula followers retain their original Excel meaning", async () => {
  const bytes = await withCells('<row r="1"><c r="A1" t="inlineStr"><is><t>123</t></is></c><c r="B1"><v>5</v></c><c r="C1"><f t="shared" ref="C1:C2" si="0">B1*2</f><v>10</v></c><c r="D1" t="inlineStr"><is><t>=1+1</t></is></c><c r="E1" t="b"><v>1</v></c><c r="F1" t="e"><v>#N/A</v></c></row><row r="2"><c r="B2"><v>7</v></c><c r="C2"><f t="shared" si="0"/><v>14</v></c></row>');
  const imported = await importXlsx(bytes), cells = imported.spreadsheet.sheets[0].cells;
  expect(cells.A1).toMatchObject({ value: "123", valueType: "text" });
  expect(cells.D1).toMatchObject({ value: "=1+1", valueType: "text" });
  expect(cells.E1).toMatchObject({ value: "TRUE", valueType: "boolean" });
  expect(cells.F1).toMatchObject({ value: "#N/A", valueType: "error" });
  expect(cells.C2).toMatchObject({ value: "=B2*2", computed: "14", computedType: "number" });
  const exported = await exportXlsx(imported.spreadsheet);
  const again = (await importXlsx(new Uint8Array(await exported.blob.arrayBuffer()))).spreadsheet.sheets[0].cells;
  expect(again.A1.valueType).toBe("text");
  expect(again.D1.valueType).toBe("text");
  expect(again.E1.valueType).toBe("boolean");
  expect(again.F1.valueType).toBe("error");
});

test("1904 date cells and date-formula caches normalize to the existing editor's date system", async () => {
  const imported = await importXlsx(await withCells('<row r="1"><c r="A1" s="2"><v>0</v></c><c r="B1" s="2"><f>A1</f><v>0</v></c></row>', true));
  const cells = imported.spreadsheet.sheets[0].cells;
  expect(cells.A1.value).toBe("1462");
  expect(cells.B1.computed).toBe("1462");
  expect(applyNumberFormat(cells.A1.value, cells.A1.format?.numberFormat)).toBe("January 1 1904");
});

test("unsafe formula hyperlinks are refused without refusing safe ordinary hyperlinks", async () => {
  const formula = (target: string) => withCells(`<row r="1"><c r="A1" t="str"><f>HYPERLINK("${target}","link")</f><v>link</v></c></row>`);
  await expect(importXlsx(await formula("javascript:alert(1)"))).rejects.toMatchObject({ code: "unsafe" });
  expect((await importXlsx(await formula("https://example.com/"))).spreadsheet.sheets[0].cells.A1.computed).toBe("link");
});

test("external workbook references fail closed across quoted sheet names and operators", async () => {
  const formula = (value: string) => withCells(`<row r="1"><c r="A1"><f>${value}</f><v>1</v></c></row>`);
  await expect(importXlsx(await formula("A1+'C:\\reports\\[outside.xlsx]Sheet 1'!B2"))).rejects.toMatchObject({ code: "unsafe" });
  await expect(importXlsx(await formula(`A1+'Sheet "quoted" [outside.xlsx]Sheet 1'!B2`))).rejects.toMatchObject({ code: "unsafe" });
  await expect(importXlsx(await formula("SUM(A1, 'C:\\reports\\[outside.xlsx]Sheet 1'!B2)"))).rejects.toMatchObject({ code: "unsafe" });
  await expect(importXlsx(await formula("A1+[outside.xlsx]Sheet1!B2"))).rejects.toMatchObject({ code: "unsafe" });
});

test("formula strings and quoted sheet names containing double quotes remain ordinary content", async () => {
  const formula = `IF(A1="[outside.xlsx]Sheet!B2",'Sheet "quoted"'!A1,0)`;
  const bytes = await withCells(`<row r="1"><c r="A1" t="inlineStr"><is><t>=not a formula</t></is></c><c r="B1"><f>${formula}</f><v>0</v></c></row>`);
  const cells = (await importXlsx(bytes)).spreadsheet.sheets[0].cells;
  expect(cells.A1).toMatchObject({ value: "=not a formula", valueType: "text" });
  expect(cells.B1.value).toBe("=" + formula);
});

test("defined names remain symbolic metadata instead of being expanded or lost by the codec", async () => {
  const parts = await readOfficeArchive(new Uint8Array(await fixture("set_row01.xlsx")));
  const workbook = new TextDecoder().decode(parts.get("xl/workbook.xml"));
  parts.set("xl/workbook.xml", new TextEncoder().encode(workbook.replace("</sheets>", '</sheets><definedNames><definedName name="Area">Sheet1!$A$1:$CV$101</definedName></definedNames>')));
  const imported = await importXlsx(await writeOfficeArchive(parts));
  expect(imported.spreadsheet.definedNames).toEqual([{ name: "Area", reference: "Sheet1!$A$1:$CV$101" }]);
  const output = await exportXlsx(imported.spreadsheet);
  const pkg = await readOfficePackage(new Uint8Array(await output.blob.arrayBuffer()));
  const xml = pkg.xmlParts.get(pkg.mainPart)!, ns = xml.documentElement!.namespaceURI!;
  expect(xml.getElementsByTagNameNS(ns, "definedName").item(0)?.textContent).toBe("Sheet1!$A$1:$CV$101");
});

test("an independent Excel workbook retains values, formula cache, date/currency formats and column width", async () => {
  const { spreadsheet } = await importXlsx(new Uint8Array(await fixture("tutorial03.xlsx")));
  const sheet = spreadsheet.sheets[0];
  expect(sheet.cells.A1.value).toBe("Item");
  expect(sheet.cells.A1.valueType).toBe("text");
  expect(sheet.cells.A1.format?.bold).toBe(true);
  expect(sheet.cells.C2.value).toBe("1000");
  expect(sheet.cells.C2.valueType).toBe("number");
  expect(sheet.cells.C6.value).toBe("=SUM(C2:C5)");
  expect(sheet.cells.C6.computed).toBe("1450");
  expect(sheet.cells.C6.computedType).toBe("number");
  expect(sheet.cells.B2.value).toBe("41287");
  expect(sheet.cells.B2.format?.numberFormat).toBe("mmmm\\ d\\ yyyy");
  expect(sheet.cells.C2.format?.numberFormat).toBe("\\$#,##0");
  expect(sheet.colWidths[1]).toBeCloseTo(114.9765625, 6);
});

test("a compact merge range cannot materialize more than the admitted cell budget inside the codec", async () => {
  const parts = await readOfficeArchive(new Uint8Array(await fixture("set_row01.xlsx")));
  const name = "xl/worksheets/sheet1.xml";
  const xml = new TextDecoder().decode(parts.get(name));
  parts.set(name, new TextEncoder().encode(xml.replace("</worksheet>", '<mergeCells count="1"><mergeCell ref="A1:CV101"/></mergeCells></worksheet>')));
  await expect(importXlsx(await writeOfficeArchive(parts))).rejects.toThrow("too large");
});

test("a foreign namespace cannot bypass the pre-codec merge budget", async () => {
  const parts = await readOfficeArchive(new Uint8Array(await fixture("set_row01.xlsx")));
  const name = "xl/worksheets/sheet1.xml", xml = new TextDecoder().decode(parts.get(name));
  parts.set(name, new TextEncoder().encode(xml.replace("</worksheet>", '<mergeCells xmlns="urn:foreign" count="1"><mergeCell ref="A1:CV101"/></mergeCells></worksheet>')));
  await expect(importXlsx(await writeOfficeArchive(parts))).rejects.toThrow();
});

test("Excel export writes real worksheet formula/cache and retained custom formats into a standard package", async () => {
  const { spreadsheet } = await importXlsx(new Uint8Array(await fixture("tutorial03.xlsx")));
  const output = await exportXlsx(spreadsheet);
  expect(output.blob.type).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const pkg = await readOfficePackage(new Uint8Array(await output.blob.arrayBuffer()));
  const worksheet = [...pkg.relationships.get(pkg.mainPart)!.values()].find(r => isOfficeRelationship(r, "worksheet"))!;
  const xml = pkg.xmlParts.get(worksheet.target)!, ns = xml.documentElement!.namespaceURI!;
  const sum = Array.from(xml.getElementsByTagNameNS(ns, "c")).find(c => c.getAttribute("r") === "C6")!;
  expect(sum.getElementsByTagNameNS(ns, "f").item(0)?.textContent).toBe("SUM(C2:C5)");
  expect(sum.getElementsByTagNameNS(ns, "v").item(0)?.textContent).toBe("1450");
  const formats = pkg.xmlParts.get("xl/styles.xml")!;
  expect(Array.from(formats.getElementsByTagNameNS(ns, "numFmt")).map(f => f.getAttribute("formatCode"))).toContain("mmmm\\ d\\ yyyy");
  const reimported = await importXlsx(new Uint8Array(await output.blob.arrayBuffer()));
  expect(reimported.spreadsheet.sheets[0].cells.C6.computed).toBe("1450");
  expect(reimported.spreadsheet.sheets[0].cells.A1.valueType).toBe("text");
});

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);

/** Every name that the library receives, and a chance to change what it loaded. */
async function watchingCodec<T>(run: () => Promise<T>, afterLoad?: (workbook: ExcelJS.Workbook) => void) {
  const codec = Object.getPrototypeOf(new ExcelJS.Workbook().xlsx), load = codec.load;
  const received: string[][] = [];
  codec.load = async function (this: unknown, data: ArrayBuffer, options?: unknown) {
    received.push([...(await readOfficeArchive(new Uint8Array(data.slice(0)))).keys()]);
    const workbook = await load.call(this, data, options);
    afterLoad?.(workbook);
    return workbook;
  };
  try { return { result: await run(), received }; } finally { codec.load = load; }
}

async function tutorial(change: (parts: Map<string, Uint8Array>) => void) {
  const parts = await readOfficeArchive(new Uint8Array(await fixture("tutorial03.xlsx")));
  change(parts);
  return writeOfficeArchive(parts);
}

const sheetXml = (rows: string, extra = "") => bytes(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData>${extra}</worksheet>`);

test("the library receives only the parts that were checked", async () => {
  // None of these is a worksheet of the workbook, but each name looks like one to the library.
  const hidden = ["xl/worksheets/sheet2.xml", "xl/worksheets/sheet3.xml.bin", "other/xl/worksheets/sheet4.xml"];
  const file = await tutorial((parts) => {
    for (const name of hidden) parts.set(name, sheetXml('<row r="5000"><c r="A5000"><v>1</v></c></row>', '<mergeCells count="1"><mergeCell ref="A1:CV3000"/></mergeCells>'));
    parts.set("xl/media/image1.png", new Uint8Array(64));
  });
  const { result, received } = await watchingCodec(() => importXlsx(file));
  expect(received).toHaveLength(1);
  expect(received[0].sort()).toEqual(["docProps/core.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"]);
  expect(result.spreadsheet.sheets.map(sheet => sheet.name)).toEqual(["Sheet1"]);
  expect(result.spreadsheet.sheets[0].cells.C6.computed).toBe("1450");
});

test("a part that a relationship gives another purpose is not read as a worksheet", async () => {
  const name = "xl/worksheets/sheet7.xml";
  const file = await tutorial((parts) => {
    parts.set(name, sheetXml('<row r="5000"><c r="A5000"><v>1</v></c></row>'));
    const rels = text(parts.get("xl/_rels/workbook.xml.rels"));
    parts.set("xl/_rels/workbook.xml.rels", bytes(rels.replace('Target="styles.xml"', 'Target="worksheets/sheet7.xml"')));
  });
  const { received } = await watchingCodec(() => importXlsx(file).catch(() => undefined));
  expect(received.flat()).not.toContain(name);
});

test("a worksheet, styles or shared-strings part that was not read as XML makes the file invalid", async () => {
  for (const name of ["worksheets/sheet1.xml", "styles.xml", "sharedStrings.xml", "theme/theme1.xml"]) {
    const file = await tutorial((parts) => {
      const part = `xl/${name}`, content = parts.get(part)!;
      parts.delete(part);
      parts.set(`${part}.bin`, name.startsWith("worksheets/") ? sheetXml('<row r="1001"><c r="A1001"><v>1</v></c></row>') : content);
      for (const from of ["xl/_rels/workbook.xml.rels", "[Content_Types].xml"]) parts.set(from, bytes(text(parts.get(from)).replace(`${name}"`, `${name}.bin"`)));
    });
    await expect(importXlsx(file)).rejects.toMatchObject({ code: "invalid" });
  }
});

test("external data is refused whatever the name of its part ends with", async () => {
  for (const name of ["xl/externalLinks/externalLink1.bin", "xl/queryTables/queryTable1", "xl/connections.bin", "xl/Connections.xml"]) {
    await expect(importXlsx(await tutorial((parts) => parts.set(name, bytes("<a/>"))))).rejects.toMatchObject({ code: "unsafe" });
  }
});

test("the row, column and cell limits also hold for what the library returns", async () => {
  const load = async (afterLoad: (sheet: ExcelJS.Worksheet) => void) =>
    watchingCodec(async () => importXlsx(new Uint8Array(await fixture("tutorial03.xlsx"))), (workbook) => afterLoad(workbook.worksheets[0]));
  await expect(load((sheet) => { sheet.getCell("A1001").value = 1; })).rejects.toMatchObject({ code: "too-large" });
  await expect(load((sheet) => { sheet.getCell("CW1").value = 1; })).rejects.toMatchObject({ code: "too-large" });
  await expect(load((sheet) => { sheet.getRow(1001).height = 20; })).rejects.toMatchObject({ code: "too-large" });
  await expect(load((sheet) => { sheet.getColumn(101).width = 20; })).rejects.toMatchObject({ code: "too-large" });
  await expect(load((sheet) => {
    for (let row = 1; row <= 101; row++) for (let column = 1; column <= 100; column++) sheet.getCell(row, column).value = 1;
  })).rejects.toMatchObject({ code: "too-large" });
  const { result } = await load((sheet) => { sheet.getCell("CV1000").value = 7; });
  expect(result.spreadsheet.sheets[0].cells.CV1000.value).toBe("7");
});

test("an independent Excel workbook with a link, table, picture and comment keeps its cells", async () => {
  const file = new Uint8Array(await fixture("table05.xlsx"));
  const { result, received } = await watchingCodec(() => importXlsx(file));
  expect(received[0].filter(name => name.startsWith("xl/worksheets/")).sort()).toEqual(["xl/worksheets/_rels/sheet1.xml.rels", "xl/worksheets/sheet1.xml"]);
  expect(received[0].filter(name => /drawings|media|tables|comments/.test(name))).toEqual([]);
  const [sheet] = result.spreadsheet.sheets;
  expect(Object.fromEntries(Object.entries(sheet.cells).map(([address, cell]) => [address, cell.value]))).toEqual({ A1: "http://perl.com/", C3: "Column1", D3: "Column2", E3: "Column3", F3: "Column4" });
  expect(sheet.colWidths).toEqual({ 2: 82, 3: 82, 4: 82, 5: 82 });
  // The picture, the table and the comment have no place in the editor.
  expect(result.hasUnsupportedContent).toBe(true);
});

const officeRels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relsXml = (items: readonly (readonly [id: string, type: string, target: string, external?: boolean])[]) =>
  bytes(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target, external]) => `<Relationship Id="${id}" Type="${officeRels}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`);

test("a workbook laid out as Google Sheets writes it imports without document properties", async () => {
  // No docProps, and a drawing for every sheet, also for one without pictures.
  const sheet = (rows: string, rest = "") => bytes(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${officeRels}"><sheetPr/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr customHeight="1" defaultColWidth="12.63" defaultRowHeight="15.75"/><sheetData>${rows}</sheetData>${rest}<drawing r:id="rId1"/></worksheet>`);
  const drawing = bytes('<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>');
  const file = await tutorial((parts) => {
    for (const name of ["docProps/app.xml", "docProps/core.xml", "xl/calcChain.xml"]) parts.delete(name);
    parts.set("_rels/.rels", relsXml([["rId1", "officeDocument", "xl/workbook.xml"]]));
    parts.set("xl/workbook.xml", bytes(`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${officeRels}"><workbookPr/><sheets><sheet state="visible" name="Plan" sheetId="1" r:id="rId4"/><sheet state="visible" name="Links" sheetId="2" r:id="rId5"/></sheets><definedNames/><calcPr/></workbook>`));
    parts.set("xl/_rels/workbook.xml.rels", relsXml([["rId1", "theme", "theme/theme1.xml"], ["rId2", "styles", "styles.xml"], ["rId3", "sharedStrings", "sharedStrings.xml"], ["rId4", "worksheet", "worksheets/sheet1.xml"], ["rId5", "worksheet", "worksheets/sheet2.xml"]]));
    parts.set("xl/worksheets/sheet1.xml", sheet('<row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>a&#13;b</t></is></c></row><row r="2"><c r="A2"><f>1+1</f><v>2</v></c></row>'));
    parts.set("xl/worksheets/sheet2.xml", sheet('<row r="1"><c r="A1" t="inlineStr"><is><t>Site</t></is></c></row>', '<hyperlinks><hyperlink r:id="rId2" ref="A1"/></hyperlinks>'));
    parts.set("xl/worksheets/_rels/sheet1.xml.rels", relsXml([["rId1", "drawing", "../drawings/drawing1.xml"]]));
    parts.set("xl/worksheets/_rels/sheet2.xml.rels", relsXml([["rId1", "drawing", "../drawings/drawing2.xml"], ["rId2", "hyperlink", "https://example.com/", true]]));
    parts.set("xl/drawings/drawing1.xml", drawing); parts.set("xl/drawings/drawing2.xml", drawing);
  });
  const { spreadsheet } = await importXlsx(file);
  expect(spreadsheet.title).toBe("");
  expect(spreadsheet.sheets.map(sheet => sheet.name)).toEqual(["Plan", "Links"]);
  expect(spreadsheet.sheets[0].cells.A1).toMatchObject({ value: "Item", format: { bold: true } });
  expect(spreadsheet.sheets[0].cells.B1.value).toBe("a\rb");
  expect(spreadsheet.sheets[0].cells.A2).toMatchObject({ value: "=1+1", computed: "2" });
  expect(spreadsheet.sheets[1].cells.A1.value).toBe("Site");
});

test("a comment whose VML is not well-formed does not stop the import, and the title is kept", async () => {
  // Excel and LibreOffice write comment shapes as VML, where a line break is an open <br>.
  const file = await tutorial((parts) => {
    const name = "xl/worksheets/sheet1.xml";
    parts.set(name, bytes(text(parts.get(name)).replace("</worksheet>", '<legacyDrawing r:id="rId1"/></worksheet>')));
    parts.set("xl/worksheets/_rels/sheet1.xml.rels", relsXml([["rId1", "vmlDrawing", "../drawings/vmlDrawing1.vml"], ["rId2", "comments", "../comments1.xml"], ["rId3", "printerSettings", "../printerSettings/printerSettings1.bin"]]));
    parts.set("xl/comments1.xml", bytes('<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>A</author></authors><commentList><comment ref="A1" authorId="0"><text><t>Note</t></text></comment></commentList></comments>'));
    parts.set("xl/drawings/vmlDrawing1.vml", bytes('<xml xmlns:v="urn:schemas-microsoft-com:vml"><v:shape><v:textbox><div>one<br>two</div></v:textbox></v:shape></xml>'));
    parts.set("xl/printerSettings/printerSettings1.bin", new Uint8Array(32));
    parts.set("docProps/core.xml", bytes(text(parts.get("docProps/core.xml")).replace("<dc:creator>", "<dc:title>Household</dc:title><dc:creator>")));
  });
  const { spreadsheet, hasUnsupportedContent } = await importXlsx(file);
  expect(spreadsheet.title).toBe("Household");
  expect(spreadsheet.sheets[0].cells.C6.value).toBe("=SUM(C2:C5)");
  expect(hasUnsupportedContent).toBe(true);
});
