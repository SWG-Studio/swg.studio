import type { GraphName, Manifest } from './packing'
import { Packer } from './packing'
import { databaseName } from '../browserDatabase'

/** Changes when the packed layout or the checkpoint does. */
const version = 'skintokens-1'
const names: GraphName[] = ['shape', 'surface', 'bones', 'weights', 'writer']

async function database<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const name = await databaseName('Models')
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open(name, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('files')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('files', mode), request = action(tx.objectStore('files'))
      tx.oncomplete = () => { db.close(); resolve(request.result) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  })
}
const key = (name: GraphName) => `${version}/${name}`

async function stored() {
  const keys = await database('readonly', files => files.getAllKeys())
  return names.filter(name => keys.includes(key(name)))
}
export const installed = async () => (await stored()).length === names.length
export const removeModel = () => database('readwrite', files => files.clear())
export async function readModel(name: GraphName) {
  const file = await database<Blob | undefined>('readonly', files => files.get(key(name)))
  if (!file) throw new Error('The rigging model is missing. Download it again.')
  return new Uint8Array(await file.arrayBuffer())
}

/** Downloads what is missing. Survives a lost connection, and a cancelled download keeps its finished parts. */
export async function install(manifest: Manifest, report: (done: number, total: number) => void, signal: AbortSignal) {
  const packer = new Packer(manifest, async (name, data) => {
    try { await database('readwrite', files => files.put(new Blob([data]), key(name))) }
    catch (error) {
      if ((error as DOMException)?.name === 'QuotaExceededError') throw new Error('There is not enough free storage for the rigging model. It needs about 650 MB.')
      throw error
    }
  }, await stored())
  const first = packer.position, total = manifest.size - first
  for (let failures = 0, ranged = true; !packer.finished;) {
    const before = packer.position
    try {
      // Asking for the part that is still missing saves a little time, and most of it when a download continues.
      // A browser or network that refuses such a request gets a plain one on the next try.
      const response = await fetch(manifest.url, { signal, headers: ranged ? { Range: `bytes=${before}-` } : {}, referrerPolicy: 'no-referrer', credentials: 'omit' })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        // Waiting does not bring back a file that moved or is not allowed.
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) throw new Error(`The rigging model could not be found on Hugging Face (status ${response.status}). Update the editor, then try again.`)
        throw new Error('Hugging Face answered with status ' + response.status)
      }
      // A whole file starts at its first byte, so skip what is not needed.
      let skip = response.status === 206 ? 0 : before
      const reader = response.body.getReader()
      try {
        for (let part; !packer.finished && !(part = await reader.read()).done;) {
          const bytes: Uint8Array = part.value!.subarray(Math.min(skip, part.value!.length))
          skip -= part.value!.length - bytes.length
          if (!bytes.length) continue
          await packer.write(bytes)
          report(packer.position - first, total)
        }
      } finally { void reader.cancel().catch(() => {}) }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Error && /damaged|free storage|could not be found/.test(error.message)) throw error
      ranged = packer.position > before || !ranged
      if (packer.position > before) failures = 0
      if (++failures > 4) throw new Error('The rigging model could not be downloaded. Check that huggingface.co is reachable, then try again.', { cause: error })
      await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** failures))
    }
  }
}
