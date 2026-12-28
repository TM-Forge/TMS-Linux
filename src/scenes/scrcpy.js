import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { updateScrcpy } from './updater.js';
import { spawn, execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import { ValidationError } from '../core/errors.js';
import { mediaRuntimeEnv } from '../media/runtime-env.js';
import { applyAndroidLayout } from '../media/android-layout.js';
import { PROJECT_ROOT } from '../core/config.js';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
function readConfiguredScrcpyVersion() {
  if (process.env.TMS_SCRCPY_VERSION) return process.env.TMS_SCRCPY_VERSION;
  try {
    const text = fs.readFileSync(path.join(PROJECT_ROOT, 'build-settings.conf'), 'utf8');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const index = line.indexOf('=');
      if (line.slice(0, index).trim() !== 'SCRCPY_VERSION') continue;
      const value = line.slice(index + 1).split('#')[0].trim();
      if (value) return value;
    }
  } catch {}
  return '5.2';
}
export const SCRCPY_VERSION = readConfiguredScrcpyVersion();
export const SCRCPY_VIDEO_PROTOCOL_SERIES = '5';
export const MAX_SCRCPY_BITRATE = 50000000;
export const DEFAULT_SCRCPY_BITRATE = 50000000;
export const SCRCPY_MAX_FPS = 30;
export const SUPPORTED_SCRCPY_FPS = Object.freeze([30, 60]);
const SCRCPY_REQUIRED_FILES = ['adb', 'scrcpy', 'scrcpy-server'];
function hasScrcpyTools(root) {
  return SCRCPY_REQUIRED_FILES.every((name) => fs.existsSync(path.join(root, name)));
}
// Resolve scrcpy from the app bundle at tools/scrcpy (new ~/TM-Forge/TMS
// layout) or from an explicit TMS_SCRCPY_ROOT override.
export function resolveScrcpyRoot(env = process.env, projectRoot = PROJECT_ROOT) {
  const explicit = typeof env.TMS_SCRCPY_ROOT === 'string' ? env.TMS_SCRCPY_ROOT.trim() : '';
  const bundled = path.join(projectRoot, 'tools', 'scrcpy');
  const candidates = [
    explicit,
    bundled,
    path.join(projectRoot, 'scrcpy'),
  ].filter(Boolean);
  return candidates.find(hasScrcpyTools) || explicit || bundled;
}
export const SCRCPY_ROOT = resolveScrcpyRoot();
const DEFAULTS = { serial: '', bitrate: DEFAULT_SCRCPY_BITRATE, x: 20, y: 20, width: 360, height: 640, layouts: null };
// Preserve the phone's displayed area when its orientation or source aspect
// changes, then fit the rotated rectangle inside the 1920x1080 output canvas.
export function autoFitAndroidLayout(rect, videoWidth, videoHeight) {
  if (!rect || !videoWidth || !videoHeight)
    return rect;
  const aspect = videoWidth / videoHeight;
  const area = Math.max(1, rect.width * rect.height);
  let height = Math.sqrt(area / aspect);
  let width = height * aspect;
  const scale = Math.min(1, 1920 / width, 1080 / height);
  width = Math.max(32, Math.min(1920, Math.round(width * scale)));
  height = Math.max(32, Math.min(1080, Math.round(height * scale)));
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const x = Math.round(Math.max(0, Math.min(1920 - width, centerX - width / 2)));
  const y = Math.round(Math.max(0, Math.min(1080 - height, centerY - height / 2)));
  return { ...rect, x, y, width, height };
}

function normalizeLayoutRect(rect, label) {
  if (!rect || typeof rect !== 'object' || Array.isArray(rect)) throw new ValidationError(`Android ${label} layout must be an object`);
  for (const key of Object.keys(rect)) if (!['x', 'y', 'width', 'height'].includes(key)) throw new ValidationError(`Unknown Android ${label} layout field: ${key}`);
  for (const [key, min, max] of [['x', 0, 3840], ['y', 0, 2160], ['width', 32, 3840], ['height', 32, 2160]]) {
    const value = rect[key] ?? (key === 'x' || key === 'y' ? 0 : undefined);
    if (!Number.isInteger(value) || value < min || value > max) throw new ValidationError(`Android ${label} layout ${key} must be ${min}–${max}`);
  }
  return { x: rect.x ?? 0, y: rect.y ?? 0, width: rect.width, height: rect.height };
}
export function normalizePhone(value, current = DEFAULTS) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('Android scene settings must be an object');
  for (const key of Object.keys(value)) if (!(key in DEFAULTS)) throw new ValidationError(`Unknown Android scene setting: ${key}`);
  const next = { ...DEFAULTS, ...current, ...value };
  if (next.bitrate > MAX_SCRCPY_BITRATE) next.bitrate = DEFAULT_SCRCPY_BITRATE;
  if (typeof next.serial !== 'string' || next.serial.length > 256 || /[\s\x00-\x1f]/.test(next.serial)) throw new ValidationError('Invalid Android device serial');
  for (const [key,min,max] of [['bitrate',1,MAX_SCRCPY_BITRATE],['x',0,3840],['y',0,2160],['width',32,3840],['height',32,2160]]) if (!Number.isInteger(next[key]) || next[key] < min || next[key] > max) throw new ValidationError(`Android scene ${key} must be ${min}–${max}`);
  const rawLayouts = Object.prototype.hasOwnProperty.call(value, 'layouts') ? value.layouts : current.layouts;
  const layouts = { landscape: null, portrait: null };
  if (rawLayouts !== null && rawLayouts !== undefined) {
    if (typeof rawLayouts !== 'object' || Array.isArray(rawLayouts)) throw new ValidationError('Android saved layouts must be an object');
    for (const key of Object.keys(rawLayouts)) {
      if (!['landscape', 'portrait'].includes(key)) throw new ValidationError(`Unknown Android layout orientation: ${key}`);
      if (rawLayouts[key] !== null && rawLayouts[key] !== undefined) layouts[key] = normalizeLayoutRect(rawLayouts[key], key);
    }
  }
  next.layouts = layouts;
  return next;
}
export function parseDevices(text) {
  return String(text).split('\n').slice(1).map(line=>line.trim()).filter(Boolean).map(line=>{
    const [serial,state,...fields]=line.split(/\s+/);
    const model=fields.find(field=>field.startsWith('model:'))?.slice(6).replaceAll('_',' ') ?? serial;
    return {serial,state,model};
  });
}
export function serverArgs({ serial, remote, scid, bitrate, fps = SCRCPY_MAX_FPS, version = SCRCPY_VERSION }) {
  if (!SUPPORTED_SCRCPY_FPS.includes(fps)) throw new ValidationError('Android capture FPS must be 30 or 60');
  // Keep scrcpy's framed v5 video protocol so packet PTS, codec config and
  // session-size changes remain available to the native media path.
  return ['-s',serial,'shell',`CLASSPATH=${remote}`,'app_process','/','com.genymobile.scrcpy.Server',version,`scid=${scid}`,'log_level=info','tunnel_forward=true','audio=false','control=false','clipboard_autosync=false','power_on=false','stay_awake=true','cleanup=true','video_codec=h264',`video_bit_rate=${bitrate}`,`max_fps=${fps}`,'video_codec_options=i-frame-interval=1'];
}
export function createPhoneManager({dataDir,mediaEnginePath=fileURLToPath(new URL('../../tools/tms-kms-media',import.meta.url)),displayProvider=null,systemScrcpyRoot=resolveScrcpyRoot(),runner=execute,spawnFn=spawn,connectFn=net.createConnection,streamConnectFn=net.createConnection,logger=null,initialFps=SCRCPY_MAX_FPS}={}){
  const file=dataDir?path.join(dataDir,'android-scene.json'):null;
  let settings=normalizePhone({});try{if(file&&fs.existsSync(file)){const saved=JSON.parse(fs.readFileSync(file,'utf8'));if(saved.bitrate===12000000)saved.bitrate=DEFAULT_SCRCPY_BITRATE;settings=normalizePhone(saved);}}catch{}
  const adb=path.join(systemScrcpyRoot,'adb'),serverFile=path.join(systemScrcpyRoot,'scrcpy-server'),scrcpyClient=path.join(systemScrcpyRoot,'scrcpy');
  const available=fs.existsSync(adb)&&fs.existsSync(serverFile)&&fs.existsSync(scrcpyClient);
  let updating=false;
  let targetFps=SUPPORTED_SCRCPY_FPS.includes(initialFps)?initialFps:SCRCPY_MAX_FPS;
  const version=()=>{try{return JSON.parse(fs.readFileSync(path.join(systemScrcpyRoot,'version.json'),'utf8')).version||SCRCPY_VERSION;}catch{return SCRCPY_VERSION;}};
  const protocolCompatible=()=>/^\d+\.\d+(?:\.\d+)?$/.test(version())&&version().split('.')[0]===SCRCPY_VIDEO_PROTOCOL_SERIES;
  let displayId=null;
  let startRequest=0;
  let active=null;
  let standbyPreview=null;
  let streamEngine=null;
  let streamPublisher=null;
  const listeners=new Set();
  const persist=()=>{if(file){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(settings),{mode:0o600});fs.renameSync(file+'.tmp',file);}};
  const command=(args)=>runner(adb,args,{timeout:15000,maxBuffer:2*1024*1024});
  let lastOrientation=null;
  const layoutRect=()=>({x:settings.x,y:settings.y,width:settings.width,height:settings.height});
  function rememberCurrentOrientationLayout() {
    if (!lastOrientation) return;
    settings = { ...settings, layouts: { ...settings.layouts, [lastOrientation]: layoutRect() } };
  }
  function applyVideoOrientationLayout(videoWidth, videoHeight) {
    const key = videoWidth > videoHeight ? 'landscape' : 'portrait';
    if (lastOrientation === key) return false;
    const previous = lastOrientation;
    const layouts = { ...settings.layouts };
    if (previous) layouts[previous] = layoutRect();
    const saved = layouts[key];
    let next;
    if (saved) next = { ...settings, ...saved };
    else if (Math.abs(settings.width / settings.height - videoWidth / videoHeight) > 0.01)
      next = { ...settings, ...autoFitAndroidLayout(settings, videoWidth, videoHeight) };
    else next = { ...settings };
    next.layouts = { ...layouts, [key]: { x: next.x, y: next.y, width: next.width, height: next.height } };
    lastOrientation = key;
    const changed = next.x !== settings.x || next.y !== settings.y || next.width !== settings.width || next.height !== settings.height || JSON.stringify(next.layouts) !== JSON.stringify(settings.layouts);
    settings = next;
    if (changed) { persist(); applyAndroidLayout(settings); }
    return changed;
  }
  function sessionMetrics(session){
    return {
      state:session?.state??'off',error:session?.error??null,
      videoWidth:session?.videoWidth??0,videoHeight:session?.videoHeight??0,
      sequence:session?.sequence??0,hasFrame:(session?.sequence??0)>0,
      screenFps:session?.screenFpsValue??0,androidFps:session?.sourceFpsValue??0,
      fps:session?.measuredFps??0,decodeFps:session?.decodeFpsValue??0,
      compositedFps:session?.measuredFps??0,sourceFps:session?.sourceFpsValue??0,
      encodedFps:session?.encodedFpsValue??0,previewFps:session?.previewFpsValue??0,
      droppedFrames:session?.droppedFrames??0,repeatedFrames:session?.repeatedFramesValue??0,
      capturePaused:session?.capturePaused===true,audioForwarding:Boolean(session?.audioForwarder),
    };
  }
  const status=()=>({...settings,...sessionMetrics(active),available,updating,version:version(),displayId,backend:'drm-kms-gpu',requestedFps:targetFps,control:false});
  const notify=()=>{for(const listener of listeners)listener(status());};
  async function devices(){
    if(!available)return[];
    const {stdout}=await command(['devices','-l']);return parseDevices(stdout);
  }
  function terminate(child,graceMs,{sigterm=true}={}){
    if(!child||child.exitCode!==null||child.signalCode!==null)return Promise.resolve();
    return new Promise(resolve=>{
      let settled=false;
      const finish=()=>{if(settled)return;settled=true;clearTimeout(timer);resolve();};
      const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');finish();},graceMs);
      timer.unref?.();child.once('close',finish);
      if(sigterm)child.kill('SIGTERM');
    });
  }
  async function cleanupSession(session){
    if(!session)return;
    session.stopping=true;
    clearTimeout(session.retry);clearTimeout(session.firstTimer);session.retry=session.firstTimer=null;
    if(session.done)return session.done;
    const oldServer=session.server,oldDecoder=session.decoder,oldAudioForwarder=session.audioForwarder,oldSocket=session.videoSocket,oldVideoInput=session.videoInput,oldPort=session.port,oldRemote=session.remote,oldSerial=session.serial;
    session.server=session.decoder=session.audioForwarder=session.videoSocket=session.videoInput=session.port=session.remote=null;
    oldSocket?.destroy();
    oldVideoInput?.destroy?.();
    if(session.ownsDecoder!==false)oldDecoder?.stdin?.end();
    session.sequence=0;session.videoWidth=0;session.videoHeight=0;session.measuredFps=0;session.sourceFpsValue=0;session.screenFpsValue=0;session.encodedFpsValue=0;session.previewFpsValue=0;session.droppedFrames=0;session.decodeFpsValue=0;session.repeatedFramesValue=0;session.capturePaused=false;
    session.done=(async()=>{
      await Promise.all([
        session.ownsDecoder!==false&&oldDecoder?terminate(oldDecoder,2000,{sigterm:false}):Promise.resolve(),
        terminate(oldServer,1200),
        terminate(oldAudioForwarder,1200),
      ]);
      await Promise.all([
        oldPort?command(['-s',oldSerial,'forward','--remove',`tcp:${oldPort}`]).catch(()=>{}):Promise.resolve(),
        oldRemote?command(['-s',oldSerial,'shell','rm','-f',oldRemote]).catch(()=>{}):Promise.resolve(),
      ]);
    })();
    return session.done;
  }
  async function stopStreamEngine(){
    const engine=streamEngine;
    streamEngine=null;streamPublisher=null;
    if(!engine)return;
    engine.stopping=true;
    await terminate(engine.child,2500);
    try{fs.rmSync(engine.inputPath,{force:true});}catch{}
  }
  async function stopAll(){
    startRequest++;
    const sessions=[active,standbyPreview].filter(Boolean);
    active=null;standbyPreview=null;
    await Promise.all([...sessions.map(cleanupSession),stopStreamEngine()]);
    for(const listener of listeners)listener(null);listeners.clear();
    return status();
  }
  async function stop(preserveStartRequest=false){
    if(!preserveStartRequest)startRequest++;
    if(streamEngine){
      // While live, disconnecting the phone keeps the RTMP publisher and its
      // black output running so the user can press Connect again.
      const sessions=[active,standbyPreview].filter(Boolean);
      active=null;standbyPreview=null;
      await Promise.all(sessions.map(cleanupSession));
      notify();
      return status();
    }
    return stopAllWithRequest();
  }
  async function stopAllWithRequest(){
    const sessions=[active,standbyPreview].filter(Boolean);
    active=null;standbyPreview=null;
    await Promise.all(sessions.map(cleanupSession));
    for(const listener of listeners)listener(null);listeners.clear();
    return status();
  }
  function fail(session,message){
    if(!session||session.stopping||session.failed)return;
    session.failed=true;
    session.state='error';session.error=message;
    if(standbyPreview===session)standbyPreview=null;
    void cleanupSession(session).then(()=>{if(active===session)notify();});
  }
  function disconnectSession(session,message){
    if(!session||session.stopping||session.state==='error'||session.state==='disconnected')return;
    session.state='disconnected';
    session.error=message||'Android disconnected — connect the phone again to resume in the live stream';
    void cleanupSession(session).then(()=>{if(active===session)notify();});
  }
  function connectStreamInput(engine,session){
    return new Promise((resolve,reject)=>{
      let attempts=0,settled=false;
      const tryConnect=()=>{
        if(settled)return;
        if(session.stopping||session.failed||engine.stopping||streamEngine!==engine){settled=true;reject(new Error('Android stream input was cancelled'));return;}
        let connection;
        try{connection=streamConnectFn(engine.inputPath);}catch(cause){settled=true;reject(cause);return;}
        let attemptDone=false;
        const retry=(cause)=>{
          if(attemptDone||settled)return;attemptDone=true;
          connection?.removeListener?.('connect',connected);
          connection?.removeListener?.('error',retry);
          connection?.destroy?.();
          if(++attempts>=400){settled=true;reject(cause||new Error('Android stream media engine input is unavailable'));return;}
          setTimeout(tryConnect,20).unref?.();
        };
        const connected=()=>{
          if(attemptDone||settled)return;attemptDone=true;
          connection.removeListener?.('error',retry);
          settled=true;resolve(connection);
        };
        connection.once?.('connect',connected);
        connection.once?.('error',retry);
      };
      tryConnect();
    });
  }
  function handleStreamReport(engine,report){
    engine.lastReport=report;
    if(report?.state==='running'&&Number(report.captured)>0)engine.ready=true;
    const connected=report.androidConnected!==undefined?report.androidConnected===true:Number(report.captured)>0;
    const session=active;
    if(session&&session.mode==='stream'&&!session.stopping){
      session.measuredFps=Number(report.compositedFps)||0;session.sourceFpsValue=Number(report.sourceFps)||0;
      session.decodeFpsValue=Number(report.decodedFps)||0;session.repeatedFramesValue=Number(report.androidRepeated)||0;session.capturePaused=report.capturePaused===true;
      session.screenFpsValue=Number(report.screenSampleFps)||0;session.encodedFpsValue=Number(report.encodedFps)||0;
      session.previewFpsValue=Number(report.previewFps)||0;session.droppedFrames=Number(report.dropped)||0;
      if(connected){
        session.sequence=Number(report.captured)||session.sequence;
        const reportedWidth=Number(report.sourceWidth)||session.videoWidth;
        const reportedHeight=Number(report.sourceHeight)||session.videoHeight;
        if(reportedWidth>0&&reportedHeight>0){
          session.videoWidth=reportedWidth;session.videoHeight=reportedHeight;
          if(session===active)applyVideoOrientationLayout(reportedWidth,reportedHeight);
        }
        if(session.sequence>0){session.state='ready';session.error=null;clearTimeout(session.firstTimer);}
      }
      if(session===active)notify();
    }
    streamPublisher?.onStatus?.(report);
  }
  function startStreamEngine({display, fps, destination, onStatus, sessionSettings, source='android'}){
    const runtime=process.env.XDG_RUNTIME_DIR;
    const uid=typeof process.getuid==='function'?process.getuid():0;
    const inputPath=path.join(typeof runtime==='string'&&path.isAbsolute(runtime)?runtime:'/tmp',`tms-android-stream-${uid}-${crypto.randomBytes(4).toString('hex')}.sock`);
    const env=mediaRuntimeEnv();
    env.TMS_ANDROID_INPUT_SOCKET=inputPath;
    env.TMS_KMS_OVERLAY_SOCKET_TAKEOVER='1';
    env.TMS_SOURCE_MODE=source;
    const child=spawnFn(mediaEnginePath,['--android-run',display,String(fps),String(sessionSettings.x),String(sessionSettings.y),String(sessionSettings.width),String(sessionSettings.height)],{stdio:['ignore','pipe','pipe','pipe'],env});
    const engine={child,inputPath,stopping:false,error:'',stderrTail:'',lastReport:null,ready:false,source};
    streamEngine=engine;streamPublisher={engine,onStatus,source};
    if(destination)child.stdout.pipe(destination,{end:false});
    else child.stdout?.resume();
    let pending='',stderrText='';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data',chunk=>{stderrText=(stderrText+chunk).slice(-4000);logger?.debug('Android DRM/KMS media engine',{message:String(chunk).trim().slice(-400)});});
    child.stdio?.[3]?.setEncoding('utf8');
    child.stdio?.[3]?.on('data',chunk=>{
      if(engine.stopping)return;
      pending+=chunk;if(pending.length>16384)pending=pending.slice(-8192);
      let newline;
      while((newline=pending.indexOf('\n'))>=0){
        const line=pending.slice(0,newline);pending=pending.slice(newline+1);
        try{
          const report=JSON.parse(line);if(report?.type!=='media')continue;
          handleStreamReport(engine,report);
        }catch(cause){logger?.warn('invalid Android media status event',{message:cause.message});}
      }
    });
    const failed=(message)=>{
      if(engine.stopping||streamEngine!==engine)return;
      engine.error=message||stderrText.trim()||'Native Android media engine stopped';
      const session=active;
      if(session&&session.mode==='stream'&&!session.stopping)fail(session,engine.error);
      else notify();
    };
    child.on('error',cause=>failed(cause.message));
    child.once('close',(code,signal)=>{if(engine.stopping)return;failed(stderrText.trim()||`Native Android media engine exited (${code??signal??'unknown'})`);});
    return engine;
  }
  async function launchSession({mode,fps,destination,onStatus,request,sessionSettings,engine=null}){
    const session={
      mode,fps,destination,onStatus,state:'connecting',error:null,failed:false,stopping:false,
      displayId,serial:sessionSettings.serial,ownsDecoder:mode!=='stream',engine,
      server:null,decoder:null,audioForwarder:null,videoSocket:null,videoInput:null,port:null,remote:null,retry:null,firstTimer:null,
      videoWidth:0,videoHeight:0,sequence:0,measuredFps:0,sourceFpsValue:0,decodeFpsValue:0,
      repeatedFramesValue:0,capturePaused:false,screenFpsValue:0,encodedFpsValue:0,previewFpsValue:0,droppedFrames:0,
    };
    active=session;
    try{
      const found=await devices();if(request!==startRequest)return status();
      if(!sessionSettings.serial&&found.filter(d=>d.state==='device').length>1)throw new Error('Select the Android device to capture');
      const device=sessionSettings.serial?found.find(d=>d.serial===sessionSettings.serial):found.find(d=>d.state==='device');
      if(!device)throw new Error('Connect an Android device with USB debugging enabled, then refresh devices');
      if(device.state!=='device')throw new Error('Authorize USB debugging on the Android device first');
      settings.serial=device.serial;session.serial=device.serial;persist();
      await command(['-s',device.serial,'shell','input','keyevent','KEYCODE_WAKEUP']).catch(()=>{});
      if(request!==startRequest)return status();
      const scid=crypto.randomBytes(4).readUInt32BE()&0x7fffffff;
      const id=scid.toString(16).padStart(8,'0');const remote=`/data/local/tmp/tms-scrcpy-${id}.jar`;
      session.remote=remote;
      await command(['-s',device.serial,'push',serverFile,remote]);
      if(request!==startRequest){command(['-s',device.serial,'shell','rm','-f',remote]).catch(()=>{});return status();}
      const forwarded=await command(['-s',sessionSettings.serial,'forward','tcp:0',`localabstract:scrcpy_${id}`]);
      const assigned=Number(String(forwarded.stdout).trim());if(!Number.isInteger(assigned)||assigned<1||assigned>65535)throw new Error('ADB did not allocate a video port');
      if(request!==startRequest){command(['-s',device.serial,'forward','--remove',`tcp:${assigned}`]).catch(()=>{});return status();}
      session.port=assigned;
      const server=spawnFn(adb,serverArgs({serial:sessionSettings.serial,remote,scid:id,bitrate:sessionSettings.bitrate,fps:targetFps,version:version()}),{stdio:['ignore','pipe','pipe']});
      session.server=server;
      let tail='';
      const log=chunk=>{tail=(tail+String(chunk)).slice(-6000);};server.stdout.on('data',log);server.stderr.on('data',log);
      const lost=(message)=>mode==='stream'?disconnectSession(session,message):fail(session,message);
      server.on('error',cause=>lost(cause.message));
      server.once('close',()=>lost(tail.trim().split('\n').slice(-5).join('\n')||'Android screen disconnected'));
      const audioForwarder=spawnFn(scrcpyClient,['--serial',sessionSettings.serial,'--no-video','--no-control','--audio-source=output'],{stdio:['ignore','ignore','pipe'],env:{...process.env,PATH:`${path.dirname(scrcpyClient)}:${process.env.PATH||''}`}});
      session.audioForwarder=audioForwarder;
      let audioTail='';
      audioForwarder.stderr.on('data',chunk=>{audioTail=(audioTail+String(chunk)).slice(-2000);logger?.debug('scrcpy audio',{message:String(chunk).trim().slice(-400)});});
      audioForwarder.on('error',cause=>{logger?.warn('Android audio playback failed',{message:cause.message});if(session.audioForwarder===audioForwarder)session.audioForwarder=null;});
      audioForwarder.once('close',(code,signal)=>{if(session.audioForwarder===audioForwarder){session.audioForwarder=null;if(code!==0)logger?.warn('Android audio forwarding stopped',{code,signal,message:audioTail.trim().split('\n').slice(-5).join('\n')||undefined});}});
      session.firstTimer=setTimeout(()=>{
        logger?.warn('Android screen capture timed out',{message:tail.trim().split('\n').slice(-5).join('\n')||undefined});
        lost('No Android video received. The device may not support this bitrate; select a lower bitrate and reconnect.');
      },20000);
      let native=null,sink=null;
      if(mode==='stream'){
        if(!engine)throw new Error('Android streaming engine is unavailable');
        session.decoder=engine.child;
        let mediaError='';
        try{session.videoInput=await connectStreamInput(engine,session);}
        catch(cause){throw new Error(`Android streaming input unavailable: ${cause.message}`);}
        if(request!==startRequest){disconnectSession(session,'Android connection was replaced');return status();}
        const input=session.videoInput;
        input.on?.('error',cause=>disconnectSession(session,`Android stream input failed: ${cause.message}`));
        input.on?.('close',()=>{if(!session.stopping)disconnectSession(session,'Android stream input closed');});
        sink=input;
      }else{
        const env=mediaRuntimeEnv();
        const decoder=spawnFn(mediaEnginePath,['--android-preview',session.displayId,String(targetFps),String(sessionSettings.x),String(sessionSettings.y),String(sessionSettings.width),String(sessionSettings.height)],{stdio:['pipe','ignore','pipe','pipe'],env});
        session.decoder=decoder;native=decoder;sink=decoder.stdin;
        native.stdout?.resume();
        let mediaPending='',decodeError='';
        native.stderr?.setEncoding('utf8');
        native.stderr?.on('data',chunk=>{decodeError=(decodeError+chunk).slice(-4000);logger?.debug('Android DRM/KMS media engine',{message:String(chunk).trim().slice(-400)});});
        native.stdio?.[3]?.setEncoding('utf8');
        native.stdio?.[3]?.on('data',chunk=>{
          if(session.stopping)return;
          mediaPending+=chunk;if(mediaPending.length>16384)mediaPending=mediaPending.slice(-8192);
          let newline;
          while((newline=mediaPending.indexOf('\n'))>=0){
            const line=mediaPending.slice(0,newline);mediaPending=mediaPending.slice(newline+1);
            try{
              const report=JSON.parse(line);if(report?.type!=='media')continue;
              session.sequence=Number(report.captured)||0;
              const reportedWidth=Number(report.sourceWidth)||session.videoWidth;
              const reportedHeight=Number(report.sourceHeight)||session.videoHeight;
              if(reportedWidth>0&&reportedHeight>0){
                session.videoWidth=reportedWidth;session.videoHeight=reportedHeight;
                if(session===active)applyVideoOrientationLayout(reportedWidth,reportedHeight);
              }
              session.measuredFps=Number(report.compositedFps)||0;session.sourceFpsValue=Number(report.sourceFps)||0;
              session.decodeFpsValue=Number(report.decodedFps)||0;session.repeatedFramesValue=Number(report.androidRepeated)||0;session.capturePaused=report.capturePaused===true;
              session.screenFpsValue=Number(report.screenSampleFps)||0;session.encodedFpsValue=Number(report.encodedFps)||0;
              session.previewFpsValue=Number(report.previewFps)||0;session.droppedFrames=Number(report.dropped)||0;
              if(session===active){
                onStatus?.(report);
                if(session.sequence>0){session.state='ready';session.error=null;clearTimeout(session.firstTimer);}
                notify();
                if(report.state==='failed')fail(session,decodeError.trim()||'Native Android H.264 decoder failed');
              }else if(report.state==='failed'){
                fail(session,decodeError.trim()||'Native Android H.264 decoder failed');
              }
            }catch(cause){logger?.warn('invalid Android media status event',{message:cause.message});}
          }
        });
        native.on('error',cause=>fail(session,cause.message));
        native.once('close',(code,signal)=>{
          if(session.stopping||session.failed)return;
          if(session.state!=='off')fail(session,decodeError.trim()||`Native Android media engine exited (${code??signal??'unknown'})`);
        });
      }
      let receivedVideo=false,connecting=false;
      const connectVideo=()=>{
        if(session.stopping||session.state==='off'||session.state==='error'||session.state==='disconnected'||connecting)return;
        connecting=true;
        const socket=connectFn({host:'127.0.0.1',port:assigned});session.videoSocket=socket;
        socket.on('data',chunk=>{
          if(session.stopping)return;
          receivedVideo=true;
          if(!sink||sink.destroyed){lost('Android video pipeline input closed');return;}
          if(!sink.write(chunk))socket.pause();
        });
        socket.once('connect',()=>{if(!session.stopping&&session.state==='connecting')session.state='connecting';});
        const retryConnection=()=>{
          if(session.stopping)return;
          if(session.videoSocket===socket)session.videoSocket=null;
          connecting=false;
          if(receivedVideo){if(session.state!=='off'&&session.state!=='error'&&session.state!=='disconnected')lost('Android video connection closed');return;}
          if(session.state==='off'||session.state==='error'||session.state==='disconnected')return;
          if(!session.retry)session.retry=setTimeout(()=>{session.retry=null;connectVideo();},100);
        };
        socket.once('error',cause=>{
          if(session.stopping)return;
          if(receivedVideo)lost(`scrcpy video connection failed: ${cause.message}`);
          else retryConnection();
        });
        socket.once('close',retryConnection);
      };
      connectVideo();
      sink?.on?.('error',()=>{if(!session.stopping)lost('Android media input closed');});
      sink?.on?.('drain',()=>{if(!session.stopping)session.videoSocket?.resume();});
    }catch(cause){
      if(mode==='stream')disconnectSession(session,cause.message);
      else fail(session,cause.message);
    }
    return status();
  }
  async function start(patch={},runOptions={}){
    if(updating)throw new ValidationError('scrcpy update is in progress');
    if(!protocolCompatible())throw new ValidationError(`System scrcpy ${version()} is incompatible with the TMS packet parser; supported protocol series is ${SCRCPY_VIDEO_PROTOCOL_SERIES}.x`);
    const {mode='preview',destination=null,onStatus=null,fps:runFps=targetFps}=runOptions;
    if(!['preview','stream'].includes(mode))throw new ValidationError('Android media mode must be preview or stream');
    if(!SUPPORTED_SCRCPY_FPS.includes(runFps))throw new ValidationError('Android capture FPS must be 30 or 60');
    if(!available)throw new ValidationError(`Bundled scrcpy tools are missing from ${systemScrcpyRoot}; reinstall TMS or use the Update scrcpy button`);
    const request=++startRequest;
    const {displayId:requestedDisplayId,...phonePatch}=patch;
    const next=normalizePhone(phonePatch,settings);
    const selectedDisplay=requestedDisplayId??await displayProvider?.();
    if(request!==startRequest)return status();
    if(typeof selectedDisplay!=='string'||!/^[0-9a-f]{16}$/.test(selectedDisplay))throw new ValidationError('No active DRM/KMS display is available for Android composition');
    if(!path.isAbsolute(mediaEnginePath))throw new ValidationError('Native DRM/KMS media engine path must be absolute');
    if(streamEngine){
      const previous=[active,standbyPreview].filter(Boolean);active=null;standbyPreview=null;
      await Promise.all(previous.map(cleanupSession));
      if(request!==startRequest)return status();
      targetFps=runFps;settings=next;displayId=selectedDisplay;persist();applyAndroidLayout(settings);
      return launchSession({mode:'stream',fps:runFps,destination:null,onStatus:streamPublisher?.onStatus,request,sessionSettings:{...settings},engine:streamEngine});
    }
    await stop(true);if(request!==startRequest)return status();
    targetFps=runFps;settings=next;displayId=selectedDisplay;persist();applyAndroidLayout(settings);
    return launchSession({mode,fps:runFps,destination,onStatus,request,sessionSettings:{...settings}});
  }
  async function startLivePublisher({source='android',fps=targetFps,destination,onStatus}={}){
    if(!destination||destination.destroyed)throw new ValidationError('Stream publisher destination is unavailable');
    if(!['screen','android'].includes(source))throw new ValidationError('Source must be screen or android');
    if(!SUPPORTED_SCRCPY_FPS.includes(fps))throw new ValidationError('Android capture FPS must be 30 or 60');
    if(source==='android'){
      if(!protocolCompatible())throw new ValidationError(`System scrcpy ${version()} is incompatible with the TMS packet parser; supported protocol series is ${SCRCPY_VIDEO_PROTOCOL_SERIES}.x`);
      if(!available)throw new ValidationError(`Bundled scrcpy tools are missing from ${systemScrcpyRoot}; reinstall TMS or use the Update scrcpy button`);
    }
    const selectedDisplay=displayId??await displayProvider?.();
    if(typeof selectedDisplay!=='string'||!/^[0-9a-f]{16}$/.test(selectedDisplay))throw new ValidationError('No active DRM/KMS display is available for live composition');
    if(!path.isAbsolute(mediaEnginePath))throw new ValidationError('Native DRM/KMS media engine path must be absolute');
    if(streamEngine)await stopAll();
    const request=++startRequest;
    const next=normalizePhone({...settings});
    const heldPreview=active&&active.mode==='preview'&&['ready','connecting'].includes(active.state)?active:null;
    const hadPreview=Boolean(heldPreview);
    if(heldPreview){
      if(standbyPreview&&standbyPreview!==heldPreview)await cleanupSession(standbyPreview);
      active=null;standbyPreview=heldPreview;
    }else{
      const sessions=[active,standbyPreview].filter(Boolean);active=null;standbyPreview=null;
      await Promise.all(sessions.map(cleanupSession));
    }
    if(request!==startRequest)return status();
    targetFps=fps;settings=next;displayId=selectedDisplay;persist();applyAndroidLayout(settings);
    const engine=startStreamEngine({display:selectedDisplay,fps,destination,onStatus,sessionSettings:{...settings},source});
    let streamSession=null;
    if(source==='android'){
      await launchSession({mode:'stream',fps,destination,onStatus,request,sessionSettings:{...settings},engine});
      streamSession=active;
    }
    const restorePreview=async()=>{
      if(streamSession&&active===streamSession)active=null;
      if(streamSession)await cleanupSession(streamSession);
      if(standbyPreview){const oldStandby=standbyPreview;standbyPreview=null;await cleanupSession(oldStandby);}
      await stopStreamEngine();
      if(hadPreview)await start({...settings,displayId:selectedDisplay},{mode:'preview',fps});
    };
    const deadline=Date.now()+20000;
    while(Date.now()<deadline){
      const ready=source==='screen'?Boolean(engine.ready):Boolean(streamSession&&active===streamSession&&streamSession.state==='ready');
      if(ready){
        if(standbyPreview){const oldStandby=standbyPreview;standbyPreview=null;await cleanupSession(oldStandby);}
        const handle={
          child:engine.child,inputPath:engine.inputPath,displayId:selectedDisplay,
          get source(){return streamPublisher?.source||source;},
          async setSource(nextSource){
            if(streamEngine!==engine)throw new Error('Live stream is not running');
            if(!['screen','android'].includes(nextSource))throw new ValidationError('Source must be screen or android');
            if(nextSource==='screen'){
              if(!streamPublisher)throw new Error('Live stream is not running');
              streamPublisher.source='screen';
              engine.source='screen';
              engine.child.kill('SIGUSR1');
              return status();
            }
            if(!streamPublisher)throw new Error('Live stream is not running');
            streamPublisher.source='android';
            engine.source='android';
            const attached=active&&active.mode==='stream'&&!active.stopping&&['ready','connecting'].includes(active.state);
            if(!attached){
              const attachRequest=++startRequest;
              const previous=[active,standbyPreview].filter(Boolean);active=null;standbyPreview=null;
              await Promise.all(previous.map(cleanupSession));
              if(attachRequest!==startRequest)return status();
              const attachSettings=normalizePhone({...settings});
              settings=attachSettings;displayId=selectedDisplay;persist();applyAndroidLayout(settings);
              await launchSession({mode:'stream',fps,destination:null,onStatus:streamPublisher.onStatus,request:attachRequest,sessionSettings:{...settings},engine});
              const readyDeadline=Date.now()+10000;
              while(Date.now()<readyDeadline){
                if(!active||['ready','disconnected','error','off'].includes(active.state))break;
                await new Promise(resolve=>setTimeout(resolve,50));
              }
            }
            engine.child.kill('SIGUSR2');
            return status();
          },
          stop:async({resumePreview=true}={})=>{
            if(streamEngine!==engine)return;
            const expectedRequest=startRequest+1;
            const sourceAtStop=streamPublisher?.source||source;
            await stopAll();
            if(startRequest!==expectedRequest)return;
            if(resumePreview&&sourceAtStop==='android')await start({...settings,displayId:selectedDisplay},{mode:'preview',fps});
          }
        };
        return handle;
      }
      if(source==='screen'){
        if(streamEngine!==engine||engine.error){
          const message=engine.error||streamEngine?.error||'Native DRM/KMS media engine stopped before producing a frame';
          await restorePreview();
          throw new Error(message);
        }
      }else if(!streamSession||active!==streamSession||streamSession.state==='error'||streamSession.state==='off'||streamSession.state==='disconnected'){
        const message=streamSession?.error||streamEngine?.error||'Android native media engine stopped before producing a frame';
        await restorePreview();
        throw new Error(message);
      }
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    await restorePreview();
    throw new Error('Live DRM/KMS media engine did not produce a frame within 20 seconds');
  }
  async function startPublisher(options={}){
    return startLivePublisher({...options,source:'android'});
  }
  return{status,devices,start,stop,startPublisher,startLivePublisher,async setFps(fps){if(!SUPPORTED_SCRCPY_FPS.includes(fps))throw new ValidationError('Android capture FPS must be 30 or 60');if(streamEngine||active?.mode==='stream')throw new ValidationError('Stop streaming before changing Android capture FPS');if(targetFps===fps)return status();targetFps=fps;if(active&&['ready','connecting'].includes(active.state))return start({...settings,displayId});return status();},async update(){if(updating||streamEngine||['ready','connecting'].includes(active?.state))throw new ValidationError('Disconnect Android before updating scrcpy');updating=true;try{return await updateScrcpy({root:systemScrcpyRoot,currentVersion:version(),supportedProtocolSeries:SCRCPY_VIDEO_PROTOCOL_SERIES});}catch(error){throw new ValidationError(error.message);}finally{updating=false;}},frame:()=>null,subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);},async configure(patch){const previous=settings;settings=normalizePhone(patch,settings);if(['x','y','width','height'].some(k=>k in patch))rememberCurrentOrientationLayout();persist();applyAndroidLayout(settings);const mustRestart=('serial'in patch&&patch.serial!==previous.serial)||('bitrate'in patch&&patch.bitrate!==previous.bitrate);if(mustRestart&&active&&['ready','connecting'].includes(active.state))return start({...settings,displayId});return status();}};
}
