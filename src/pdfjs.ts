// pdf.js's viewer components read the core library from a global, so this module must be
// imported before 'pdfjs-dist/web/pdf_viewer.mjs'.
import * as pdfjsLib from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = worker
;(globalThis as { pdfjsLib?: typeof pdfjsLib }).pdfjsLib = pdfjsLib

// One worker serves every document, so switching files skips worker startup.
let shared: pdfjsLib.PDFWorker | undefined
// Parsed documents stay open, so going back to a file skips parsing and font loading.
type Entry = { doc: Promise<pdfjsLib.PDFDocumentProxy>; task?: pdfjsLib.PDFDocumentLoadingTask }
const open = new Map<string, Entry>()
const inUse = new Map<string, number>()
const keep = 12

export function openPdf(key: string, blob: Blob) {
  let entry = open.get(key)
  if (entry) open.delete(key)
  else {
    shared ??= new pdfjsLib.PDFWorker()
    const worker = shared
    const created: Entry = {
      doc: blob.arrayBuffer().then((data) => {
        created.task = pdfjsLib.getDocument({ data, worker })
        return created.task.promise
      }),
    }
    created.doc.catch(() => {
      if (open.get(key) === created) open.delete(key)
    })
    entry = created
  }
  open.set(key, entry)
  for (const [old, evicted] of open) {
    if (open.size <= keep) break
    if (inUse.get(old)) continue
    open.delete(old)
    void evicted.doc.then(() => evicted.task?.destroy()).catch(() => {})
  }
  return entry.doc
}

// Keeps a document out of eviction while a viewer shows it.
export function holdPdf(key: string) {
  inUse.set(key, (inUse.get(key) ?? 0) + 1)
  return () => inUse.set(key, (inUse.get(key) ?? 1) - 1)
}

// Parse a document and its first page ahead of opening it.
export function preopen(key: string, blob: Blob) {
  void openPdf(key, blob)
    .then((doc) => doc.getPage(1))
    .catch(() => {})
}

export { pdfjsLib }
