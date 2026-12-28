import test from'node:test';import assert from'node:assert/strict';import{EventEmitter}from'node:events';import{PassThrough}from'node:stream';
import fs from'node:fs';import os from'node:os';import path from'node:path';
import{normalizePhone,parseDevices,serverArgs,MAX_SCRCPY_BITRATE,DEFAULT_SCRCPY_BITRATE,SCRCPY_MAX_FPS,createPhoneManager,SCRCPY_ROOT,resolveScrcpyRoot}from'../../src/scenes/scrcpy.js';
import{tmforgeFfmpegEnv}from'../../src/stream/ffmpeg.js';
test('scrcpy defaults to 30 FPS and accepts the shared 60 FPS mode',()=>{assert.equal(DEFAULT_SCRCPY_BITRATE,50000000);assert.equal(SCRCPY_MAX_FPS,30);assert.equal(normalizePhone({}).bitrate,50000000);assert.equal(normalizePhone({bitrate:2147483647}).bitrate,50000000);const args=serverArgs({serial:'ABC',remote:'/data/local/tmp/test.jar',scid:'01234567',bitrate:MAX_SCRCPY_BITRATE});assert.ok(args.includes('control=false'));assert.ok(args.includes('audio=false'));assert.ok(!args.includes('raw_stream=true'));assert.ok(args.includes('video_bit_rate=50000000'));assert.ok(args.includes('stay_awake=true'));assert.ok(args.includes('max_fps=30'));assert.ok(serverArgs({serial:'ABC',remote:'/data/local/tmp/test.jar',scid:'01234567',bitrate:MAX_SCRCPY_BITRATE,fps:60}).includes('max_fps=60'));assert.throws(()=>serverArgs({serial:'ABC',remote:'/x',scid:'1',bitrate:1,fps:45}),/30 or 60/);assert.ok(!args.includes('control=true'));});
test('device list distinguishes authorization and validates serial/geometry',()=>{assert.deepEqual(parseDevices('List of devices attached\nABC device product:p model:Pixel_9 device:x\nDEF unauthorized\n'),[{serial:'ABC',state:'device',model:'Pixel 9'},{serial:'DEF',state:'unauthorized',model:'DEF'}]);for(const patch of[{serial:'bad\nserial'},{bitrate:0},{bitrate:1.5},{width:1},{control:true}])assert.throws(()=>normalizePhone(patch));});
test('existing default Android bitrate migrates to 50 Mbps',()=>{const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'tms-android-settings-'));try{fs.writeFileSync(path.join(dataDir,'android-scene.json'),JSON.stringify({bitrate:12000000}));const m=createPhoneManager({dataDir,systemScrcpyRoot:'/tmp/no-tmforge-scrcpy'});assert.equal(m.status().bitrate,50000000);m.stop();}finally{fs.rmSync(dataDir,{recursive:true,force:true});}});
test('Android capture rejects an unverified scrcpy protocol series before spawning',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'tms-scrcpy-protocol-version-'));try{fs.writeFileSync(path.join(root,'version.json'),JSON.stringify({version:'6.0.0'}));let spawned=false;const m=createPhoneManager({systemScrcpyRoot:root,spawnFn:()=>{spawned=true;throw new Error('must not spawn')}});await assert.rejects(m.start({serial:'ABC'}),/supported protocol series is 5[.]x/);assert.equal(spawned,false);m.stop();}finally{fs.rmSync(root,{recursive:true,force:true});}});
test('missing system Android capture reports an error instead of falling back to an app copy',async()=>{const m=createPhoneManager({systemScrcpyRoot:'/tmp/no-tmforge-scrcpy'});assert.equal(m.status().available,false);await assert.rejects(m.start({}),/scrcpy tools are missing/);m.stop();});
test('mocked authorized device streams video, publishes frames, and removes only its own forward',async()=>{
 const calls=[],children=[],sockets=[];
 const systemRoot=fs.mkdtempSync(path.join(os.tmpdir(),'tmforge-system-scrcpy-'));for(const name of ['adb','scrcpy','scrcpy-server'])fs.writeFileSync(path.join(systemRoot,name),'system '+name);fs.writeFileSync(path.join(systemRoot,'version.json'),JSON.stringify({version:'5.2'}));
 const runner=async(file,args)=>{calls.push(args);return{stdout:args[0]==='devices'?'List of devices attached\nABC device model:Pixel\n':args.includes('forward')&&!args.includes('--remove')?'27183\n':''};};
 const spawnFn=(file,args,options)=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdio=[c.stdin,c.stdout,c.stderr,new PassThrough()];c.exitCode=null;c.signalCode=null;c.stdinChunks=[];const write=c.stdin.write.bind(c.stdin);c.stdin.write=chunk=>{c.stdinChunks.push(Buffer.from(chunk));return write(chunk);};c.stdin.once('finish',()=>{c.exitCode=0;queueMicrotask(()=>c.emit('close',0));});c.kill=()=>{c.exitCode=0;queueMicrotask(()=>c.emit('close',0));return true;};children.push({file,args,options,c});return c;};
 const connectFn=()=>{const socket=new PassThrough();socket.destroy=PassThrough.prototype.destroy.bind(socket);sockets.push(socket);return socket;};
 const streamInputs=[];const streamConnectFn=()=>{const input=new PassThrough();input.destroy=PassThrough.prototype.destroy.bind(input);streamInputs.push(input);queueMicrotask(()=>input.emit('connect'));return input;};
 const mediaEngine='/opt/tms/tms-kms-media';
 const m=createPhoneManager({runner,spawnFn,connectFn,streamConnectFn,mediaEnginePath:mediaEngine,displayProvider:async()=>'000000010000002a',systemScrcpyRoot:systemRoot});
 try{
  await Promise.all([m.start({serial:'ABC'}),m.start({serial:'ABC'})]);
  assert.equal(m.status().state,'connecting');
  assert.equal(children.filter(item=>item.file===mediaEngine).length,1,'concurrent starts create only the newest engine');
  const server=children.find(item=>item.args.some(arg=>String(arg).startsWith('video_bit_rate=')));
  const media=children.find(item=>item.file===mediaEngine);
  const audio=children.find(item=>item.file===path.join(systemRoot,'scrcpy'));
  assert.ok(server);assert.ok(server.args.includes('max_fps=30'));
  assert.ok(media);assert.deepEqual(media.args.slice(0,3),['--android-preview','000000010000002a','30']);
  assert.equal(media.options.env.LD_LIBRARY_PATH,tmforgeFfmpegEnv().LD_LIBRARY_PATH);
  assert.equal(media.options.env.LD_PRELOAD,undefined);
  assert.ok(audio);assert.ok(audio.args.includes('--audio-source=output'));
  assert.ok(!audio.args.includes('--record=/dev/stdout'));assert.ok(!audio.args.includes('--no-audio-playback'));
  const name=Buffer.alloc(64);name.write('Pixel');const codec=Buffer.alloc(4);codec.writeUInt32BE(0x68323634);
  const streamMeta=Buffer.alloc(12);streamMeta.writeUInt32BE(0x80000000);streamMeta.writeUInt32BE(360,4);streamMeta.writeUInt32BE(640,8);
  const packet=(pts,payload)=>{const value=Buffer.alloc(12+payload.length);value.writeBigUInt64BE((1n<<61n)|pts);value.writeUInt32BE(payload.length,8);value.set(payload,12);return value;};
  const wire=Buffer.concat([Buffer.from([0]),name,codec,streamMeta,packet(987654n,[1,2,3]),packet(1020987n,[4,5,6])]);
  sockets[0].write(wire);assert.deepEqual(media.c.stdinChunks,[wire]);
  const update={type:'media',state:'running',captured:1,sourceWidth:360,sourceHeight:640,sourceFps:30,screenSampleFps:29,compositedFps:30,encodedFps:28,previewFps:30,dropped:1};
  media.c.stdio[3].write(`${JSON.stringify(update)}\n`);
  assert.equal(m.status().state,'ready');assert.equal(m.status().videoWidth,360);assert.equal(m.status().sourceFps,30);
  assert.equal(m.status().screenFps,29);assert.equal(m.status().encodedFps,28);assert.equal(m.status().previewFps,30);assert.equal(m.status().droppedFrames,1);
  let updates=0;const off=m.subscribe(value=>{if(value)updates++;});
  media.c.stdio[3].write(`${JSON.stringify({...update,captured:2})}\n`);assert.equal(updates,1);off();
  await m.setFps(60);assert.equal(m.status().requestedFps,60);
  const restarted=children.filter(item=>item.file===mediaEngine).at(-1);assert.ok(restarted.args.includes('60'));
  const destination=new PassThrough();
  const previewChildren=children.filter(item=>item.file===mediaEngine||item.file===path.join(systemRoot,'scrcpy'));
  const previewMedia=children.filter(item=>item.file===mediaEngine).at(-1);
  const previewServer=children.filter(item=>item.args.some(arg=>String(arg).startsWith('video_bit_rate='))).at(-1);
  const publisherPromise=m.startPublisher({fps:60,destination});
  await new Promise(r=>setImmediate(r));
  const publisher=children.filter(item=>item.file===mediaEngine).at(-1);
  assert.ok(publisher.args.includes('--android-run'));
  assert.equal(publisher.options.env.TMS_KMS_OVERLAY_SOCKET_TAKEOVER,'1');
  assert.equal(previewMedia.options.env.TMS_KMS_OVERLAY_SOCKET_TAKEOVER,undefined);
  assert.equal(previewMedia.c.exitCode,null,'preview media engine stays alive while publisher connects');
  assert.equal(previewServer.c.exitCode,null,'preview scrcpy server stays alive while publisher connects');
  publisher.c.stdio[3].write(`${JSON.stringify({...update,captured:1})}\n`);
  const publisherHandle=await publisherPromise;
  assert.equal(publisherHandle.child,publisher.c);
  assert.equal(streamInputs.length,1);
  publisher.c.stdinChunks; // preview chunks remain isolated from stream input
  await new Promise(r=>setTimeout(r,20));
  assert.equal(previewMedia.c.exitCode,0,'standby preview media engine stops after publisher is ready');
  assert.equal(previewServer.c.exitCode,0,'standby preview scrcpy server stops after publisher is ready');
  await assert.rejects(m.setFps(30),/Stop streaming/);
  assert.equal(m.status().requestedFps,60);
  await publisherHandle.stop({resumePreview:false});
  assert.ok(calls.some(args=>args.includes('--remove')&&args.includes('tcp:27183')));
  assert.ok(!calls.some(args=>args.includes('kill-server')));
 }finally{m.stop();fs.rmSync(systemRoot,{recursive:true,force:true});}
});

test('Android live stays running black when the phone disconnects and reconnects into the same stream engine',async()=>{
 const calls=[],children=[],sockets=[],streamInputs=[];
 const systemRoot=fs.mkdtempSync(path.join(os.tmpdir(),'tmforge-reconnect-scrcpy-'));for(const name of ['adb','scrcpy','scrcpy-server'])fs.writeFileSync(path.join(systemRoot,name),'system '+name);fs.writeFileSync(path.join(systemRoot,'version.json'),JSON.stringify({version:'5.2'}));
 const runner=async(_file,args)=>{calls.push(args);return{stdout:args[0]==='devices'?'List of devices attached\nABC device model:Pixel\n':args.includes('forward')&&!args.includes('--remove')?String(30000+children.length)+'\n':''};};
 const spawnFn=(file,args,options)=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdio=[c.stdin,c.stdout,c.stderr,new PassThrough()];c.exitCode=null;c.signalCode=null;c.kill=()=>{if(c.exitCode!==null)return true;c.exitCode=0;queueMicrotask(()=>c.emit('close',0));return true;};c.stdin.once('finish',()=>{if(c.exitCode===null){c.exitCode=0;queueMicrotask(()=>c.emit('close',0));}});children.push({file,args,options,c});return c;};
 const connectFn=()=>{const socket=new PassThrough();socket.destroy=PassThrough.prototype.destroy.bind(socket);sockets.push(socket);return socket;};
 const streamConnectFn=()=>{const input=new PassThrough();input.destroy=PassThrough.prototype.destroy.bind(input);streamInputs.push(input);queueMicrotask(()=>input.emit('connect'));return input;};
 const mediaEngine='/opt/tms/tms-kms-media';
 const m=createPhoneManager({runner,spawnFn,connectFn,streamConnectFn,mediaEnginePath:mediaEngine,displayProvider:async()=>'000000010000002a',systemScrcpyRoot:systemRoot});
 try{
  await m.start({serial:'ABC'});
  const previewMedia=children.filter(item=>item.file===mediaEngine).at(-1);
  previewMedia.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:1,sourceWidth:1600,sourceHeight:720})}\n`);
  const destination=new PassThrough();
  const publisherPromise=m.startPublisher({fps:60,destination});
  await new Promise(r=>setTimeout(r,20));
  const engine=children.filter(item=>item.file===mediaEngine).at(-1);
  assert.ok(engine.args.includes('--android-run'));
  assert.ok(engine.options.env.TMS_ANDROID_INPUT_SOCKET);
  engine.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:1,androidConnected:true,sourceWidth:1600,sourceHeight:720})}\n`);
  const publisher=await publisherPromise;
  assert.equal(publisher.child,engine.c);
  const mediaCount=children.filter(item=>item.file===mediaEngine).length;
  const streamServer=children.filter(item=>item.args.some(arg=>String(arg).startsWith('video_bit_rate='))).at(-1);
  streamServer.c.kill('SIGTERM');
  await new Promise(r=>setTimeout(r,30));
  assert.equal(m.status().state,'disconnected');
  assert.equal(engine.c.exitCode,null,'streaming engine keeps running after the phone disconnects');
  engine.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:120,androidConnected:false})}\n`);
  assert.equal(m.status().hasFrame,false,'black output does not pretend the phone is connected');
  const reconnect=await m.start({serial:'ABC'});
  assert.equal(reconnect.state,'connecting');
  assert.equal(children.filter(item=>item.file===mediaEngine).length,mediaCount,'reconnect reuses the live stream engine');
  assert.equal(streamInputs.length,2,'reconnect opens a fresh input into the same stream engine');
  engine.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:180,androidConnected:true,sourceWidth:1600,sourceHeight:720})}\n`);
  assert.equal(m.status().state,'ready');
  assert.equal(m.status().sequence,180);
  await publisher.stop({resumePreview:false});
  assert.equal(engine.c.exitCode,0,'stopping the stream closes the persistent engine');
 }finally{m.stop();fs.rmSync(systemRoot,{recursive:true,force:true});}
});

test('Live source switches between screen and phone and remembers landscape/portrait layouts across reopen', async()=>{
 const calls=[],children=[],signals=[],sockets=[],streamInputs=[];
 const systemRoot=fs.mkdtempSync(path.join(os.tmpdir(),'tmforge-live-switch-scrcpy-'));for(const name of ['adb','scrcpy','scrcpy-server'])fs.writeFileSync(path.join(systemRoot,name),'system '+name);fs.writeFileSync(path.join(systemRoot,'version.json'),JSON.stringify({version:'5.2'}));
 const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'tmforge-live-layout-'));
 const runner=async(_file,args)=>{calls.push(args);return{stdout:args[0]==='devices'?'List of devices attached\nABC device model:Pixel\n':args.includes('forward')&&!args.includes('--remove')?String(31000+children.length)+'\n':''};};
 const mediaEngine='/opt/tms/tms-kms-media';
 const makeSpawn=(collect)=> (file,args,options)=>{
  const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdio=[c.stdin,c.stdout,c.stderr,new PassThrough()];c.exitCode=null;c.signalCode=null;
  c.kill=(signal)=>{signals.push({file,args,signal});if(file===mediaEngine&&(signal==='SIGUSR1'||signal==='SIGUSR2'))return true;if(c.exitCode!==null)return true;c.exitCode=0;queueMicrotask(()=>c.emit('close',0));return true;};
  c.stdin.once('finish',()=>{if(c.exitCode===null&&!(file===mediaEngine&&c.stdio[3]._keepAlive)){c.exitCode=0;queueMicrotask(()=>c.emit('close',0));}});
  collect.push({file,args,options,c});return c;
 };
 const connectFn=()=>{const socket=new PassThrough();socket.destroy=PassThrough.prototype.destroy.bind(socket);sockets.push(socket);return socket;};
 const streamConnectFn=()=>{const input=new PassThrough();input.destroy=PassThrough.prototype.destroy.bind(input);streamInputs.push(input);queueMicrotask(()=>input.emit('connect'));return input;};
 const m=createPhoneManager({dataDir,runner,spawnFn:makeSpawn(children),connectFn,streamConnectFn,mediaEnginePath:mediaEngine,displayProvider:async()=>'000000010000002a',systemScrcpyRoot:systemRoot});
 try{
  const destination=new PassThrough();
  const starting=m.startLivePublisher({source:'screen',fps:60,destination});
  await new Promise(r=>setTimeout(r,20));
  const engine=children.filter(item=>item.file===mediaEngine).at(-1);
  assert.ok(engine);assert.equal(engine.options.env.TMS_SOURCE_MODE,'screen');
  engine.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:1,androidConnected:false})}\n`);
  const publisher=await starting;
  assert.equal(publisher.source,'screen');
  assert.equal(children.filter(item=>item.args.some(arg=>String(arg).startsWith('video_bit_rate='))).length,0,'screen live starts without a scrcpy session');
  const switching=publisher.setSource('android');
  let server=null;
  for(let i=0;i<80&&!server;i++){await new Promise(r=>setTimeout(r,10));server=children.find(item=>item.args.some(arg=>String(arg).startsWith('video_bit_rate=')));}
  assert.ok(server,'switching live to Android starts a scrcpy session');
  engine.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:2,androidConnected:true,sourceWidth:1600,sourceHeight:720})}\n`);
  await switching;
  assert.equal(publisher.source,'android');
  assert.ok(signals.some(s=>s.file===mediaEngine&&s.signal==='SIGUSR2'));
  await m.configure({x:160,y:180,width:1600,height:720});
  engine.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:3,androidConnected:true,sourceWidth:720,sourceHeight:1600})}\n`);
  await new Promise(r=>setTimeout(r,10));
  await m.configure({x:300,y:80,width:600,height:1000});
  await publisher.setSource('screen');
  assert.equal(publisher.source,'screen');
  assert.ok(signals.some(s=>s.file===mediaEngine&&s.signal==='SIGUSR1'));
  await publisher.stop({resumePreview:false});
  assert.equal(engine.c.exitCode,0);
  const saved=JSON.parse(fs.readFileSync(path.join(dataDir,'android-scene.json'),'utf8'));
  assert.deepEqual(saved.layouts.landscape,{x:160,y:180,width:1600,height:720});
  assert.deepEqual(saved.layouts.portrait,{x:300,y:80,width:600,height:1000});
  // Reopen with the same data directory: landscape comes back at the remembered size.
  const children2=[];
  const m2=createPhoneManager({dataDir,runner,spawnFn:makeSpawn(children2),connectFn,streamConnectFn,mediaEnginePath:mediaEngine,displayProvider:async()=>'000000010000002a',systemScrcpyRoot:systemRoot});
  try{
   await m2.start({serial:'ABC'});
   await new Promise(r=>setTimeout(r,20));
   const previewMedia=children2.filter(item=>item.file===mediaEngine).at(-1);
   previewMedia.c.stdio[3].write(`${JSON.stringify({type:'media',state:'running',captured:1,sourceWidth:1600,sourceHeight:720})}\n`);
   const status=m2.status();
   assert.equal(status.x,160);assert.equal(status.y,180);assert.equal(status.width,1600);assert.equal(status.height,720);
  }finally{await m2.stop();}
 }finally{await m.stop();fs.rmSync(systemRoot,{recursive:true,force:true});fs.rmSync(dataDir,{recursive:true,force:true});}
});
test('scrcpy audio diagnostics stay inside the logger when its client exits',async()=>{
 const children=[],logs=[],systemRoot=fs.mkdtempSync(path.join(os.tmpdir(),'tmforge-audio-scrcpy-'));for(const name of ['adb','scrcpy','scrcpy-server'])fs.writeFileSync(path.join(systemRoot,name),'system '+name);
 const runner=async(_file,args)=>({stdout:args[0]==='devices'?'List of devices attached\nABC device model:Pixel\n':args.includes('forward')&&!args.includes('--remove')?'27183\n':''});
 const spawnFn=(file,args)=>{const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.exitCode=null;c.kill=()=>{c.exitCode=0;queueMicrotask(()=>c.emit('close',0));return true;};children.push({file,args,c});return c;};
 const logger={debug(){},warn:(message,meta)=>logs.push({message,meta}),info(){},error(){}};
 const m=createPhoneManager({runner,spawnFn,logger,displayProvider:async()=>'000000010000002a',systemScrcpyRoot:systemRoot});
 try{await m.start({serial:'ABC'});const audio=children.find(item=>item.file===path.join(systemRoot,'scrcpy'));assert.ok(audio);audio.c.stderr.write('audio capture unavailable');audio.c.emit('close',1,'exit');assert.ok(logs.some(item=>item.message==='Android audio forwarding stopped'&&item.meta.message.includes('audio capture unavailable')));}
 finally{m.stop();fs.rmSync(systemRoot,{recursive:true,force:true});}
});
test('scrcpy finds bundled tools under the new tools/scrcpy path',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'tms-scrcpy-root-'));
 try{
  const bundled=path.join(root,'tools','scrcpy');fs.mkdirSync(bundled,{recursive:true});
  for(const name of['adb','scrcpy','scrcpy-server'])fs.writeFileSync(path.join(bundled,name),'tool');
  assert.equal(resolveScrcpyRoot({},root),bundled);
  const custom=path.join(root,'custom-scrcpy');fs.mkdirSync(custom);for(const name of['adb','scrcpy','scrcpy-server'])fs.writeFileSync(path.join(custom,name),'tool');
  assert.equal(resolveScrcpyRoot({TMS_SCRCPY_ROOT:custom},root),custom);
  fs.rmSync(path.join(bundled,'scrcpy'));
  assert.equal(resolveScrcpyRoot({TMS_SCRCPY_ROOT:custom},root),custom);
  fs.rmSync(path.join(custom,'scrcpy'));
  assert.equal(resolveScrcpyRoot({},root),path.join(root,'tools','scrcpy'));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
