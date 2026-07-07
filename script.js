'use strict';

/* ==========================================================================
   ALMOAZZIB (المعزب) — Endless Boat Runner
   Pure HTML5 Canvas + Vanilla JS. No frameworks, no external assets.
   Architecture: small focused systems (Audio, Input, Ocean, Weather,
   Particles, Obstacles, Player, DayNightCycle) orchestrated by Game.
   ========================================================================== */

/* ---------------------------- Utility helpers --------------------------- */

const Util = {
  clamp(v, min, max) { return Math.max(min, Math.min(max, v)); },
  lerp(a, b, t) { return a + (b - a) * t; },
  rand(min, max) { return min + Math.random() * (max - min); },
  randInt(min, max) { return Math.floor(Util.rand(min, max + 1)); },
  pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; },
  dist2(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }
};

/* ============================================================================
   AUDIO ENGINE
   All sound effects are synthesized in real time with the Web Audio API so
   the game needs zero external audio files. A master gain node lets us fade
   / mute globally, and each effect is a tiny procedural sound design recipe.
   ============================================================================ */
class AudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.engineOsc = null;
    this.engineGain = null;
    this.oceanNoiseSource = null;
    this.unlocked = false;
  }

  // Must be called from a user gesture (the Start button tap) to satisfy
  // mobile autoplay policies.
  unlock() {
    if (this.unlocked) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(this.ctx.destination);
    this.unlocked = true;
    this._startOceanLoop();
    this._startEngineLoop();
  }

  _noiseBuffer(duration = 2) {
    const rate = this.ctx.sampleRate;
    const buffer = this.ctx.createBuffer(1, rate * duration, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  // Continuous soft ocean bed noise, filtered + slowly modulated.
  _startOceanLoop() {
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer(4);
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 500;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.05;
    src.connect(filter).connect(gain).connect(this.master);
    src.start();
    this.oceanNoiseSource = { src, filter, gain };

    // slow LFO for gentle "waves breathing" swells
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.08;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 0.03;
    lfo.connect(lfoGain).connect(gain.gain);
    lfo.start();
  }

  // Low idle engine hum; pitch/volume are modulated live by Game based on speed.
  _startEngineLoop() {
    this.engineOsc = this.ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 55;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 220;
    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0.0001;
    this.engineOsc.connect(filter).connect(this.engineGain).connect(this.master);
    this.engineOsc.start();
  }

  setEngineIntensity(t) {
    if (!this.unlocked) return;
    const now = this.ctx.currentTime;
    const freq = Util.lerp(50, 95, t);
    const vol = Util.lerp(0.03, 0.09, t);
    this.engineOsc.frequency.setTargetAtTime(freq, now, 0.2);
    this.engineGain.gain.setTargetAtTime(vol, now, 0.2);
  }

  _playTone({ freq = 440, type = 'sine', duration = 0.15, volume = 0.3, slideTo = null, delay = 0 }) {
    if (!this.unlocked) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + duration);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + duration + 0.05);
  }

  _playNoiseBurst({ duration = 0.3, volume = 0.4, filterFreq = 1200, delay = 0 }) {
    if (!this.unlocked) return;
    const t0 = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this._noiseBuffer(duration);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t0);
    src.stop(t0 + duration + 0.05);
  }

  click() { this._playTone({ freq: 700, type: 'square', duration: 0.06, volume: 0.2 }); }
  splash() { this._playNoiseBurst({ duration: 0.25, volume: 0.35, filterFreq: 2200 }); }
  crash() {
    this._playNoiseBurst({ duration: 0.5, volume: 0.6, filterFreq: 400 });
    this._playTone({ freq: 180, type: 'sawtooth', duration: 0.5, volume: 0.4, slideTo: 40 });
  }
  gameOverSting() {
    this._playTone({ freq: 420, type: 'triangle', duration: 0.35, volume: 0.3, slideTo: 120, delay: 0 });
    this._playTone({ freq: 300, type: 'triangle', duration: 0.5, volume: 0.25, slideTo: 80, delay: 0.15 });
  }
}

/* ============================================================================
   STORAGE
   ============================================================================ */
class Storage {
  static KEY = 'almoazzib_best_distance';
  static getBest() {
    const v = parseInt(localStorage.getItem(Storage.KEY), 10);
    return Number.isFinite(v) ? v : 0;
  }
  static setBest(v) {
    localStorage.setItem(Storage.KEY, String(Math.floor(v)));
  }
}

/* ============================================================================
   INPUT MANAGER
   Splits the screen into a left half / right half touch zone. Holding a
   side steers continuously; releasing returns the boat toward center drift.
   ============================================================================ */
class InputManager {
  constructor(canvas) {
    this.canvas = canvas;
    this.direction = 0; // -1 left, 0 none, 1 right
    this.activeTouches = new Set();
    this._bind();
  }

  _bind() {
    const handleStart = (clientX) => {
      const half = this.canvas.clientWidth / 2;
      this.direction = clientX < half ? -1 : 1;
    };

    this.canvas.addEventListener('touchstart', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) this.activeTouches.add(t.identifier);
      const t = e.changedTouches[0];
      handleStart(t.clientX);
    }, { passive: false });

    this.canvas.addEventListener('touchmove', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0];
      if (t) handleStart(t.clientX);
    }, { passive: false });

    this.canvas.addEventListener('touchend', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) this.activeTouches.delete(t.identifier);
      if (this.activeTouches.size === 0) this.direction = 0;
    }, { passive: false });

    this.canvas.addEventListener('touchcancel', () => {
      this.activeTouches.clear();
      this.direction = 0;
    });

    // Mouse fallback for desktop testing.
    this.canvas.addEventListener('mousedown', (e) => {
      handleStart(e.clientX);
    });
    window.addEventListener('mouseup', () => { this.direction = 0; });
  }
}

/* ============================================================================
   PARTICLE SYSTEM (pooled)
   Handles splash droplets, wake bubbles and explosion debris.
   ============================================================================ */
class Particle {
  constructor() { this.reset(); }
  reset() {
    this.active = false;
    this.x = 0; this.y = 0;
    this.vx = 0; this.vy = 0;
    this.life = 0; this.maxLife = 1;
    this.size = 2;
    this.color = '#fff';
    this.gravity = 0;
    this.kind = 'splash';
  }
}

class ParticleSystem {
  constructor(size = 240) {
    this.pool = Array.from({ length: size }, () => new Particle());
  }

  _spawn(cfg) {
    const p = this.pool.find(p => !p.active);
    if (!p) return;
    p.active = true;
    Object.assign(p, cfg);
  }

  splash(x, y, count = 6, color = 'rgba(255,255,255,0.85)') {
    for (let i = 0; i < count; i++) {
      this._spawn({
        x, y,
        vx: Util.rand(-60, 60),
        vy: Util.rand(-120, -40),
        life: 0, maxLife: Util.rand(0.4, 0.8),
        size: Util.rand(2, 4.5),
        color, gravity: 260, kind: 'splash'
      });
    }
  }

  bubble(x, y) {
    this._spawn({
      x, y, vx: Util.rand(-8, 8), vy: Util.rand(-30, -10),
      life: 0, maxLife: Util.rand(1, 2), size: Util.rand(2, 5),
      color: 'rgba(255,255,255,0.5)', gravity: -10, kind: 'bubble'
    });
  }

  explosion(x, y) {
    for (let i = 0; i < 34; i++) {
      const angle = Util.rand(0, Math.PI * 2);
      const speed = Util.rand(80, 320);
      this._spawn({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0, maxLife: Util.rand(0.5, 1.1),
        size: Util.rand(3, 7),
        color: Util.pick(['#ffd166', '#ef476f', '#ffffff', '#ff9f4a']),
        gravity: 240, kind: 'debris'
      });
    }
  }

  update(dt) {
    for (const p of this.pool) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) { p.active = false; continue; }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  draw(ctx) {
    for (const p of this.pool) {
      if (!p.active) continue;
      const t = 1 - p.life / p.maxLife;
      ctx.globalAlpha = Util.clamp(t, 0, 1);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * t + 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

/* ============================================================================
   CAMERA SHAKE
   ============================================================================ */
class CameraShake {
  constructor() { this.trauma = 0; this.x = 0; this.y = 0; }
  add(amount) { this.trauma = Util.clamp(this.trauma + amount, 0, 1); }
  update(dt) {
    this.trauma = Util.clamp(this.trauma - dt * 0.9, 0, 1);
    const power = this.trauma * this.trauma;
    this.x = (Math.random() * 2 - 1) * 18 * power;
    this.y = (Math.random() * 2 - 1) * 18 * power;
  }
}

/* ============================================================================
   DAY / NIGHT CYCLE
   Cycles a soft palette over time and exposes colors for the sky gradient.
   A full cycle takes a few minutes of survival — most runs will see one
   comfortable time-of-day plus a hint of the next.
   ============================================================================ */
class DayNightCycle {
  constructor() {
    this.time = 0.28; // 0..1, start mid-morning
    this.speed = 1 / 240; // full cycle ~240s
    this.stops = [
      { t: 0.00, sky: ['#ff9a5a', '#ffd28a', '#3aa7c9'], sun: '#ffdd8a', isNight: false }, // sunrise
      { t: 0.25, sky: ['#4fc3e8', '#8fe3e0', '#0d6c8f'], sun: '#fff6d0', isNight: false }, // day
      { t: 0.50, sky: ['#ff7b54', '#ffb26b', '#274870'], sun: '#ffb26b', isNight: false }, // sunset
      { t: 0.68, sky: ['#0d1b3e', '#1c3566', '#031024'], sun: '#cfe0ff', isNight: true },  // dusk/night
      { t: 1.00, sky: ['#ff9a5a', '#ffd28a', '#3aa7c9'], sun: '#ffdd8a', isNight: false }  // wrap to sunrise
    ];
  }

  update(dt) { this.time = (this.time + dt * this.speed) % 1; }

  _current() {
    for (let i = 0; i < this.stops.length - 1; i++) {
      const a = this.stops[i], b = this.stops[i + 1];
      if (this.time >= a.t && this.time <= b.t) {
        const localT = (this.time - a.t) / (b.t - a.t);
        return { a, b, localT };
      }
    }
    return { a: this.stops[0], b: this.stops[1], localT: 0 };
  }

  getSky() {
    const { a, b, localT } = this._current();
    const mix = (c1, c2) => this._mixHex(c1, c2, localT);
    return {
      top: mix(a.sky[0], b.sky[0]),
      mid: mix(a.sky[1], b.sky[1]),
      bottom: mix(a.sky[2], b.sky[2]),
      sun: mix(a.sun, b.sun),
      isNight: localT > 0.5 ? b.isNight : a.isNight
    };
  }

  _mixHex(h1, h2, t) {
    const c1 = this._hexToRgb(h1), c2 = this._hexToRgb(h2);
    const r = Math.round(Util.lerp(c1.r, c2.r, t));
    const g = Math.round(Util.lerp(c1.g, c2.g, t));
    const b = Math.round(Util.lerp(c1.b, c2.b, t));
    return `rgb(${r},${g},${b})`;
  }

  _hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
}

/* ============================================================================
   WEATHER SYSTEM
   Occasionally rolls in rain / fog / lightning, then clears (with a chance
   of a rainbow as the sun returns).
   ============================================================================ */
class WeatherSystem {
  constructor() {
    this.mode = 'clear';
    this.timer = Util.rand(12, 22);
    this.rainDrops = [];
    this.lightningFlash = 0;
    this.lightningTimer = Util.rand(2, 6);
    this.rainbowAlpha = 0;
    this.fogAlpha = 0;
  }

  update(dt, w, h) {
    this.timer -= dt;
    if (this.timer <= 0) {
      this._rollWeather();
      this.timer = Util.rand(18, 32);
    }

    if (this.mode === 'rain') {
      if (this.rainDrops.length < 140) {
        this.rainDrops.push({ x: Math.random() * w, y: Math.random() * -h, speed: Util.rand(500, 800), len: Util.rand(14, 26) });
      }
      for (const d of this.rainDrops) {
        d.y += d.speed * dt;
        d.x -= d.speed * 0.15 * dt;
        if (d.y > h) { d.y = -20; d.x = Math.random() * w; }
      }
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningFlash = 1;
        this.lightningTimer = Util.rand(4, 10);
      }
      this.fogAlpha = Util.lerp(this.fogAlpha, 0, dt * 2);
    } else if (this.mode === 'fog') {
      this.fogAlpha = Util.lerp(this.fogAlpha, 0.45, dt * 0.5);
      this.rainDrops.length = 0;
    } else {
      this.fogAlpha = Util.lerp(this.fogAlpha, 0, dt * 0.5);
      this.rainDrops.length = 0;
    }

    this.lightningFlash = Util.lerp(this.lightningFlash, 0, dt * 6);
    this.rainbowAlpha = this.mode === 'rainbow'
      ? Math.min(1, this.rainbowAlpha + dt * 0.3)
      : Math.max(0, this.rainbowAlpha - dt * 0.3);
  }

  _rollWeather() {
    const roll = Math.random();
    if (this.mode === 'rain') { this.mode = Math.random() < 0.4 ? 'rainbow' : 'clear'; return; }
    if (roll < 0.35) this.mode = 'rain';
    else if (roll < 0.55) this.mode = 'fog';
    else this.mode = 'clear';
  }

  drawRain(ctx) {
    if (!this.rainDrops.length) return;
    ctx.strokeStyle = 'rgba(210,230,255,0.5)';
    ctx.lineWidth = 1.5;
    for (const d of this.rainDrops) {
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x - d.len * 0.15, d.y + d.len);
      ctx.stroke();
    }
  }

  drawFog(ctx, w, h) {
    if (this.fogAlpha <= 0.01) return;
    ctx.fillStyle = `rgba(230,240,245,${this.fogAlpha})`;
    ctx.fillRect(0, 0, w, h);
  }

  drawLightning(ctx, w, h) {
    if (this.lightningFlash <= 0.02) return;
    ctx.fillStyle = `rgba(255,255,255,${this.lightningFlash * 0.55})`;
    ctx.fillRect(0, 0, w, h);
  }

  drawRainbow(ctx, w) {
    if (this.rainbowAlpha <= 0.01) return;
    const colors = ['#ff5c5c', '#ff9f4a', '#ffe14a', '#7be27b', '#5cc3ff', '#7a6cff'];
    const cx = w * 0.5, cy = 40, baseR = w * 0.55;
    ctx.globalAlpha = this.rainbowAlpha * 0.55;
    colors.forEach((c, i) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR - i * 8, Math.PI, 2 * Math.PI);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }
}

/* ============================================================================
   OCEAN RENDERER
   Layered sine-wave water, foam flecks, tiny fish, dolphins, seagulls and
   drifting cloud shadows for cheap parallax depth.
   ============================================================================ */
class Ocean {
  constructor(w, h) {
    this.scroll = 0;
    this.foam = Array.from({ length: 40 }, () => this._makeFoam(w, h));
    this.fish = Array.from({ length: 6 }, () => this._makeFish(w, h));
    this.dolphins = [];
    this.birds = Array.from({ length: 4 }, () => this._makeBird(w, h));
    this.clouds = Array.from({ length: 5 }, () => this._makeCloud(w, h));
    this.dolphinTimer = Util.rand(6, 14);
  }

  _makeFoam(w, h) {
    return { x: Math.random() * w, y: Math.random() * h, r: Util.rand(2, 5), speed: Util.rand(30, 60), phase: Math.random() * 10 };
  }
  _makeFish(w, h) {
    return { x: Math.random() * w, y: Math.random() * h, dir: Math.random() < 0.5 ? -1 : 1, speed: Util.rand(15, 30), phase: Math.random() * 10, depth: Util.rand(0.3, 1) };
  }
  _makeBird(w, h) {
    return { x: Math.random() * w, y: Util.rand(20, h * 0.3), speed: Util.rand(40, 80), phase: Math.random() * 10 };
  }
  _makeCloud(w, h) {
    return { x: Math.random() * w, y: Util.rand(0, h * 0.5), r: Util.rand(40, 90), speed: Util.rand(6, 14) };
  }

  spawnDolphinIfDue(dt, w, h) {
    this.dolphinTimer -= dt;
    if (this.dolphinTimer <= 0) {
      this.dolphins.push({ x: -40, y: Util.rand(h * 0.2, h * 0.8), t: 0, speed: Util.rand(140, 200) });
      this.dolphinTimer = Util.rand(10, 20);
    }
  }

  update(dt, w, h, worldSpeed) {
    this.scroll += worldSpeed * dt;

    for (const f of this.foam) {
      f.y += f.speed * dt;
      f.phase += dt;
      if (f.y > h) { f.y = -5; f.x = Math.random() * w; }
    }
    for (const f of this.fish) {
      f.phase += dt;
      f.x += f.dir * f.speed * dt;
      f.y += worldSpeed * dt * 0.4;
      if (f.x < -20 || f.x > w + 20) f.dir *= -1;
      if (f.y > h) f.y = -10;
    }
    for (const b of this.birds) {
      b.phase += dt * 6;
      b.x += b.speed * dt;
      if (b.x > w + 30) { b.x = -30; b.y = Util.rand(20, h * 0.3); }
    }
    for (const c of this.clouds) {
      c.x += c.speed * dt;
      if (c.x - c.r > w) c.x = -c.r;
    }
    this.spawnDolphinIfDue(dt, w, h);
    for (const d of this.dolphins) {
      d.t += dt;
      d.x += d.speed * dt;
    }
    this.dolphins = this.dolphins.filter(d => d.x < w + 60);
  }

  drawWater(ctx, w, h, sky) {
    // Base gradient water body.
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, sky.mid);
    grad.addColorStop(1, sky.bottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Layered wave bands for depth.
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = '#ffffff';
    for (let layer = 0; layer < 3; layer++) {
      const bandH = 10 + layer * 4;
      const speedMul = 1 + layer * 0.6;
      ctx.beginPath();
      const yBase = (h * 0.15) * (layer + 1) + 40;
      for (let x = 0; x <= w; x += 12) {
        const y = yBase + Math.sin((x * 0.02) + this.scroll * 0.01 * speedMul) * 6
          + ((this.scroll * speedMul) % (h + 200)) - 200;
        ctx.rect(x, y % (h + 40), 8, bandH);
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  drawCloudShadows(ctx) {
    ctx.fillStyle = 'rgba(0,20,30,0.08)';
    for (const c of this.clouds) {
      ctx.beginPath();
      ctx.ellipse(c.x, c.y, c.r, c.r * 0.45, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawFoam(ctx) {
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    for (const f of this.foam) {
      const wob = Math.sin(f.phase * 2) * 1.5;
      ctx.beginPath();
      ctx.arc(f.x + wob, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawFish(ctx) {
    for (const f of this.fish) {
      ctx.save();
      ctx.globalAlpha = 0.5 * f.depth;
      ctx.translate(f.x, f.y + Math.sin(f.phase * 3) * 3);
      ctx.scale(f.dir, 1);
      ctx.fillStyle = '#bfe9ff';
      ctx.beginPath();
      ctx.ellipse(0, 0, 6, 2.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-6, 0); ctx.lineTo(-10, -3); ctx.lineTo(-10, 3); ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  drawBirds(ctx) {
    ctx.strokeStyle = 'rgba(20,30,40,0.55)';
    ctx.lineWidth = 2;
    for (const b of this.birds) {
      const flap = Math.sin(b.phase) * 6;
      ctx.beginPath();
      ctx.moveTo(b.x - 8, b.y + flap);
      ctx.quadraticCurveTo(b.x, b.y - 4, b.x + 8, b.y + flap);
      ctx.stroke();
    }
  }

  drawDolphins(ctx) {
    ctx.fillStyle = '#3d6d85';
    for (const d of this.dolphins) {
      const arc = Math.sin(d.t * 3) ; // -1..1 jump arc
      const y = d.y - Math.max(0, arc) * 46;
      ctx.save();
      ctx.translate(d.x, y);
      ctx.rotate(arc * 0.35);
      ctx.beginPath();
      ctx.ellipse(0, 0, 22, 8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(16, 0); ctx.lineTo(28, -8); ctx.lineTo(20, 3); ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, -6); ctx.lineTo(-4, -16); ctx.lineTo(4, -6); ctx.closePath();
      ctx.fill();
      ctx.restore();
      if (arc > 0.05) {
        // little splash rings when it enters/exits water
      }
    }
  }

  drawSun(ctx, w, sky) {
    const isNight = sky.isNight;
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = sky.sun;
    ctx.shadowColor = sky.sun;
    ctx.shadowBlur = isNight ? 18 : 40;
    ctx.beginPath();
    ctx.arc(w * 0.78, 70, isNight ? 22 : 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (isNight) {
      // simple stars
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      for (let i = 0; i < 40; i++) {
        const sx = (i * 97) % w;
        const sy = (i * 53) % 220;
        ctx.globalAlpha = 0.3 + ((i * 37) % 70) / 100;
        ctx.fillRect(sx, sy, 1.6, 1.6);
      }
      ctx.globalAlpha = 1;
    }
  }
}

/* ============================================================================
   PLAYER BOAT
   ============================================================================ */
class Boat {
  constructor(x, y) {
    this.x = x;
    this.y = y;
    this.baseY = y;
    this.width = 50;
    this.height = 84;
    this.vx = 0;
    this.maxSpeed = 260;
    this.accel = 1400;
    this.friction = 1600;
    this.tilt = 0;
    this.bob = 0;
    this.radius = 23; // collision circle
    this.wakeTimer = 0;
  }

  update(dt, direction, bounds) {
    // Lateral acceleration toward held direction, decelerate otherwise.
    const targetVx = direction * this.maxSpeed;
    if (direction !== 0) {
      this.vx = Util.lerp(this.vx, targetVx, Math.min(1, dt * (this.accel / 260)));
    } else {
      const sign = Math.sign(this.vx);
      this.vx -= sign * this.friction * dt;
      if (Math.sign(this.vx) !== sign) this.vx = 0;
    }
    this.x += this.vx * dt;
    this.x = Util.clamp(this.x, bounds.left + this.width / 2, bounds.right - this.width / 2);

    // Gentle floating bob + tilt tied to lateral speed.
    this.bob += dt * 3.4;
    this.y = this.baseY + Math.sin(this.bob) * 4;
    const targetTilt = Util.clamp(this.vx / this.maxSpeed, -1, 1) * 0.32;
    this.tilt = Util.lerp(this.tilt, targetTilt, dt * 8);

    this.wakeTimer -= dt;
  }

  draw(ctx) {
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.tilt);

    // Hull shadow
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath();
    ctx.ellipse(2, this.height * 0.42, this.width * 0.55, 8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Hull body
    const hullGrad = ctx.createLinearGradient(-this.width / 2, 0, this.width / 2, 0);
    hullGrad.addColorStop(0, '#e9f4fb');
    hullGrad.addColorStop(0.5, '#ffffff');
    hullGrad.addColorStop(1, '#cfe4f0');
    ctx.fillStyle = hullGrad;
    ctx.beginPath();
    ctx.moveTo(0, -this.height / 2);
    ctx.quadraticCurveTo(this.width / 2, -this.height * 0.1, this.width * 0.42, this.height * 0.32);
    ctx.quadraticCurveTo(0, this.height / 2, -this.width * 0.42, this.height * 0.32);
    ctx.quadraticCurveTo(-this.width / 2, -this.height * 0.1, 0, -this.height / 2);
    ctx.closePath();
    ctx.fill();

    // Racing stripe
    ctx.fillStyle = '#06d6a0';
    ctx.fillRect(-3, -this.height * 0.35, 6, this.height * 0.7);

    // Cockpit
    ctx.fillStyle = '#0b3a58';
    ctx.beginPath();
    ctx.ellipse(0, -this.height * 0.08, this.width * 0.22, this.height * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();

    // Bow highlight
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.ellipse(-this.width * 0.12, -this.height * 0.3, 4, 8, 0.3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }
}

/* ============================================================================
   OBSTACLES
   A single pooled class handles every obstacle type; `type` drives both the
   draw routine and the collision radius so we can keep one flat array.
   ============================================================================ */
const OBSTACLE_TYPES = ['rock', 'log', 'whirlpool', 'whale', 'ship', 'island'];

class Obstacle {
  constructor() { this.active = false; }

  spawn(type, x, y, scale) {
    this.active = true;
    this.type = type;
    this.x = x;
    this.y = y;
    this.scale = scale;
    this.rot = Util.rand(0, Math.PI * 2);
    this.spin = Util.rand(-0.3, 0.3);
    this.phase = Math.random() * 10;
    switch (type) {
      case 'rock': this.radius = 22 * scale; break;
      case 'log': this.radius = 16 * scale; break;
      case 'whirlpool': this.radius = 26 * scale; break;
      case 'whale': this.radius = 30 * scale; break;
      case 'ship': this.radius = 34 * scale; break;
      case 'island': this.radius = 36 * scale; break;
      default: this.radius = 20 * scale;
    }
  }

  update(dt, worldSpeed) {
    this.y += worldSpeed * dt;
    this.phase += dt;
    if (this.type === 'whirlpool') this.rot += dt * 1.4;
    else this.rot += this.spin * dt;
  }

  draw(ctx) {
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.rot);
    const s = this.scale;

    switch (this.type) {
      case 'rock': this._drawRock(ctx, s); break;
      case 'log': this._drawLog(ctx, s); break;
      case 'whirlpool': this._drawWhirlpool(ctx, s); break;
      case 'whale': this._drawWhale(ctx, s); break;
      case 'ship': this._drawShip(ctx, s); break;
      case 'island': this._drawIsland(ctx, s); break;
    }
    ctx.restore();
  }

  _drawRock(ctx, s) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.beginPath(); ctx.ellipse(3, 10 * s, 24 * s, 8 * s, 0, 0, Math.PI * 2); ctx.fill();
    const g = ctx.createLinearGradient(-20 * s, -20 * s, 20 * s, 20 * s);
    g.addColorStop(0, '#8a8f96');
    g.addColorStop(1, '#565b62');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-20 * s, 6 * s);
    ctx.lineTo(-10 * s, -18 * s);
    ctx.lineTo(6 * s, -22 * s);
    ctx.lineTo(20 * s, -4 * s);
    ctx.lineTo(14 * s, 16 * s);
    ctx.lineTo(-8 * s, 18 * s);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.beginPath(); ctx.ellipse(-4 * s, -8 * s, 8 * s, 5 * s, 0.4, 0, Math.PI * 2); ctx.fill();
  }

  _drawLog(ctx, s) {
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.beginPath(); ctx.ellipse(2, 8 * s, 26 * s, 6 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#7a5230';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(-26 * s, -8 * s, 52 * s, 16 * s, 8 * s) : ctx.rect(-26 * s, -8 * s, 52 * s, 16 * s);
    ctx.fill();
    ctx.fillStyle = '#5c3d22';
    ctx.beginPath(); ctx.ellipse(-24 * s, 0, 6 * s, 8 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(24 * s, 0, 6 * s, 8 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
    ctx.lineWidth = 1.5;
    for (let i = -18; i <= 18; i += 9) {
      ctx.beginPath(); ctx.moveTo(i * s, -7 * s); ctx.lineTo(i * s, 7 * s); ctx.stroke();
    }
  }

  _drawWhirlpool(ctx, s) {
    for (let i = 4; i >= 0; i--) {
      ctx.strokeStyle = `rgba(10,40,60,${0.15 + i * 0.08})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, (10 + i * 6) * s, 0, Math.PI * 1.6);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(5,20,30,0.6)';
    ctx.beginPath(); ctx.arc(0, 0, 6 * s, 0, Math.PI * 2); ctx.fill();
  }

  _drawWhale(ctx, s) {
    const jump = Math.sin(this.phase * 2) * 0.5 + 0.5;
    ctx.save();
    ctx.translate(0, -jump * 10 * s);
    ctx.fillStyle = '#4a6b8a';
    ctx.beginPath();
    ctx.ellipse(0, 0, 30 * s, 14 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#dfe9ee';
    ctx.beginPath();
    ctx.ellipse(4 * s, 6 * s, 18 * s, 6 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#4a6b8a';
    ctx.beginPath();
    ctx.moveTo(24 * s, -4 * s); ctx.lineTo(38 * s, -16 * s); ctx.lineTo(26 * s, 2 * s); ctx.closePath();
    ctx.fill();
    // spout
    if (jump > 0.7) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.ellipse(-4 * s, -18 * s, 3 * s, 8 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawShip(ctx, s) {
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath(); ctx.ellipse(3, 26 * s, 36 * s, 9 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#3d4b57';
    ctx.beginPath();
    ctx.moveTo(-30 * s, 10 * s);
    ctx.lineTo(-30 * s, -14 * s);
    ctx.lineTo(20 * s, -14 * s);
    ctx.lineTo(34 * s, 10 * s);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#cfd6da';
    ctx.fillRect(-16 * s, -28 * s, 26 * s, 16 * s);
    ctx.fillStyle = '#8fa0aa';
    ctx.fillRect(-4 * s, -40 * s, 4 * s, 14 * s);
    for (let i = -22; i <= 10; i += 10) {
      ctx.fillStyle = '#ffe9a8';
      ctx.fillRect(i * s, -22 * s, 5 * s, 5 * s);
    }
  }

  _drawIsland(ctx, s) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.beginPath(); ctx.ellipse(2, 20 * s, 40 * s, 10 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#e8d9a0';
    ctx.beginPath(); ctx.ellipse(0, 14 * s, 34 * s, 16 * s, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#3fae5c';
    ctx.beginPath(); ctx.ellipse(0, 6 * s, 26 * s, 12 * s, 0, 0, Math.PI * 2); ctx.fill();
    // palm trunk
    ctx.strokeStyle = '#8a5a2b';
    ctx.lineWidth = 4 * s;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(6 * s, -16 * s, 2 * s, -30 * s);
    ctx.stroke();
    // leaves
    ctx.fillStyle = '#2f8f4e';
    for (let i = 0; i < 5; i++) {
      const ang = (i / 5) * Math.PI * 2;
      ctx.save();
      ctx.translate(2 * s, -30 * s);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.ellipse(10 * s, 0, 12 * s, 4 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

class ObstacleManager {
  constructor(poolSize = 24) {
    this.pool = Array.from({ length: poolSize }, () => new Obstacle());
    this.spawnTimer = 0;
  }

  reset() { for (const o of this.pool) o.active = false; this.spawnTimer = 1.2; }

  _free() { return this.pool.find(o => !o.active); }

  update(dt, worldSpeed, w, h, difficulty) {
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this._spawnOne(w, difficulty);
      const base = Util.lerp(1.35, 0.45, difficulty.spawnT);
      this.spawnTimer = base * Util.rand(0.7, 1.3);
    }
    for (const o of this.pool) {
      if (!o.active) continue;
      o.update(dt, worldSpeed);
      if (o.y - o.radius > h + 40) o.active = false;
    }
  }

  _spawnOne(w, difficulty) {
    const o = this._free();
    if (!o) return;
    const type = Util.pick(OBSTACLE_TYPES);
    const margin = 40;
    const x = Util.rand(margin, w - margin);
    const scale = Util.rand(0.85, 1.25) * Util.lerp(1, 1.15, difficulty.spawnT);
    o.spawn(type, x, -60, scale);
  }

  draw(ctx) { for (const o of this.pool) if (o.active) o.draw(ctx); }

  checkCollision(boat) {
    for (const o of this.pool) {
      if (!o.active) continue;
      const rr = (o.radius + boat.radius) * 0.82; // slightly forgiving hitbox
      if (Util.dist2(o.x, o.y, boat.x, boat.y) < rr * rr) return o;
    }
    return null;
  }
}

/* ============================================================================
   GAME — main orchestrator: state machine, loop, rendering, resize.
   ============================================================================ */
const STATE = { START: 'start', PLAYING: 'playing', GAMEOVER: 'gameover' };

class Game {
  constructor() {
    this.canvas = document.getElementById('gameCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.startBgCanvas = document.getElementById('startBgCanvas');
    this.startBgCtx = this.startBgCanvas.getContext('2d');

    this.audio = new AudioEngine();
    this.input = new InputManager(this.canvas);
    this.particles = new ParticleSystem();
    this.shake = new CameraShake();
    this.dayNight = new DayNightCycle();
    this.weather = new WeatherSystem();
    this.obstacles = new ObstacleManager();

    this.state = STATE.START;
    this.lastTime = 0;
    this.pixelsPerMeter = 12;
    this.distance = 0;
    this.best = Storage.getBest();

    this._cacheDom();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    window.addEventListener('orientationchange', () => this._resize());

    this.ocean = new Ocean(this.width, this.height);
    this.boat = new Boat(this.width / 2, this.height * 0.72);

    this._bindUI();
    this._updateHudBestPreview();

    requestAnimationFrame((t) => this._loop(t));
    this._startBgLoop();
  }

  _cacheDom() {
    this.dom = {
      hud: document.getElementById('hud'),
      touchHint: document.getElementById('touchHint'),
      distanceValue: document.getElementById('distanceValue'),
      bestValue: document.getElementById('bestValue'),
      startScreen: document.getElementById('startScreen'),
      startBtn: document.getElementById('startBtn'),
      startBestValue: document.getElementById('startBestValue'),
      gameOverScreen: document.getElementById('gameOverScreen'),
      finalDistance: document.getElementById('finalDistance'),
      finalBest: document.getElementById('finalBest'),
      newRecordBadge: document.getElementById('newRecordBadge'),
      restartBtn: document.getElementById('restartBtn'),
      whatsappBtn: document.getElementById('whatsappBtn'),
      fadeOverlay: document.getElementById('fadeOverlay')
    };
    const msg = encodeURIComponent('السلام عليكم، أبغى أحجز رحلة بحرية.');
    this.dom.whatsappBtn.href = `https://wa.me/966547767888?text=${msg}`;
  }

  _bindUI() {
    this.dom.startBtn.addEventListener('click', () => this._handleStart());
    this.dom.restartBtn.addEventListener('click', () => this._handleRestart());
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    for (const c of [this.canvas, this.startBgCanvas]) {
      const w = window.innerWidth;
      const h = window.innerHeight;
      c.width = w * dpr;
      c.height = h * dpr;
    }
    this.dpr = dpr;
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.startBgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.boat) {
      this.boat.x = Util.clamp(this.boat.x, 30, this.width - 30);
      this.boat.baseY = this.height * 0.72;
    }
  }

  /* ---------------------------- state transitions ---------------------------- */

  _handleStart() {
    this.audio.unlock();
    this.audio.click();
    this.dom.fadeOverlay.classList.add('active');
    setTimeout(() => {
      this._resetRun();
      this.state = STATE.PLAYING;
      this.dom.startScreen.classList.add('hidden');
      this.dom.hud.classList.remove('hidden');
      this.dom.touchHint.classList.remove('hidden');
      this.dom.fadeOverlay.classList.remove('active');
    }, 350);
  }

  _handleRestart() {
    this.audio.click();
    this.dom.fadeOverlay.classList.add('active');
    setTimeout(() => {
      this._resetRun();
      this.state = STATE.PLAYING;
      this.dom.gameOverScreen.classList.add('hidden');
      this.dom.hud.classList.remove('hidden');
      this.dom.fadeOverlay.classList.remove('active');
    }, 350);
  }

  _resetRun() {
    this.distance = 0;
    this.worldSpeed = 220;
    this.baseWorldSpeed = 220;
    this.boat.x = this.width / 2;
    this.boat.vx = 0;
    this.obstacles.reset();
    this.shake.trauma = 0;
  }

  _triggerGameOver(obstacle) {
    if (this.state !== STATE.PLAYING) return;
    this.state = STATE.GAMEOVER;
    this.audio.crash();
    setTimeout(() => this.audio.gameOverSting(), 150);
    this.shake.add(1);
    this.particles.explosion(obstacle.x, obstacle.y);
    this.particles.splash(this.boat.x, this.boat.y, 16, 'rgba(255,255,255,0.9)');

    const meters = Math.floor(this.distance);
    const isRecord = meters > this.best;
    if (isRecord) { this.best = meters; Storage.setBest(this.best); }

    this.dom.finalDistance.textContent = `${meters} m`;
    this.dom.finalBest.textContent = `${this.best} m`;
    this.dom.newRecordBadge.classList.toggle('hidden', !isRecord);

    setTimeout(() => {
      this.dom.hud.classList.add('hidden');
      this.dom.gameOverScreen.classList.remove('hidden');
    }, 650);
  }

  _updateHudBestPreview() {
    this.dom.bestValue.textContent = `${this.best} m`;
    this.dom.startBestValue.textContent = `${this.best} m`;
  }

  /* -------------------------------- difficulty -------------------------------- */

  _difficulty() {
    const stage = Math.floor(this.distance / 500);
    const t = Util.clamp(stage / 10, 0, 1); // ramps up over ~5000m then plateaus
    return {
      speedMul: 1 + t * 1.1,
      spawnT: t
    };
  }

  /* ----------------------------------- loop ----------------------------------- */

  _loop(time) {
    const dt = Math.min(0.033, (time - this.lastTime) / 1000 || 0);
    this.lastTime = time;

    this.dayNight.update(dt);
    this.weather.update(dt, this.width, this.height);

    if (this.state === STATE.PLAYING) this._update(dt);
    else if (this.state === STATE.GAMEOVER) { this.particles.update(dt); this.shake.update(dt); }

    this._render(dt);
    requestAnimationFrame((t) => this._loop(t));
  }

  _update(dt) {
    const difficulty = this._difficulty();
    this.worldSpeed = this.baseWorldSpeed * difficulty.speedMul;

    this.boat.update(dt, this.input.direction, { left: 20, right: this.width - 20 });

    // Wake bubble/splash trail behind the boat.
    if (this.boat.wakeTimer <= 0) {
      this.particles.bubble(this.boat.x + Util.rand(-8, 8), this.boat.y + this.boat.height * 0.4);
      if (Math.random() < 0.5) this.particles.splash(this.boat.x, this.boat.y + this.boat.height * 0.42, 2);
      this.boat.wakeTimer = 0.05;
    }

    this.ocean.update(dt, this.width, this.height, this.worldSpeed);
    this.obstacles.update(dt, this.worldSpeed, this.width, this.height, difficulty);
    this.particles.update(dt);
    this.shake.update(dt);

    this.distance += (this.worldSpeed * dt) / this.pixelsPerMeter;
    this.dom.distanceValue.textContent = `${Math.floor(this.distance)} m`;

    this.audio.setEngineIntensity(Util.clamp(difficulty.speedMul - 1, 0, 1));

    const hit = this.obstacles.checkCollision(this.boat);
    if (hit) this._triggerGameOver(hit);
  }

  /* ---------------------------------- render ---------------------------------- */

  _render(dt) {
    const ctx = this.ctx;
    const w = this.width, h = this.height;
    const sky = this.dayNight.getSky();

    ctx.save();
    ctx.translate(this.shake.x, this.shake.y);

    this.ocean.drawWater(ctx, w, h, sky);
    this.ocean.drawCloudShadows(ctx);
    this.ocean.drawFoam(ctx);
    this.ocean.drawFish(ctx);
    this.ocean.drawDolphins(ctx);
    this.ocean.drawBirds(ctx);
    this.ocean.drawSun(ctx, w, sky);

    if (this.state !== STATE.START) this.obstacles.draw(ctx);
    this.particles.draw(ctx);

    if (this.state === STATE.PLAYING || this.state === STATE.GAMEOVER) this.boat.draw(ctx);

    this.weather.drawFog(ctx, w, h);
    this.weather.drawRain(ctx);
    this.weather.drawRainbow(ctx, w);
    this.weather.drawLightning(ctx, w, h);

    // subtle vignette for premium feel
    const vg = ctx.createRadialGradient(w / 2, h / 2, h * 0.35, w / 2, h / 2, h * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.25)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);

    ctx.restore();

    if (this.state === STATE.GAMEOVER) {
      ctx.fillStyle = 'rgba(2,20,32,0.25)';
      ctx.fillRect(0, 0, w, h);
    }
  }

  /* ---------------------- lightweight looping start-screen bg ---------------------- */

  _startBgLoop() {
    const bgOcean = new Ocean(this.width, this.height);
    const bgDayNight = new DayNightCycle();
    let last = performance.now();
    const step = (time) => {
      const dt = Math.min(0.033, (time - last) / 1000 || 0);
      last = time;
      bgDayNight.update(dt);
      const sky = bgDayNight.getSky();
      bgOcean.update(dt, this.width, this.height, 90);
      const ctx = this.startBgCtx;
      ctx.clearRect(0, 0, this.width, this.height);
      bgOcean.drawWater(ctx, this.width, this.height, sky);
      bgOcean.drawCloudShadows(ctx);
      bgOcean.drawFoam(ctx);
      bgOcean.drawFish(ctx);
      bgOcean.drawDolphins(ctx);
      bgOcean.drawBirds(ctx);
      bgOcean.drawSun(ctx, this.width, sky);
      if (this.state === STATE.START) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

/* ---------------------------------- bootstrap ---------------------------------- */

window.addEventListener('DOMContentLoaded', () => {
  // Prevent double-tap zoom / rubber-band scroll on iOS Safari.
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => {
    if (e.scale && e.scale !== 1) e.preventDefault();
  }, { passive: false });

  new Game();
});