import { crc32 } from 'node:zlib'

// Minimal streaming ZIP writer: stored entries (course files are mostly PDFs, which do
// not compress), UTF-8 names and data descriptors so sizes need not be known up front.
const limit = 0xffffffff

function dos(dateInput: string | number | null | undefined) {
  const d = new Date(dateInput ?? Date.now())
  const valid = Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 1980
  const t = valid ? d : new Date(Date.UTC(1980, 0, 1))
  return {
    time: (t.getUTCHours() << 11) | (t.getUTCMinutes() << 5) | Math.floor(t.getUTCSeconds() / 2),
    date: ((t.getUTCFullYear() - 1980) << 9) | ((t.getUTCMonth() + 1) << 5) | t.getUTCDate(),
  }
}

type Entry = {
  nameBytes: Buffer
  time: number
  day: number
  crc: number
  size: number
  start: number
}

export class ZipWriter {
  write: (chunk: Buffer) => Promise<void>
  offset = 0
  entries: Entry[] = []

  constructor(write: (chunk: Buffer) => Promise<void>) {
    this.write = write
  }

  async #emit(buffer: Buffer) {
    this.offset += buffer.length
    if (this.offset > limit) throw new Error('zip_too_large')
    await this.write(buffer)
  }

  async add(
    name: string,
    source: AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>,
    { date }: { date?: string | null } = {},
  ) {
    if (this.entries.length >= 0xfffe) throw new Error('zip_too_many_entries')
    const nameBytes = Buffer.from(name, 'utf8')
    const { time, date: day } = dos(date)
    const start = this.offset
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0x0808, 6)
    header.writeUInt16LE(0, 8)
    header.writeUInt16LE(time, 10)
    header.writeUInt16LE(day, 12)
    header.writeUInt16LE(nameBytes.length, 26)
    await this.#emit(Buffer.concat([header, nameBytes]))
    let crc = 0
    let size = 0
    for await (const chunk of source) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      crc = crc32(bytes, crc)
      size += bytes.length
      await this.#emit(bytes)
    }
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50, 0)
    descriptor.writeUInt32LE(crc >>> 0, 4)
    descriptor.writeUInt32LE(size, 8)
    descriptor.writeUInt32LE(size, 12)
    await this.#emit(descriptor)
    this.entries.push({ nameBytes, time, day, crc: crc >>> 0, size, start })
  }

  async finish() {
    const start = this.offset
    for (const e of this.entries) {
      const header = Buffer.alloc(46)
      header.writeUInt32LE(0x02014b50, 0)
      header.writeUInt16LE(20, 4)
      header.writeUInt16LE(20, 6)
      header.writeUInt16LE(0x0808, 8)
      header.writeUInt16LE(0, 10)
      header.writeUInt16LE(e.time, 12)
      header.writeUInt16LE(e.day, 14)
      header.writeUInt32LE(e.crc, 16)
      header.writeUInt32LE(e.size, 20)
      header.writeUInt32LE(e.size, 24)
      header.writeUInt16LE(e.nameBytes.length, 28)
      header.writeUInt32LE(e.start, 42)
      await this.#emit(Buffer.concat([header, e.nameBytes]))
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(this.entries.length, 8)
    end.writeUInt16LE(this.entries.length, 10)
    end.writeUInt32LE(this.offset - start, 12)
    end.writeUInt32LE(start, 16)
    await this.#emit(end)
  }
}

// Safe, unique archive paths built from LEARN module and topic titles.
export function archivePaths() {
  const seen = new Set<string>()
  const clean = (part: unknown) =>
    String(part ?? '')
      .normalize('NFC')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes.
      .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 120) || '_'
  return (folders: string[], name: string) => {
    const base = [...folders.map(clean), clean(name)].join('/')
    let candidate = base
    const dot = base.lastIndexOf('.')
    const [stem, ext] =
      dot > base.lastIndexOf('/') ? [base.slice(0, dot), base.slice(dot)] : [base, '']
    for (let i = 2; seen.has(candidate.toLowerCase()); i++) candidate = `${stem} (${i})${ext}`
    seen.add(candidate.toLowerCase())
    return candidate
  }
}
