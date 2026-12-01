import { crc32, inflateRawSync } from 'node:zlib';

export interface ZipFile {
  name: string;
  method: number;
  data: Buffer;
}

/**
 * Reads a ZIP the way `unzip -l` and `unzip -t` do: from the end-of-central-directory record through each
 * central entry to its local header, checking that the two headers agree and that each CRC32 matches.
 */
export function readZip(zip: Buffer): ZipFile[] {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('no end of central directory record');
  const count = zip.readUInt16LE(eocd + 10);
  const centralSize = zip.readUInt32LE(eocd + 12);
  let at = zip.readUInt32LE(eocd + 16);
  if (at + centralSize !== eocd) throw new Error('central directory does not end at the end record');
  const files: ZipFile[] = [];
  for (let i = 0; i < count; i += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`bad central header ${i}`);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extra + comment;

    if (zip.readUInt32LE(offset) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const localName = zip.subarray(offset + 30, offset + 30 + zip.readUInt16LE(offset + 26)).toString('utf8');
    if (localName !== name) throw new Error(`local name ${localName} differs from ${name}`);
    if (zip.readUInt16LE(offset + 8) !== method || zip.readUInt32LE(offset + 14) !== crc) {
      throw new Error(`local header of ${name} disagrees with the central directory`);
    }
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const payload = zip.subarray(start, start + compressed);
    const data = method === 8 ? inflateRawSync(payload) : method === 0 ? Buffer.from(payload) : undefined;
    if (data === undefined) throw new Error(`unknown method ${method} for ${name}`);
    if (data.length !== size) throw new Error(`size of ${name} is ${data.length}, header says ${size}`);
    if (crc32(data) !== crc) throw new Error(`CRC32 of ${name} does not match`);
    files.push({ name, method, data });
  }
  return files;
}
