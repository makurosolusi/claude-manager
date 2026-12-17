// A streaming, store-only (no compression) zip writer for the Workspace "Download folder" action. Sizes and the CRC come
// from the bytes actually read (a data descriptor follows each file), so a file that grows while it is sent still yields a
// valid archive, and nothing is buffered beyond one chunk. No zip64: the caller caps the entry count and total size.

export interface ZipEntry { /** Name inside the archive, "/"-separated; a trailing "/" makes it a folder. */ name: string; /** File to read; absent for a folder. */ abs?: string; mtime: Date }

const SIG = { local: 0x04034b50, descriptor: 0x08074b50, central: 0x02014b50, end: 0x06054b50 } as const;
const VERSION = 20;
const FLAG_DESCRIPTOR = 0x08;
const FLAG_UTF8 = 0x0800;
const DOS_EPOCH_YEAR = 1980;
const DOS_DIR_ATTR = 0x10;

/** MS-DOS date and time words of `d` (local time, 2-second steps, never before 1980). */
function dosTime(d: Date): { date: number; time: number } {
  const year = Math.max(d.getFullYear(), DOS_EPOCH_YEAR);
  return { date: ((year - DOS_EPOCH_YEAR) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1) };
}

/** Little-endian record writer: `u16` and `u32` append in order. */
function record(size: number) {
  const view = new DataView(new ArrayBuffer(size));
  let at = 0;
  return {
    u16(v: number) { view.setUint16(at, v, true); at += 2; return this; },
    u32(v: number) { view.setUint32(at, v >>> 0, true); at += 4; return this; },
    bytes: () => new Uint8Array(view.buffer),
  };
}

interface Done { name: Uint8Array; flags: number; time: number; date: number; crc: number; size: number; offset: number; dir: boolean }

/** The archive as a byte stream: a pull-driven read of one file at a time, so a slow client slows the disk read. */
export function zipStream(entries: readonly ZipEntry[]): ReadableStream<Uint8Array> {
  async function* generate(): AsyncGenerator<Uint8Array> {
    const done: Done[] = [];
    let offset = 0;
    const out = (b: Uint8Array) => { offset += b.byteLength; return b; };
    for (const e of entries) {
      const dir = e.abs === undefined;
      const name = new TextEncoder().encode(e.name);
      const { date, time } = dosTime(e.mtime);
      const flags = FLAG_UTF8 | (dir ? 0 : FLAG_DESCRIPTOR);
      const at = offset;
      yield out(record(30).u32(SIG.local).u16(VERSION).u16(flags).u16(0).u16(time).u16(date).u32(0).u32(0).u32(0).u16(name.byteLength).u16(0).bytes());
      yield out(name);
      let crc = 0;
      let size = 0;
      if (!dir) {
        try {
          for await (const chunk of Bun.file(e.abs!).stream()) {
            crc = Bun.hash.crc32(chunk, crc);
            size += chunk.byteLength;
            yield out(chunk);
          }
        } catch (cause) {
          throw new Error(`zip: cannot read ${e.name}: ${(cause as Error).message}`, { cause });
        }
        yield out(record(16).u32(SIG.descriptor).u32(crc).u32(size).u32(size).bytes());
      }
      done.push({ name, flags, time, date, crc, size, offset: at, dir });
    }
    const start = offset;
    for (const d of done) {
      yield out(record(46).u32(SIG.central).u16(VERSION).u16(VERSION).u16(d.flags).u16(0).u16(d.time).u16(d.date).u32(d.crc).u32(d.size).u32(d.size).u16(d.name.byteLength).u16(0).u16(0).u16(0).u16(0).u32(d.dir ? DOS_DIR_ATTR : 0).u32(d.offset).bytes());
      yield out(d.name);
    }
    yield record(22).u32(SIG.end).u16(0).u16(0).u16(done.length).u16(done.length).u32(offset - start).u32(start).u16(0).bytes();
  }
  const it = generate();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await it.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (err) {
        controller.error(err);
      }
    },
    cancel: async () => { await it.return(undefined); },
  });
}
