/*
 * Playback engine for uploaded films. The film is an HTML5 <video> drawn onto the
 * curved 3D screen (a texture), and its sound goes through Web Audio:
 *   film stereo -> virtual 5.1 speakers (HRTF or equal-power panners) -> 5-band EQ -> limiter.
 */

function makePanner(ctx, pos, model) {
  const panner = ctx.createPanner();
  panner.panningModel = model;
  panner.distanceModel = 'inverse';
  panner.refDistance = 9;
  panner.rolloffFactor = 0.35;
  panner.maxDistance = 90;
  setPosition(panner, pos.x, pos.y, pos.z);
  return panner;
}

function setPosition(node, x, y, z) {
  if (node.positionX) {
    node.positionX.value = x;
    node.positionY.value = y;
    node.positionZ.value = z;
  } else {
    node.setPosition(x, y, z);
  }
}

export const EQ_BANDS = [
  { freq: 100, type: 'lowshelf', label: '100 Hz' },
  { freq: 300, type: 'peaking', label: '300 Hz' },
  { freq: 1000, type: 'peaking', label: '1 kHz' },
  { freq: 3000, type: 'peaking', label: '3 kHz' },
  { freq: 8000, type: 'highshelf', label: '8 kHz' },
];

export class Player {
  /**
   * @param {object} options
   * @param {HTMLElement} options.host  Element that holds the hidden <video> (the 3D overlay root).
   * @param {object} options.callbacks  onTime, onDuration, onState, onError, onHint
   */
  constructor({ host, callbacks = {} }) {
    this.host = host;
    this.cb = callbacks;
    this.mode = null; // 'texture' once the film is loaded
    this.aspect = 16 / 9;
    this.volume = 1;
    this.muted = false;
    this.distance = 1;
    this.spatial = null;
    this.soundMode = 'headphones'; // 'headphones' (HRTF) or 'speakers' (equal-power)
    this.eqValues = EQ_BANDS.map(() => 0);
    this.pending = null;

    const video = document.createElement('video');
    video.className = 'vc-video';
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.preload = 'auto';
    video.addEventListener('timeupdate', () => this.cb.onTime?.(video.currentTime));
    video.addEventListener('durationchange', () => this.cb.onDuration?.(video.duration));
    video.addEventListener('play', () => this.cb.onState?.('playing'));
    video.addEventListener('playing', () => this.cb.onState?.('playing'));
    video.addEventListener('pause', () => {
      if (!video.ended) this.cb.onState?.('paused');
    });
    video.addEventListener('waiting', () => this.cb.onState?.('buffering'));
    video.addEventListener('ended', () => this.cb.onState?.('ended'));
    this.video = video;
    this.host.appendChild(video);
  }

  /** Loads an uploaded film. Resolves with { mode, aspect } once the picture size is known. */
  load(url) {
    this.unload();
    if (!url) return Promise.reject(new Error('This film has no video file.'));
    return new Promise((resolve, reject) => {
      const video = this.video;
      const cleanup = () => {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('error', onError);
        this.pending = null;
      };
      const onMeta = () => {
        cleanup();
        this.mode = 'texture';
        this.aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
        this.cb.onDuration?.(video.duration);
        resolve({ mode: this.mode, aspect: this.aspect });
      };
      const onError = () => {
        cleanup();
        reject(new Error('The browser could not play this film. Re-upload it as MP4 (H.264) or WebM.'));
      };
      this.pending = { reject: (err) => { cleanup(); reject(err); } };
      video.addEventListener('loadedmetadata', onMeta);
      video.addEventListener('error', onError);
      video.crossOrigin = null;
      video.src = url;
      video.load();
    });
  }

  get currentTime() {
    return this.video.currentTime || 0;
  }

  get duration() {
    return this.video.duration || 0;
  }

  play() {
    const promise = this.video.play();
    if (promise && promise.catch) {
      promise.catch((err) => {
        if (err && err.name === 'NotAllowedError') this.cb.onHint?.('Tap the screen to start the film.');
      });
    }
  }

  pause() {
    this.video.pause();
  }

  seek(seconds) {
    const max = this.duration || seconds;
    this.video.currentTime = Math.max(0, Math.min(seconds, max));
  }

  setVolume(level) {
    this.volume = Math.max(0, Math.min(1, level));
    this.applyVolume();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this.applyVolume();
  }

  /** 0..1 factor from the seat's distance to the screen. */
  setDistance(factor) {
    this.distance = Math.max(0.3, Math.min(1, factor));
    this.applyVolume();
  }

  applyVolume() {
    if (this.spatial) {
      this.spatial.master.gain.value = this.muted ? 0 : this.volume * this.distance * 1.2;
      return;
    }
    this.video.volume = this.muted ? 0 : this.volume * this.distance;
    this.video.muted = this.muted;
  }

  /** Equaliser gains in decibels, one per band in EQ_BANDS (-12 to +12). */
  setEq(values) {
    this.eqValues = EQ_BANDS.map((_, i) => Math.max(-12, Math.min(12, Number(values?.[i]) || 0)));
    if (this.spatial) this.spatial.eq.forEach((filter, i) => { filter.gain.value = this.eqValues[i]; });
  }

  /** 'headphones' uses binaural HRTF (best on headphones); 'speakers' uses equal-power panning. */
  setSoundMode(mode) {
    this.soundMode = mode === 'speakers' ? 'speakers' : 'headphones';
    if (!this.spatial) return;
    const model = this.soundMode === 'speakers' ? 'equalpower' : 'HRTF';
    for (const panner of Object.values(this.spatial.panners)) panner.panningModel = model;
  }

  /**
   * Builds a virtual 5.1 layout around the room from the film's stereo track:
   *  - front left / right carry the main mix,
   *  - the centre speaker carries what both channels share (usually dialogue),
   *  - the side speakers carry what differs between the channels (ambience, effects),
   *  - a low-pass feed drives a subwoofer under the screen.
   * Each speaker is a Web Audio panner, so direction and distance follow the seat.
   * Call from a user gesture.
   */
  enableSpatial(ctx, anchors) {
    if (!ctx || this.spatial || this.mode !== 'texture') return false;
    try {
      const model = this.soundMode === 'speakers' ? 'equalpower' : 'HRTF';
      const source = ctx.createMediaElementSource(this.video);
      const toStereo = ctx.createGain();
      toStereo.channelCount = 2;
      toStereo.channelCountMode = 'explicit';
      toStereo.channelInterpretation = 'speakers';
      const split = ctx.createChannelSplitter(2);
      const master = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -10;
      limiter.ratio.value = 8;

      const gain = (value) => {
        const node = ctx.createGain();
        node.gain.value = value;
        return node;
      };
      const invL = gain(-1);
      const invR = gain(-1);
      const front = gain(0.85);
      const frontRight = gain(0.85);
      const centre = gain(0.6);
      const surroundL = gain(0.6);
      const surroundR = gain(0.6);
      const subFeed = gain(1.1);
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 120;
      const delayL = ctx.createDelay(0.2);
      const delayR = ctx.createDelay(0.2);
      delayL.delayTime.value = 0.02;
      delayR.delayTime.value = 0.02;

      source.connect(toStereo);
      toStereo.connect(split);
      split.connect(invL, 0);
      split.connect(invR, 1);
      split.connect(front, 0);
      split.connect(frontRight, 1);
      split.connect(centre, 0);
      split.connect(centre, 1);
      split.connect(surroundL, 0);
      invR.connect(surroundL);
      split.connect(surroundR, 1);
      invL.connect(surroundR);
      surroundL.connect(delayL);
      surroundR.connect(delayR);
      split.connect(lowpass, 0);
      split.connect(lowpass, 1);
      lowpass.connect(subFeed);

      const panners = {
        fl: makePanner(ctx, anchors.left, model),
        fr: makePanner(ctx, anchors.right, model),
        c: makePanner(ctx, anchors.center, model),
        sl: makePanner(ctx, anchors.surroundLeft, model),
        sr: makePanner(ctx, anchors.surroundRight, model),
        sub: makePanner(ctx, anchors.sub, model),
      };
      front.connect(panners.fl);
      frontRight.connect(panners.fr);
      centre.connect(panners.c);
      delayL.connect(panners.sl);
      delayR.connect(panners.sr);
      subFeed.connect(panners.sub);

      // equaliser: five peaking/shelving bands between the speakers and the limiter
      const eq = EQ_BANDS.map((band, i) => {
        const filter = ctx.createBiquadFilter();
        filter.type = band.type;
        filter.frequency.value = band.freq;
        if (band.type === 'peaking') filter.Q.value = 1.0;
        filter.gain.value = this.eqValues[i];
        return filter;
      });
      for (const p of Object.values(panners)) p.connect(master);
      master.connect(eq[0]);
      for (let i = 0; i < eq.length - 1; i += 1) eq[i].connect(eq[i + 1]);
      eq[eq.length - 1].connect(limiter);
      limiter.connect(ctx.destination);

      this.spatial = { ctx, source, master, limiter, panners, eq };
      this.applyVolume();
      return true;
    } catch (err) {
      console.warn('Virtual surround sound is unavailable; using plain audio.', err);
      this.spatial = null;
      return false;
    }
  }

  setAnchors(anchors) {
    if (!this.spatial) return;
    const p = this.spatial.panners;
    setPosition(p.fl, anchors.left.x, anchors.left.y, anchors.left.z);
    setPosition(p.fr, anchors.right.x, anchors.right.y, anchors.right.z);
    setPosition(p.c, anchors.center.x, anchors.center.y, anchors.center.z);
    setPosition(p.sl, anchors.surroundLeft.x, anchors.surroundLeft.y, anchors.surroundLeft.z);
    setPosition(p.sr, anchors.surroundRight.x, anchors.surroundRight.y, anchors.surroundRight.z);
    setPosition(p.sub, anchors.sub.x, anchors.sub.y, anchors.sub.z);
  }

  /** Moves the audio listener to the camera (the seat) every frame. */
  updateListener({ position, forward, up }) {
    if (!this.spatial) return;
    const listener = this.spatial.ctx.listener;
    if (listener.positionX) {
      listener.positionX.value = position.x;
      listener.positionY.value = position.y;
      listener.positionZ.value = position.z;
      listener.forwardX.value = forward.x;
      listener.forwardY.value = forward.y;
      listener.forwardZ.value = forward.z;
      listener.upX.value = up.x;
      listener.upY.value = up.y;
      listener.upZ.value = up.z;
    } else {
      listener.setPosition(position.x, position.y, position.z);
      listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    }
  }

  /** Average colour of the current frame (0..1 per channel) for the room light, or null. */
  sampleColor() {
    if (this.mode !== 'texture' || this.video.paused || this.video.readyState < 2) return null;
    if (!this.sampleCtx) {
      this.sampleCanvas = document.createElement('canvas');
      this.sampleCanvas.width = 8;
      this.sampleCanvas.height = 8;
      this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    try {
      this.sampleCtx.drawImage(this.video, 0, 0, 8, 8);
      const data = this.sampleCtx.getImageData(0, 0, 8, 8).data;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
      }
      const n = (data.length / 4) * 255;
      return { r: r / n, g: g / n, b: b / n };
    } catch {
      return null;
    }
  }

  /** Subtitle tracks for this film. Each viewer picks their own; the choice is not shared with the room. */
  setSubtitles(list) {
    this.video.querySelectorAll('track').forEach((track) => track.remove());
    this.subs = (list ?? []).map((item) => {
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.label = item.label;
      track.srclang = item.lang;
      track.src = item.url;
      track.dataset.id = item.id;
      this.video.appendChild(track);
      return track;
    });
    this.activeSub = null;
  }

  setSubtitle(id) {
    this.activeSub = id || null;
    for (const track of this.subs ?? []) track.track.mode = track.dataset.id === this.activeSub ? 'hidden' : 'disabled';
  }

  /** The subtitle text on screen right now for this viewer, or ''. The video itself is drawn as a texture, so captions are drawn in HTML. */
  caption() {
    const track = (this.subs ?? []).find((t) => t.dataset.id === this.activeSub);
    if (!track || !track.track.activeCues) return '';
    return Array.from(track.track.activeCues).map((cue) => cue.text).join('\n');
  }

  unload() {
    this.pending = null;
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.mode = null;
  }

  dispose() {
    this.unload();
    this.video.remove();
    this.spatial = null;
  }
}
