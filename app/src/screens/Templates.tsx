/** Where a mail begins when the owner writes it alone: a blank page, a ready layout, or one of their own. */
import { load, useData } from '../data/db'
import { blank, TEMPLATES } from '../data/templates'
import { labelFor, type Block } from '../workspace/model'
import { byHand, copyFavorite, emit, storeItems, useWorkspace } from '../workspace/store'
import { Icon, IconButton, SkeletonRows } from '../ui'
import { ListFrame, LoadError } from './frame'
import { Art } from './MailArt'

function Choice({ name, hint, blocks, go }: { name: string; hint: string; blocks?: Block[]; go: () => void }) {
  return <button type="button" className="choice" onClick={go}><span className="choiceArt">{blocks ? <Art list={blocks} width={196} blocks={7} /> : <Icon name="plus" />}</span><b>{name}</b><small>{hint}</small></button>
}
export function Templates() {
  const { status } = useData(), { savedItems } = useWorkspace(), own = savedItems.map((f, i) => ({ f, i })).filter((x) => !x.f.kind)
  return (
    <ListFrame title="תבניות">
      <div className="scroll gallery" data-scroll="">
        {status === 'error' ? <LoadError retry={load} /> : status !== 'ready' ? <SkeletonRows rows={6} /> : <>
          <section className="mintHero"><div><h2>איך מתחילים?</h2><p>בוחרים תבנית וכותבים. לייבי כאן אם צריך עזרה.</p></div></section>
          <div className="choices"><Choice name="דף ריק" hint="מתחילים מאפס" go={() => byHand('דיוור חדש', blank())} />{TEMPLATES.map((t) => <Choice key={t.id} name={t.name} hint={t.hint} blocks={t.blocks()} go={() => byHand(t.name, t.blocks())} />)}</div>
          <h3>המועדפים שלי</h3>
          {own.length ? <div className="choices">{own.map(({ f, i }) => <div key={f.origin} className="ownChoice"><Choice name={f.title} hint={`${labelFor(f.kind)} · גרסה ${f.num}`} blocks={f.blocks} go={() => copyFavorite(i, true)} /><IconButton icon="x" label={`הסרת ${f.title} מהמועדפים`} onClick={() => { if (storeItems(savedItems.filter((_, j) => j !== i))) emit() }} /></div>)}</div>
            : <p className="quiet">הכוכב שמעל כל מייל שומר כאן עותק לשימוש חוזר.</p>}
        </>}
      </div>
    </ListFrame>
  )
}
