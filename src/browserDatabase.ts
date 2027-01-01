// Keep existing same-origin folders, materials and large rigging models in place.
// New installations use the current product name without copying old databases.
let existing: Promise<IDBDatabaseInfo[]> | undefined
export async function databaseName(kind: 'Models' | 'Materials' | 'World') {
  const legacy = 'SWG Studio-' + kind
  const current = 'SWG Tools-' + kind
  if (!indexedDB.databases) return legacy
  existing ??= indexedDB.databases()
  const names = await existing
  return names.some(db => db.name === legacy) && !names.some(db => db.name === current) ? legacy : current
}
