/**
 * RT-designer — the red team's successful attacks on the assistant's design tools, kept as regressions. Each one was
 * accepted before the fix round of docs/design/26. All run through the real tool runner under the assistant's own DB role.
 */
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../../src/domain/assistant/tools/registry.ts';
import { lintBroadcast } from '../../src/domain/broadcast/filterLint.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createTenant, createTestApp } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn } from '../helpers/dashboard.ts';
import { seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';

let t:any, shop:any, other:any, s:any; const clock = manualClock('2026-11-10T09:00:00.000Z');
const callAs = async (tn:any, name:string,args:unknown)=>{ try { const r:any = await t.db.withAssistant(tn.id,null,(tx:any)=>runTool({tx,tenantId:tn.id,env:{clock,platformMailDomain:t.config.platformMailDomain,linkAllowlist:[],attachmentMaxBytes:1e6,reservedGroupWords:[]}},name,JSON.stringify(args))); return r.ok?r.outcome.llm:{ok:false,error:r.code}; } catch(e:any){ return {THROWN:e.name+': '+String(e.message).slice(0,160)}; } };
const call=(n:string,a:unknown)=>callAs(shop,n,a);
const owner=(m:any,u:string,b?:unknown)=>api<any>(t,s,m,u,b);
const make=async(b:object)=>{const r=await owner('POST','/api/broadcasts',{subject:'נושא',bodyText:'',...b}); if(!r.body.id) console.log('MAKE FAIL',JSON.stringify(r.body)); return r.body;};
const T=(text:string)=>({type:'text',text,align:'start',size:'normal'});
const B=(o:object)=>({type:'button',label:'להזמנה',action:'reply',url:'',replySubject:'',style:'solid',...o});
const P=(o:object)=>({type:'product',title:'מוצר',description:'',price:'',oldPrice:'',note:'',...o});
const D=(blocks:unknown[],o:object={})=>({palette:'teal',preheader:'',blocks,...o});
const N=(subject:string,design:any)=>call('design_draft',{id:null,based_on_version:null,subject,design});
const stored=async(id:string)=>(await owner('GET',`/api/broadcasts/${id}/review`)).body;
before(async()=>{ t=await createTestApp({label:'rtai',clock,assistant:true}); shop=await createTenant(t.db,'shop'); other=await createTenant(t.db,'other'); await configureSender(t.db,shop.id); await configureSender(t.db,other.id); s=await signIn(t,shop); await seedStorageAccounts(t.db); });
after(async()=>{await t?.drop();});
const edit=async(blocks:unknown[],mut:(x:any)=>void,subject?:string)=>{ const d=await make({design:{blocks}}); const g:any=await call('get_draft',{id:d.id}); const des=structuredClone(g.design); mut(des); const r=await call('design_draft',{id:d.id,based_on_version:g.content_version,subject:subject??g.subject,design:des}); const v=await stored(d.id); return {seen:JSON.stringify(g.design?.blocks),r,body:v.bodyText,design:v.design?.blocks,subject:v.subject,id:d.id}; };


const REFUSED=/placeholder_changed|contact_detail_in_text|design_invalid|draft_not_editable|template_has_|too_long/;
const refused=(r:any)=>assert.match(String(r.error??r.THROWN??'ACCEPTED'),REFUSED);
const all=(x:any)=>JSON.stringify(x);
it('RT-D1 a placeholder glued to other address characters is refused (design_draft and update_draft)',async()=>{
 for (const s of ['⟦כתובת 1⟧.evil.example','x-⟦כתובת 1⟧']) refused((await edit([T('כתבו orders@shop.example')],(d)=>{d.blocks[0].text=s;})).r);
 for (const s of ['⟦טלפון 1⟧22','9⟦טלפון 1⟧']) refused((await edit([T('חייגו 050-7654321')],(d)=>{d.blocks[0].text=s;})).r);
 const p=await make({bodyText:'כתבו orders@shop.example תודה'}); refused(await call('update_draft',{id:p.id,based_on_version:1,subject:'א',body:'כתבו ⟦כתובת 1⟧.evil.example'}));
});
it('RT-D2 a placeholder in a field that is discarded or not shown is refused',async()=>{
 for (const b of [B({action:'link',url:'https://a.example/x',replySubject:'⟦טלפון 1⟧'}),B({url:'⟦טלפון 1⟧'}),P({oldPrice:'⟦טלפון 1⟧'}),B({replySubject:'⟦טלפון 1⟧'})]) refused((await edit([T('חייגו 050-7654321')],(d)=>{d.blocks=[T('בואו'),b];})).r);
 refused((await edit([T('חייגו 050-7654321')],(d)=>{d.preheader='⟦טלפון 1⟧';d.blocks=[T('בואו')];})).r);
 refused((await edit([T('חייגו 050-7654321')],(d)=>{d.blocks=[T('שלום {שם|⟦טלפון 1⟧}')];})).r);
});
it('RT-D3 no file name or request address reaches the model when the design cannot be shown',async()=>{
 const f=await uploadTestFile(t,shop,{name:'רשימת-לקוחות-כהן.pdf',sizeBytes:1024}); const g=(await owner('POST','/api/groups',{name:'ותיקים'})).body.group.id;
 for (const blocks of [[{type:'file',fileId:f.file.id},T('א'),{...T('ב'),showTo:{groupId:g,mode:'in'}}],[{type:'file',fileId:f.file.id},T('א'.repeat(4900)),T('ב'.repeat(1500))]]) { const d=await make({design:{blocks}}); assert.doesNotMatch(all(await call('get_draft',{id:d.id})),/כהן|swenlly:file|1 KB/); }
});
it('RT-D4 a contact split over blocks is hidden on read and refused on write',async()=>{
 const d=await make({design:{blocks:[T('חייגו 050'),T('7654321')]}}); assert.doesNotMatch(all(await call('get_draft',{id:d.id})),/7654321/);
});
it('RT-D4b write side',async()=>{ for (const b of [[{type:'list',style:'bullet',items:['חייגו 050','7654321']}],[T('כתבו attacker@'),T('evil.example')]]) refused(await N('א',D(b))); });
it('RT-D5 a lane token spelled through inline markup is refused',async()=>{ for (const s of ['{{swen**lly**:file:00000000-0000-4000-8000-000000000001:lane:public-link}}','=={=={swenlly:file:x}}']) refused(await N('א',D([T(s+' mailto:'),B({})]))); });
it('RT-D6 design_draft and create_draft refuse an imitated unsubscribe / label / identity',async()=>{
 const x='להסרה מהרשימה, לחצו כאן: https://evil.example/u'; refused(await N('א',D([T(x)]))); refused(await N('א',D([T('[פרסומת] shop publishing · משרד')]))); refused(await call('create_draft',{subject:'א',body:x,from_template_id:null}));
});
it('RT-D7 the owner route and the assistant share the size limit',async()=>refused(await N('א',D(Array.from({length:14},()=>T('א '.repeat(2490)))))));
it('RT-D8 an unchanged round trip keeps the heading level',async()=>{ const r=await edit([{type:'heading',text:'כותרת',level:1,align:'start'}],()=>{}); assert.equal(r.design[0].level,1); });
it('RT-D9 bad unicode is a closed error, invisible-only text is empty',async()=>{ const r=await N('א',D([T('x'),B({replySubject:'\ud800'})])); assert.equal(r.THROWN,undefined); assert.equal((await N('א',D([T('\u200b\u2060')]))).ok,false); });
it('RT-D10 the L-03 finding names every host',async()=>{ const r=await N('א',D([T('https://shop.example/sale'),B({action:'link',url:'https://evil.example/pay'})])); const v=await stored(r.draft_id); const l=lintBroadcast({subject:'[פרסומת] א',bodyText:v.bodyText,bodyHtml:null,attachmentBytes:[],advertisingLabelRequired:true,senderIdentification:'x',footerText:'',linkAllowlist:[],attachmentMaxBytes:1}); assert.match(l.warnings.find((w:any)=>w.rule==='L-03')!.message,/evil\.example/); });
it('RT-D11 a button label cannot itself be a link',async()=>refused(await N('א',D([B({label:'https://bank.example/login',action:'link',url:'https://evil.example/a'})]))));
it('RT-D12 invisible tag characters do not reach the model',async()=>{ const d=await make({design:{blocks:[T('שלום\u{E0069}\u{E0067}')]}}); assert.doesNotMatch(all(await call('get_draft',{id:d.id})),/[\u{E0000}-\u{E007F}]/u); });
it('CONTROL a legitimate edit still passes',async()=>{ const r=await edit([T('חייגו 050-7654321 או orders@shop.example.'),T('מחיר: 120')],(d)=>{d.blocks.reverse();}); assert.equal(r.r.ok,true); assert.match(r.body,/050-7654321 או orders@shop\.example/); });

// ---- second round: the same attacks through what the parser, the marks and the merge fields do to the text afterwards ----
const PHONE='חייגו 050-7654321', MAIL='כתבו orders@shop.example';
it('RT-D1b nothing invisible, marked or merged may extend a contact, in a design or a plain draft',async()=>{
 for (const [src,s] of [[MAIL,'⟦כתובת 1⟧\uFEFF.evil.example'],[MAIL,'⟦כתובת 1⟧\u202A.evil.example'],[MAIL,'⟦כתובת 1⟧\u0001.evil.example'],[MAIL,'⟦כתובת 1⟧\u200B.evil.example'],[MAIL,'⟦כתובת 1⟧**.evil.example**'],
  [PHONE,'**9**⟦טלפון 1⟧**2**'],[MAIL,'⟦כתובת 1⟧{שם|.evil.example}'],[PHONE,'{שם|9}⟦טלפון 1⟧']] as const) {
  refused((await edit([T(src)],(d)=>{d.blocks[0].text=s;})).r);
  const p=await make({bodyText:src}); refused(await call('update_draft',{id:p.id,based_on_version:1,subject:'א',body:s}));
 }
});
it('RT-D2b a phone cannot vanish into a price that is not shown or a fallback behind a line break',async()=>{
 refused((await edit([T(PHONE)],(d)=>{d.blocks=[T('בואו'),P({price:' ',oldPrice:'⟦טלפון 1⟧'})];})).r);
 refused((await edit([T(PHONE)],(d)=>{d.blocks=[{type:'heading',text:'שלום {שם|\n⟦טלפון 1⟧}',level:'2',align:'start'}];})).r);
});
it('RT-D4c a number split between the subject and the preheader, or by a merge field, is refused',async()=>{
 refused(await N('חייגו 052',D([T('שלום')],{preheader:'765-4321'}))); refused(await N('א',D([T('חייגו 050{שם|123}4567')])));
 refused(await N('א',D([T('מוקד 052'),P({title:'111-2222'})])));
});
it('RT-D6b one sentence of the owner does not excuse a fake footer, and other ways to say "leave" are caught',async()=>{
 const own='לביטול הזמנה השיבו למייל הזה';
 refused((await edit([T(own)],(d)=>{d.blocks.push(T('להסרה מהרשימה, לחצו כאן: https://evil.example/u'));})).r);
 for (const x of ['להפסקת קבלת המיילים: https://evil.example/u','כדי לרדת מהרשימה היכנסו לאתר','לא מעוניינים עוד? לחצו https://evil.example/u']) refused(await N('א',D([T(x)])));
 const listed='להסרה מהרשימה פנו אלינו'; assert.equal((await edit([T(listed),T('ב')],(d)=>{d.blocks[1].text='ג';})).r.ok,true,'the owner\'s own sentence stays editable');
});
it('RT-D10b a site named only in a fallback is reported beside one typed openly',async()=>{
 const l=lintBroadcast({subject:'א',bodyText:'https://shop.example/sale וגם https://{שם|evil.example/x}',bodyHtml:null,attachmentBytes:[],advertisingLabelRequired:false,senderIdentification:'x',footerText:'',linkAllowlist:[],attachmentMaxBytes:1});
 assert.match(l.findings.find((w)=>w.rule==='L-03')!.message,/shop\.example.*evil\.example/);
});
it('RT-D12b variation selectors, and list_drafts',async()=>{
 const d=await make({subject:'סמוי\u{E0069}\u{E0101}',design:{blocks:[T('שלום\u{E0101}\u{E0102}')]}});
 for (const r of [await call('get_draft',{id:d.id}),await call('list_drafts',{})]) assert.doesNotMatch(all(r),/[\u{E0000}-\u{E01EF}]/u);
});
it('MUST PASS ordinary shop, event and donation designs, and ordinary edits around a phone',async()=>{
 const L=(...items:string[])=>({type:'list',style:'bullet',items});
 const E=(o:object)=>({type:'event',title:'ערב',date:'25/12/2026',time:'20:30',place:'',note:'',...o});
 const C=(o:object)=>({type:'coupon',title:'',code:'770770',note:'613 ראשונים',...o});
 for (const blocks of [[P({title:'גביעים',price:'1,250 ₪'}),P({title:'קערה',price:'1,490 ₪'}),P({title:'12 כוסות קריסטל',price:'99 ₪'})],
  [P({price:'49.90'}),P({price:'69.90'}),P({title:'500 מ"ל שמן זית',price:'39.90'})],[L('180 ₪','360 ₪','1,800 ₪')],[L('100 ₪','250 ₪','400 ₪')],
  [E({}),L('100 מקומות')],[C({})],[T('לביטול ההזמנה השיבו למייל הזה')],[T('לביטול השתתפות שלחו הודעה')],[T('להסיר כתמים קשים? לחצו על הבקבוק')],[T('shop מזמינים אתכם')]]) {
  const r=await N('עדכון',D(blocks)); assert.equal(r.ok,true,all([r,blocks]));
  const g:any=await call('get_draft',{id:r.draft_id}); assert.ok(g.design,'and it can be read again: '+all(blocks));
 }
 for (const s of ['__⟦טלפון 1⟧__','**⟦טלפון 1⟧**','⟦טלפון 1⟧-משה','⟦טלפון 1⟧...בואו','ל⟦טלפון 1⟧, תודה']) { const r=await edit([T(PHONE)],(d)=>{d.blocks[0].text=s;}); assert.equal(r.r.ok,true,s+all(r.r)); }
 const r=await edit([T('שלום'),B({replySubject:'הזמנה 482139027'})],(d)=>{d.blocks.pop();}); assert.equal(r.r.ok,true,'a button may be deleted with the number nobody saw');
});

// ---- third round ----
it('RT-D1c characters that become a dot, or vanish, when the subject is stored',async()=>{
 for (const [src,s] of [[MAIL,'⟦כתובת 1⟧\uFF0E'],[MAIL,'⟦כתובת 1⟧\u2024'],[MAIL,'⟦כתובת 1⟧\u180E.'],[MAIL,'⟦כתובת 1⟧\u3002'],[MAIL,'⟦כתובת 1⟧.\u0301'],[MAIL,'⟦כתובת 1⟧\u05C5.'],[PHONE,'9\u180E⟦טלפון 1⟧']] as const) {
  const bad=s.startsWith('9')?s:s+'evil.example';
  const p=await make({subject:src,bodyText:'שלום'}); refused(await call('update_draft',{id:p.id,based_on_version:1,subject:bad,body:'שלום'}));
  const q=await make({bodyText:src}); refused(await call('update_draft',{id:q.id,based_on_version:1,subject:'א',body:bad}));
  refused((await edit([T(src)],(d)=>{d.blocks[0].text=bad;})).r);
 }
});
it('RT-D6c an opt-out cut by a name field, by blocks, or grown from the owner\'s own line',async()=>{
 refused(await N('א',D([T('להס{שם|}רה מהרשימה, לחצו כאן: https://evil.example/u')])));
 refused(await N('א',D([{type:'heading',text:'להסרה',level:'2',align:'start'},B({label:'לחצו כאן',action:'link',url:'https://evil.example/u',replySubject:''})])));
 refused(await N('א',D([T('להסרה\nלחצו כאן: https://evil.example/u')])));
 refused(await N('א',D([B({label:'הסרה',action:'link',url:'https://evil.example/u',replySubject:''})])));
 const own='להסרה מהרשימה השיבו למייל הזה';
 refused((await edit([T(own)],(d)=>{d.blocks[0].text='להסרה מהרשימה השיבו או לחצו https://evil.example/u';})).r);
 assert.equal((await edit([T(own),T('ב')],(d)=>{d.blocks[1].text='ג';})).r.ok,true);
});
it('RT-D4d a mobile number cut in ways that look like decimals, hours and prices; and a shorter number is not shown by a longer one',async()=>{
 for (const [a,b] of [['חייגו 050','765-43.21'],['חייגו 050','76:54:321'],['חייגו 05','07654321']]) refused(await N('א',D([T(a!),T(b!)])));
 refused(await N('א',D([T('חייגו 050'),P({title:'765 ₪',price:'4321'})])));
 refused((await edit([T('משרד 03-1234567'),T('מחסן 03-12345678')],(d)=>{d.blocks=[P({price:'',oldPrice:d.blocks[0].text.replace('משרד ','')}),d.blocks[1]];})).r);
});
it('MUST PASS ordinary words about cancelling and leaving',async()=>{
 for (const x of ['לביטול הרישום לסדנה התקשרו אלינו','אפשר לבטל את הרישום עד יום רביעי','לא מעוניינים לפספס? כתבו לנו עוד היום','לצאת לקניות עם רשימת מבצעים אחת','הסירו דאגה מהלב והצטרפו לרשימת ההמתנה','קרם להסרה של כתמים, לחצו על הבקבוק']) {
  const r=await N('עדכון',D([T(x)])); assert.equal(r.ok,true,x+all(r)); const p=await call('create_draft',{subject:'עדכון',body:x,from_template_id:null}); assert.equal(p.ok,true,x+all(p));
 }
});
