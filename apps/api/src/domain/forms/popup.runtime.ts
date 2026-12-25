/**
 * apps/api/src/domain/forms/popup.runtime.ts: what runs in a visitor's browser, on the OWNER'S site. `popup.ts` puts it in front
 * of the form's data and wraps both in one `<script>`.
 *
 * Rules of this text, each with a test:
 *  - it loads nothing and tells nobody anything. The only request is the visitor's own submission;
 *  - how often it appears is remembered in this browser only (`localStorage`; no cookie), and a browser that keeps nothing works too;
 *  - no `<` and no `&` anywhere: site builders rewrite them inside pasted code (`&&` to `&#038;&#038;`), and `</script>` cannot
 *    arise. So conditions are nested or turned around (`3>x`);
 *  - it makes elements and text nodes, and never parses HTML: what the owner wrote is text wherever it lands;
 *  - its sizes are what a hand and an eye need, also on a phone showing a site made for desktops (`grown`);
 *  - everything stands in a shadow root on an element of its own beside `<body>`, so the site's CSS and this one never meet.
 */
export const POPUP_RUNTIME = String.raw`
var w=window,d=document,S=w.__swenllyForms;
if(!S)S=w.__swenllyForms={on:{},open:0};
if(S.on[D.id])return;
S.on[D.id]=1;
var key='swenlly-form-'+D.id,host=null,root,box,back,shown,sent,press;
function keep(where,v){
try{if(v===undefined)return w[where].getItem(key);w[where].setItem(key,v)}catch(e){}
return null
}
function has(piece){
var a=location.href.split('#')[0];
try{a=decodeURI(a)}catch(e){}
return a.toLowerCase().indexOf(piece)>-1
}
function due(){
var now=Date.now(),last=keep('localStorage');
if(D.from>now)return false;
if(D.until)if(now>=D.until)return false;
if(!(Math.min(w.innerWidth,w.screen.width)>640?D.computer:D.phone))return false;
if(D.only.length)if(!D.only.some(has))return false;
if(D.not.some(has)||last=='done')return false;
if(D.again=='always')return true;
if(D.again=='visit')return !keep('sessionStorage');
if(!last)return true;
return D.again=='days'?now-last>=D.days*864e5:false
}
function make(n){
if(typeof n=='string')return d.createTextNode(n);
var e=d.createElement(n[0]),k;
for(k in n[1])e.setAttribute(k,n[1][k]);
n.slice(2).forEach(function(c){e.appendChild(make(c))});
return e
}
function grown(){
if(!w.matchMedia('(hover:none)').matches)return 1;
var s=w.screen,real=(w.innerWidth>w.innerHeight?Math.max:Math.min)(s.width,s.height);
return Math.max(1,d.documentElement.clientWidth/real)
}
function dress(){
var z=grown(),css=z>1.1?D.css.replace(/([\d.]+)px/g,function(m,n){return n*z+'px'}):D.css;
try{var s=new CSSStyleSheet();s.replaceSync(css);root.adoptedStyleSheets=[s]}
catch(e){var t=d.createElement('style');t.textContent=css;root.appendChild(t)}
}
function stops(){
return [].filter.call(box.querySelectorAll('a[href],button,input'),function(x){return x.type=='hidden'?false:x.tabIndex>=0})
}
function close(){
if(!host)return;
var h=host,inside=D.modal||root.activeElement;
host=null;S.open--;h.remove();
if(inside)if(back)if(back.focus)back.focus({preventScroll:true})
}
function onKey(e){
if(e.key=='Escape'){e.preventDefault();close()}
if(e.key=='Tab')if(D.modal){
var f=stops(),i=f.indexOf(root.activeElement),last=f.length-1;
if(e.shiftKey?1>i:i==last){e.preventDefault();f[e.shiftKey?last:0].focus()}
}
e.stopPropagation()
}
function show(asked){
if(host||!d.documentElement.attachShadow)return host;
back=d.activeElement;
host=d.createElement('swenlly-form');
host.style.setProperty('all','initial','important');
host.style.setProperty('display','block','important');
host.style.setProperty('position','absolute','important');
root=host.attachShadow({mode:'open'});
dress();
box=make(D.tree);
root.appendChild(box);
root.addEventListener('keydown',onKey);
['keypress','keyup'].forEach(function(t){root.addEventListener(t,function(e){e.stopPropagation()})});
root.addEventListener('pointerdown',function(e){press=e.target});
root.addEventListener('click',function(e){
if(e.target.closest('.x')||(D.modal?e.target==box?press==box:false:false))close()
});
box.addEventListener('close',close);
root.querySelector('form').addEventListener('submit',function(){sent=1;keep('localStorage','done')});
[].forEach.call(root.querySelectorAll('img'),function(m){m.onerror=function(){m.remove()}});
d.documentElement.appendChild(host);
S.open++;shown=1;
if(D.modal){
if(box.showModal)box.showModal();
else{box.setAttribute('open','');box.className+=' old'}
}
if(D.modal||asked)root.querySelector('h2').focus();
var say=root.querySelector('[role=status]');
if(say)if(!asked)setTimeout(function(){say.textContent=root.querySelector('h2').textContent},300);
if(keep('localStorage')!='done')keep('localStorage',Date.now());
keep('sessionStorage',1);
return host
}
function auto(){
if(shown)return;
if(S.open)return setTimeout(auto,1500);
if(due())show()
}
var top=0,since=0;
function moved(){
var y=w.pageYOffset,now=Date.now(),room=d.documentElement.scrollHeight-w.innerHeight;
if(D.scroll)if(y*100>=D.scroll*room)auto();
if(y>=top||now-since>600){top=y;since=now}
else if(D.leave)if(top-y>240*grown())if(w.matchMedia('(hover:none)').matches)auto()
}
function start(){
if(D.after!==null)setTimeout(auto,D.after*1000);
if(D.scroll||D.leave)w.addEventListener('scroll',moved,{passive:true});
if(D.scroll){if(d.readyState=='complete')moved();else w.addEventListener('load',moved)}
if(D.leave)d.addEventListener('mouseout',function(e){if(!e.relatedTarget)if(1>e.clientY)auto()})
}
d.addEventListener('click',function(e){
if(e.defaultPrevented||e.button||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
var a=e.target.closest?e.target.closest('a[href]'):null;
if(a)if(a.href==D.url)if(show(1))e.preventDefault()
});
d.addEventListener('securitypolicyviolation',function(e){
if(sent)if(e.effectiveDirective=='form-action')location.href=D.url
});
if(d.readyState=='loading')d.addEventListener('DOMContentLoaded',start);
else start()
`;
