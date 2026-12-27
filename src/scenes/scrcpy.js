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
const DEFAULTS = { serial: '', bitrate: DEFAULT_SCRCPY_BITRATE, x: 20, y: 20, width: 360, height: 640 };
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

export function normalizePhone(value, current = DEFAULTS) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('Android scene settings must be an object');
  for (const key of Object.keys(value)) if (!(key in DEFAULTS)) throw new ValidationError(`Unknown Android scene setting: ${key}`);
  const next = { ...DEFAULTS, ...current, ...value };
  // Old settings persisted a practically unbounded bitrate that many Android
  // hardware encoders reject. Clamp it during migration to a supported ceiling.
  if (next.bitrate > MAX_SCRCPY_BITRATE) next.bitrate = DEFAULT_SCRCPY_BITRATE;
  if (typeof next.serial !== 'string' || next.serial.length > 256 || /[\s\x00-\x1f]/.test(next.serial)) throw new ValidationError('Invalid Android device serial');
  for (const [key,min,max] of [['bitrate',1,MAX_SCRCPY_BITRATE],['x',0,3840],['y',0,2160],['width',32,3840],['height',32,2160]]) if (!Number.isInteger(next[key]) || next[key] < min || next[key] > max) throw new ValidationError(`Android scene ${key} must be ${min}–${max}`);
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
  return ['-s',serial,'shell',`CLASSPATH=${remote}`,'app_process','/','com.genymobile.scrcpy.Server',version,`scid=${scid}`,'log_level=info','tunnel_forward=true','audio=false','control=false','clipboard_autosync=false','power_on=false','cleanup=true','video_codec=h264',`video_bit_rate=${bitrate}`,`max_fps=${fps}`,'video_codec_options=i-frame-interval=1'];
}
export function createPhoneManager({dataDir,mediaEnginePath=fileURLToPath(new URL('../../tools/tms-kms-media',import.meta.url)),displayProvider=null,systemScrcpyRoot=resolveScrcpyRoot(),runner=execute,spawnFn=spawn,connectFn=net.createConnection,logger=null,initialFps=SCRCPY_MAX_FPS}={}){
  const file=dataDir?path.join(dataDir,'android-scene.json'):null;
  let settings={...DEFAULTS};try{if(file&&fs.existsSync(file)){const saved=JSON.parse(fs.readFileSync(file,'utf8'));if(saved.bitrate===12000000)saved.bitrate=DEFAULT_SCRCPY_BITRATE;settings=normalizePhone(saved);}}catch{}
  const adb=path.join(systemScrcpyRoot,'adb'),serverFile=path.join(systemScrcpyRoot,'scrcpy-server'),scrcpyClient=path.join(systemScrcpyRoot,'scrcpy');
  const available=fs.existsSync(adb)&&fs.existsSync(serverFile)&&fs.existsSync(scrcpyClient);
  let updating=false;
  let targetFps=SUPPORTED_SCRCPY_FPS.includes(initialFps)?initialFps:SCRCPY_MAX_FPS;
  const version=()=>{try{return JSON.parse(fs.readFileSync(path.join(systemScrcpyRoot,'version.json'),'utf8')).version||SCRCPY_VERSION;}catch{return SCRCPY_VERSION;}};
  const protocolCompatible=()=>/^\d+\.\d+(?:\.\d+)?$/.test(version())&&version().split('.')[0]===SCRCPY_VIDEO_PROTOCOL_SERIES;
  let state='off',error=null,generation=0,server=null,decoder=null,audioForwarder=null,videoSocket=null,port=null,remote=null,retry=null,firstTimer=null;
  let activeSerial=null,displayId=null;
  let startRequest=0,activeMode=null;
  let videoWidth=0,videoHeight=0,sequence=0,measuredFps=0,sourceFpsValue=0;
  let decodeFpsValue=0,repeatedFramesValue=0,capturePaused=false;
  let screenFpsValue=0,encodedFpsValue=0,previewFpsValue=0,droppedFrames=0;
  const listeners=new Set();
  const status=()=>({...settings,state,error,available,updating,version:version(),displayId,backend:'drm-kms-gpu',videoWidth,videoHeight,sequence,hasFrame:sequence>0,requestedFps:targetFps,screenFps:screenFpsValue,androidFps:sourceFpsValue,fps:measuredFps,decodeFps:decodeFpsValue,compositedFps:measuredFps,sourceFps:sourceFpsValue,encodedFps:encodedFpsValue,previewFps:previewFpsValue,droppedFrames,repeatedFrames:repeatedFramesValue,capturePaused,control:false,audioForwarding:Boolean(audioForwarder)});
  const persist=()=>{if(file){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(settings),{mode:0o600});fs.renameSync(file+'.tmp',file);}};
  const command=(args)=>runner(adb,args,{timeout:15000,maxBuffer:2*1024*1024});
  async function devices(){
    if(!available)return[];
    const {stdout}=await command(['devices','-l']);return parseDevices(stdout);
  }
  async function stop(preserveStartRequest=false){
    if(!preserveStartRequest)startRequest++;
    const stopGeneration=++generation;clearTimeout(retry);clearTimeout(firstTimer);retry=firstTimer=null;
    const oldServer=server,oldDecoder=decoder,oldAudioForwarder=audioForwarder,oldSocket=videoSocket,oldPort=port,oldSerial=activeSerial??settings.serial,oldRemote=remote;
    server=decoder=audioForwarder=videoSocket=port=remote=null;activeSerial=null;activeMode=null;sequence=0;videoWidth=videoHeight=0;measuredFps=sourceFpsValue=screenFpsValue=encodedFpsValue=previewFpsValue=droppedFrames=0;decodeFpsValue=repeatedFramesValue=0;capturePaused=false;state='off';error=null;
    oldSocket?.destroy();
    oldDecoder?.stdin?.end();
    async function terminate(child,graceMs){
      if(!child||child.exitCode!==null||child.signalCode!==null)return;
      await new Promise(resolve=>{
        let settled=false;
        const finish=()=>{if(settled)return;settled=true;clearTimeout(timer);resolve();};
        const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');finish();},graceMs);
        timer.unref?.();child.once('close',finish);
        if(child!==oldDecoder)child.kill('SIGTERM');
      });
    }
    await Promise.all([terminate(oldDecoder,2000),terminate(oldServer,1200),terminate(oldAudioForwarder,1200)]);
    await Promise.all([
      oldPort?command(['-s',oldSerial,'forward','--remove',`tcp:${oldPort}`]).catch(()=>{}):Promise.resolve(),
      oldRemote?command(['-s',oldSerial,'shell','rm','-f',oldRemote]).catch(()=>{}):Promise.resolve(),
    ]);
    if(generation===stopGeneration){for(const listener of listeners)listener(null);listeners.clear();}
    return status();
  }
  function fail(message,own){if(own!==generation)return;stop();state='error';error=message;}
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
    await stop(true);if(request!==startRequest)return status();
    targetFps=runFps;activeMode=mode;settings=next;displayId=selectedDisplay;persist();applyAndroidLayout(settings);
    const own=generation;state='connecting';measuredFps=sourceFpsValue=screenFpsValue=encodedFpsValue=previewFpsValue=droppedFrames=0;decodeFpsValue=repeatedFramesValue=0;capturePaused=false;
    try{
      const found=await devices();if(own!==generation)return status();
      if(!settings.serial&&found.filter(d=>d.state==='device').length>1)throw new Error('Select the Android device to capture');
      const device=settings.serial?found.find(d=>d.serial===settings.serial):found.find(d=>d.state==='device');
      if(!device)throw new Error('Connect an Android device with USB debugging enabled, then refresh devices');
      if(device.state!=='device')throw new Error('Authorize USB debugging on the Android device first');
      settings.serial=device.serial;activeSerial=device.serial;persist();
      // A sleeping Android display produces no encoder frames. Wake it before
      // connecting so scrcpy can immediately deliver the live screen.
      await command(['-s',device.serial,'shell','input','keyevent','KEYCODE_WAKEUP']).catch(()=>{});
      const scid=crypto.randomBytes(4).readUInt32BE()&0x7fffffff;
      const id=scid.toString(16).padStart(8,'0');remote=`/data/local/tmp/tms-scrcpy-${id}.jar`;
      const ownRemote=remote;
      await command(['-s',device.serial,'push',serverFile,ownRemote]);
      if(own!==generation){command(['-s',device.serial,'shell','rm','-f',ownRemote]).catch(()=>{});return status();}
      const forwarded=await command(['-s',settings.serial,'forward','tcp:0',`localabstract:scrcpy_${id}`]);
      const assigned=Number(String(forwarded.stdout).trim());if(!Number.isInteger(assigned)||assigned<1||assigned>65535)throw new Error('ADB did not allocate a video port');
      if(own!==generation){command(['-s',device.serial,'forward','--remove',`tcp:${assigned}`]).catch(()=>{});return status();}
      port=assigned;
      server=spawnFn(adb,serverArgs({serial:settings.serial,remote,scid:id,bitrate:settings.bitrate,fps:targetFps,version:version()}),{stdio:['ignore','pipe','pipe']});
      let tail='';
      const log=chunk=>{tail=(tail+String(chunk)).slice(-6000);};server.stdout.on('data',log);server.stderr.on('data',log);
      server.on('error',cause=>fail(cause.message,own));
      server.once('close',()=>fail(tail.trim().split('\n').slice(-5).join('\n')||'Android screen disconnected',own));
      // Let scrcpy play Android output audio to the system sink. TMS captures
      // that sink's monitor source through its native audio service.
      audioForwarder=spawnFn(scrcpyClient,['--serial',settings.serial,'--no-video','--no-control','--audio-source=output'],{stdio:['ignore','ignore','pipe'],env:{...process.env,PATH:`${path.dirname(scrcpyClient)}:${process.env.PATH||''}`}});
      let audioTail='';
      audioForwarder.stderr.on('data',chunk=>{audioTail=(audioTail+String(chunk)).slice(-2000);logger?.debug('scrcpy audio',{message:String(chunk).trim().slice(-400)});});
      audioForwarder.on('error',cause=>{logger?.warn('Android audio playback failed',{message:cause.message});if(own===generation)audioForwarder=null;});
      audioForwarder.once('close',(code,signal)=>{if(own===generation){audioForwarder=null;if(code!==0)logger?.warn('Android audio forwarding stopped',{code,signal,message:audioTail.trim().split('\n').slice(-5).join('\n')||undefined});}});
      firstTimer=setTimeout(()=>{
        logger?.warn('Android screen capture timed out',{message:tail.trim().split('\n').slice(-5).join('\n')||undefined});
        fail('No Android video received. The device may not support this bitrate; select a lower bitrate and reconnect.',own);
      },20000);
      const env=mediaRuntimeEnv();
      decoder=spawnFn(mediaEnginePath,[mode==='stream'?'--android-run':'--android-preview',displayId,String(targetFps),String(settings.x),String(settings.y),String(settings.width),String(settings.height)],{stdio:['pipe',mode==='stream'?'pipe':'ignore','pipe','pipe'],env});
      const native=decoder;let mediaPending='',decodeError='';
      if(destination&&mode==='stream')native.stdout.pipe(destination,{end:false});
      else native.stdout?.resume();
      native.stderr?.setEncoding('utf8');
      native.stderr?.on('data',chunk=>{decodeError=(decodeError+chunk).slice(-4000);logger?.debug('Android DRM/KMS media engine',{message:String(chunk).trim().slice(-400)});});
      native.stdio?.[3]?.setEncoding('utf8');
      native.stdio?.[3]?.on('data',chunk=>{
        if(own!==generation)return;
        mediaPending+=chunk;if(mediaPending.length>16384)mediaPending=mediaPending.slice(-8192);
        let newline;
        while((newline=mediaPending.indexOf('\n'))>=0){
          const line=mediaPending.slice(0,newline);mediaPending=mediaPending.slice(newline+1);
          try{
            const report=JSON.parse(line);if(report?.type!=='media')continue;
            sequence=Number(report.captured)||0;
            const reportedWidth=Number(report.sourceWidth)||videoWidth;
            const reportedHeight=Number(report.sourceHeight)||videoHeight;
            if(reportedWidth>0&&reportedHeight>0){
              videoWidth=reportedWidth;videoHeight=reportedHeight;
              const layoutAspect=settings.width/settings.height;
              const videoAspect=videoWidth/videoHeight;
              if(Math.abs(layoutAspect-videoAspect)>0.01){
                const fitted=autoFitAndroidLayout(settings,videoWidth,videoHeight);
                if(fitted.x!==settings.x||fitted.y!==settings.y||fitted.width!==settings.width||fitted.height!==settings.height){
                  settings=fitted;persist();applyAndroidLayout(settings);
                }
              }
            }
            measuredFps=Number(report.compositedFps)||0;sourceFpsValue=Number(report.sourceFps)||0;
            decodeFpsValue=Number(report.decodedFps)||0;repeatedFramesValue=Number(report.androidRepeated)||0;capturePaused=report.capturePaused===true;
            screenFpsValue=Number(report.screenSampleFps)||0;encodedFpsValue=Number(report.encodedFps)||0;
            previewFpsValue=Number(report.previewFps)||0;droppedFrames=Number(report.dropped)||0;
            onStatus?.(report);
            if(sequence>0){state='ready';error=null;clearTimeout(firstTimer);}
            for(const listener of listeners)listener(status());
            if(report.state==='failed')fail(decodeError.trim()||'Native Android H.264 decoder failed',own);
          }catch(cause){logger?.warn('invalid Android media status event',{message:cause.message});}
        }
      });
      native.on('error',cause=>fail(cause.message,own));
      native.once('close',(code,signal)=>{
        if(own!==generation)return;
        if(state!=='off')fail(decodeError.trim()||`Native Android media engine exited (${code??signal??'unknown'})`,own);
      });
      let receivedVideo=false, connecting=false;
      const connectVideo=()=>{
        if(own!==generation||state==='off'||state==='error'||connecting)return;
        connecting=true;
        const socket=connectFn({host:'127.0.0.1',port:assigned});videoSocket=socket;
        socket.on('data',chunk=>{
          if(own!==generation)return;
          receivedVideo=true;
          if(!native.stdin||native.stdin.destroyed){fail('Native Android media input closed',own);return;}
          if(!native.stdin.write(chunk))socket.pause();
        });
        socket.once('connect',()=>{if(own===generation)state='connecting';});
        const retryConnection=()=>{
          if(own!==generation)return;
          if(videoSocket===socket)videoSocket=null;
          connecting=false;
          if(receivedVideo){if(state!=='off'&&state!=='error')fail('Android video connection closed',own);return;}
          if(state==='off'||state==='error')return;
          // adb forward accepts the TCP socket before scrcpy-server is
          // listening on the device and closes it immediately. Retry until
          // the real server connection carries video bytes.
          if(!retry)retry=setTimeout(()=>{retry=null;connectVideo();},100);
        };
        socket.once('error',cause=>{
          if(own!==generation)return;
          if(receivedVideo)fail(`scrcpy video connection failed: ${cause.message}`,own);
          else retryConnection();
        });
        socket.once('close',retryConnection);
      };
      connectVideo();
      native.stdin?.on('error',()=>{if(own===generation)fail('Native Android media input closed',own);});
      native.stdin?.on('drain',()=>{if(own===generation)videoSocket?.resume();});
    }catch(cause){if(own===generation)fail(cause.message,own);}
    return status();
  }
  async function startPublisher({fps=targetFps,destination,onStatus}={}){
    if(!destination||destination.destroyed)throw new ValidationError('Android H.264 publisher destination is unavailable');
    const selectedDisplay=displayId??await displayProvider?.();
    await start({...settings,displayId:selectedDisplay},{mode:'stream',fps,destination,onStatus});
    const streamChild=decoder;
    const deadline=Date.now()+20000;
    while(Date.now()<deadline){
      if(state==='ready'&&decoder===streamChild)return{child:streamChild,stop:async({resumePreview=true}={})=>{
        if(decoder!==streamChild)return;
        const stopGeneration=generation+1;
        await stop();
        if(generation!==stopGeneration)return;
        if(resumePreview)await start({...settings,displayId:selectedDisplay},{mode:'preview',fps});
      }};
      if(state==='error'||state==='off')throw new Error(error||'Android native media engine stopped before producing a frame');
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    stop();
    throw new Error('Android VA-API media engine did not produce a frame within 20 seconds');
  }
  return{status,devices,start,stop,startPublisher,async setFps(fps){if(!SUPPORTED_SCRCPY_FPS.includes(fps))throw new ValidationError('Android capture FPS must be 30 or 60');if(activeMode==='stream')throw new ValidationError('Stop streaming before changing Android capture FPS');if(targetFps===fps)return status();targetFps=fps;if(state==='ready'||state==='connecting')return start({...settings,displayId});return status();},async update(){if(updating||state==='ready'||state==='connecting')throw new ValidationError('Disconnect Android before updating scrcpy');updating=true;try{return await updateScrcpy({root:systemScrcpyRoot,currentVersion:version(),supportedProtocolSeries:SCRCPY_VIDEO_PROTOCOL_SERIES});}catch(error){throw new ValidationError(error.message);}finally{updating=false;}},frame:()=>null,subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);},async configure(patch){const previous=settings;settings=normalizePhone(patch,settings);persist();applyAndroidLayout(settings);const mustRestart=('serial'in patch&&patch.serial!==previous.serial)||('bitrate'in patch&&patch.bitrate!==previous.bitrate);if(mustRestart&&(state==='ready'||state==='connecting'))return start({...settings,displayId});return status();}};
}
