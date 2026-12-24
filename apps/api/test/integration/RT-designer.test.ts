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
