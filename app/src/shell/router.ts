import { useSyncExternalStore } from 'react'

/** Hash routing keeps the demo openable from any static host or a local file. */
const parse = () => { const [full = '', q = ''] = location.hash.replace(/^#\/?/, '').split('?'), [path = '', id = ''] = full.split('/'); return { path, id, query: new URLSearchParams(q) } }
let cache = { hash: location.hash, value: parse() }
const get = () => { if (cache.hash !== location.hash) cache = { hash: location.hash, value: parse() }; return cache.value }
export const navigate = (to: string) => { location.hash = '#/' + to }
export const useRoute = () => useSyncExternalStore((l) => { window.addEventListener('hashchange', l); return () => window.removeEventListener('hashchange', l) }, get)
