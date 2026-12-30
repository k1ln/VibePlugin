(function(){
"use strict";
var $=function(id){return document.getElementById(id)}, V=window.vstai||{}, NS="http://www.w3.org/2000/svg";
var P=D.C, I={}, vals=[], els={}, where=[], sent=[], due={}, MANY=41, MINT="#c0f7d9", PINK="#f5abba";
P.forEach(function(p){I[p.key]=p.index;vals[p.index]=p["default"];els[p.index]=[]});
D.SLOTS.forEach(function(s,k){s.forEach(function(f){where[f[0]]=k})});
function clamp(x,a,b){return x<a?a:x>b?b:x}
function get(k){return vals[I[k]]}
function put(k,v){var p=P[I[k]];v=clamp(v,p.min,p.max);if(p.step)v=Math.round(v);if(k.slice(0,3)==="pos")v=(v<0?-1:1)*detAt(detStep(Math.abs(v)));vals[p.index]=v;later(where[p.index]);dirty(p.index)}
/* several controls share a host parameter (pack.js): send each one once, when the gesture's changes are all in */
function later(k){if(!due.on){due={on:1};Promise.resolve().then(flush)}due[k]=1}
function flush(){var d=due;due={};for(var k in d)if(k!=="on")push(+k)}
function push(k){var x=writeSlot(P,D.SLOTS[k],vals);if(x===sent[k])return;sent[k]=x;if(V.setParam)V.setParam(k,x)}
function take(k,x){if(!D.SLOTS[k]||x===sent[k]||D.SLOTS[k].length>1&&Math.round(x)===sent[k])return;sent[k]=x;readSlot(P,D.SLOTS[k],x).forEach(function(q){vals[q[0]]=q[1];dirty(q[0])})}
function sw(k,v){var x=Math.round(get("setup")),m=1;for(var i=0;i<D.SETUP.length;i++){var s=D.SETUP[i],n=s.options.length,c=Math.floor(x/m)%n;if(s.key===k){if(v===undefined)return c;put("setup",x+(v-c)*m);return v}m*=n}}
function wave(i,v){if(v===undefined)return Math.round(get("wave"+i));put("wave"+i,v)}
var painters=[],stale=true;
function dirty(i){(els[i]||[]).forEach(function(f){f()});stale=true}

/* ---- the size of the window ---- */
var scale=1;
function fit(){var a=$("app"),h=a.offsetHeight||900;scale=Math.min(innerWidth/1280,innerHeight/h);a.style.transform="translate("+Math.max(0,(innerWidth-1280*scale)/2)+"px,"+Math.max(0,(innerHeight-h*scale)/2)+"px) scale("+scale+")"}
addEventListener("resize",fit);
if(window.ResizeObserver)new ResizeObserver(fit).observe($("app"));   // the height changes when the fonts arrive

/* ---- pointer drags ---- */
function drag(el,start,move,end){el.addEventListener("pointerdown",function(e){if(e.button)return;var s=start(e);if(s===false)return;e.preventDefault();try{el.setPointerCapture(e.pointerId)}catch(_){}
  var x=e.clientX,y=e.clientY;function mv(q){move((q.clientX-x)/scale,(q.clientY-y)/scale,q,s);x=q.clientX;y=q.clientY}
  function up(q){el.removeEventListener("pointermove",mv);el.removeEventListener("pointerup",up);el.removeEventListener("pointercancel",up);if(end)end(q,s)}
  el.addEventListener("pointermove",mv);el.addEventListener("pointerup",up);el.addEventListener("pointercancel",up)})}

/* ---- how values read ---- */
function time(x){var t=.001+x*x*x*8;return t<1?Math.round(t*1000)+" ms":t.toFixed(1)+" s"}
function hz(x){var f=20*Math.pow(2,10*x);return f<1000?Math.round(f)+" Hz":(f/1000).toFixed(1)+" k"}
function pc(x){return Math.round(x*100)+"%"}
function cents(st){return Math.abs(st)<1?(st>0?"+":"")+(st*100).toFixed(Math.abs(st)<.1?1:0)+" ct":(st>0?"+":"")+st.toFixed(2)+" st"}
var FMT={a:time,d:time,r:time,fa:time,fd:time,f1cut:hz,f2cut:hz,saws:function(x){var m=Math.floor(D.MAXOSC/n());return x>m?m+" (max)":String(x)},inner:function(x){return "\u00b1"+(x*x*x*100).toFixed(1)+" ct"},spread:function(x){return "\u00b1"+(x*x*200).toFixed(0)+" ct"},f1env:function(x){return (x>0?"+":"")+Math.round(x*100)+"%"},lrate:function(x){var f=.05*Math.pow(400,x);return f.toFixed(f<1?2:1)+" Hz"},rsize:function(x){return (.4*Math.pow(22,x)).toFixed(1)+" s"},laycut:hz,laydec:function(x){return x>.985?"held":time(x)},dive:function(x){return x?"from +"+x+" st":"off"},mono:function(x){return x<.005?"off":"below "+Math.round(40*Math.pow(10,x))+" Hz"},drift:function(x){return "\u00b1"+(x*x*25.6).toFixed(1)+" ct"},glide:function(x){return x<.001?"off":Math.round((x*x*.5+.002)*1000)+" ms"}};

/* ---- one control = one bar ---- */
function vbar(key,label,pink){var p=P[I[key]],el=document.createElement("div"),bi=p.min<0;el.className="v"+(pink?" p":"");el.tabIndex=0;el.setAttribute("role","slider");el.setAttribute("aria-label",p.name);el.setAttribute("aria-valuemin",p.min);el.setAttribute("aria-valuemax",p.max);el.dataset.c=p.index;if(D.SLOTS[where[p.index]].length===1)el.dataset.param=where[p.index];
  el.innerHTML='<div class="t"></div><div class="f"></div><span></span>';var f=el.children[1],s=el.children[2],acc=0;
  function txt(){return (FMT[key]||pc)(vals[p.index])}
  function draw(){var n=(vals[p.index]-p.min)/(p.max-p.min);if(bi){f.style.top=(80-80*Math.max(n,.5))+"px";f.style.height=Math.max(2,80*Math.abs(n-.5))+"px"}else{var h=Math.max(2,80*n);f.style.top=(80-h)+"px";f.style.height=h+"px"}
    s.textContent=el.classList.contains("on")?txt():label;el.setAttribute("aria-valuenow",vals[p.index]);el.setAttribute("aria-valuetext",txt())}
  els[p.index].push(draw);
  function hot(b){el.classList.toggle("on",b);draw()}
  drag(el,function(){acc=vals[p.index];hot(true)},function(dx,dy,e){acc=clamp(acc-dy/(e.shiftKey?800:110)*(p.max-p.min),p.min,p.max);put(key,bi&&Math.abs(acc)<.03?0:acc)},function(){hot(false)});
  el.addEventListener("mouseenter",function(){hot(true)});el.addEventListener("mouseleave",function(){hot(false)});
  el.addEventListener("dblclick",function(){put(key,p["default"])});
  el.addEventListener("wheel",function(e){e.preventDefault();put(key,vals[p.index]+(e.deltaY<0?1:-1)*(p.step||(p.max-p.min)*.02))},{passive:false});
  el.addEventListener("keydown",function(e){var d={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1}[e.key];if(!d)return;e.preventDefault();put(key,vals[p.index]+d*(p.step||(p.max-p.min)*(e.shiftKey?.002:.02)))});
  draw();return el}
function pick(opts,read,write,param,name){var s=document.createElement("select");s.setAttribute("aria-label",name);opts.forEach(function(o,i){s.add(new Option(o,i))});function d(){s.value=read()}els[param].push(d);s.onchange=function(){write(+s.value)};d();return s}
function swPick(k,name){return pick(D.SETUP.filter(function(s){return s.key===k})[0].options,function(){return sw(k)},function(v){sw(k,v)},I.setup,name)}
function panel(title,head,items,cls){var d=document.createElement("section");d.className="pn "+(cls||"");var h=document.createElement("h2");h.append(title);head.forEach(function(x){h.append(x)});var c=document.createElement("div");c.className="cs";items.forEach(function(x){c.append(x)});d.append(h,c);$("panels").append(d);return d}
function svgEl(t,a,parent){var e=document.createElementNS(NS,t);for(var k in a)e.setAttribute(k,a[k]);if(parent)parent.append(e);return e}
function graph(w){return svgEl("svg",{width:w,height:104,viewBox:"0 0 "+w+" 104","class":"gr"})}

/* ---- the filters' curve ---- */
function mag(type,f,cut,res){var w=f/cut,k=1.41-1.36*res;function lp(k){return 1/Math.hypot(1-w*w,k*w)}
  switch(type){case 1:case 3:{var n=type===3?4.4*res:3.9*res,a=Math.atan(w),r=Math.pow(1+w*w,-2),re=1+n*r*Math.cos(4*a),im=-n*r*Math.sin(4*a);return (1+.45*n)*r/Math.max(.08,Math.hypot(re,im))}
    case 2:return lp(k);case 4:return w*w*lp(1.848)*w*w*lp(.765-.7*res);case 5:return w*w*lp(k);case 6:k=1.6-1.5*res;return k*w*lp(k);case 7:k=1.8-1.5*res;return Math.abs(1-w*w)*lp(k);
    case 8:{var fb=.93*res,p=2*Math.PI*w;return .75*Math.hypot(1+(1-fb)*Math.cos(p),(1-fb)*Math.sin(p))/Math.max(.05,Math.hypot(1-fb*Math.cos(p),fb*Math.sin(p)))/(1+.8*fb)*1.0}
    case 9:{var T=[[730,1090,2440],[530,1840,2480],[270,2290,3010],[570,840,2410],[300,870,2240]],x=clamp(Math.log2(cut/20),0,10)*.3999,j=x|0,s=.05;k=.32-.26*res;for(var b=0;b<3;b++){var q=f/(T[j][b]+(T[j+1][b]-T[j][b])*(x-j));s+=[1.1,1,.75][b]*k*q/Math.hypot(1-q*q,k*q)}return s}}
  return 1}
var fg=graph(196);fg.setAttribute("width",166);fg.setAttribute("preserveAspectRatio","none");var fPath=svgEl("path",{fill:"rgba(192,247,217,.28)",stroke:MINT,"stroke-width":3},fg),fLive=svgEl("line",{y1:0,y2:104,stroke:PINK,"stroke-width":3},fg);
function drawFilter(){var t1=get("f1type"),t2=get("f2type"),c1=20*Math.pow(2,10*get("f1cut")),c2=20*Math.pow(2,10*get("f2cut")),d="M-4 108";
  for(var x=-4;x<=200;x+=2){var f=20*Math.pow(2,x/19.6),m=mag(t1,f,c1,get("f1res"))*mag(t2,f,c2,get("f2res"));d+="L"+x+" "+clamp(42-20*Math.log10(Math.max(m,1e-4))*1.5,3,108).toFixed(1)}fPath.setAttribute("d",d+"L200 108Z")}
["f1type","f1cut","f1res","f2type","f2cut","f2res"].forEach(function(k){els[I[k]].push(drawFilter)});
drag(fg,function(){},function(dx,dy){put("f1cut",get("f1cut")+dx/166);put("f1res",get("f1res")-dy/120)});

/* ---- ADSR: drag the corners ---- */
function adsr(a,d,s,r,col){var w=122,g=graph(w),path=svgEl("path",{fill:col,"fill-opacity":.26,stroke:col,"stroke-width":3,"stroke-linejoin":"round"},g),dots=[0,1,2].map(function(){return svgEl("rect",{width:12,height:12,fill:col,style:"cursor:grab"},g)}),pt;
  function draw(){var xa=6+get(a)*29,xd=xa+6+get(d)*29,xh=xd+12,xr=xh+4+get(r)*29,ys=96-get(s)*84;pt=[[xa,12],[xd,ys],[xr,96]];path.setAttribute("d","M6 96L"+xa+" 12Q"+(xa+(xd-xa)*.25)+" "+ys+" "+xd+" "+ys+"L"+xh+" "+ys+"Q"+(xh+(xr-xh)*.25)+" 96 "+xr+" 96");dots.forEach(function(q,i){q.setAttribute("x",pt[i][0]-6);q.setAttribute("y",pt[i][1]-6)})}
  [a,d,s,r].forEach(function(k){els[I[k]].push(draw)});
  drag(g,function(e){var b=g.getBoundingClientRect(),x=(e.clientX-b.left)/scale,y=(e.clientY-b.top)/scale,k=0,m=1e9;pt.forEach(function(q,i){var z=Math.hypot(q[0]-x,q[1]-y);if(z<m){m=z;k=i}});return {k:k}},
    function(dx,dy,e,o){if(o.k===0)put(a,get(a)+dx/29);else if(o.k===1){put(d,get(d)+dx/29);put(s,get(s)-dy/84)}else put(r,get(r)+dx/29)});
  draw();return g}

/* ---- panels ---- */
panel("SUPERSAW",[],[vbar("spread","Spread",1),vbar("curve","Curve"),vbar("fall","Falloff"),vbar("saws","Saws"),vbar("inner","Inner"),vbar("drift","Drift"),vbar("width","Width"),vbar("punch","Punch"),vbar("sub","Sub"),vbar("noise","Noise"),vbar("glide","Glide")],"row1");
var f1=panel("FILTER",[pick(D.FILTERS,function(){return get("f1type")},function(v){put("f1type",v)},I.f1type,"Filter 1 type")],[vbar("f1cut","Cutoff",1),vbar("f1res","Reso"),vbar("f1env","Envelope"),vbar("f1key","Key"),fg],"row1");
var addB=document.createElement("button");addB.className="add";
var f2sel=pick(D.FILTERS,function(){return get("f2type")},function(v){put("f2type",v)},I.f2type,"Filter 2 type");
var f2=panel("FILTER 2",[f2sel,addB],[vbar("f2cut","Cutoff",1),vbar("f2res","Reso")],"row1");f2.style.width="250px";
addB.onclick=function(){put("f2type",get("f2type")?0:5)};
function filt(){var on=get("f2type")>0;f2.classList.toggle("off",!on);f2sel.style.display=on?"":"none";addB.textContent=on?"Remove":"Add a filter";f1.classList.toggle("off",!get("f1type"))}
els[I.f1type].push(filt);els[I.f2type].push(filt);
panel("FINISH",[],[vbar("glue","Glue",1),vbar("mono","Mono bass")],"row1 last").querySelectorAll(".v").forEach(function(e){e.style.width="50px"});
panel("ADSR LOUDNESS",[],[adsr("a","d","s","r",MINT),vbar("a","A"),vbar("d","D"),vbar("s","S"),vbar("r","R")]).querySelectorAll(".v").forEach(slim);
panel("ADSR FILTER",[],[adsr("fa","fd","fs","r",PINK),vbar("fa","A",1),vbar("fd","D",1),vbar("fs","S",1)]).querySelectorAll(".v").forEach(slim);
function slim(e){e.style.width="34px";e.style.marginLeft="-2px"}
panel("DRIVE",[swPick("dtype","Distortion type")],[vbar("over","Overdrive",1),vbar("tone","Tone"),vbar("dist","Distort",1)]).querySelectorAll(".v").forEach(function(e){e.style.width="50px"});
var pat=svgEl("svg",{width:104,height:26,viewBox:"0 0 104 60"}),PAT=[0x5555,0x4444,0xEEEE,0x9249,0xDDDD,0x4949,0xF7B7,0x5DB5],cells=[];
for(var q=0;q<16;q++)cells.push(svgEl("rect",{x:q%8*13,width:10,y:q<8?0:32,height:26},pat));
var gp=panel("GATE",[swPick("gpat","Gate pattern")],[vbar("gate","Gate",1)]);gp.style.width="150px";gp.querySelector(".cs").append(pat);pat.style.cssText="width:62px;height:40px;margin:20px 0 0 4px";
panel("CHORUS",[],[vbar("chorus","Mix")]);
panel("DELAY",[swPick("dtime","Delay time")],[vbar("dmix","Mix",1),vbar("dfb","Feedback")]);
panel("REVERB",[],[vbar("rmix","Mix",1),vbar("rsize","Size"),vbar("duck","Duck")],"last");

/* ---- third row: the second layer, movement in time, and the drop ---- */
function menu(key,list,name){return pick(list,function(){return Math.round(get(key))},function(v){put(key,v)},I[key],name)}
function curve(w,keys,col,f){var g=graph(w),q=svgEl("path",{fill:col,"fill-opacity":.26,stroke:col,"stroke-width":3,"stroke-linejoin":"round"},g);function d(){var s="M-4 108";for(var x=-2;x<=w+2;x+=1)s+="L"+x+" "+(98-88*clamp(f(clamp(x/w,0,.9999)),0,1)).toFixed(1);q.setAttribute("d",s+"L"+(w+4)+" 108Z")}keys.forEach(function(k){els[I[k]].push(d)});d();return g}
panel("LAYER 2",[menu("laywave",D.WAVES,"Layer oscillator"),menu("layoct",["-2 oct","-1 oct","0 oct","+1 oct","+2 oct"],"Layer octave")],[vbar("laylvl","Level",1),vbar("laycut","Cutoff"),vbar("laydet","Detune"),vbar("laydec","Decay")],"row3").querySelectorAll(".v").forEach(function(e){e.style.width="52px"});
/* choosing or drawing a wobble has to be heard: with no depth yet it gets some, and without a filter it moves the volume */
function wake(){if(get("ldepth")<.05&&dubAmt()<=0){put("ldepth",.9);if(!get("ldest"))put("ldest",5)}if(!get("f1type")&&(get("ldest")===0||get("ldest")===3))put("ldest",1)}
function wmenu(k,list,name){var m=menu(k,list,name),c=m.onchange;m.onchange=function(){c.call(m);wake()};return m}
var LFOL=[1,4,2,1,2/3,.5,1/3,.25,1/6,.125,1];
function dubAmt(){return get("dubon")?get("dub"):0}
function lfoAt(u){var s=Math.round(get("lsync"))||(dubAmt()>0?10:0),h=Math.round(get("lshape")),b=u*(s>9?8:4),m=s===16?D.OWN[Math.round(get("beat"+((b|0)+1)))]:s>9?D.PATTERNS[s-10][b|0]:0,q=s>9?(b%1)*m:s?b/LFOL[s]:b/2,c=Math.floor(q),p=q-c;
  var y=s>9&&!m?1:h===0?(s?-Math.cos(6.2832*p):Math.sin(6.2832*p)):h===1?1-4*Math.abs(p-.5):h===2?1-2*p:h===3?2*p-1:h===4?(p<.5?1:-1):h===6?2*Math.exp(-4.5*p)*Math.min(1,p*16)-1:Math.sin(c*127.1+3)*.95;return .5+.5*y*Math.max(get("ldepth"),dubAmt())}
var wg=curve(206,["lsync","lshape","ldepth","dub","dubon","beat1","beat2","beat3","beat4","beat5","beat6","beat7","beat8"],MINT,lfoAt),wDot=svgEl("rect",{x:196,width:10,height:10,y:49,fill:PINK},wg);wg.style.cursor="ns-resize";
/* the rhythm by hand: each eighth of the graph is a beat. A click gives it more wobbles, a drag up or down more or fewer; any
   rhythm that was chosen is taken over as the start */
wg.style.cursor="pointer";var nums=[],now=svgEl("rect",{y:0,width:206/8,height:104,fill:"#fff",opacity:0},wg);
function rhythm(){var s=Math.round(get("lsync"))||(dubAmt()>0?10:0);return [0,1,2,3,4,5,6,7].map(function(i){if(s===16)return Math.round(get("beat"+(i+1)));var x=s>9?D.PATTERNS[s-10][i]:s?1/LFOL[s]:1,b=1;D.OWN.forEach(function(o,k){if(k&&Math.abs(o-x)<Math.abs(D.OWN[b]-x))b=k});return b})}
function setBeat(i,k){var r=rhythm();r[i]=clamp(k,0,6);r.forEach(function(x,q){put("beat"+(q+1),x)});put("lsync",16);wake()}
for(q=0;q<8;q++)(function(i){if(i)svgEl("line",{x1:i*206/8,x2:i*206/8,y1:0,y2:104,stroke:"#fff",opacity:i===4?.4:.14,"stroke-width":2},wg);
  var t=svgEl("text",{x:(i+.5)*206/8,y:99,"text-anchor":"middle",fill:"#f3e9e8",stroke:"#3b3447","stroke-width":4,"paint-order":"stroke","font-size":14},wg),h=svgEl("rect",{x:i*206/8,y:0,width:206/8,height:104,fill:"transparent",tabindex:0,role:"slider","aria-valuemin":0,"aria-valuemax":8,"class":"beat"},wg);svgEl("title",{},h).textContent="Beat "+(i+1)+": click or drag to set how often it wobbles";nums.push([t,h]);
  drag(h,function(){return {k:rhythm()[i],d:0,far:0}},function(dx,dy,e,o){o.d-=dy;o.far=Math.max(o.far,Math.abs(o.d));if(o.far>4)setBeat(i,o.k+Math.round(o.d/13))},function(e,o){if(o.far<=4&&e.type==="pointerup")setBeat(i,(o.k+1)%7)});
  h.addEventListener("keydown",function(e){var d={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1}[e.key];if(d){e.preventDefault();setBeat(i,rhythm()[i]+d)}})})(q);
function drawNums(){var s=Math.round(get("lsync"))||(dubAmt()>0?10:0),r=rhythm();nums.forEach(function(x,i){var c=s===16?D.OWN[r[i]]:s>9?D.PATTERNS[s-10][i]:"";x[0].textContent=c===0?"\u2013":c;x[1].setAttribute("aria-label","Wobbles in beat "+(i+1));x[1].setAttribute("aria-valuenow",D.OWN[r[i]])})}
["lsync","dub","dubon"].concat([1,2,3,4,5,6,7,8].map(function(i){return "beat"+i})).forEach(function(k){els[I[k]].push(drawNums)});drawNums();
var rateBar=vbar("lrate","Rate"),wp=panel("WOBBLE",[wmenu("lsync",D.LISTS.lsync,"Wobble speed"),wmenu("lshape",D.LISTS.lshape,"Wobble shape"),wmenu("ldest",D.LISTS.ldest,"What the wobble moves")],[vbar("ldepth","Depth",1),rateBar,wg],"row3");
els[I.lsync].push(function(){rateBar.classList.toggle("idle",get("lsync")>0||dubAmt()>0)});["dub","dubon"].forEach(function(k){els[I[k]].push(function(){rateBar.classList.toggle("idle",get("lsync")>0||dubAmt()>0)})});
var PLEN=[4,2,1,.5,1/3,.25];
panel("PUMP",[menu("prate",D.LISTS.prate,"Pump speed")],[vbar("pump","Amount",1),curve(108,["prate","pump"],PINK,function(u){var x=u*4/PLEN[Math.round(get("prate"))]%1;return 1-get("pump")*(x<.75?Math.pow(1-x/.75,1.6):0)})],"row3");
panel("DIVE",[menu("divet",D.LISTS.divet,"Dive time")],[vbar("dive","From",1),curve(74,["dive","divet"],PINK,function(u){return .04+get("dive")/50*Math.exp(-u*1.6/(.0125*Math.pow(2,get("divet"))))})],"row3");
var bars4=document.createElement("select"),wobB=document.createElement("button"),go=document.createElement("button"),building=0,after=768;
bars4.setAttribute("aria-label","Length of the build-up");[1,2,4,8,16,32].forEach(function(k){bars4.add(new Option(k+(k>1?" bars":" bar"),k))});bars4.value=4;
var drumB=document.createElement("button");
[[wobB,"Wobble",256],[drumB,"Drums",512]].forEach(function(q){var e=q[0];e.textContent=q[1];e.className="tog on";e.setAttribute("aria-pressed","true");e.onclick=function(){after^=q[2];e.classList.toggle("on",!!(after&q[2]));e.setAttribute("aria-pressed",!!(after&q[2]))}});
/* the drop editor: eight steps of the Waves drop, and the details of every drop */
var bars4b=bars4.cloneNode(true);bars4b.value=4;bars4b.setAttribute("aria-label","Bars of build-up");
var edB=document.createElement("button"),ed=$("edit"),cellsE=[];edB.textContent="Edit";edB.setAttribute("aria-expanded","false");
function showEdit(on){ed.hidden=!on;edB.setAttribute("aria-expanded",!!on);edB.classList.toggle("on",!!on)}
edB.onclick=function(){showEdit(ed.hidden)};
(function(){var g=document.createElement("div"),side=document.createElement("div");g.className="grid";side.className="side";
  D.STEPS.forEach(function(name,k){var l=document.createElement("span");l.textContent=name;g.append(l);for(var i=0;i<8;i++)(function(i){var c=document.createElement("button");c.setAttribute("aria-label","Step "+(i+1)+": "+name);c.onclick=function(){put("step"+(i+1),k);if(get("dropk")!==7)put("dropk",7)};c.dataset.s=i;g.append(c);cellsE.push([c,i,k])})(i)});
  function draw(){cellsE.forEach(function(c){var on=get("step"+(c[1]+1))===c[2];c[0].classList.toggle("on",on);c[0].setAttribute("aria-pressed",on)});ed.classList.toggle("other",get("dropk")!==7)}
  [1,2,3,4,5,6,7,8].forEach(function(i){els[I["step"+i]].push(draw)});els[I.dropk].push(draw);
  [["stepf","Step length"],["dropl","Drop length"],["booml","Boom length"],["boomk","Boom pitch"],["drumv","Drums"],["screamh","Scream height"]].forEach(function(q){var l=document.createElement("label");l.append(q[1],menu(q[0],D.LISTS[q[0]],P[I[q[0]]].name));side.append(l)});
  /* the build-up: a picture of it, and what it is made of */
  var bp=document.createElement("div"),bs=document.createElement("div"),pic=svgEl("svg",{viewBox:"0 0 600 316",preserveAspectRatio:"none","class":"pic"}),STEPT={0:[[.15,1],[.35,.5],[.52,.25],[.66,.125],[.78,.0625],[.9,.03125],[9,.015625]],1:[[.25,1],[.5,.5],[.75,.25],[9,.125]],2:[[9,.5]],3:[[.5,1/3],[.8,1/6],[9,1/12]],4:[[.35,1],[.6,.5],[.8,.25],[9,.125]],5:[]};bp.className="bp";bs.className="side two";
  D.BUILD.forEach(function(q){var l=document.createElement("label");l.append(q[1],menu(q[0],q[2],P[I[q[0]]].name));bs.append(l)});
  var ll=document.createElement("label");ll.append("Length",bars4b);bs.prepend(ll);bp.append(pic,bs);
  function plot(){var bars=+bars4.value,W=600,gapW=get("dropk")===4||get("dropk")===6?0:Math.min(W,[0,.5,1,2,4][get("bgap")]/(bars*4)*W),end=W-gapW,cv=function(x){var c=get("bcurve");return c===1?x*x:c===2?Math.sqrt(x):x},s="",x;pic.innerHTML="";
    var nz=[0,.5,1,2][get("bnoise")]*46;s="M0 236";for(x=0;x<=end;x+=6)s+="L"+x+" "+(236-nz*Math.pow(cv(x/W),2)).toFixed(1);svgEl("path",{d:s+"L"+end+" 236Z",fill:"rgba(243,233,232,.2)"},pic);
    var up=[-12,0,2,5,7,12,19,24][get("bpitch")];s="";for(x=0;x<=end;x+=4){var c=cv(x/W);s+=(x?"L":"M")+x+" "+((up<0?60:214)-up*7*c*c).toFixed(1)}svgEl("path",{d:s,fill:"none",stroke:PINK,"stroke-width":5,"stroke-linejoin":"round"},pic);
    var T=STEPT[get("broll")],beat=0,total=bars*4;while(T.length&&beat<total){x=beat/total*W;if(x>=end)break;var v=cv(beat/total),st=1;for(var i=0;i<T.length;i++)if(v<T[i][0]){st=T[i][1];break}var kk=get("broll")===4&&v<.6;svgEl("rect",{x:x,y:306-(20+34*v),width:Math.max(1.6,Math.min(6,st/total*W*.6)),height:20+34*v,fill:kk?PINK:MINT},pic);beat+=Math.max(st,total/W*2.4)}
    if(gapW)svgEl("rect",{x:end,y:0,width:gapW,height:316,fill:"rgba(30,24,40,.6)"},pic);
    [["PITCH",12,24,PINK],["SNARES",12,250,MINT]].forEach(function(q){var t=svgEl("text",{x:q[1],y:q[2],fill:q[3],"font-size":15},pic);t.textContent=q[0]})}
  D.BUILD.map(function(q){return q[0]}).concat("dropk").forEach(function(k){els[I[k]].push(plot)});bars4.onchange=function(){bars4b.value=bars4.value;plot()};bars4b.onchange=function(){bars4.value=bars4b.value;plot()};
  function tab(b){ed.build=b;g.hidden=side.hidden=b;bp.hidden=!b;tb.classList.toggle("on",b);td.classList.toggle("on",!b);if(b)plot()}
  var tb=document.createElement("button"),td=document.createElement("button"),head=document.createElement("div"),sg=document.createElement("div");tb.textContent="Build-up";td.textContent="Drop";tb.onclick=function(){tab(true)};td.onclick=function(){tab(false)};sg.className="seg";sg.append(tb,td);head.className="head";
  var t=document.createElement("button"),x=document.createElement("button");t.className="now";t.textContent="Drop now";t.onclick=function(){if(dropping()){cmd(9)}else if(ed.build)go.onclick();else{building=0;cmd(8,after)}};x.textContent="Close";x.onclick=function(){showEdit(false)};var b=document.createElement("div");b.className="r";b.append(t,x);head.append(sg,b);ed.now=t;
  var main=document.createElement("div");main.className="main";main.append(g,side,bp);ed.append(head,main);tab(false);draw()})();
function dropping(){return live[9]>=0&&!(live[1]>0)}
go.id="go";go.innerHTML="<b></b><small></small>";
go.onclick=function(){if(building){cmd(8);building=0}else if(dropping())cmd(9);else{building=performance.now();go.bars=+bars4.value;cmd(7,go.bars|after)}stale=true};
panel("BUILD-UP",[bars4,wobB,drumB],[vbar("build","By hand",1),(function(){var d=document.createElement("div");d.className="col";d.append(menu("dropk",D.LISTS.dropk.map(function(x){return x+(/stop|out|Scream|Waves/.test(x)?"":" drop")}),"Kind of drop"),go);var row=document.createElement("div");row.className="r";row.append(d.firstChild,edB);(function(m){var c=m.onchange;m.onchange=function(){c.call(m);if(+m.value===7)showEdit(true)}})(row.firstChild);d.prepend(row);return d})()],"row3 last");
els[I.dropk].push(function(){wobB.textContent=get("dropk")===1?"Pump":"Wobble"});
var washB=$("wash"),flash=0,wasT=9;
/* what the stage does: it tightens and shakes while the build-up rises, and lights up once at the drop */
function drama(dt){var w=clamp(live[12]||0,0,1),t=live[13]===undefined?9:live[13];if(t<wasT-.05){flash=1;building=0}wasT=t;if(building&&performance.now()-building>700&&w<=0)building=0;
  flash=Math.max(0,flash-dt*2.2);washB.style.opacity=(w*w*.38).toFixed(3);$("flash").style.opacity=(still?0:flash*flash*.55).toFixed(3);
  var k=still?0:w*w*5+flash*7;svg.style.transform=k>.05?"translate("+((Math.random()-.5)*k).toFixed(1)+"px,"+((Math.random()-.5)*k).toFixed(1)+"px)":"";
  var word=w>.02?"BUILD":t<1.6?(get("dropk")===6?"SCREAM":"DROP"):live[15]>0?"WOBBLE":["DETUNE","SPREAD","NOTES"][mode()];if($("ghost").textContent!==word)$("ghost").textContent=word;$("ghost").classList.toggle("loud",w>.02||t<1.6);
  var run=!building&&dropping(),a=run?"Stop":building?(get("dropk")===6?"Scream now":"Drop now"):get("dropk")===6?"Build up and scream":"Build up and drop",left=Math.max(1,Math.ceil(go.bars*(1-w))),s=run?"the drop is running":building?left+(left>1?" bars":" bar")+" to go":"hold a chord, then press";if(go.firstChild.textContent!==a)go.firstChild.textContent=a;if(go.lastChild.textContent!==s)go.lastChild.textContent=s;go.classList.toggle("hot",!!building);
  var sy=Math.round(get("lsync"))||(dubAmt()>0?10:0),bt=(live[3]||0)|0;now.setAttribute("x",bt*206/8);now.setAttribute("opacity",sy>9&&energy>.01?.13:0);
  if(!ed.hidden){cellsE.forEach(function(c){c[0].classList.toggle("now",live[9]===c[1])});var tx=run?"Stop":building?a:ed.build?"Build up":"Drop now";if(ed.now.textContent!==tx)ed.now.textContent=tx}
  wDot.setAttribute("y",47-44*clamp((live[14]||0)*(live[15]>0?.85:Math.max(get("ldepth"),dubAmt())),-1,1))}
$("voice").append(swPick("play","Poly, mono or legato"),"Octave",swPick("oct","Octave"));
(function(){var el=$("vol"),i=document.createElement("i"),p=I.master;el.className="hs";el.append(i);el.tabIndex=0;el.setAttribute("role","slider");el.setAttribute("aria-label","Volume");el.title="Volume";el.dataset.param=where[p];
  function d(){i.style.width=vals[p]*100+"%";el.setAttribute("aria-valuenow",vals[p])}els[p].push(d);d();
  drag(el,function(e){var b=el.getBoundingClientRect();put("master",(e.clientX-b.left)/b.width)},function(dx){put("master",vals[p]+dx/130)});
  el.addEventListener("keydown",function(e){var d={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1}[e.key];if(d){e.preventDefault();put("master",vals[p]+d*.02)}})})();

/* dubstep mode: a switch and a dial, over any sound */
(function(){var box=$("dub"),b=document.createElement("button"),k=svgEl("svg",{width:56,height:56,viewBox:"0 0 56 56",tabindex:0,role:"slider","aria-label":"Dubstep amount","aria-valuemin":0,"aria-valuemax":100}),v=document.createElement("span"),p=I.dub;
  b.textContent="Dubstep";k.setAttribute("data-param",where[p]);
  function arc(a){var t=2.356+a*4.712;return (28+22*Math.cos(t)).toFixed(2)+" "+(28+22*Math.sin(t)).toFixed(2)}
  svgEl("path",{d:"M"+arc(0)+"A22 22 0 1 1 "+arc(1),fill:"none",stroke:"rgba(47,41,56,.5)","stroke-width":9},k);var fill=svgEl("path",{fill:"none","stroke-width":9},k),hand=svgEl("line",{x1:28,y1:28,"stroke-width":4},k);
  function draw(){var on=get("dubon")>0,x=vals[p],t=2.356+x*4.712,col=on?PINK:"#c9bcc3";b.classList.toggle("on",on);b.setAttribute("aria-pressed",on);box.classList.toggle("on",on);fill.setAttribute("d","M"+arc(0)+"A22 22 0 "+(x*270>180?1:0)+" 1 "+arc(Math.max(x,.002)));fill.setAttribute("stroke",col);hand.setAttribute("stroke",col);hand.setAttribute("x2",28+15*Math.cos(t));hand.setAttribute("y2",28+15*Math.sin(t));v.textContent=pc(x);k.setAttribute("aria-valuenow",Math.round(x*100))}
  function turn(x){put("dub",x);if(!get("dubon"))put("dubon",1)}
  b.onclick=function(){put("dubon",get("dubon")?0:1)};
  drag(k,function(){return {x:vals[p]}},function(dx,dy,e,o){o.x=clamp(o.x+(dx-dy)/(e.shiftKey?900:160),0,1);turn(o.x)});
  k.addEventListener("dblclick",function(){put("dub",P[p]["default"])});
  k.addEventListener("wheel",function(e){e.preventDefault();turn(vals[p]+(e.deltaY<0?.02:-.02))},{passive:false});
  k.addEventListener("keydown",function(e){var d={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1}[e.key];if(d){e.preventDefault();turn(vals[p]+d*.02)}});
  els[p].push(draw);els[I.dubon].push(draw);box.append(b,k,v);draw()})();

/* ==== the stage ==== */
var svg=$("svg"),CX=640,HALF=596,BASE=290,TALL=206,note=-1,hover=-1,dragging=-1;
var NAMES=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
function nname(n){n=Math.round(n);return NAMES[(n%12+12)%12]+(Math.floor(n/12)-1)}
function mode(){return sw("mode")}
/* The scale never moves, so more detune is always further from the middle. Gradual: a square root up to 2 semitones, on which
   every gap grows with Spread. The others: fine near the middle, two octaves at the edge */
function soft(){return mode()===2?2.5:.06}
function X(st){if(mode()===1)return CX+Math.sign(st)*HALF*Math.sqrt(Math.abs(st)/2);var s=soft();return CX+Math.sign(st)*HALF*Math.asinh(Math.abs(st)/s)/Math.asinh(24/s)}
function ST(x){var s=soft(),u=(x-CX)/HALF;if(mode()===1)return 2*u*Math.abs(u);return clamp(Math.sign(u)*s*Math.sinh(Math.abs(u)*Math.asinh(24/s)),-24,24)}
function n(){return Math.round(get("count"))}
function rank(i){return ((i+1)>>1)/Math.max(1,n()>>1)}
function expo(){return .5+2*get("curve")}
function pos(i){if(!i)return 0;if(mode()===1)return (i&1?-2:2)*Math.pow(get("spread"),2)*Math.pow(rank(i),expo());var x=get("pos"+i);return mode()===2?Math.round(x):x}
function lvl(i){if(!i)return get("mid");return mode()===1?Math.min(1,2*share(i)*get("lvl"+i)):get("lvl"+i)}
function share(i){return i?clamp(1-get("fall")*(.6+.4*rank(i)),0,1):1}
var gAxis=svgEl("g",{},svg),line=svgEl("line",{x1:CX,x2:CX,y1:0,y2:420,stroke:"#e2d6da","stroke-width":3,"stroke-dasharray":"14 12",opacity:.75},svg),gBars=svgEl("g",{},svg),played=svgEl("text",{"class":"big",x:CX+16,y:408},svg);
/* the shapes under the bars, in a box 1 x 1 */
var SHAPE=[[0,.93,.86,.1,.86,1],[.08,1,.08,.1,.5,.1,.5,.93,.95,.93],[.12,1,.12,.1,.34,.1,.34,.93,.98,.93],[0,.95,.48,.1,.96,.95],[],[0,.95,.2,.74,.2,.6,.42,.52,.42,.38,.62,.3,.62,.16,.86,.1,.86,1]];
for(var si=0;si<=24;si++)SHAPE[4].push(si/24,.53-.42*Math.sin(si/24*6.2832));
function shape(w,x,y,W,H){var a=SHAPE[w],s="";for(var i=0;i<a.length;i+=2)s+=(i?"L":"M")+(x+a[i]*W).toFixed(1)+" "+(y+a[i+1]*H).toFixed(1);return s}
var bars=[];
for(var b=0;b<MANY;b++)(function(i){var g=svgEl("g",{"class":"bar",tabindex:0,role:"slider"},gBars),o={g:g,ring:svgEl("rect",{"class":"ring"},g),r:svgEl("rect",{"class":"b"},g),hit:svgEl("rect",{fill:"transparent"},g),cap:svgEl("rect",{"class":"cap",height:9},g),ch:svgEl("rect",{fill:"transparent","class":"ch",height:24},g),p:svgEl("path",{"class":"gl","stroke-width":9},g),ph:svgEl("rect",{fill:"transparent","class":"gl"},g),x:CX,h:0};bars.push(o);
  var acc;
  drag(o.hit,function(e){closePop();acc=[pos(i)?X(pos(i)):CX+(i?(i&1?-1:1):0),lvl(i),levels()];dragging=i;g.classList.add("drag");tip(i)},function(dx,dy,e){var f=e.shiftKey?.15:1;acc[0]+=dx*f;if(!i&&mode()===1)put("spread",get("spread")+dx*f/HALF);acc[1]=clamp(acc[1]-dy*f/TALL,0,1);place(i,ST(clamp(acc[0],CX-HALF,CX+HALF)),acc[1],acc[2]);tip(i)},function(){dragging=-1;g.classList.remove("drag");tip(-1)});
  drag(o.ch,function(){closePop();acc=lvl(i);dragging=i;tip(i,1)},function(dx,dy,e){acc=clamp(acc-dy*(e.shiftKey?.15:1)/TALL,0,most(i));setLvl(i,acc,e.altKey);tip(i,1)},function(){dragging=-1;tip(-1)});
  o.ch.addEventListener("mouseenter",function(){if(dragging<0)tip(i,1)});o.ch.addEventListener("mouseleave",function(){if(dragging<0)tip(-1)});
  o.hit.addEventListener("mouseenter",function(){if(dragging<0)tip(i)});o.hit.addEventListener("mouseleave",function(){if(dragging<0)tip(-1)});
  o.hit.addEventListener("dblclick",function(e){e.stopPropagation();remove(i)});
  o.ph.addEventListener("click",function(e){e.stopPropagation();openPop(i)});
  g.addEventListener("keydown",function(e){var f=e.shiftKey?.2:1;if(e.key==="ArrowUp"||e.key==="ArrowDown"){var to=lvl(i)+(e.key==="ArrowUp"?.03:-.03)*f;if(e.altKey)setLvl(i,to,true);else place(i,pos(i),to)}else if((e.key==="ArrowLeft"||e.key==="ArrowRight")&&i){var d=e.key==="ArrowRight"?1:-1;place(i,mode()===2?pos(i)+d:ST(X(pos(i))+d*5*f),lvl(i))}else if(e.key==="Enter")openPop(i);else if(e.key==="Delete"||e.key==="Backspace")remove(i);else return;e.preventDefault()});
})(b);
/* the volume of one saw; in Gradual of the pair, left and right alike, unless alone is asked for */
function pair(i,alone){return i&&mode()===1&&!alone?(i&1?i+1:i-1):0}
function setLvl(i,l,alone){l=clamp(l,0,1);var j=pair(i,alone);if(j)setLvl(j,l,true);if(!i)put("mid",l);else put("lvl"+i,mode()===1?l/Math.max(.001,2*share(i)):l)}
function most(i){return i&&mode()===1?Math.min(1,2*share(i)):1}
/* gradual: all the volumes at the moment a drag starts, then all of them scaled so that bar i reaches l */
function levels(){var a=[get("mid")],top=lvl(0);for(var i=1;i<=40;i++){a.push(get("lvl"+i));if(i<n())top=Math.max(top,lvl(i))}a.top=top;a.now=bars.map(function(_,i){return lvl(i)});return a}
function scaleAll(s,i,l){if(s.top<=0){for(var k=0;k<=40;k++)put(k?"lvl"+k:"mid",k?l/2:l);return}var r=clamp(s.now[i]>.005?l/s.now[i]:(s.top+l-s.now[i])/s.top,.01,1/s.top);for(k=0;k<=40;k++)put(k?"lvl"+k:"mid",s[k]*r)}
/* gradual: whichever bar is held, all of them spread and all of them get louder or softer, in proportion */
function place(i,st,l,from){l=clamp(l,0,1);if(mode()===1){if(i)put("spread",Math.sqrt((i&1?Math.max(0,-st):Math.max(0,st))/(2*Math.pow(rank(i),expo()))));scaleAll(from||levels(),i,l);return}
  if(!i){put("mid",l);return}
  put("pos"+i,mode()===2?Math.round(st):st);put("lvl"+i,l)}
/* keep what each way of placing had, so switching back and forth loses nothing */
var memory={};
function snapshot(){var a=[];for(var i=1;i<=40;i++)a.push([get("pos"+i),get("lvl"+i)]);return a}
var CHORD=[-12,12,-5,7,-24,24,-17,19];for(var ci=1;ci<24;ci++)[-ci,ci].forEach(function(x){if(CHORD.indexOf(x)<0)CHORD.push(x)});
function setMode(m){var was=mode();if(m===was)return;memory[was]=snapshot();var now=bars.map(function(_,i){return [pos(i),lvl(i)]});
  if(m!==1){var src=memory[m]||(m===0?(was===1?now.slice(1):snapshot()):null);for(var i=1;i<=40;i++){var s=src?src[i-1]:[CHORD[i-1],was===1&&i<n()?now[i][1]:.5];if(m===0&&!memory[0]&&was===1&&i>=n())continue;put("pos"+i,s[0]);put("lvl"+i,s[1])}}
  else for(i=1;i<=40;i++)put("lvl"+i,memory[1]?memory[1][i-1][1]:.5);
  sw("mode",m)}
function remove(i){var c=n();if(c<2||!i)return;closePop();tip(-1);for(var k=i;k<c-1;k++){put("pos"+k,get("pos"+(k+1)));put("lvl"+k,get("lvl"+(k+1)))}for(k=i;k<c-1;k++)wave(k,wave(k+1));put("count",c-1)}
function add(st,l){var c=n();if(c>=MANY)return;if(mode()!==1){if(st===undefined){var used={},t=null;for(var k=0;k<c;k++)used[Math.round(pos(k)*(mode()===2?1:200))]=1;if(mode()===2)t=CHORD.filter(function(x){return !used[x]})[0];else{var far=0,side=c&1?-1:1,m=0;for(k=1;k<c;k++)if(pos(k)*side>0){m++;far=Math.max(far,Math.abs(pos(k)))}t=side*Math.min(24,m?far*(m+1)/m:.1)}st=t||0;l=.5}put("pos"+c,mode()===2?Math.round(st):st);put("lvl"+c,l)}else put("lvl"+c,c>1?get("lvl"+(c-1)):.5);put("count",c+1)}
function setCount(c){c=clamp(Math.round(c)||n(),1,MANY);while(n()<c)add();if(n()>c){closePop();put("count",c)}$("num").value=n()}
[["more",1],["less",-1]].forEach(function(q){var el=$(q[0]),t;function stop(){clearTimeout(t)}el.addEventListener("pointerdown",function(e){if(e.button)return;setCount(n()+q[1]);var w=380;(function go(){t=setTimeout(function(){setCount(n()+q[1]);w=70;go()},w)})()});["pointerup","pointerleave","pointercancel"].forEach(function(k){el.addEventListener(k,stop)});el.addEventListener("click",function(e){if(!e.detail)setCount(n()+q[1])})});
$("num").onchange=function(){setCount(+this.value)};$("num").onfocus=function(){this.select()};
function local(e){var r=svg.getBoundingClientRect();return [(e.clientX-r.left)/scale,(e.clientY-r.top)/scale]}
svg.addEventListener("dblclick",function(e){if(e.target.closest(".bar"))return;var q=local(e);if(n()>=MANY)return;if(mode()===1)setMode(0);add(ST(q[0]),clamp((BASE-q[1])/TALL,.05,1))});
function tip(i,vol){hover=i;tip.vol=vol;bars.forEach(function(o,k){o.cap.classList.toggle("hot",!!vol&&i>=0&&(k===i||!!i&&k===pair(i)))});var t=$("tip");if(i<0){t.style.opacity=0;return}var st=pos(i),l=lvl(i),x=X(st),base=note<0?69:note;t.textContent=vol?(pair(i)&&pair(i)<n()?"Volume of this pair (Alt: one saw)   ":"Volume of this saw   ")+pc(l):(i?(mode()===2?(st>0?"+":"")+st+" notes, "+nname(base+st):cents(st)+(Math.abs(st)>=1?", near "+nname(base+st):"")):"Note played")+"   "+pc(l);t.style.left=clamp(x,110,1170)+"px";t.style.top=Math.max(80,BASE-TALL*l-10)+"px";t.style.opacity=1}
/* oscillator types */
var pop=$("pop");
function closePop(){pop.hidden=true}
function openPop(i){pop.innerHTML="";var w=document.createElement("div");w.className="w";D.WAVES.forEach(function(name,k){var a=document.createElement("button");a.className=wave(i)===k?"on":"";a.innerHTML='<svg width="40" height="28"><path d="'+shape(k,4,3,32,22)+'" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/></svg>'+name;a.onclick=function(){wave(i,k);openPop(i)};w.append(a)});
  var m=document.createElement("div");m.className="more";var all=document.createElement("button");all.textContent="Use for all";all.onclick=function(){var k=wave(i);for(var j=0;j<MANY;j++)wave(j,k);closePop()};m.append(all);if(i){var rm=document.createElement("button");rm.textContent="Remove";rm.onclick=function(){remove(i)};m.append(rm)}
  pop.append(w,m);pop.hidden=false;pop.style.left=clamp(X(pos(i))-138,10,994)+"px";pop.style.top="108px"}
document.addEventListener("pointerdown",function(e){if(!pop.hidden&&!e.target.closest("#pop,.gl"))closePop()},true);
document.addEventListener("keydown",function(e){if(e.key==="Escape")closePop()});
D.SETUP[0].options.forEach(function(o,i){var a=document.createElement("button");a.textContent=o;a.onclick=function(){setMode(i)};$("modes").append(a)});
var axisKey="";
function axis(){var m=mode(),k=m+"/"+(m===2?note:"");if(k===axisKey)return;axisKey=k;gAxis.innerHTML="";
  var t=m===2?[1,2,3,4,5,6,7,9,12,16,19,24]:m===1?[.02,.1,.25,.5,1,1.5,2]:[.1,.25,.5,1,2,5,12,24],base=note<0?69:note;
  if(m===2)for(var s=-24;s<=24;s++)if(s)svgEl("line",{x1:X(s),x2:X(s),y1:92,y2:BASE,stroke:"#fff",opacity:s%12?.07:.2,"stroke-width":2},gAxis);
  [-1,1].forEach(function(d){t.forEach(function(v){var x=X(v*d);if(m!==2)svgEl("line",{x1:x,x2:x,y1:BASE+60,y2:BASE+66,stroke:"#e2d6da","stroke-width":2},gAxis);svgEl("text",{x:clamp(x,24,1256),y:BASE+80},gAxis).textContent=m===2?nname(base+v*d):(d>0?"+":"\u2212")+(v<1?Math.round(v*100)+" ct":v===12?"octave":v===24?"2 oct":v+" st")})})}
function layout(){axis();var c=n(),xs=[],m=mode();for(var i=0;i<c;i++)xs.push(X(pos(i)));var s=xs.slice().sort(function(a,b){return a-b}),gap=120;for(i=1;i<s.length;i++)if(s[i]-s[i-1]>3)gap=Math.min(gap,s[i]-s[i-1]);
  var gw=clamp(gap*.94,8,100),bw=clamp(gap*.42,3.5,38),gh=clamp(gw*.6,9,44),lip=Math.min(3,gap*.16);
  bars.forEach(function(o,i){o.g.style.display=i<c?"":"none";if(i>=c)return;var x=xs[i],h=Math.max(3,TALL*lvl(i)),col=i?MINT:PINK;o.x=x;o.h=h;
    var a={x:x-bw/2,y:BASE-h,width:bw,height:h,fill:col};for(var k in a)o.r.setAttribute(k,a[k]);
    var cut=Math.min(BASE-h+8,BASE-14),hw=Math.max(bw,Math.min(24,gap));a={x:x-hw/2,y:cut,width:hw,height:BASE+6-cut};for(k in a)o.hit.setAttribute(k,a[k]);
    a={x:x-bw/2-lip,y:BASE-h-4,width:bw+2*lip};for(k in a)o.cap.setAttribute(k,a[k]);
    a={x:x-hw/2-lip,y:cut-24,width:hw+2*lip};for(k in a)o.ch.setAttribute(k,a[k]);
    a={x:x-bw/2-5,y:BASE-h-5,width:bw+10,height:h+10};for(k in a)o.ring.setAttribute(k,a[k]);
    o.p.setAttribute("d",shape(wave(i),x-gw/2,BASE+14,gw,gh));o.p.setAttribute("stroke",col);o.p.setAttribute("stroke-width",clamp(gw*.18,1.8,15));
    a={x:x-Math.max(gw,Math.min(20,gap))/2,y:BASE+8,width:Math.max(gw,Math.min(20,gap)),height:54};for(k in a)o.ph.setAttribute(k,a[k]);
    o.g.setAttribute("aria-label",i?"Supersaw "+(i+1)+", "+D.WAVES[wave(i)]:"Middle supersaw");o.g.setAttribute("aria-valuetext",cents(pos(i))+", "+pc(lvl(i)));o.g.setAttribute("aria-valuenow",pos(i).toFixed(3))});
  if(document.activeElement!==$("num"))$("num").value=c;[].forEach.call($("modes").children,function(a,i){a.classList.toggle("on",i===m)});
  played.textContent=note<0?"NOTE PLAYED":"NOTE PLAYED  "+nname(note).replace("#","\u266f");if(played.textContent.indexOf("\u266f")>0)played.textContent="NOTE PLAYED  "+nname(note);
  if(hover>=0)tip(hover,tip.vol);
  var pt=PAT[sw("gpat")];cells.forEach(function(r,i){r.setAttribute("fill",pt>>i&1?MINT:"rgba(30,24,40,.4)")})}

/* ---- behind the bars: the wave these supersaws add up to, drifting as their detunes make it drift ---- */
var cv=$("wave"),cx=cv.getContext("2d"),live=[],phases=[],last=0,energy=0;
for(b=0;b<MANY;b++)phases.push(b*.381966%1);
function osc(w,p){p-=Math.floor(p);switch(w){case 1:return p<.5?.8:-.8;case 2:return p<.25?1.1:-.4;case 3:return 1-4*Math.abs(p-.5);case 4:return Math.sin(p*6.2832);default:return 2*p-1}}
function drawWave(dt){var c=n(),W=1280,i,x,sum=0;cx.clearRect(0,0,W,420);for(i=0;i<c;i++)sum+=lvl(i);
  for(i=0;i<c;i++)phases[i]=(phases[i]+dt*(Math.pow(2,pos(i)/12)-1)*(energy>.01?26:7))%1;
  var amp=(54+70*energy)*(live[7]===undefined?1:.35+.65*live[6]*live[7]);
  for(var pass=0;pass<2;pass++){cx.beginPath();for(x=0;x<=W;x+=4){var s=0;for(i=0;i<c;i++)s+=lvl(i)*osc(wave(i),x/W*3*Math.pow(2,pos(i)/12)+phases[i]+(pass?.02*i:0));var y=206-s/Math.max(1,Math.sqrt(sum)*1.25)*amp;x?cx.lineTo(x,y):cx.moveTo(x,y)}
    cx.strokeStyle=pass?"rgba(245,171,186,"+(.1+.22*energy)+")":"rgba(192,247,217,"+(.13+.3*energy)+")";cx.lineWidth=pass?3:5;cx.lineJoin="round";cx.stroke()}}
var mt=$("meter").getContext("2d"),still=window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches;
function frame(t){var dt=Math.min(.05,(t-last)/1000||0);last=t;var want=live[10]||0;energy+=(want-energy)*Math.min(1,dt*14);
  if(stale){stale=false;layout();painters.forEach(function(f){f()})}
  drama(dt);
  if(!still||energy>.01||!frame.once){drawWave(still?0:dt);frame.once=1}
  var g=(live[6]===undefined?1:live[6]*live[7]);bars.forEach(function(o,i){if(i<n()){var beat=i&&energy>.01?.5+.5*Math.cos(6.2832*phases[i]):1;o.r.setAttribute("opacity",(1-energy*.32*(1-beat*g)).toFixed(3))}});
  mt.clearRect(0,0,240,20);[4,5].forEach(function(k,j){mt.fillStyle="rgba(0,0,0,.24)";mt.fillRect(0,j*11,240,8);var v=clamp(live[k]||0,0,1);mt.fillStyle=v>.92?PINK:MINT;mt.fillRect(0,j*11,240*Math.pow(v,.6),8)});
  var lx=live[8]>0&&get("f1type")?Math.log2(live[8]/20)*19.6:-9;fLive.setAttribute("x1",lx);fLive.setAttribute("x2",lx);fLive.setAttribute("opacity",clamp(energy*3,0,1));
  requestAnimationFrame(frame)}

/* ==== the tunes: the engine plays them, so the timing is exact. Key 0 with a "velocity" above 1 is a command (dsp/tune.ts) ==== */
function send(x){if(V.noteOn)V.noteOn(0,x)}
function cmd(kind,a){send(2+kind*65536+(a||0))}
var tuneSel=$("tune"),playing=false,asked=0,mask=15,mine=null;
["Classic","Original"].forEach(function(k){var g=document.createElement("optgroup");g.label=k==="Classic"?"Classics as trance":"Written for Sawrise";D.tunes.forEach(function(t,i){if(t.kind===k)g.append(new Option(t.title+", "+t.bpm+" BPM",i))});tuneSel.append(g)});
function setPlay(on){playing=on;$("play").textContent=on?"Stop":"Play"}
function start(){asked=performance.now();cmd(6,mask);cmd(1,+tuneSel.value);setPlay(true)}
$("play").onclick=function(){if(playing){asked=performance.now();cmd(0);setPlay(false)}else start()};
tuneSel.onchange=function(){if(playing)start()};
["Lead","Chords","Bass","Kick"].forEach(function(l,i){var a=document.createElement("button");a.textContent=l;a.className="on";a.setAttribute("aria-pressed","true");a.onclick=function(){mask^=1<<i;a.classList.toggle("on",!!(mask>>i&1));a.setAttribute("aria-pressed",!!(mask>>i&1));cmd(6,mask)};$("parts").append(a)});
function parseMidi(buf){var d=new Uint8Array(buf);function w(a,n){for(var v=0,i=0;i<n;i++)v=v*256+d[a+i];return v}if(d.length<14||w(0,4)!==0x4D546864)throw new Error("not a MIDI file");
  var div=w(12,2);if(div&0x8000)throw new Error("time code MIDI files are not supported");var tempi=[[0,500000]],out=[];
  for(var at=8+w(4,4);at+8<=d.length;at+=8+w(at+4,4)){if(w(at,4)!==0x4D54726B)continue;var i=at+8,end=Math.min(d.length,i+w(at+4,4)),t=0,st=0,open={};
    var vl=function(){var v=0,b;do{b=d[i++];v=v*128+(b&127)}while(b&128&&i<end);return v};
    while(i<end){t+=vl();var x=d[i];if(x&128)i++;else x=st;if(x===255){var ty=d[i++],len=vl();if(ty===81&&len===3)tempi.push([t,w(i,3)]);i+=len}else if(x===240||x===247){len=vl();i+=len}else{if(!(x&128))throw new Error("the MIDI file is damaged");st=x;var k=x&240,a=d[i++],v=k===192||k===208?0:d[i++],id=(x&15)*128+a;
      if((k===144||k===128)&&(x&15)!==9){if(open[id]&&open[id].length){var o=open[id].shift();o.e=t}if(k===144&&v){o={t:t,e:t+div/2,n:a,v:v};out.push(o);(open[id]=open[id]||[]).push(o)}}}}}
  if(!out.length)throw new Error("there are no notes in this file");
  tempi.sort(function(a,b){return a[0]-b[0]});var first=tempi.filter(function(q){return q[0]===0}).pop()[1],T=0;
  for(i=0;i<tempi.length;i++){if(i)T+=(tempi[i][0]-tempi[i-1][0])*tempi[i-1][1];tempi[i][2]=T}
  function beats(t){var j=tempi.length-1;while(j&&tempi[j][0]>t)j--;return (tempi[j][2]+(t-tempi[j][0])*tempi[j][1])/first/div}
  return {bpm:6e7/first,notes:out.map(function(o){return [beats(o.t),beats(o.e),o.n,o.v]}).sort(function(a,b){return a[0]-b[0]})}}
function openMidi(f){f.arrayBuffer().then(function(buf){var m=parseMidi(buf);if(m.notes.length>8000)m.notes.length=8000;
    cmd(0);cmd(2);cmd(3,clamp(Math.round(m.bpm*100),2000,65000));var end=0,list=[];m.notes.forEach(function(q){end=Math.max(end,q[1]);list.push(2+2097152+Math.min(2097151,Math.round(q[0]*48)),2+4194304+q[2]*16384+clamp(Math.round(q[3]/127*15),1,15)*1024+clamp(Math.round((q[1]-q[0])*12),1,1023))});
    cmd(4,Math.max(1,Math.min(65535,Math.ceil(end/4)*4)));
    var o=tuneSel.querySelector("[data-mine]");if(!o){o=new Option("",D.tunes.length);o.setAttribute("data-mine","");tuneSel.prepend(o)}o.textContent=f.name.replace(/\.midi?$/i,"");tuneSel.value=D.tunes.length;setPlay(false);$("play").disabled=true;
    (function part(i){for(var k=i;k<Math.min(i+400,list.length);k++)send(list[k]);if(k<list.length)setTimeout(part,15,k);else{$("play").disabled=false;start()}})(0)})
  .catch(function(e){var b=$("drop");b.textContent="Could not open "+f.name+": "+e.message;b.classList.add("show");setTimeout(function(){b.classList.remove("show");b.textContent="Drop your MIDI file to play it"},3500)})}
$("file").onchange=function(){if(this.files[0])openMidi(this.files[0]);this.value=""};
addEventListener("dragover",function(e){e.preventDefault();$("drop").classList.add("show")});addEventListener("dragleave",function(e){if(!e.relatedTarget)$("drop").classList.remove("show")});
addEventListener("drop",function(e){e.preventDefault();$("drop").classList.remove("show");var f=e.dataTransfer&&e.dataTransfer.files[0];if(f)openMidi(f)});
if(V.onDisplay)V.onDisplay(function(d){live=d;if(d[0]>0&&Math.round(d[0])!==note){note=Math.round(d[0]);stale=true}$("pos").firstChild.style.width=(d[1]>0?d[2]*100:0)+"%";if(performance.now()-asked>600&&(d[1]>0)!==playing)setPlay(d[1]>0);if(playing&&d[1]>0&&performance.now()-asked>600&&+tuneSel.value!==d[1]-1&&tuneSel.querySelector('[value="'+(d[1]-1)+'"]'))tuneSel.value=d[1]-1});

/* ---- keyboard ---- */
(function(){var K=$("keys"),lo=36,hi=96,whites=0,k,held=-1,keys={};for(k=lo;k<=hi;k++)if([1,3,6,8,10].indexOf(k%12)<0)whites++;var w=1280/whites,x=0;
  for(k=lo;k<=hi;k++){var e=document.createElement("div"),bk=[1,3,6,8,10].indexOf(k%12)>=0;e.className=bk?"bk":"wk";e.style.left=(bk?x-w*.3:x)+"px";e.style.width=(bk?w*.6:w)+"px";e.dataset.note=k;if(!bk)x+=w;K.append(e);keys[k]=e}
  function go(k){if(k===held)return;if(held>=0){V.noteOff&&V.noteOff(held);keys[held].classList.remove("on")}held=k;if(k>=0){V.noteOn&&V.noteOn(k,.85);keys[k].classList.add("on");note=k;stale=true}}
  function under(e){var q=document.elementFromPoint(e.clientX,e.clientY);return q&&q.dataset&&q.dataset.note?+q.dataset.note:-1}
  drag(K,function(e){go(under(e))},function(a,b,e){var k=under(e);if(k>=0)go(k)},function(){go(-1)});
  $("keysBtn").onclick=function(){var h=K.classList.toggle("hide");this.textContent=h?"Show keyboard":"Hide keyboard";this.setAttribute("aria-expanded",!h);fit()}})();

/* ---- sounds: the host's browser, or the built-in list where there is none ---- */
(function(){var at=0,name=$("sname");function load(i){at=(i+D.presets.length)%D.presets.length;var p=D.presets[at];name.textContent=p.name;memory={};for(var k in p.values){take(+k,p.values[k]);if(V.setParam)V.setParam(+k,p.values[k])}}
  function hook(){if(!(window.vstai&&vstai.presets&&vstai.openBrowser))return false;name.onclick=function(){vstai.openBrowser()};$("prev").onclick=function(){vstai.prevPreset()};$("next").onclick=function(){vstai.nextPreset()};$("save").onclick=function(){vstai.saveSound()};$("save").style.display="";
    vstai.presets.onChange(function(d){memory={};(d.entries||[]).forEach(function(e){if(e.id===d.current)name.textContent=e.name})});vstai.presets.list().catch(function(){});return true}
  if(!hook()){name.onclick=$("next").onclick=function(){load(at+1)};$("prev").onclick=function(){load(at-1)};$("save").style.display="none";setTimeout(hook,300)}
  window.__sawrise={sent:sent,load:function(q){load(typeof q==="number"?q:D.presets.findIndex(function(p){return p.name===q}))},vals:vals,bars:bars,X:X,ST:ST,openMidi:openMidi,display:function(d){live=d}}})();

if(V.onParam)V.onParam(take);
D.SLOTS.forEach(function(_,k){push(k)});
filt();drawFilter();layout();fit();requestAnimationFrame(frame);
})();
