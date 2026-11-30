const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export interface PngLuma {
  width: number;
  height: number;
  luma: Uint8Array;
}

/** Decode an 8-bit non-interlaced PNG into row-major grayscale. Used for dHash. */
export async function pngLuma(bytes: Uint8Array): Promise<PngLuma> {
  if (!hasSignature(bytes)) throw new Error("Not a PNG");
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idat: Uint8Array[] = [];
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = readUint32(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    const dataStart = offset + 8;
    const next = dataStart + length + 4;
    if (length < 0 || next > bytes.length) throw new Error("Truncated PNG");
    const data = bytes.subarray(dataStart, dataStart + length);
    if (type === "IHDR") {
      width = readUint32(data, 0);
      height = readUint32(data, 4);
      const bitDepth = data[8];
      colorType = data[9] ?? -1;
      if (bitDepth !== 8 || data[12] !== 0) throw new Error("Unsupported PNG");
      if (width < 1 || height < 1 || width > 64 || height > 64) throw new Error("Unexpected PNG size");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = next;
  }
  const channels = channelsFor(colorType);
  if (!width || !height || channels === 0) throw new Error("Incomplete PNG");
  const compressed = concat(idat);
  const inflated = await inflateZlib(compressed);
  const stride = width * channels;
  const expected = height * (stride + 1);
  if (inflated.length < expected) throw new Error("Truncated PNG pixels");
  const raw = unfilter(inflated, width, height, channels);
  const luma = new Uint8Array(width * height);
  for (let index = 0; index < luma.length; index += 1) {
    const pixel = index * channels;
    if (channels === 1) luma[index] = raw[pixel] ?? 0;
    else {
      const red = raw[pixel] ?? 0;
      const green = raw[pixel + 1] ?? 0;
      const blue = raw[pixel + 2] ?? 0;
      luma[index] = Math.round(0.299 * red + 0.587 * green + 0.114 * blue);
    }
  }
  return { width, height, luma };
}

function hasSignature(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

function channelsFor(colorType: number): number {
  if (colorType === 0) return 1;
  if (colorType === 2) return 3;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  return 0;
}

function unfilter(data: Uint8Array, width: number, height: number, channels: number): Uint8Array {
  const stride = width * channels;
  const out = new Uint8Array(height * stride);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = data[offset] ?? 0;
    offset += 1;
    for (let x = 0; x < stride; x += 1) {
      const raw = data[offset] ?? 0;
      offset += 1;
      const left = x >= channels ? (out[y * stride + x - channels] ?? 0) : 0;
      const up = y > 0 ? (out[(y - 1) * stride + x] ?? 0) : 0;
      const upLeft = y > 0 && x >= channels ? (out[(y - 1) * stride + x - channels] ?? 0) : 0;
      let value = raw;
      if (filter === 1) value = (raw + left) & 255;
      else if (filter === 2) value = (raw + up) & 255;
      else if (filter === 3) value = (raw + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) value = (raw + paeth(left, up, upLeft)) & 255;
      else if (filter !== 0) throw new Error("Unsupported PNG filter");
      out[y * stride + x] = value;
    }
  }
  return out;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  if (upDistance <= upLeftDistance) return up;
  return upLeft;
}

async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "function") {
    const stream = new DecompressionStream("deflate");
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    await writer.write(copy);
    await writer.close();
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
    return concat(chunks, total);
  }
  return inflateZlibPure(data);
}

/** Pure-JS RFC 1950/1951 zlib inflate so 9x8 PNG dHash works on Hermes (where DecompressionStream is absent). */
export function inflateZlibPure(data: Uint8Array): Uint8Array {
  if (data.length < 6) throw new Error("Truncated zlib stream");
  const cmf = data[0]!;
  const flg = data[1]!;
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) + flg) % 31 !== 0) throw new Error("Invalid zlib header");
  let pos = 2;
  if (flg & 0x20) pos += 4;
  return inflateRaw(data, pos);
}

interface HuffmanTable {
  maxBits: number;
  codes: Map<number, number>;
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function buildHuffman(lengths: number[]): HuffmanTable {
  let maxBits = 0;
  for (const len of lengths) if (len > maxBits) maxBits = len;
  const counts = new Uint32Array(maxBits + 1);
  for (const len of lengths) if (len > 0) counts[len] = (counts[len] ?? 0) + 1;
  const nextCode = new Uint32Array(maxBits + 1);
  let code = 0;
  for (let bits = 1; bits <= maxBits; bits += 1) {
    code = (code + (counts[bits - 1] ?? 0)) << 1;
    nextCode[bits] = code;
  }
  const codes = new Map<number, number>();
  for (let sym = 0; sym < lengths.length; sym += 1) {
    const len = lengths[sym] ?? 0;
    if (len > 0) {
      const assigned = nextCode[len]!;
      nextCode[len] = assigned + 1;
      codes.set((len << 16) | assigned, sym);
    }
  }
  return { maxBits, codes };
}

const FIXED_LIT = (() => {
  const lens: number[] = [];
  for (let i = 0; i <= 143; i += 1) lens.push(8);
  for (let i = 144; i <= 255; i += 1) lens.push(9);
  for (let i = 256; i <= 279; i += 1) lens.push(7);
  for (let i = 280; i <= 287; i += 1) lens.push(8);
  return buildHuffman(lens);
})();

const FIXED_DIST = buildHuffman(new Array<number>(32).fill(5));

function inflateRaw(data: Uint8Array, startOffset: number): Uint8Array {
  let bytePos = startOffset;
  let bitBuf = 0;
  let bitCount = 0;
  const out: number[] = [];

  const readBits = (n: number): number => {
    while (bitCount < n) {
      if (bytePos >= data.length) throw new Error("Unexpected end of deflate stream");
      bitBuf |= data[bytePos++]! << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const decodeSym = (table: HuffmanTable): number => {
    let code = 0;
    for (let bits = 1; bits <= table.maxBits; bits += 1) {
      code = (code << 1) | readBits(1);
      const sym = table.codes.get((bits << 16) | code);
      if (sym !== undefined) return sym;
    }
    throw new Error("Invalid Huffman code");
  };

  let finalBlock = 0;
  while (!finalBlock) {
    finalBlock = readBits(1);
    const type = readBits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > data.length) throw new Error("Truncated stored block");
      const len = data[bytePos]! | (data[bytePos + 1]! << 8);
      const nlen = data[bytePos + 2]! | (data[bytePos + 3]! << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error("Corrupt stored block length");
      if (bytePos + len > data.length) throw new Error("Truncated stored block payload");
      for (let i = 0; i < len; i += 1) out.push(data[bytePos++]!);
    } else if (type === 1 || type === 2) {
      let litTable = FIXED_LIT;
      let distTable = FIXED_DIST;
      if (type === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLengths = new Array<number>(19).fill(0);
        for (let i = 0; i < hclen; i += 1) clLengths[CL_ORDER[i]!] = readBits(3);
        const clTable = buildHuffman(clLengths);
        const allLengths: number[] = [];
        while (allLengths.length < hlit + hdist) {
          const sym = decodeSym(clTable);
          if (sym < 16) {
            allLengths.push(sym);
          } else if (sym === 16) {
            const repeat = readBits(2) + 3;
            const prev = allLengths[allLengths.length - 1] ?? 0;
            for (let i = 0; i < repeat; i += 1) allLengths.push(prev);
          } else if (sym === 17) {
            const repeat = readBits(3) + 3;
            for (let i = 0; i < repeat; i += 1) allLengths.push(0);
          } else if (sym === 18) {
            const repeat = readBits(7) + 11;
            for (let i = 0; i < repeat; i += 1) allLengths.push(0);
          }
        }
        litTable = buildHuffman(allLengths.slice(0, hlit));
        distTable = buildHuffman(allLengths.slice(hlit, hlit + hdist));
      }
      for (;;) {
        const sym = decodeSym(litTable);
        if (sym < 256) {
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          const length = LEN_BASE[lenIdx]! + readBits(LEN_EXTRA[lenIdx]!);
          const distIdx = decodeSym(distTable);
          const distance = DIST_BASE[distIdx]! + readBits(DIST_EXTRA[distIdx]!);
          if (distance > out.length) throw new Error("Invalid deflate back-reference");
          for (let i = 0; i < length; i += 1) {
            out.push(out[out.length - distance]!);
          }
        }
      }
    } else {
      throw new Error("Invalid deflate block type");
    }
  }
  return new Uint8Array(out);
}

function concat(chunks: Uint8Array[], knownLength?: number): Uint8Array {
  const total = knownLength ?? chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}
