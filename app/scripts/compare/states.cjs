// UI-only script: runs unchanged against the approved reference and the implementation.
const w=(p,ms=120)=>p.waitForTimeout(ms);
const B=n=>`button[aria-label="${n}"]`;
const chat=async(p,i=0)=>{if(await p.evaluate(()=>innerWidth<=1130&&!!document.querySelector('.chat')||innerWidth<=850)){await p.locator(B('היסטוריית שיחות')).first().click();await w(p)}
 await p.locator('.hist>button:first-child').nth(i).click();await w(p)};
const vis=(p,s)=>p.locator(s).filter({visible:true}).first();
const send=async(p,t)=>{await p.fill('form textarea',t);await w(p,60);await p.keyboard.press('Enter');await w(p,200)};
const openArt=async p=>{const m=p.locator('button.mini'+'[aria-label="פתיחת התוצר"]');if(await m.count()&&await m.first().isVisible()){await m.first().click();await w(p)}};
const edit=async(p,n)=>{await openArt(p);await p.locator('.art .unit').nth(n).click({position:{x:12,y:8}});await w(p)};
const S={
 home:async p=>{},
 slash:async p=>{await p.fill('form textarea','/');await w(p)},
 finder:async p=>{await p.keyboard.press('Control+k');await w(p)},
 finderEmpty:async p=>{await p.keyboard.press('Control+k');await p.fill('#query','קקק');await w(p)},
 ideas:async p=>{await vis(p,'form .tools button').click();await w(p)},
 info:async p=>{await p.click('.demo');await w(p)},
 favEmpty:async p=>{if(!await p.locator('aside').count())await p.locator(B('היסטוריית שיחות')).click();await p.locator('aside .actions button',{hasText:'מועדפים'}).first().click();await w(p)},
 chat:async p=>chat(p),
 context:async p=>{await chat(p,1);if(await p.evaluate(()=>innerWidth<=1130))await p.locator(B('היסטוריית שיחות')).first().click();await w(p);await p.locator('.hist').nth(2).hover();await p.locator('.hist .dots').nth(2).click();await w(p)},
 rename:async p=>{await S.context(p);await p.locator('.context button').nth(0).click();await w(p)},
 unread:async p=>{await S.context(p);await p.locator('.context button').nth(1).click();await w(p)},
 remove:async p=>{await S.context(p);await p.locator('.context button').nth(3).click();await w(p)},
 msgEdit:async p=>{await chat(p);await p.locator('.message.user').hover();await p.locator(B('עריכת הודעה')).click();await w(p)},
 quote:async p=>{await chat(p);await p.locator('.message.assistant').hover();await p.locator('.message.assistant '+B('ציטוט')).click();await w(p)},
 quoted:async p=>{await S.quote(p);await send(p,'מה דעתך');},
 select:async p=>{await chat(p);await p.evaluate(()=>{let t=document.querySelector('.messageText').firstChild,r=document.createRange();r.setStart(t,2);r.setEnd(t,20);let s=getSelection();s.removeAllRanges();s.addRange(r)});await w(p)},
 change:async p=>{await chat(p);await p.locator('.bottom .prompt button').nth(0).click();await w(p,200)},
 artMobile:async p=>{await chat(p);await openArt(p)},
 editText:async p=>{await chat(p);await edit(p,2)},
 editCover:async p=>{await chat(p);await edit(p,1)},
 editSubject:async p=>{await chat(p);await edit(p,0)},
 format:async p=>{await S.editText(p);await p.locator('.localTools '+B('עריכה')).click();await w(p)},
 shelf:async p=>{await S.editText(p);await p.locator('.localTools .addBtn').click();await w(p)},
 inserted:async p=>{await S.shelf(p);await p.locator('#blockShelf button').nth(1).click();await w(p)},
 rule:async p=>{await S.shelf(p);await p.locator('#blockShelf button').nth(3).click();await w(p)},
 inspector:async p=>{await S.editCover(p);await p.locator('.localTools '+B('עריכה')).click();await w(p)},
 inspector2:async p=>{await S.inspector(p);await p.locator('.sTabs button').nth(1).click();await w(p)},
 inspector3:async p=>{await S.inspector(p);await p.locator('.sTabs button').nth(2).click();await w(p)},
 inspectorBtn:async p=>{await S.inserted(p);await p.locator('.localTools '+B('עריכה')).click();await w(p)},
 code:async p=>{await S.editText(p);await p.locator('.localTools '+B('קוד HTML')).click();await w(p)},
 codeView:async p=>{await S.code(p);await p.locator('.localTools '+B('הצגת התוצאה')).click();await w(p,300)},
 target:async p=>{await S.editText(p);await p.locator('.localTools .ask').click();await w(p)},
 targeted:async p=>{await S.target(p);await p.locator('.bottom .prompt button').nth(1).click();await w(p)},
 timeline:async p=>{await S.change(p);await openArt(p);await p.locator('.historyBtn').click();await w(p)},
 timelineOld:async p=>{await S.timeline(p);await p.locator('#vList button').nth(1).click();await w(p)},
 test:async p=>{await chat(p);await openArt(p);await p.locator('.testBtn').click();await w(p)},
 favOn:async p=>{await chat(p);await openArt(p);await p.locator('.favStar').click();await w(p);},
 phone:async p=>{await chat(p);await openArt(p);await p.locator('.art '+B('נייד')).click();await w(p)},
 solo:async p=>{await chat(p);await p.locator(B('הרחבת השיחה')).click();await w(p)},
 focus:async p=>{await chat(p);await p.locator(B('הרחבת התוצר')).click();await w(p)},
 slim:async p=>{await p.locator(B('כיווץ סרגל הצד')).click();await w(p)},
 slimChat:async p=>{await chat(p);await S.slim(p)},
 talk:async p=>{await send(p,'שלום לך')},
 flow:async p=>{await send(p,'צרי תרשים זרימה');await openArt(p)},
 flowEdit:async p=>{await S.flow(p);await edit(p,1)},
 flowShelf:async p=>{await S.flowEdit(p);await p.locator('.localTools .addBtn').click();await w(p)},
 flowPause:async p=>{await S.flow(p);await edit(p,2);await p.locator('.localTools '+B('עריכה')).click();await w(p)},
 formDoc:async p=>{await send(p,'צרי טופס הרשמה');await openArt(p)},
 formEdit:async p=>{await S.formDoc(p);await edit(p,2)},
 formField:async p=>{await S.formEdit(p);await p.locator('.localTools '+B('עריכה')).click();await w(p)},
 overlay:async p=>{await p.locator(B('היסטוריית שיחות')).first().click();await w(p)},
};
const desktop=Object.keys(S).filter(k=>!['artMobile','overlay'].includes(k));
const mobile=['home','slash','finder','ideas','info','favEmpty','chat','context','rename','msgEdit','quote','change','artMobile','editText','editCover','format','shelf','inspector','inspector2','code','target','timeline','test','favOn','phone','talk','flow','flowEdit','formDoc','formEdit','overlay'];
const tablet=['home','chat','editText','format','shelf','flow','flowEdit','solo','focus','timeline','context'];
module.exports={S,plan:[[1440,900,desktop],[1024,768,tablet],[768,1024,mobile],[390,844,mobile]]};
