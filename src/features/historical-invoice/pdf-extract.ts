import 'server-only';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';
import type { HistoricalExtractionStatus } from '@/models/HistoricalInvoice';

/**
 * Pure-JavaScript PDF text extractor built on top of the existing `pdf-lib`
 * dependency and Node zlib streams — zero external OCR calls and zero extra
 * packages. Reconstructs reading-order lines from page content streams and
 * Form XObjects using each font's `/ToUnicode` CMap (for Identity-H / Type0
 * subset fonts used by Chrome, Word, and macOS Preview) or WinAnsi / standard
 * PDF encodings.
 */

export interface ExtractedTextSegment {
  x: number;
  y: number;
  text: string;
}

export interface ExtractedPdfResult {
  text: string;
  pagesText: string[];
  pagesSegments: ExtractedTextSegment[][];
  pageCount: number;
  readableCharCount: number;
  status: Extract<HistoricalExtractionStatus, 'extracted' | 'manual-review-required' | 'failed'>;
  warning: string | null;
}

type Matrix = [number, number, number, number, number, number];

interface FontInfo {
  isTwoByte: boolean;
  toUnicode: Map<number, string>;
  differences: Map<number, string>;
}

interface TextRun {
  x: number;
  y: number;
  fontPt: number;
  text: string;
}

const IDENTITY_MATRIX: Matrix = [1, 0, 0, 1, 0, 0];

function mulMatrix(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

const WIN_ANSI_EXT: Record<number, string> = {
  0x80: '€',
  0x82: '‚',
  0x83: 'ƒ',
  0x84: '„',
  0x85: '…',
  0x86: '†',
  0x87: '‡',
  0x88: 'ˆ',
  0x89: '‰',
  0x8a: 'Š',
  0x8b: '‹',
  0x8c: 'Œ',
  0x8e: 'Ž',
  0x91: '‘',
  0x92: '’',
  0x93: '“',
  0x94: '”',
  0x95: '•',
  0x96: '–',
  0x97: '—',
  0x98: '˜',
  0x99: '™',
  0x9a: 'š',
  0x9b: '›',
  0x9c: 'œ',
  0x9e: 'ž',
  0x9f: 'Ÿ',
};

const GLYPH_NAME_MAP: Record<string, string> = {
  space: ' ',
  exclam: '!',
  quotedbl: '"',
  numbersign: '#',
  dollar: '$',
  percent: '%',
  ampersand: '&',
  quotesingle: "'",
  parenleft: '(',
  parenright: ')',
  asterisk: '*',
  plus: '+',
  comma: ',',
  hyphen: '-',
  minus: '-',
  period: '.',
  slash: '/',
  colon: ':',
  semicolon: ';',
  less: '<',
  equal: '=',
  greater: '>',
  question: '?',
  at: '@',
  sterling: '£',
  Euro: '€',
  endash: '–',
  emdash: '—',
  bullet: '•',
  quoteleft: '‘',
  quoteright: '’',
  quotedblleft: '“',
  quotedblright: '”',
};

function decodeUtf16BeHex(hex: string): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `0${clean}` : clean;
  if (padded.length === 2) {
    return String.fromCharCode(parseInt(padded, 16));
  }
  let out = '';
  for (let i = 0; i + 3 < padded.length; i += 4) {
    const code = parseInt(padded.slice(i, i + 4), 16);
    out += String.fromCharCode(code);
  }
  return out;
}

function parseToUnicodeCMap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();

  const bfcharBlocks = cmapText.matchAll(/\d+\s+beginbfchar([\s\S]*?)endbfchar/g);
  for (const block of bfcharBlocks) {
    const pairs = block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const pair of pairs) {
      const code = parseInt(pair[1]!, 16);
      map.set(code, decodeUtf16BeHex(pair[2]!));
    }
  }

  const bfrangeBlocks = cmapText.matchAll(/\d+\s+beginbfrange([\s\S]*?)endbfrange/g);
  for (const block of bfrangeBlocks) {
    const body = block[1]!;
    const arrayRanges = body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([\s\S]*?)\]/g);
    for (const range of arrayRanges) {
      const start = parseInt(range[1]!, 16);
      const end = parseInt(range[2]!, 16);
      const targets = Array.from(range[3]!.matchAll(/<([0-9a-fA-F]+)>/g));
      for (let i = 0; i < targets.length && start + i <= end; i += 1) {
        map.set(start + i, decodeUtf16BeHex(targets[i]![1]!));
      }
    }

    const simpleBody = body.replace(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[[\s\S]*?\]/g, '');
    const seqRanges = simpleBody.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const range of seqRanges) {
      const start = parseInt(range[1]!, 16);
      const end = parseInt(range[2]!, 16);
      let target = parseInt(range[3]!, 16);
      const hexLen = Math.max(4, range[3]!.length);
      for (let code = start; code <= end && code - start < 4096; code += 1) {
        const hex = target.toString(16).padStart(hexLen, '0');
        map.set(code, decodeUtf16BeHex(hex));
        target += 1;
      }
    }
  }

  return map;
}

function buildFontTable(doc: PDFDocument, resources: PDFDict | undefined): Map<string, FontInfo> {
  const table = new Map<string, FontInfo>();
  if (!resources) return table;

  const fontsDict = resources.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (!fontsDict) return table;

  for (const [key, ref] of fontsDict.entries()) {
    const fdict = doc.context.lookupMaybe(ref, PDFDict);
    if (!fdict) continue;

    const subtype = fdict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText();
    const encodingObj = fdict.get(PDFName.of('Encoding'));
    const encodingResolved = encodingObj instanceof PDFRef ? doc.context.lookup(encodingObj) : encodingObj;
    const isIdentityH =
      subtype === 'Type0' ||
      (encodingResolved instanceof PDFName && /Identity-(H|V)/i.test(encodingResolved.decodeText()));

    let toUnicode = new Map<number, string>();
    const toUnicodeObj = fdict.get(PDFName.of('ToUnicode'));
    if (toUnicodeObj) {
      const cmapStream = doc.context.lookupMaybe(toUnicodeObj, PDFStream);
      if (cmapStream instanceof PDFRawStream) {
        try {
          const raw = decodePDFRawStream(cmapStream).decode();
          toUnicode = parseToUnicodeCMap(Buffer.from(raw).toString('latin1'));
        } catch {
          // Malformed ToUnicode falls back to byte encoding below.
        }
      }
    }

    const differences = new Map<number, string>();
    if (encodingResolved instanceof PDFDict) {
      const diffArr = encodingResolved.lookupMaybe(PDFName.of('Differences'), PDFArray);
      if (diffArr) {
        let currentCode = 0;
        for (let i = 0; i < diffArr.size(); i += 1) {
          const entry = diffArr.get(i);
          if (entry instanceof PDFName) {
            const name = entry.decodeText();
            const mapped =
              GLYPH_NAME_MAP[name] ?? (name.length === 1 ? name : '');
            if (mapped) differences.set(currentCode, mapped);
            currentCode += 1;
          } else {
            const numVal = Number(entry?.toString() ?? '');
            if (Number.isInteger(numVal)) currentCode = numVal;
          }
        }
      }
    }

    table.set(key.decodeText(), {
      isTwoByte: isIdentityH,
      toUnicode,
      differences,
    });
  }

  return table;
}

function decodePdfBytes(rawBytes: number[], font: FontInfo | undefined, fromHex: boolean): string {
  if (!rawBytes.length) return '';

  if (font && (font.isTwoByte || (fromHex && font.toUnicode.size > 0 && rawBytes.length % 2 === 0))) {
    let out = '';
    for (let i = 0; i + 1 < rawBytes.length; i += 2) {
      const code = (rawBytes[i]! << 8) | rawBytes[i + 1]!;
      const mapped = font.toUnicode.get(code);
      if (mapped !== undefined) {
        out += mapped;
      } else if (rawBytes[i] === 0 && rawBytes[i + 1]! >= 0x20) {
        out += String.fromCharCode(rawBytes[i + 1]!);
      }
    }
    return out;
  }

  let out = '';
  for (const byte of rawBytes) {
    if (font?.toUnicode.has(byte)) {
      out += font.toUnicode.get(byte)!;
    } else if (font?.differences.has(byte)) {
      out += font.differences.get(byte)!;
    } else if (byte in WIN_ANSI_EXT) {
      out += WIN_ANSI_EXT[byte]!;
    } else if (byte >= 0x20) {
      out += String.fromCharCode(byte);
    }
  }
  return out;
}

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'name'; value: string }
  | { kind: 'str'; bytes: number[]; hex: boolean }
  | { kind: 'op'; value: string }
  | { kind: 'arr-start' }
  | { kind: 'arr-end' };

function tokeniseContentStream(src: string): Token[] {
  const tokens: Token[] = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const ch = src[i]!;
    if (ch <= ' ') {
      i += 1;
      continue;
    }
    // Comment
    if (ch === '%') {
      while (i < len && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }
    // Dict delimiters or brackets
    if (ch === '<' && src[i + 1] === '<') {
      i += 2;
      continue;
    }
    if (ch === '>' && src[i + 1] === '>') {
      i += 2;
      continue;
    }
    if (ch === '[') {
      tokens.push({ kind: 'arr-start' });
      i += 1;
      continue;
    }
    if (ch === ']') {
      tokens.push({ kind: 'arr-end' });
      i += 1;
      continue;
    }
    // Literal string (...)
    if (ch === '(') {
      i += 1;
      const bytes: number[] = [];
      let depth = 1;
      while (i < len && depth > 0) {
        const c = src[i]!;
        if (c === '\\') {
          i += 1;
          if (i >= len) break;
          const esc = src[i]!;
          if (esc === 'n') bytes.push(10);
          else if (esc === 'r') bytes.push(13);
          else if (esc === 't') bytes.push(9);
          else if (esc === 'b') bytes.push(8);
          else if (esc === 'f') bytes.push(12);
          else if (esc === '\n' || esc === '\r') {
            if (esc === '\r' && src[i + 1] === '\n') i += 1;
          } else if (esc >= '0' && esc <= '7') {
            let oct = esc;
            if (i + 1 < len && src[i + 1]! >= '0' && src[i + 1]! <= '7') {
              i += 1;
              oct += src[i]!;
              if (i + 1 < len && src[i + 1]! >= '0' && src[i + 1]! <= '7') {
                i += 1;
                oct += src[i]!;
              }
            }
            bytes.push(parseInt(oct, 8) & 0xff);
          } else {
            bytes.push(esc.charCodeAt(0) & 0xff);
          }
          i += 1;
        } else if (c === '(') {
          depth += 1;
          bytes.push(c.charCodeAt(0));
          i += 1;
        } else if (c === ')') {
          depth -= 1;
          if (depth > 0) bytes.push(c.charCodeAt(0));
          i += 1;
        } else {
          bytes.push(c.charCodeAt(0) & 0xff);
          i += 1;
        }
      }
      tokens.push({ kind: 'str', bytes, hex: false });
      continue;
    }
    // Hex string <...>
    if (ch === '<') {
      i += 1;
      let hex = '';
      while (i < len && src[i] !== '>') {
        const hc = src[i]!;
        if (!/\s/.test(hc)) hex += hc;
        i += 1;
      }
      if (src[i] === '>') i += 1;
      if (hex.length % 2 === 1) hex += '0';
      const bytes: number[] = [];
      for (let h = 0; h + 1 < hex.length; h += 2) {
        bytes.push(parseInt(hex.slice(h, h + 2), 16));
      }
      tokens.push({ kind: 'str', bytes, hex: true });
      continue;
    }
    // Name /Foo
    if (ch === '/') {
      i += 1;
      let name = '';
      while (i < len && src[i]! > ' ' && !'[]()<>{}/%'.includes(src[i]!)) {
        name += src[i]!;
        i += 1;
      }
      tokens.push({ kind: 'name', value: name });
      continue;
    }
    // Number or operator
    let word = '';
    while (i < len && src[i]! > ' ' && !'[]()<>{}/%'.includes(src[i]!)) {
      word += src[i]!;
      i += 1;
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ kind: 'num', value: Number(word) });
    } else if (word) {
      tokens.push({ kind: 'op', value: word });
    }
  }

  return tokens;
}

function readContentBytes(doc: PDFDocument, contents: unknown): Buffer {
  if (!contents) return Buffer.alloc(0);
  const resolved = contents instanceof PDFRef ? doc.context.lookup(contents) : contents;
  if (resolved instanceof PDFRawStream) {
    return Buffer.from(decodePDFRawStream(resolved).decode());
  }
  if (resolved instanceof PDFArray) {
    const parts: Buffer[] = [];
    for (let i = 0; i < resolved.size(); i += 1) {
      parts.push(readContentBytes(doc, resolved.get(i)));
    }
    return Buffer.concat(parts);
  }
  return Buffer.alloc(0);
}

function extractStreamRuns(
  doc: PDFDocument,
  streamLatin1: string,
  resources: PDFDict | undefined,
  initialCtm: Matrix,
  runs: TextRun[],
  visitedXObjects: Set<PDFRef>,
) {
  const fonts = buildFontTable(doc, resources);
  const xObjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  const tokens = tokeniseContentStream(streamLatin1);

  let ctm: Matrix = [...initialCtm];
  const stack: Matrix[] = [];
  let textMatrix: Matrix = [...IDENTITY_MATRIX];
  let lineMatrix: Matrix = [...IDENTITY_MATRIX];
  let leading = 0;
  let currentFont: FontInfo | undefined;
  let fontSize = 10;

  type Operand = number | string | { bytes: number[]; hex: boolean } | Operand[];
  let operands: Operand[] = [];
  let arrayStack: Operand[][] = [];

  const pushRun = (decoded: string) => {
    const clean = decoded.replace(/\u00a0/g, ' ');
    if (clean.length === 0) return;
    const combined = mulMatrix(textMatrix, ctm);
    const scaleX = Math.hypot(combined[0], combined[1]) || 1;
    const fontPt = Math.max(4, Math.min(72, Math.abs(fontSize) * scaleX));
    runs.push({ x: combined[4], y: combined[5], fontPt, text: clean });
    // Advance horizontal cursor in text-space units using proportional character width.
    const approxAdvance = clean.length * Math.abs(fontSize) * 0.56;
    textMatrix = mulMatrix([1, 0, 0, 1, approxAdvance, 0], textMatrix);
  };

  for (const tok of tokens) {
    if (tok.kind === 'arr-start') {
      arrayStack.push([]);
      continue;
    }
    if (tok.kind === 'arr-end') {
      const completed = arrayStack.pop() ?? [];
      if (arrayStack.length > 0) arrayStack[arrayStack.length - 1]!.push(completed);
      else operands.push(completed);
      continue;
    }
    if (tok.kind === 'num') {
      if (arrayStack.length > 0) arrayStack[arrayStack.length - 1]!.push(tok.value);
      else operands.push(tok.value);
      continue;
    }
    if (tok.kind === 'name') {
      if (arrayStack.length > 0) arrayStack[arrayStack.length - 1]!.push(tok.value);
      else operands.push(tok.value);
      continue;
    }
    if (tok.kind === 'str') {
      const item = { bytes: tok.bytes, hex: tok.hex };
      if (arrayStack.length > 0) arrayStack[arrayStack.length - 1]!.push(item);
      else operands.push(item);
      continue;
    }

    const op = tok.value;
    switch (op) {
      case 'q':
        stack.push([...ctm]);
        break;
      case 'Q':
        ctm = stack.pop() ?? [...IDENTITY_MATRIX];
        break;
      case 'cm': {
        if (operands.length >= 6) {
          const vals = operands.slice(-6).map(Number) as Matrix;
          ctm = mulMatrix(vals, ctm);
        }
        break;
      }
      case 'BT':
        textMatrix = [...IDENTITY_MATRIX];
        lineMatrix = [...IDENTITY_MATRIX];
        break;
      case 'Tf': {
        const fontKey = typeof operands[operands.length - 2] === 'string'
          ? (operands[operands.length - 2] as string)
          : '';
        const sz = Number(operands[operands.length - 1]);
        if (fontKey) currentFont = fonts.get(fontKey);
        if (Number.isFinite(sz) && sz !== 0) fontSize = sz;
        break;
      }
      case 'TL':
        leading = Number(operands[operands.length - 1]) || 0;
        break;
      case 'Tm': {
        if (operands.length >= 6) {
          const m = operands.slice(-6).map(Number) as Matrix;
          textMatrix = m;
          lineMatrix = [...m];
        }
        break;
      }
      case 'TD': {
        const tx = Number(operands[operands.length - 2]) || 0;
        const ty = Number(operands[operands.length - 1]) || 0;
        leading = -ty;
        lineMatrix = mulMatrix([1, 0, 0, 1, tx, ty], lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      }
      case 'Td': {
        const tx = Number(operands[operands.length - 2]) || 0;
        const ty = Number(operands[operands.length - 1]) || 0;
        lineMatrix = mulMatrix([1, 0, 0, 1, tx, ty], lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      }
      case 'T*':
        lineMatrix = mulMatrix([1, 0, 0, 1, 0, -leading], lineMatrix);
        textMatrix = [...lineMatrix];
        break;
      case "'": {
        lineMatrix = mulMatrix([1, 0, 0, 1, 0, -leading], lineMatrix);
        textMatrix = [...lineMatrix];
        const arg = operands[operands.length - 1];
        if (arg && typeof arg === 'object' && 'bytes' in arg) {
          pushRun(decodePdfBytes(arg.bytes, currentFont, arg.hex));
        }
        break;
      }
      case '"': {
        lineMatrix = mulMatrix([1, 0, 0, 1, 0, -leading], lineMatrix);
        textMatrix = [...lineMatrix];
        const arg = operands[operands.length - 1];
        if (arg && typeof arg === 'object' && 'bytes' in arg) {
          pushRun(decodePdfBytes(arg.bytes, currentFont, arg.hex));
        }
        break;
      }
      case 'Tj': {
        const arg = operands[operands.length - 1];
        if (arg && typeof arg === 'object' && 'bytes' in arg) {
          pushRun(decodePdfBytes(arg.bytes, currentFont, arg.hex));
        }
        break;
      }
      case 'TJ': {
        const arr = operands[operands.length - 1];
        if (Array.isArray(arr)) {
          let combined = '';
          let largeKernSplit = false;
          for (const elem of arr) {
            if (typeof elem === 'number') {
              // Negative large adjustment (> ~250/1000 em) separates distinct columns/words.
              if (elem < -250 && combined) {
                combined += ' ';
                largeKernSplit = true;
              }
            } else if (elem && typeof elem === 'object' && 'bytes' in elem) {
              combined += decodePdfBytes(elem.bytes, currentFont, elem.hex);
            }
          }
          if (combined) {
            pushRun(largeKernSplit ? combined.replace(/ {2,}/g, ' ') : combined);
          }
        }
        break;
      }
      case 'Do': {
        const xName = operands[operands.length - 1];
        if (typeof xName === 'string' && xObjects) {
          const xRefOrObj = xObjects.get(PDFName.of(xName));
          if (xRefOrObj instanceof PDFRef && visitedXObjects.has(xRefOrObj)) break;
          const xStream = doc.context.lookupMaybe(xRefOrObj, PDFStream);
          if (xStream instanceof PDFRawStream) {
            const subtype = xStream.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText();
            if (subtype === 'Form') {
              if (xRefOrObj instanceof PDFRef) visitedXObjects.add(xRefOrObj);
              const formMatrixArr = xStream.dict.lookupMaybe(PDFName.of('Matrix'), PDFArray);
              const formCtm: Matrix =
                formMatrixArr && formMatrixArr.size() === 6
                  ? ([0, 1, 2, 3, 4, 5].map((idx) =>
                      Number(formMatrixArr.get(idx)?.toString() ?? (idx === 0 || idx === 3 ? 1 : 0)),
                    ) as Matrix)
                  : IDENTITY_MATRIX;
              const formResources = xStream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? resources;
              try {
                const decodedForm = Buffer.from(decodePDFRawStream(xStream).decode()).toString('latin1');
                extractStreamRuns(
                  doc,
                  decodedForm,
                  formResources,
                  mulMatrix(formCtm, ctm),
                  runs,
                  visitedXObjects,
                );
              } catch {
                // Ignore corrupted Form XObjects and continue reading remaining page streams.
              }
            }
          }
        }
        break;
      }
      default:
        break;
    }

    operands = [];
    arrayStack = [];
  }
}

function estimateTextWidth(text: string, fontPt: number): number {
  let width = 0;
  for (const ch of text) {
    if (ch === ' ') width += fontPt * 0.30;
    else if ('ilIjtf.,:;\'|!'.includes(ch)) width += fontPt * 0.34;
    else if ('MWm@'.includes(ch)) width += fontPt * 0.96;
    else if ('wGOQCDHNU'.includes(ch)) width += fontPt * 0.84;
    else if (ch >= 'A' && ch <= 'Z') width += fontPt * 0.72;
    else if ('bhknopquvdg'.includes(ch)) width += fontPt * 0.66;
    else if ('£$€0123456789%#+-/'.includes(ch)) width += fontPt * 0.64;
    else width += fontPt * 0.56;
  }
  return width;
}

function assemblePageLines(runs: TextRun[]): { text: string; segments: ExtractedTextSegment[] } {
  if (runs.length === 0) return { text: '', segments: [] };
  // PDF coordinate Y increases upwards from page bottom, so higher Y appears higher on the page.
  const sorted = [...runs].sort((a, b) => {
    const dy = b.y - a.y;
    if (Math.abs(dy) > 3.5) return dy;
    return a.x - b.x;
  });

  const lines: TextRun[][] = [];
  for (const run of sorted) {
    const lastLine = lines[lines.length - 1];
    if (!lastLine || Math.abs(lastLine[0]!.y - run.y) > 3.5) {
      lines.push([run]);
    } else {
      lastLine.push(run);
    }
  }

  const segments: ExtractedTextSegment[] = [];
  const assembledLines = lines
    .map((line) => {
      line.sort((a, b) => a.x - b.x);
      // Merge runs on the same baseline into distinct column phrases (separated by large horizontal gaps).
      let phrase = '';
      let phraseX = line[0]!.x;
      let phraseY = line[0]!.y;
      let prevEnd = -Infinity;
      const colPhrases: string[] = [];

      for (const seg of line) {
        const segWidth = estimateTextWidth(seg.text, seg.fontPt);
        const isSpaceRun = seg.text.trim() === '';
        if (!phrase) {
          if (!isSpaceRun) {
            phrase = seg.text;
            phraseX = seg.x;
            phraseY = seg.y;
          }
          prevEnd = seg.x + segWidth;
          continue;
        }

        const gap = seg.x - prevEnd;
        const colThreshold = Math.max(seg.fontPt * 1.8, 16);
        const spaceThreshold = Math.max(seg.fontPt * 0.28, 2.8);

        if (gap > colThreshold && !isSpaceRun) {
          const finished = phrase.replace(/\s+/g, ' ').trim();
          if (finished) {
            colPhrases.push(finished);
            segments.push({ x: phraseX, y: phraseY, text: finished });
          }
          phrase = seg.text;
          phraseX = seg.x;
          phraseY = seg.y;
        } else {
          if (
            !isSpaceRun &&
            gap > spaceThreshold &&
            !phrase.endsWith(' ') &&
            !seg.text.startsWith(' ')
          ) {
            phrase += ' ';
          }
          phrase += seg.text;
        }
        prevEnd = seg.x + segWidth;
      }

      const tail = phrase.replace(/\s+/g, ' ').trim();
      if (tail) {
        colPhrases.push(tail);
        segments.push({ x: phraseX, y: phraseY, text: tail });
      }
      return colPhrases.join('\t');
    })
    .filter(Boolean);

  return { text: assembledLines.join('\n'), segments };
}

/**
 * Extract readable text across every page of a validated PDF buffer.
 * Never throws on unparsable page streams — reports `failed` or
 * `manual-review-required` cleanly so the caller can queue manual review.
 */
export async function extractTextFromPdfBuffer(pdfBuffer: Buffer): Promise<ExtractedPdfResult> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdfBuffer, { updateMetadata: false, ignoreEncryption: false });
  } catch (err) {
    return {
      text: '',
      pagesText: [],
      pagesSegments: [],
      pageCount: 0,
      readableCharCount: 0,
      status: 'failed',
      warning: `Could not open PDF for text extraction: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const pages = doc.getPages();
  const pagesText: string[] = [];
  const pagesSegments: ExtractedTextSegment[][] = [];

  for (const page of pages) {
    const runs: TextRun[] = [];
    const contents = page.node.Contents();
    const resources = page.node.Resources();
    try {
      const streamBytes = readContentBytes(doc, contents);
      extractStreamRuns(
        doc,
        streamBytes.toString('latin1'),
        resources,
        IDENTITY_MATRIX,
        runs,
        new Set(),
      );
    } catch {
      // Leave page text empty if stream decompression failed.
    }
    const assembled = assemblePageLines(runs);
    pagesText.push(assembled.text);
    pagesSegments.push(assembled.segments);
  }

  const text = pagesText.filter(Boolean).join('\n\n').trim();
  const readableChars = text.replace(/[^A-Za-z0-9£$€]/g, '').length;

  if (readableChars < 16) {
    return {
      text,
      pagesText,
      pagesSegments,
      pageCount: pages.length,
      readableCharCount: readableChars,
      status: 'manual-review-required',
      warning:
        'No readable text layer was detected (possibly a scanned image PDF). Manual review is required.',
    };
  }

  return {
    text,
    pagesText,
    pagesSegments,
    pageCount: pages.length,
    readableCharCount: readableChars,
    status: 'extracted',
    warning: null,
  };
}
