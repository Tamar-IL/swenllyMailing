const {chromium}=require('playwright'),fs=require('fs');const {S,plan}=require('./states.cjs');
const [,,url,out,only]=process.argv;fs.mkdirSync(out,{recursive:true});
(async()=>{const b=await chromium.launch();const doms={};let bad=0;
for(const [w,h,names] of plan)await Promise.all(Array.from({length:6},async(_,k)=>{for(let i=k;i<names.length;i+=6){const n=names[i];if(only&&!only.split(',').includes(n))continue;
 const c=await b.newContext({viewport:{width:w,height:h},reducedMotion:'reduce',locale:'he-IL'});await c.route(/netfree/,r=>r.abort());
 const p=await c.newPage();p.setDefaultTimeout(4000);const errs=[];p.on('pageerror',e=>errs.push(e.message));
 try{await p.goto(url);await p.waitForTimeout(250);await p.addStyleTag({content:'*{caret-color:transparent!important}'});await S[n](p);await p.mouse.move(w-3,h-3);await p.waitForTimeout(120);
 await p.screenshot({path:`${out}/${w}-${n}.png`});
 doms[`${w}-${n}`]={w,h,html:await p.evaluate(()=>{document.querySelectorAll('script,style,template').forEach(e=>e.remove());return document.body.innerHTML})};}
 catch(e){bad++;console.log(w,n,e.message.split('\n').slice(0,2).join(' '));await p.screenshot({path:`${out}/${w}-${n}-FAIL.png`})}
 if(errs.length){console.log(w,n,'PAGEERR',errs[0])}
 await c.close()}}));
fs.writeFileSync(out+'/doms.json',JSON.stringify(doms));console.log('states',Object.keys(doms).length,'failed',bad);await b.close()})()
