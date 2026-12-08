// Just enough of tar to read the archives GitHub serves and to write the ones export hands out: ustar headers,
// pax and GNU long names on read, plain files on write. Gzip is node:zlib's.

/** Every header and data block is this long. */
const BLOCK_BYTES = 512;

/** Where each header field sits: from `start` up to, not including, `end`. */
const FIELD = {
  name: { start: 0, end: 100 },
  mode: { start: 100, end: 108 },
  uid: { start: 108, end: 116 },
  gid: { start: 116, end: 124 },
  size: { start: 124, end: 136 },
  mtime: { start: 136, end: 148 },
  checksum: { start: 148, end: 156 },
  type: { start: 156, end: 157 },
  magic: { start: 257, end: 263 },
  version: { start: 263, end: 265 },
  prefix: { start: 345, end: 500 },
} as const;

/** One header field's place. */
interface Field {
  start: number;
  end: number;
}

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

/** The byte between a pax record's length and its key. */
const SPACE = 0x20;

/** The mode every written file gets: read-write for its owner, readable by everyone. */
const FILE_MODE = 0o644;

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
function textField(header: Buffer, field: Field): string {
  const raw = header.subarray(field.start, field.end);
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
function octalField(header: Buffer, field: Field): number {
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
    const space = data.indexOf(SPACE, offset);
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
function writeOctal(header: Buffer, field: Field, value: number): void {
  const width = field.end - field.start - 1;
  header.write(`${value.toString(OCTAL).padStart(width, '0')}\0`, field.start, 'ascii');
}

/**
 * Splits a path over the name and prefix fields.
 *
 * @param path - The entry's path.
 * @returns The name (at most 100 bytes) and prefix (at most 155).
 * @throws When the path can't be split to fit.
 */
function splitPath(path: string): { name: string; prefix: string } {
  const nameMax = FIELD.name.end - FIELD.name.start;
  const prefixMax = FIELD.prefix.end - FIELD.prefix.start;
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
  header.write(name, FIELD.name.start, 'utf-8');
  header.write(prefix, FIELD.prefix.start, 'utf-8');
  writeOctal(header, FIELD.mode, FILE_MODE);
  writeOctal(header, FIELD.uid, 0);
  writeOctal(header, FIELD.gid, 0);
  writeOctal(header, FIELD.size, size);
  writeOctal(header, FIELD.mtime, 0);
  header.write(TarType.File, FIELD.type.start, 'ascii');
  header.write('ustar\0', FIELD.magic.start, 'ascii');
  header.write('00', FIELD.version.start, 'ascii');
  // The checksum is summed with its own field read as spaces.
  header.fill(' ', FIELD.checksum.start, FIELD.checksum.end);
  const sum = header.reduce((total, byte) => total + byte, 0);
  const checksumDigits = 6;
  header.write(`${sum.toString(OCTAL).padStart(checksumDigits, '0')}\0 `, FIELD.checksum.start, 'ascii');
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
