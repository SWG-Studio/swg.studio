// The person's own materials. They stay in this browser, for every project.
import type { Saved } from './files'
import { databaseName } from '../browserDatabase'

export type Mine = Saved & { id: string, swatch: string }

async function store<R>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<R>) {
  const name = await databaseName('Materials')
  return new Promise<R>((resolve, reject) => {
    const open = indexedDB.open(name, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('materials', { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('materials', mode), request = act(tx.objectStore('materials'))
      tx.oncomplete = () => { db.close(); resolve(request.result) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  })
}

class Library {
  items: Mine[] = []
  private listeners = new Set<() => void>()
  private started = false
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    if (!this.started) { this.started = true; void this.refresh() }
    return () => { this.listeners.delete(fn) }
  }
  snapshot = () => this.items
  private async refresh() {
    try { this.items = (await store('readonly', s => s.getAll()) as Mine[]).sort((a, b) => a.surface.name.localeCompare(b.surface.name)) }
    catch (error) { console.warn('Saved materials could not be read', error) }
    this.listeners.forEach(fn => fn())
  }
  /** Saving under a name that is taken replaces that material. */
  async save(item: Saved & { swatch: string }) {
    const saved = await store('readonly', s => s.getAll()) as Mine[]
    const id = saved.find(m => m.surface.name === item.surface.name)?.id ?? crypto.randomUUID()
    try { await store('readwrite', s => s.put({ ...item, id })) }
    catch { throw new Error('This browser has no room for the material. Save it as a file instead.') }
    await this.refresh()
  }
  async remove(id: string) { await store('readwrite', s => s.delete(id)); await this.refresh() }
}
export const library = new Library()
