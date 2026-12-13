// Local, repeatable CPU-work benchmark. Render submission is NOT GPU time or measured FPS.
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const arg = name => process.argv.find(v => v.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const modules = [process.env.PLAYWRIGHT_MODULE, 'playwright', path.join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean);
let playwright;
for (const name of modules) { try { playwright = require(name); break; } catch {} }
if (!playwright) throw Error('Install playwright or set PLAYWRIGHT_MODULE to its module path.');
const cpu = Number(arg('cpu') || 1), seed = Number(arg('seed') || 7391);
const seconds = Number(arg('seconds') || 7.2);
if (![1,2,4,6].includes(cpu)) throw Error('--cpu must be 1, 2, 4 or 6');
if (!Number.isFinite(seconds) || seconds < 1 || seconds > 1200) throw Error('--seconds must be between 1 and 1200');
const quality = arg('quality') || 'low';
const url = arg('url') || pathToFileURL(path.resolve(__dirname, '../../index.html')).href + `?q=${quality}&nolock&perf`;
(async () => {
  const executablePath = arg('browser') || path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe');
  const browser = await playwright.chromium.launch({executablePath, headless:true, args:['--allow-file-access-from-files']});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:720}}), errors=[];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(seed => { let n=seed; Math.random=()=>((n=(Math.imul(n,1664525)+1013904223)>>>0)/4294967296); }, seed);
    await page.goto(url);
    await page.waitForFunction(()=>!!window.__game,{timeout:180000});
    await page.evaluate(()=>{window.__game.loop=()=>{};});
    await page.waitForTimeout(100);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpu});
    const scenarios=[];
    for (const name of ['patrol','combat','destruction']) {
      const result=await page.evaluate(({name,seed,seconds})=>{
        let rng=seed;Math.random=()=>((rng=(Math.imul(rng,1664525)+1013904223)>>>0)/4294967296);
        const g=window.__game,B=g.map.builder,V=g.player?.pos.constructor || g.renderer.camera.position.constructor;
        g.opts.size=8;g.startMatch();g.goal=100000;g.timeLeft=2000;g.player.protectT=10000;
        if(name==='combat')for(const a of g.actors){const n=g.nav.nearest(-6+(a.id%4)*3,20+(a.team==='BL'?0:18),0);if(n){a.pos.set(n.x,n.y,n.z);a.yaw=a.team==='BL'?Math.PI:0;}}
        // Fill persistent decal pools so the destruction scenario includes late-match cleanup costs.
        if(name==='destruction')for(const layer of Object.values(g.fx.decals))for(let i=0;i<layer.max;i++)layer.add(new V(-6+(i%30)/10,2,-8),new V(0,1,0),.1);
        const timings={},restore=[];
        const wrap=(obj,key,label)=>{if(typeof obj?.[key]!=='function')return;const fn=obj[key];restore.push(()=>obj[key]=fn);obj[key]=function(...args){const t=performance.now();try{return fn.apply(this,args);}finally{const s=timings[label]??={calls:0,totalMs:0,maxMs:0};const ms=performance.now()-t;s.calls++;s.totalMs+=ms;s.maxMs=Math.max(s.maxMs,ms);}};};
        for(const key of ['supportCalc','collapse','blast'])wrap(B,key,key);
        for(const key of ['clearDecalsIn','wakeRubble','remnants','update'])wrap(g.fx,key,`fx.${key}`);
        for(const a of g.actors)if(!a.isPlayer){wrap(a,'think','AI.think');wrap(a,'update','AI.update');}
        wrap(g,'processWreckQueue','wreckQueue');wrap(g.nav,'updatePaths','paths');
        const samples=[],started=performance.now();
        try {
          for(let frame=0;frame<Math.round(seconds/.02);frame++){
            const t=performance.now();
            if(name==='destruction'&&frame%60===0)g.explode(new V([-6,-30,25][frame/60%3],4,[-8,25,25][frame/60%3]),g.player,'rpg');
            g.simulate(.01,0);g.simulate(.01,.02);g.map.update(.02);g.updateLanded();g.fx.update(.02,g.time,g.renderer.camera);g.debrisHits();
            samples.push(performance.now()-t);
            if(!g.actors.every(a=>[...a.pos.toArray(),...a.vel.toArray()].every(Number.isFinite)))throw Error('non-finite actor');
          }
        } finally { for(const undo of restore.reverse())undo(); }
        samples.sort((a,b)=>a-b);
        const percentile=p=>samples[Math.floor((samples.length-1)*p)];
        const activeMs=performance.now()-started;
        const remainingBeforeSettle={queue:g.wreckQueue.length,support:!!B.supportGraph?.pending,blocks:B.blocks.length};
        const settleStart=performance.now();let settleFrames=0;
        while((g.wreckQueue.length||B.supportGraph?.pending||B.blocks.length)&&settleFrames<1000){
          g.time+=.02;g.processWreckQueue();g.map.update(.02);g.updateLanded();g.fx.update(.02,g.time,g.renderer.camera);settleFrames++;
        }
        return {name,simulatedSeconds:samples.length*.02,elapsedMs:performance.now()-started,
          activeMs,remainingBeforeSettle,settle:{simulatedSeconds:settleFrames*.02,cpuMs:performance.now()-settleStart},
          cpuWorkMs:{median:percentile(.5),p95:percentile(.95),p99:percentile(.99),max:samples.at(-1)},timings,
          state:{actors:g.actors.length,queue:g.wreckQueue.length,blocks:B.blocks.length,rubble:g.fx.rubble.items.length,colliders:g.world.colliders.length,
            destroyedParts:B.parts.filter(p=>p.dead).length,support:B.supportGraph?{...B.supportGraph.stats,pending:B.supportGraph.pending,storageBytes:B.supportGraph.storageBytes,parts:B.supportGraph.parts.length}:null}};
      },{name,seed,seconds});
      scenarios.push(result);
    }
    const renderProbe=await page.evaluate(async()=>{
      const g=window.__game,r=g.renderer.renderer,samples=[],gpu=[];
      const before=r.info.programs.length;
      g.player.updateCamera(1/60);
      for(let i=0;i<8;i++){
        const start=performance.now();g.renderFrame(1/60);samples.push(performance.now()-start);
        const ms=g.renderer.lastWorldStats.gpuMs;if(Number.isFinite(ms))gpu.push(ms);
        await new Promise(requestAnimationFrame);
      }
      return {cpuFramePreparationAndSubmissionMs:samples,asyncGpuMs:gpu,programsBefore:before,programsAfter:r.info.programs.length,warmup:g.warmupStats||null};
    });
    const info=await page.evaluate(()=>({userAgent:navigator.userAgent,width:innerWidth,height:innerHeight,
      canvas:[document.querySelector('#c').width,document.querySelector('#c').height],quality:window.__game.opts.quality,
      gpuTimer:window.__game.renderer.gpuTimer?.supported??false}));
    const report={schema:1,seed,cpuThrottle:cpu,url,info,scenarios,renderProbe,errors};
    if(arg('out'))fs.writeFileSync(arg('out'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));
    if(errors.length)process.exitCode=1;
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
