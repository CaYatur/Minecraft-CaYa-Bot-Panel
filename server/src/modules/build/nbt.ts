import { gunzipSync } from "zlib";

/** byte[] = Int8Array, int[] = Int32Array, long[] = its raw bytes (Buffer); a single long is rounded to a number. */
export type NbtValue = number | string | Int8Array | Int32Array | Buffer | NbtValue[] | NbtCompound;
export interface NbtCompound {
  [key: string]: NbtValue | undefined;
}

const MAX_BYTES = 512 * 1024 * 1024;

/** The root compound of an NBT file as the Java edition writes it, gzipped or not. */
export function readNbt(file: Buffer): NbtCompound {
  const buf = file[0] === 0x1f && file[1] === 0x8b ? gunzipSync(file, { maxOutputLength: MAX_BYTES }) : file;
  let at = 0;
  const skip = (bytes: number) => {
    const from = at;
    at += bytes;
    if (at > buf.length) throw new Error("the file is cut off");
    return from;
  };
  const byte = () => buf[skip(1)]!;
  /** length of a list or array; every entry has at least `size` bytes */
  const count = (size: number) => {
    const n = buf.readInt32BE(skip(4));
    if (n < 0 || n * size > buf.length - at) throw new Error("the file is damaged");
    return n;
  };
  const text = () => {
    const n = buf.readUInt16BE(skip(2));
    return buf.toString("utf8", skip(n), at);
  };
  const value = (tag: number, depth: number): NbtValue => {
    if (depth > 512) throw new Error("the file is damaged");
    switch (tag) {
      case 1:
        return buf.readInt8(skip(1));
      case 2:
        return buf.readInt16BE(skip(2));
      case 3:
        return buf.readInt32BE(skip(4));
      case 4:
        return buf.readInt32BE(skip(4)) * 2 ** 32 + buf.readUInt32BE(skip(4));
      case 5:
        return buf.readFloatBE(skip(4));
      case 6:
        return buf.readDoubleBE(skip(8));
      case 7: {
        const n = count(1);
        return new Int8Array(buf.buffer, buf.byteOffset + skip(n), n);
      }
      case 8:
        return text();
      case 9: {
        const kind = byte();
        const n = count(kind ? 1 : 0);
        return kind ? Array.from({ length: n }, () => value(kind, depth + 1)) : [];
      }
      case 10: {
        const out = Object.create(null) as NbtCompound;
        for (let kind = byte(); kind; kind = byte()) out[text()] = value(kind, depth + 1);
        return out;
      }
      case 11: {
        const out = new Int32Array(count(4));
        for (let i = 0; i < out.length; i++) out[i] = buf.readInt32BE(skip(4));
        return out;
      }
      case 12: {
        const n = count(8) * 8;
        return buf.subarray(skip(n), at);
      }
      default:
        throw new Error("the file is damaged");
    }
  };
  if (byte() !== 10) throw new Error("not an NBT file");
  text(); // name of the root
  return value(10, 0) as NbtCompound;
}

export const isCompound = (v: unknown): v is NbtCompound => typeof v === "object" && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);
