// Just enough of tar to read the archives GitHub serves and to write the ones export hands out: ustar headers,
// pax and GNU long names on read, plain files on write. Gzip is node:zlib's.

/** Every header and data block is this long. */
const BLOCK_BYTES = 512;

/** Where each header field sits: [start, end). */
const FIELD = {
  name: [0, 100],
  mode: [100, 108],
  uid: [108, 116],
  gid: [116, 124],
  size: [124, 136],
  mtime: [136, 148],
  checksum: [148, 156],
  type: [156, 157],
  magic: [257, 263],
  version: [263, 265],
  prefix: [345, 500],
} as const;

/** The entry types a header's type flag names. */
const TarType = {
  File: '0',
  /** Old archives mark a file with a NUL. */
  OldFile: '\0',
  Directory: '5',
  /** Pax extended header for the next entry. */
  PaxNext: 'x',
  /** Pax extended header for every later entry. */
  PaxGlobal: 'g',
  /** GNU long name for the next entry. */
  GnuLongName: 'L',
} as const;

/** Octal numbers in headers. */
const OCTAL = 8;

/** One file read from an archive. */
export interface TarFile {
  path: string;
  data: Buffer;
}

/** One file to write into an archive. */
export interface TarEntry {
  path: string;
  content: string;
}

/**
 * Reads a NUL-terminated text field.
 *
 * @param header - The header block.
 * @param field - The field's [start, end).
 * @returns Its text, up to the first NUL.
 */
function textField(header: Buffer, field: readonly [number, number]): string {
  const raw = header.subarray(field[0], field[1]);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf-8');
}

/**
 * Reads an octal number field.
 *
 * @param header - The header block.
 * @param field - The field's [start, end).
 * @returns The number.
 * @throws When it is not octal (base-256 sizes, for entries over 8 GB, are not read).
 */
function octalField(header: Buffer, field: readonly [number, number]): number {
  const text = textField(header, field).trim();
  if (/^[0-7]*$/.test(text) === false) {
    throw new Error('The archive has a header this reader does not understand.');
  }
  return text === '' ? 0 : Number.parseInt(text, OCTAL);
}

/**
 * Reads the `path` a pax extended header sets.
 *
 * @param data - The header's records: `<length> <key>=<value>\n` each.
 * @returns The path, or null when it sets none.
 */
function paxPath(data: Buffer): string | null {
  let offset = 0;
  let path: string | null = null;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    const length = Number.parseInt(data.subarray(offset, space).toString('utf-8'), 10);
    if (space === -1 || Number.isInteger(length) === false || length <= 0) {
      break;
    }
    const record = data.subarray(space + 1, offset + length - 1).toString('utf-8');
    const equals = record.indexOf('=');
    if (record.slice(0, equals) === 'path') {
      path = record.slice(equals + 1);
    }
    offset += length;
  }
  return path;
}

/**
 * Lists the regular files in an (unzipped) tar archive. Directories, links and anything else are skipped.
 *
 * @param archive - The archive's bytes.
 * @returns Each file with its full path, in archive order.
 * @throws When a header can't be read or an entry runs past the end.
 */
export function readTar(archive: Buffer): TarFile[] {
  const files: TarFile[] = [];
  let offset = 0;
  let nextPath: string | null = null;
  while (offset + BLOCK_BYTES <= archive.length) {
    const header = archive.subarray(offset, offset + BLOCK_BYTES);
    const isEnd = header.every((byte) => byte === 0);
    if (isEnd) {
      break;
    }
    const size = octalField(header, FIELD.size);
    const dataStart = offset + BLOCK_BYTES;
    const dataEnd = dataStart + size;
    if (dataEnd > archive.length) {
      throw new Error('The archive ends in the middle of an entry.');
    }
    const data = archive.subarray(dataStart, dataEnd);
    const type = textField(header, FIELD.type) || TarType.OldFile;
    offset = dataStart + Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;

    if (type === TarType.PaxNext) {
      nextPath = paxPath(data) ?? nextPath;
      continue;
    }
    if (type === TarType.GnuLongName) {
      nextPath = data.toString('utf-8').replace(/\0+$/, '');
      continue;
    }
    if (type === TarType.PaxGlobal) {
      continue;
    }
    const prefix = textField(header, FIELD.prefix);
    const name = textField(header, FIELD.name);
    const path = nextPath ?? (prefix === '' ? name : `${prefix}/${name}`);
    nextPath = null;
    const isFile = type === TarType.File || type === TarType.OldFile;
    if (isFile) {
      files.push({ path, data: Buffer.from(data) });
    }
  }
  return files;
}

/**
 * Writes an octal number field: zero-padded, NUL-terminated.
 *
 * @param header - The header block.
 * @param field - The field's [start, end).
 * @param value - The number.
 */
function writeOctal(header: Buffer, field: readonly [number, number], value: number): void {
  const width = field[1] - field[0] - 1;
  header.write(`${value.toString(OCTAL).padStart(width, '0')}\0`, field[0], 'ascii');
}

/**
 * Splits a path over the name and prefix fields.
 *
 * @param path - The entry's path.
 * @returns The name (at most 100 bytes) and prefix (at most 155).
 * @throws When the path can't be split to fit.
 */
function splitPath(path: string): { name: string; prefix: string } {
  const nameMax = FIELD.name[1] - FIELD.name[0];
  const prefixMax = FIELD.prefix[1] - FIELD.prefix[0];
  if (Buffer.byteLength(path) <= nameMax) {
    return { name: path, prefix: '' };
  }
  for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
    const prefix = path.slice(0, slash);
    const name = path.slice(slash + 1);
    const fits = Buffer.byteLength(prefix) <= prefixMax && Buffer.byteLength(name) <= nameMax;
    if (fits) {
      return { name, prefix };
    }
  }
  throw new Error(`The path "${path}" is too long for a tar archive.`);
}

/**
 * Builds one file's header block.
 *
 * @param path - The file's path in the archive.
 * @param size - Its length in bytes.
 * @returns The header.
 */
function fileHeader(path: string, size: number): Buffer {
  const header = Buffer.alloc(BLOCK_BYTES);
  const { name, prefix } = splitPath(path);
  header.write(name, FIELD.name[0], 'utf-8');
  header.write(prefix, FIELD.prefix[0], 'utf-8');
  writeOctal(header, FIELD.mode, 0o644);
  writeOctal(header, FIELD.uid, 0);
  writeOctal(header, FIELD.gid, 0);
  writeOctal(header, FIELD.size, size);
  writeOctal(header, FIELD.mtime, 0);
  header.write(TarType.File, FIELD.type[0], 'ascii');
  header.write('ustar\0', FIELD.magic[0], 'ascii');
  header.write('00', FIELD.version[0], 'ascii');
  // The checksum is summed with its own field read as spaces.
  header.fill(' ', FIELD.checksum[0], FIELD.checksum[1]);
  const sum = header.reduce((total, byte) => total + byte, 0);
  const checksumDigits = 6;
  header.write(`${sum.toString(OCTAL).padStart(checksumDigits, '0')}\0 `, FIELD.checksum[0], 'ascii');
  return header;
}

/**
 * Writes files into a tar archive.
 *
 * @param entries - The files, with their paths in the archive.
 * @returns The archive's bytes, not yet zipped.
 */
export function writeTar(entries: readonly TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.content, 'utf-8');
    blocks.push(fileHeader(entry.path, data.length), data);
    const padding = (BLOCK_BYTES - (data.length % BLOCK_BYTES)) % BLOCK_BYTES;
    blocks.push(Buffer.alloc(padding));
  }
  // Two empty blocks end an archive.
  blocks.push(Buffer.alloc(BLOCK_BYTES * 2));
  return Buffer.concat(blocks);
}
