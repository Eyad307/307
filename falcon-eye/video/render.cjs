// Renders video.html frame by frame (seek(t)) into MP4 via ffmpeg. Usage: node render.js [out.mp4] [fps] [onlyStills]
const {chromium}=require('playwright');const {spawn}=require('child_process');const path=require('path');
(async()=>{const out=process.argv[2]||'silent.mp4',fps=+(process.argv[3]||30),stills=process.argv[4];
const b=await chromium.launch();const p=await b.newPage({viewport:{width:1920,height:1080}});
await p.goto('file://'+path.resolve(__dirname,'video.html'));await p.evaluate(()=>document.fonts.ready);
const dur=await p.evaluate(()=>window.DURATION);
if(stills){for(const t of stills.split(',').map(Number)){await p.evaluate(t=>seek(t),t);await p.screenshot({path:`still-${t}.png`})}await b.close();return}
const ff=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-framerate',String(fps),'-i','-','-c:v','libx264','-pix_fmt','yuv420p','-crf','18','-preset','medium',out]);
const n=Math.round(dur*fps);for(let i=0;i<n;i++){await p.evaluate(t=>seek(t),i/fps);const buf=await p.screenshot({type:'jpeg',quality:92});if(!ff.stdin.write(buf))await new Promise(r=>ff.stdin.once('drain',r));if(i%300===0)console.log('frame',i,'/',n)}
ff.stdin.end();await new Promise(r=>ff.on('close',r));await b.close();console.log('done',out)})();
