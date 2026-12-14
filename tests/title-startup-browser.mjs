// Run with Vite and a Chromium CDP endpoint. The real WebGL scene is exercised;
// only failed/delayed module delivery and unavailable WebGL are simulated.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const base=process.env.UI_BASE_URL??'http://127.0.0.1:5180',cdp=process.env.UI_CDP_URL??'http://127.0.0.1:9237';
const pages=await(await fetch(cdp+'/json/list')).json();
const ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
await new Promise(resolve=>ws.addEventListener('open',resolve,{once:true}));
let serial=0;const pending=new Map();let held;
const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
ws.addEventListener('message',event=>{const message=JSON.parse(event.data);if(message.id){const p=pending.get(message.id);pending.delete(message.id);message.error?p.reject(message.error):p.resolve(message.result);}if(message.method==='Fetch.requestPaused')held=message.params.requestId;});
const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(expression,label)=>{for(let i=0;i<180;i++){if(await ev(expression))return;await wait(200);}throw Error('Timed out: '+label);};
const shot=async name=>{if(!process.env.UI_SCREENSHOT_DIR)return;await fs.mkdir(process.env.UI_SCREENSHOT_DIR,{recursive:true});const r=await send('Page.captureScreenshot',{format:'png'});await fs.writeFile(process.env.UI_SCREENSHOT_DIR+'/'+name+'.png',Buffer.from(r.data,'base64'));};
await send('Page.enable');await send('Page.bringToFront');await send('Network.enable');await send('Network.setCacheDisabled',{cacheDisabled:true});
await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
await send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});

// The HTML shell must remain usable even while the 3D chunk is still in flight.
await send('Fetch.enable',{patterns:[{urlPattern:'*src/ui/TitleRaceScene.ts*'}]});
await send('Page.navigate',{url:base+'/'});
await until(`!!document.querySelector('#boot-skip')&&!document.querySelector('#boot-skip').hidden`,'loading skip');
assert.equal(await ev(`document.querySelector('#app').inert&&!document.querySelector('#boot-screen').classList.contains('is-finished')`),true);
await ev(`document.querySelector('#title-quick').focus()`);
assert.notEqual(await ev(`document.activeElement.id`),'title-quick','Menu must not receive keyboard input through the loader');
await shot('loading');await ev(`document.querySelector('#boot-skip').click()`);
await until(`!document.querySelector('#boot-screen')`,'static entry');
assert.equal(await ev(`document.querySelector('.title-scene').dataset.background==='poster'&&!document.querySelector('#app').inert`),true);
await until(`document.querySelector('.title-race-poster').complete&&document.querySelector('.title-race-poster').naturalWidth>0`,'fallback image');
assert.ok(held);await send('Fetch.continueRequest',{requestId:held});await send('Fetch.disable');await wait(500);
assert.equal(await ev(`document.querySelectorAll('.title-race-canvas').length`),0,'Cancelled loading must not create a late WebGL context');
console.log('PASS: loading shell blocks menu input; static entry works before the 3D chunk and cancels late construction');

await send('Page.navigate',{url:base+'/'});
await until(`document.querySelector('.title-scene')?.dataset.background==='live'&&!document.querySelector('#boot-screen')`,'first real race frame');
assert.equal(await ev(`document.querySelector('#app').inert`),false);
assert.equal(await ev(`document.querySelector('.title-scene').dataset.timeOfDay`),'night');
const layouts=[];
for(const [width,height]of[[1920,1080],[1280,720],[2560,1080],[390,844]]){
 await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await until(`(()=>{const r=document.querySelector('.title-race-canvas').getBoundingClientRect();return r.width===innerWidth&&r.height===innerHeight})()`,'responsive canvas');
 const layout=await ev(`(()=>{const a=document.querySelector('#title-account').getBoundingClientRect(),m=document.querySelector('.title-content nav').getBoundingClientRect(),c=document.querySelector('.title-race-canvas').getBoundingClientRect();return {width:innerWidth,height:innerHeight,inside:m.left>=0&&m.right<=innerWidth&&m.top>=a.bottom&&m.bottom<innerHeight,canvas:c.width===innerWidth&&c.height===innerHeight}})()`);
 assert.ok(layout.inside&&layout.canvas,JSON.stringify(layout));layouts.push(layout);await shot('title-'+width);
}
await ev(`document.querySelector('#title-settings').focus();document.querySelector('#title-settings').click()`);await until(`!!document.querySelector('dialog[open]')`,'settings');
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
await until(`!document.querySelector('dialog[open]')&&document.activeElement.id==='title-settings'`,'settings focus return');
await ev(`document.querySelector('#title-quick').click();document.querySelector('[data-laps="3"]').click()`);await until(`!!document.querySelector('#front-menu')`,'quick race');
assert.equal(await ev(`document.querySelectorAll('.title-race-canvas').length`),0,'Entering quick race must release the film canvas');
console.log('PASS: first-frame reveal, responsive menus, settings/Esc focus return and quick-race transition',layouts);

// Deterministic poses in the actual scene verify a pass, wheel movement and a
// camera change without running any gameplay/AI or waiting through a race.
await send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false});
await send('Page.navigate',{url:base+'/tests/title-race-fixture.html'});await until(`window.prepared===true`,'film fixture');
const opening=await ev(`(()=>{const f=window.film,car=f.cars[0];f.pose(0);f.render();const wheel=car.visual.frontWheels.find(p=>p.position.x>0).getWorldPosition(car.group.position.clone()),offset=f.camera.position.clone().sub(wheel),forward=car.group.getWorldDirection(wheel.clone()),right=forward.clone().set(forward.z,0,-forward.x);const screen=wheel.clone().project(f.camera);return {behind:offset.dot(forward)<0,right:offset.dot(right)>0,distance:offset.length(),screenX:screen.x,screenY:screen.y}})()`);
assert.ok(opening.behind&&opening.right&&opening.distance>2&&opening.distance<4,JSON.stringify(opening));
assert.ok(opening.screenX>.35&&opening.screenX<.55&&Math.abs(opening.screenY)<.1,'Right-front tyre must remain prominent beside the menu: '+JSON.stringify(opening));
const film=await ev(`(()=>{const f=window.film;f.pose(0);const p0=f.cars[0].group.position.clone(),g0=f.cars[1].group.position.clone().sub(p0).dot(f.cars[0].group.getWorldDirection(p0.clone()));const wheel=f.cars[0].visual.tires[0].rotation.x;f.pose(3);const g1=f.cars[1].group.position.clone().sub(f.cars[0].group.position).dot(f.cars[0].group.getWorldDirection(p0.clone()));f.render();return {cars:f.cars.length,moved:p0.distanceTo(f.cars[0].group.position),passed:g0<0&&g1>0,wheels:wheel!==f.cars[0].visual.tires[0].rotation.x,calls:f.renderer.info.render.calls,triangles:f.renderer.info.render.triangles}})()`);
assert.equal(film.cars,6);assert.ok(film.moved>260&&film.passed&&film.wheels);assert.ok(film.calls<230&&film.triangles<160000,JSON.stringify(film));

const tracking=await ev(`(()=>{
 const f=window.film,wrap=x=>((x%f.length)+f.length)%f.length;
 const distanceAt=(position,around)=>{let lo=around-24,hi=around+24;for(let i=0;i<44;i++){const a=lo+(hi-lo)/3,b=hi-(hi-lo)/3;if(f.road.getPointAt(wrap(a)/f.length).distanceToSquared(position)<f.road.getPointAt(wrap(b)/f.length).distanceToSquared(position))hi=b;else lo=a;}return (lo+hi)/2;};
 const shots=[];for(const [id,gap]of [[1,6.5],[2,-8.5],[3,2]]){f.shot=id;const measured=[];for(const seconds of [11.9,13.5,15,16.7]){f.pose(seconds);f.render();const around=f.length*.18+seconds*96,car=distanceAt(f.cars[0].group.position,around),camera=distanceAt(f.camera.position,around);measured.push(camera-car);}shots.push({id,gap,measured,drift:Math.max(...measured)-Math.min(...measured)});}
 const step=96/120,speeds=[];for(let d=0;d<f.length;d+=step){const a=f.road.getPointAt(d/f.length),b=f.road.getPointAt(wrap(d+step)/f.length);speeds.push(a.distanceTo(b)/step);}
 f.shot=2;f.pose(13);const spin=f.cars[0].visual.tires[0].rotation.x;f.pose(13.01);const wheelDelta=f.cars[0].visual.tires[0].rotation.x-spin;
 f.shot=0;f.pose(0);f.render();
 return {shots,maxPaceError:Math.max(...speeds.map(v=>Math.abs(v-1))),wheelDelta};
})()`);
for(const shot of tracking.shots){assert.ok(shot.drift<.02,'Tracked car must not drift backwards against its camera: '+JSON.stringify(shot));assert.ok(shot.measured.every(g=>Math.abs(g-shot.gap)<.02),'Camera distance must stay relative to the car: '+JSON.stringify(shot));}
assert.ok(tracking.maxPaceError<.002,JSON.stringify(tracking));
assert.ok(tracking.wheelDelta>0,'Tyres must roll in the same forward direction as gameplay');
console.log('PASS: car-relative tracking in all three moving shots, smooth arc-length pace and forward tyre rotation',tracking);

const before=await ev(`window.film.elapsed`);await wait(200);assert.equal(await ev(`window.film.elapsed`),before,'Reduced motion must keep the film still');
await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
await until(`window.film.elapsed>0`,'animated film');
await ev(`cancelAnimationFrame(film.raf);film.elapsed=3.99;film.last=performance.now();film.rendered=0;film.animate(film.last+30);cancelAnimationFrame(film.raf)`);
assert.equal(await ev(`film.shot===1&&film.overlap.width>1&&film.camera.filmOffset===0`),true,'The opening must overlap into the race framing after four seconds');
await ev(`film.elapsed=7.79;film.last=performance.now();film.rendered=0;film.animate(film.last+30);cancelAnimationFrame(film.raf)`);
assert.equal(await ev(`film.shot===4&&film.overlap.width>1`),true,'The race sequence must include the overhead pass');
const overhead=await ev(`(()=>{const f=film,start=f.shotStarted;f.pose(start+.30);f.render();const camera=f.camera.position.clone(),before=f.cars[0].group.position.clone().project(f.camera);f.pose(start+.60);f.render();const after=f.cars[0].group.position.clone().project(f.camera);return {stationary:camera.distanceTo(f.camera.position)<.001,down:f.camera.getWorldDirection(camera.clone()).y<-.99,beforeY:before.y,afterY:after.y,screenTravel:before.distanceTo(after),calls:f.renderer.info.render.calls,triangles:f.renderer.info.render.triangles}})()`);
assert.ok(overhead.stationary&&overhead.down&&overhead.beforeY<0&&overhead.afterY>0&&overhead.screenTravel>1.2,JSON.stringify(overhead));
assert.ok(overhead.calls<230&&overhead.triangles<160000,JSON.stringify(overhead));
await ev(`film.elapsed=9.59;film.last=performance.now();film.rendered=0;film.animate(film.last+30);cancelAnimationFrame(film.raf)`);
assert.equal(await ev(`film.shot===2&&film.camera.up.y===1&&film.camera.filmOffset===0`),true,'Overhead framing must return to a level chase view');
await ev(`Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));window.hiddenTime=film.elapsed`);await wait(200);
assert.equal(await ev(`film.elapsed===window.hiddenTime`),true,'Hidden tabs must stop advancing the film');
await ev(`film.dispose();film.dispose()`);
assert.equal(await ev(`!document.querySelector('canvas')&&film.scene.children.length===0&&film.cars.length===0`),true);
console.log('PASS: night scene, right-front tyre opening, faster six-car race, a stationary overhead pass, overlap, reduced motion, hidden-tab pause and disposal',{opening,film,overhead});

// GPU creation failure falls back to the local poster; no loading dead end.
const injection=await send('Page.addScriptToEvaluateOnNewDocument',{source:`const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){return type==='webgl2'?null:original.call(this,type,...args)};`});
await send('Page.navigate',{url:base+'/'});await until(`document.querySelector('.title-scene')?.dataset.background==='poster'&&!document.querySelector('#boot-screen')`,'GPU fallback');
await until(`document.querySelector('.title-race-poster')?.naturalWidth>0`,'GPU fallback image');
assert.equal(await ev(`!document.querySelector('#app').inert&&!document.querySelector('.title-race-canvas')`),true);
await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:injection.identifier});
console.log('PASS: unavailable WebGL shows a local race poster and usable menu');
await send('Network.setCacheDisabled',{cacheDisabled:false});ws.close();
