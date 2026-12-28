import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createStreamManager } from '../../src/stream/session.js';
import { fakeSpawn } from '../helpers/fake-ffmpeg.js';

function setup() {
  const publisher = fakeSpawn();
  const liveChild = new EventEmitter();
  liveChild.exitCode = null;
  liveChild.signalCode = null;
  const desktopCalls = [];
  let desktopState = 'ready';
  const desktop = {
    status: () => ({ state: desktopState, hasFrame: desktopState === 'ready', displayId: '000000010000002a' }),
    async stop() { desktopCalls.push('stop'); desktopState = 'off'; },
    async start({ displayId, fps }) { desktopCalls.push({ start: displayId, fps }); desktopState = 'ready'; },
  };
  const liveCalls = [];
  const phone = {
    async startLivePublisher({ source, fps, destination, onStatus }) {
      liveCalls.push({ source, fps, destination });
      const handle = {
        child: liveChild,
        displayId: '000000010000002a',
        source,
        resumeFlags: [],
        stopped: false,
        async setSource(next) { liveCalls.push({ setSource: next }); handle.source = next; },
        async stop({ resumePreview = true } = {}) { handle.resumeFlags.push(resumePreview); liveCalls.push({ stop: resumePreview }); handle.stopped = true; },
      };
      onStatus({ type: 'media', state: 'running', captured: 1, compositedFps: 60, encodedFps: 60 });
      return handle;
    },
  };
  const manager = createStreamManager({
    ffmpegPath: '/usr/bin/ffmpeg',
    encoder: 'h264_vaapi',
    readSettings: () => ({ rtmpUrl: 'rtmp://example.invalid/live/test', quality: '1080p60' }),
    logger: { info() {}, warn() {}, error() {} },
    spawnFn: publisher.spawnFn,
    videoSources: { desktop, phone },
  });
  return { manager, publisher, liveCalls, liveChild, desktopCalls, desktop };
}

test('live stream switches source on one unified engine and resumes the matching preview on stop', async () => {
  const a = setup();
  const started = await a.manager.start({ source: 'screen', audio: false });
  assert.equal(started.state, 'live');
  assert.equal(started.source, 'screen');
  assert.equal(a.liveCalls[0].source, 'screen');
  assert.equal(a.liveCalls[0].destination, a.publisher.spawned[0].child.stdin);
  assert.deepEqual(a.desktopCalls, ['stop'], 'desktop preview hands off after the live engine is ready');
  const switched = await a.manager.setSource('android');
  assert.equal(switched.source, 'android');
  assert.deepEqual(a.liveCalls.find(c => c.setSource), { setSource: 'android' });
  // Ending on Android resumes the phone preview, not the desktop preview.
  await a.manager.stop();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(a.desktopCalls, ['stop']);
  assert.deepEqual(a.liveCalls.at(-1), { stop: true });
});

test('switching Android back to screen and stopping resumes the screen preview', async () => {
  const b = setup();
  await b.manager.start({ source: 'screen', audio: false });
  await b.manager.setSource('android');
  const back = await b.manager.setSource('screen');
  assert.equal(back.source, 'screen');
  await b.manager.stop();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(b.desktopCalls, ['stop', { start: '000000010000002a', fps: 60 }]);
});

test('source switch is rejected when no stream is running or the engine cannot switch', async () => {
  const c = setup();
  await assert.rejects(c.manager.setSource('android'), /No stream is running/);
  const plain = createStreamManager({
    ffmpegPath: '/usr/bin/ffmpeg', encoder: 'h264_vaapi',
    readSettings: () => ({ rtmpUrl: 'rtmp://example.invalid/live/x', quality: '1080p60' }),
    logger: { info() {}, warn() {}, error() {} }, spawnFn: fakeSpawn().spawnFn,
    videoSources: { desktop: { startPublisher: async () => ({ child: new EventEmitter(), stop: async () => {} }) } },
  });
  await plain.start({ audio: false });
  await assert.rejects(plain.setSource('android'), /Live source switching is unavailable/);
  await plain.shutdown();
});
