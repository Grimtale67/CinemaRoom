import * as THREE from 'three';
import { CSS3DRenderer, CSS3DObject } from 'three/addons/renderers/CSS3DRenderer.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';

let areaLightReady = false;

/*
 * Auditorium coordinates (metres). The audience sits toward +z and faces the screen at -z.
 * Rows step up toward the back, so every seat sees over the head of the row in front.
 */
const SCREEN_Z = -9.9;
const ROOM_H = 10.5; // room height (metres)
const SCREEN_Y = 4.6;
const SAG = 0.7; // how far the screen edges curve toward the audience
const PX = 100; // CSS pixels per world unit for DOM overlays (keeps them sharp)
const WALL_FRONT = -10.7;
const WALL_BACK = 9.5;
const ROWS = [
  { y: 0.0, z: -2.4 }, // row A
  { y: 0.9, z: 2.2 }, // row B
  { y: 1.8, z: 6.8 }, // row C
];
const COLS = [-4.6, -2.3, 0, 2.3, 4.6];

const DEG = Math.PI / 180;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const CAM_FIX = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);

export const SEATS = [];
ROWS.forEach((row, r) => {
  COLS.forEach((x, c) => {
    SEATS.push({
      id: `${'ABC'[r]}${c + 1}`,
      row: r,
      col: c,
      x,
      floorY: row.y,
      z: row.z,
      eye: new THREE.Vector3(x, row.y + 1.2, row.z + 0.1),
    });
  });
});
export const DEFAULT_SEAT_ID = 'B3';

export function seatById(id) {
  return SEATS.find((s) => s.id === id) ?? SEATS[7];
}

export function seatDistance(seat) {
  return Math.hypot(seat.eye.x, seat.eye.y - SCREEN_Y, seat.eye.z - SCREEN_Z);
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const screenZAt = (x, halfWidth) => SCREEN_Z + SAG * (x / halfWidth) * (x / halfWidth);

function makeCarpetTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#1f0c12';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(232, 193, 122, 0.09)';
  g.lineWidth = 2;
  for (let x = -256; x < 512; x += 32) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + 256, 256);
    g.stroke();
  }
  g.fillStyle = 'rgba(232, 193, 122, 0.14)';
  for (let y = 16; y < 256; y += 64) {
    for (let x = 16; x < 256; x += 64) {
      g.beginPath();
      g.arc(x + ((y / 64) % 2) * 32, y, 3, 0, Math.PI * 2);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(7, 9);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeIdleTexture() {
  const c = document.createElement('canvas');
  c.width = 1280;
  c.height = 720;
  const g = c.getContext('2d');
  const glow = g.createRadialGradient(640, 360, 40, 640, 360, 780);
  glow.addColorStop(0, '#2d2315');
  glow.addColorStop(1, '#030304');
  g.fillStyle = glow;
  g.fillRect(0, 0, 1280, 720);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#e8c17a';
  g.font = '600 92px Georgia, "Times New Roman", serif';
  g.fillText('Cinemaroom', 640, 330);
  g.fillStyle = 'rgba(243, 239, 231, 0.55)';
  g.font = '400 34px system-ui, sans-serif';
  g.fillText('Your film starts here', 640, 420);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
  grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.22)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function curvedScreenGeometry(width, height) {
  const geo = new THREE.PlaneGeometry(width, height, 48, 24);
  const pos = geo.attributes.position;
  const half = width / 2;
  for (let i = 0; i < pos.count; i += 1) {
    pos.setZ(i, screenZAt(pos.getX(i), half));
  }
  pos.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

export class Cinema {
  /**
   * @param {object} options
   * @param {HTMLElement} options.stage     Element that receives the WebGL canvas and touch input.
   * @param {HTMLElement} options.cssLayer  Element that receives the DOM overlay renderer.
   * @param {string} options.quality        'high' | 'balanced' | 'low'
   * @param {Function} options.onTap        Called on a short tap (no drag).
   * @param {Function} options.onFrame      Called every frame with the camera pose.
   */
  constructor({ stage, cssLayer, quality = 'high', onTap = null, onFrame = null }) {
    this.stage = stage;
    this.quality = quality;
    this.onTap = onTap;
    this.onFrame = onFrame;
    this.disposed = false;
    this.aspect = 16 / 9;
    this.seat = seatById(DEFAULT_SEAT_ID);
    this.camPos = this.seat.eye.clone();
    this.yaw = 0;
    this.pitch = 0;
    this.yawT = 0;
    this.pitchT = 0;
    this.zoom = 1;
    this.baseFov = 64;
    this.fov = 64;
    this.fovT = 64;
    this.motion = false;
    this.motionOffset = 0;
    this.devE = null;
    this.devQ = new THREE.Quaternion();
    this.glowTarget = new THREE.Color(0, 0, 0);
    this.glow = this.glowTarget.clone();
    this.screenMode = 'idle';
    this.cssObj = null;
    this.videoTex = null;
    this.seatRings = {};
    this.avatars = new Map();
    this.anchors = {
      left: new THREE.Vector3(),
      right: new THREE.Vector3(),
      center: new THREE.Vector3(),
      surroundLeft: new THREE.Vector3(),
      surroundRight: new THREE.Vector3(),
      sub: new THREE.Vector3(),
    };
    this.lightLevel = 1;
    this.lightTarget = 1;
    this.last = null;
    this._e = new THREE.Euler();
    this._q = new THREE.Quaternion();
    this._fwd = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._tmp = new THREE.Vector3();

    this.renderer = new THREE.WebGLRenderer({
      antialias: quality !== 'low',
      powerPreference: 'high-performance',
    });
    const maxPixelRatio = quality === 'high' ? 2 : quality === 'balanced' ? 1.5 : 1;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    stage.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x020203);
    this.scene.fog = new THREE.Fog(0x020203, 18, 48);

    this.camera = new THREE.PerspectiveCamera(64, 1, 0.05, 90);
    this.camera.rotation.order = 'YXZ';

    // DOM overlays (a video that cannot be drawn into WebGL) are placed on the screen through CSS3D.
    this.cssScene = new THREE.Scene();
    this.css = new CSS3DRenderer();
    this.overlayHost = this.css.domElement;
    this.overlayHost.classList.add('css3d-host');
    cssLayer.appendChild(this.overlayHost);
    // CSS3DRenderer keeps overlay elements inside its camera element. Mount ours there from
    // the start, so the renderer never moves them (moving an iframe would reload it).
    this.overlayRoot = this.css.domElement.firstChild.firstChild;

    this.buildLights();
    this.buildRoom();
    this.buildSeats();
    this.buildScreen();
    this.setSeat(DEFAULT_SEAT_ID, { instant: true });
    this.bindInput();
    this.resize();
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize);
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  buildLights() {
    this.hemi = new THREE.HemisphereLight(0xa9bbeb, 0x3a2216, 2.0);
    this.scene.add(this.hemi);
    this.hemiBase = this.hemi.intensity;
    this.houseBase = 0; // the light that hung from the top of the room is gone

    if (!areaLightReady) {
      RectAreaLightUniformsLib.init();
      areaLightReady = true;
    }
    // The screen is a rectangular light: it lights the seats from its real shape, so reflections
    // look like light from a big picture. Its colour and strength follow the film; dark screen = no light.
    this.screenLight = new THREE.RectAreaLight(0xffffff, 0, 10, 5.6);
    this.screenLight.position.set(0, SCREEN_Y, SCREEN_Z + 0.12);
    this.screenLight.lookAt(0, SCREEN_Y, SCREEN_Z + 10); // shines toward the audience
    this.scene.add(this.screenLight);
    this.screenEnergy = 0;

    this.houseLight = new THREE.PointLight(0xffd9a6, this.quality === 'low' ? 0 : 34, 0, 1.6);
    this.houseLight.position.set(0, 8.6, 6.0);
    this.scene.add(this.houseLight);
  }

  buildRoom() {
    const s = this.scene;
    const high = this.quality !== 'low';
    const std = (color, roughness = 0.95, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
    const box = (w, h, d, mat, x, y, z) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      s.add(m);
      return m;
    };
    const length = WALL_BACK - WALL_FRONT;
    const midZ = (WALL_BACK + WALL_FRONT) / 2;

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(18, length),
      new THREE.MeshStandardMaterial({ map: makeCarpetTexture(), roughness: 0.92, color: 0x8c8c8c }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, midZ);
    s.add(floor);

    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(18, length), std(0x0a0a0f));
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, ROOM_H, midZ);
    s.add(ceiling);

    const wallMat = std(0x17121a, 0.92);
    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(length, ROOM_H), wallMat);
      wall.rotation.y = (-side * Math.PI) / 2;
      wall.position.set(side * 9, ROOM_H / 2, midZ);
      s.add(wall);
    }

    const frontWall = new THREE.Mesh(new THREE.PlaneGeometry(18, ROOM_H), std(0x0d0b0f));
    frontWall.position.set(0, ROOM_H / 2, WALL_FRONT);
    s.add(frontWall);
    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(18, ROOM_H), std(0x0d0b0f));
    backWall.rotation.y = Math.PI;
    backWall.position.set(0, ROOM_H / 2, WALL_BACK);
    s.add(backWall);

    // acoustic fins on both side walls
    const finGeo = new THREE.BoxGeometry(0.42, ROOM_H - 1.8, 0.24);
    const finMat = std(0x221c26, 0.98);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 9; i += 1) {
        const fin = new THREE.Mesh(finGeo, finMat);
        fin.position.set(side * 8.79, (ROOM_H - 1.8) / 2 + 0.3, -10 + i * 2.3);
        s.add(fin);
      }
    }

    // wall sconces
    const sconceGeo = new THREE.CircleGeometry(0.13, 20);
    const warm = new THREE.MeshBasicMaterial({ color: 0xffc27a }); // riser lips and aisle lights stay on
    this.sconceMat = new THREE.MeshBasicMaterial({ color: 0xffc27a });
    for (const side of [-1, 1]) {
      for (let i = 0; i < 6; i += 1) {
        const dot = new THREE.Mesh(sconceGeo, this.sconceMat);
        dot.position.set(side * 8.94, 3.6, -8.5 + i * 3.2);
        dot.rotation.y = (-side * Math.PI) / 2;
        s.add(dot);
      }
    }

    // riser fronts and aisle lights
    const platMat = std(0x1b1419, 0.85);
    box(14.6, 0.9, 4.5, platMat, 0, 0.45, 1.65); // row B riser (z -0.6 .. 3.9)
    box(14.6, 1.8, 4.9, platMat, 0, 0.9, 6.35); // row C riser (z 3.9 .. 8.8)
    box(14.4, 0.035, 0.03, warm, 0, 0.86, -0.62);
    box(14.4, 0.035, 0.03, warm, 0, 1.76, 3.92);
    for (const x of [-6.6, 6.6]) box(0.05, 0.02, 20, warm, x, 0.012, -1.5);

    if (high) {
      const count = 220;
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < count; i += 1) {
        positions[i * 3] = (Math.random() - 0.5) * 16;
        positions[i * 3 + 1] = ROOM_H - 0.3;
        positions[i * 3 + 2] = -10.5 + Math.random() * 19;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      this.stars = new THREE.Points(
        geo,
        new THREE.PointsMaterial({
          color: 0xffe2a8,
          size: 0.04,
          sizeAttenuation: true,
          transparent: true,
          opacity: 0.75,
          depthWrite: false,
        }),
      );
      s.add(this.stars);
    }
  }

  buildSeats() {
    const leather = new THREE.MeshStandardMaterial({ color: 0x7a2636, roughness: 0.5, metalness: 0.02 });
    const leatherLite = new THREE.MeshStandardMaterial({ color: 0x943246, roughness: 0.42 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x18181d, roughness: 0.32, metalness: 0.7 });
    const contact = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.4, depthWrite: false });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xe8c17a, transparent: true, opacity: 0, depthWrite: false });

    const gBase = new RoundedBoxGeometry(1.0, 0.26, 0.9, 3, 0.08);
    const gCushion = new RoundedBoxGeometry(0.96, 0.18, 0.84, 4, 0.085);
    const gBack = new RoundedBoxGeometry(0.94, 0.84, 0.2, 4, 0.09);
    const gHead = new RoundedBoxGeometry(0.62, 0.22, 0.17, 3, 0.07);
    const gArm = new RoundedBoxGeometry(0.1, 0.07, 0.6, 2, 0.03);
    const gPost = new THREE.BoxGeometry(0.08, 0.36, 0.12);
    const gRing = new THREE.RingGeometry(0.56, 0.64, 48);
    gRing.rotateX(-Math.PI / 2);
    const gContact = new THREE.CircleGeometry(0.62, 24);
    gContact.rotateX(-Math.PI / 2);

    for (const seat of SEATS) {
      const group = new THREE.Group();
      group.position.set(seat.x, seat.floorY, seat.z);
      const add = (geo, mat, x, y, z, tilt = 0) => {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(x, y, z);
        mesh.rotation.x = tilt;
        group.add(mesh);
        return mesh;
      };
      add(gContact, contact, 0, 0.008, 0.02);
      add(gBase, metal, 0, 0.2, 0);
      add(gCushion, leatherLite, 0, 0.39, 0.02);
      add(gBack, leather, 0, 0.9, 0.4, 0.1);
      add(gHead, leatherLite, 0, 1.28, 0.46, 0.1);
      add(gArm, leather, -0.53, 0.6, -0.02);
      add(gArm, leather, 0.53, 0.6, -0.02);
      add(gPost, metal, -0.53, 0.36, -0.02);
      add(gPost, metal, 0.53, 0.36, -0.02);
      const ring = new THREE.Mesh(gRing, ringMat);
      ring.position.set(0, 0.016, 0);
      group.add(ring);
      this.scene.add(group);
      this.seatRings[seat.id] = ring;
    }
  }

  buildScreen() {
    this.idleTex = makeIdleTexture();
    this.glowTex = makeGlowTexture();

    this.screenMat = new THREE.MeshBasicMaterial({ map: this.idleTex, toneMapped: false, fog: false });
    this.screen = new THREE.Mesh(new THREE.BufferGeometry(), this.screenMat);
    this.scene.add(this.screen);

    this.bezel = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.5, metalness: 0.2 }),
    );
    this.scene.add(this.bezel);

    this.glowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: this.glowTex,
        color: this.glow.clone(),
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    this.scene.add(this.glowPlane);

    this.setAspect(this.aspect);
  }

  setAspect(aspect) {
    this.aspect = aspect;
    let w = 13.4;
    let h = w / aspect;
    if (h > 7.5) {
      h = 7.5;
      w = h * aspect;
    }
    this.screenW = w;
    this.screenH = h;

    this.screen.geometry.dispose();
    this.screen.geometry = curvedScreenGeometry(w, h);
    this.screen.position.set(0, SCREEN_Y, 0);
    if (this.screenLight) {
      this.screenLight.width = w;
      this.screenLight.height = h;
    }

    this.bezel.geometry.dispose();
    this.bezel.geometry = new RoundedBoxGeometry(w + 0.5, h + 0.5, 0.3, 4, 0.14);
    this.bezel.position.set(0, SCREEN_Y, SCREEN_Z - 0.3);

    this.glowPlane.geometry.dispose();
    this.glowPlane.geometry = new THREE.PlaneGeometry(w * 1.5, h * 1.4);
    this.glowPlane.position.set(0, SCREEN_Y, WALL_FRONT + 0.25);

    this.updateAnchors();
    if (this.cssObj) this.sizeCssObject();
  }

  updateBeam() {
    if (this.quality === 'low') return;
    if (!this.beam) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 3 * 3), 3));
      this.beam = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: 0xfff0d2,
          transparent: true,
          opacity: 0.035,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
          fog: false,
        }),
      );
      this.scene.add(this.beam);
    }
    const apex = [0, 9.4, 9.2];
    const hw = this.screenW / 2;
    const hh = this.screenH / 2;
    const corners = [
      [-hw, SCREEN_Y + hh],
      [hw, SCREEN_Y + hh],
      [hw, SCREEN_Y - hh],
      [-hw, SCREEN_Y - hh],
    ];
    const pos = this.beam.geometry.attributes.position;
    let k = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      pos.setXYZ(k++, apex[0], apex[1], apex[2]);
      pos.setXYZ(k++, a[0], a[1], SCREEN_Z);
      pos.setXYZ(k++, b[0], b[1], SCREEN_Z);
    }
    pos.needsUpdate = true;
  }

  /** Positions of the virtual speakers: front left/centre/right, side surrounds and a subwoofer. */
  updateAnchors() {
    const half = this.screenW / 2;
    const x = half * 0.62;
    this.anchors.left.set(-x, SCREEN_Y, screenZAt(-x, half));
    this.anchors.right.set(x, SCREEN_Y, screenZAt(x, half));
    this.anchors.center.set(0, SCREEN_Y - 1.2, SCREEN_Z);
    this.anchors.surroundLeft.set(-8.3, 2.4, 2.2);
    this.anchors.surroundRight.set(8.3, 2.4, 2.2);
    this.anchors.sub.set(0, 0.3, SCREEN_Z + 1.2);
  }

  /** Shows the other people in the room as cartoon characters in their seats. */
  setAvatars(members) {
    const keep = new Set();
    for (const m of members) {
      if (!m.seat || !SEATS.some((seat) => seat.id === m.seat)) continue;
      keep.add(m.id);
      const existing = this.avatars.get(m.id);
      if (existing && existing.userData.seat === m.seat && existing.userData.name === m.name && existing.userData.color === m.color) {
        continue;
      }
      this.removeAvatar(m.id);
      this.avatars.set(m.id, this.makeAvatar(m));
    }
    for (const id of [...this.avatars.keys()]) {
      if (!keep.has(id)) this.removeAvatar(id);
    }
  }

  makeAvatar(member) {
    const seat = seatById(member.seat);
    const group = new THREE.Group();
    group.position.set(seat.x, seat.floorY, seat.z);
    const shirt = new THREE.MeshStandardMaterial({ color: member.color, roughness: 0.55, emissive: new THREE.Color(member.color), emissiveIntensity: 0.25 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xffd7b5, roughness: 0.7, emissive: new THREE.Color(0xffd7b5), emissiveIntensity: 0.18 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x2a1d18, roughness: 0.6 });
    const ink = new THREE.MeshStandardMaterial({ color: 0x111116, roughness: 0.4 });
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.62, 0.7, 0.42, 4, 0.2), shirt);
    body.position.set(0, 0.92, -0.02);
    // the head is one group, so the skull, hair and eyes turn together when the person looks around
    const head = new THREE.Group();
    head.position.set(0, 1.5, -0.02);
    head.rotation.order = 'YXZ';
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.27, 24, 18), skin);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.285, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), hairMat);
    hair.position.set(0, 0.03, 0);
    const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), ink);
    eyeL.position.set(-0.1, 0.04, -0.25);
    const eyeR = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), ink);
    eyeR.position.set(0.1, 0.04, -0.25);
    head.add(skull, hair, eyeL, eyeR);
    const label = this.nameSprite(member.name, member.color);
    label.position.set(0, 2.02, 0);
    group.add(body, head, label);
    group.scale.setScalar(0.01);
    group.userData = {
      seat: member.seat,
      name: member.name,
      color: member.color,
      born: performance.now(),
      phase: Math.random() * Math.PI * 2,
      head,
      label,
      lookYaw: member.look?.yaw ?? 0,
      lookPitch: member.look?.pitch ?? 0,
    };
    this.scene.add(group);
    return group;
  }

  nameSprite(text, color) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(8, 8, 12, 0.78)';
    g.fillRect(0, 0, 256, 64);
    g.fillStyle = color;
    g.fillRect(0, 0, 10, 64);
    g.fillStyle = '#ffffff';
    g.font = '600 26px system-ui, sans-serif';
    g.textBaseline = 'middle';
    g.fillText(String(text).slice(0, 16), 22, 33);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    sprite.scale.set(0.46, 0.115, 1);
    return sprite;
  }

  removeAvatar(id) {
    const group = this.avatars.get(id);
    if (!group) return;
    this.scene.remove(group);
    group.traverse((obj) => {
      obj.geometry?.dispose?.();
      const mat = obj.material;
      if (mat) {
        mat.map?.dispose?.();
        mat.dispose?.();
      }
    });
    this.avatars.delete(id);
  }

  /** Name tags are shown only while the participants or chat panel is open. */
  setNameTags(on) {
    this.nameTagsOn = Boolean(on);
  }

  /** Turns another person's head toward where they are looking (values relative to the screen). */
  setLook(id, yaw, pitch) {
    const group = this.avatars.get(id);
    if (!group) return;
    group.userData.lookYaw = Math.max(-2.6, Math.min(2.6, yaw));
    group.userData.lookPitch = Math.max(-0.6, Math.min(0.6, pitch));
  }

  /** Where this viewer is looking, relative to the screen (0 = straight at it), to share with the room. */
  lookAngles() {
    this.camera.getWorldDirection(this._fwd);
    const yaw = Math.atan2(-this._fwd.x, -this._fwd.z) - this.screenYaw();
    const pitch = Math.asin(Math.max(-1, Math.min(1, this._fwd.y))) - this.screenPitch();
    return { yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)), pitch };
  }

  /** Lights: 0 = fully dark room, 1 = house lights on. The film's own glow is not affected. */
  setLights(level) {
    this.lightTarget = clamp(level, 0, 1);
  }

  getScreenAnchors() {
    return this.anchors;
  }

  sizeCssObject() {
    const el = this.cssObj.element;
    el.style.width = `${this.screenW * PX}px`;
    el.style.height = `${this.screenH * PX}px`;
    this.cssObj.scale.setScalar(1 / PX);
    this.cssObj.position.set(0, SCREEN_Y, SCREEN_Z);
  }

  /**
   * Shows the film on the screen.
   *  - 'texture': a <video> is drawn onto the curved screen (full 3D light and spatial sound).
   *  - 'element': a DOM element is placed over the screen.
   */
  setScreen({ mode, video = null, element = null, aspect = 16 / 9 }) {
    if (Math.abs(aspect - this.aspect) > 0.01) this.setAspect(clamp(aspect, 0.6, 3));

    if (this.cssObj) {
      this.cssScene.remove(this.cssObj);
      this.cssObj.element.classList.remove('screen-el');
      this.cssObj = null;
    }
    if (this.videoTex) {
      this.videoTex.dispose();
      this.videoTex = null;
    }

    if (mode === 'texture' && video) {
      this.videoTex = new THREE.VideoTexture(video);
      this.videoTex.colorSpace = THREE.SRGBColorSpace;
      this.videoTex.minFilter = THREE.LinearFilter;
      this.videoTex.generateMipmaps = false;
      this.screenMat.map = this.videoTex;
      this.screenMat.color.set(0xffffff);
    } else if (mode === 'element' && element) {
      this.screenMat.map = null;
      this.screenMat.color.set(0x000000);
      element.classList.add('screen-el');
      this.cssObj = new CSS3DObject(element);
      this.cssScene.add(this.cssObj);
      this.sizeCssObject();
    } else {
      this.screenMat.map = this.idleTex;
      this.screenMat.color.set(0xffffff);
    }
    this.screenMat.needsUpdate = true;
    this.screenMode = mode;
  }

  /** Colour of the screen light, from the film frame. Components are 0..1 sRGB. */
  setGlow({ r, g, b }) {
    this.glowTarget.setRGB(r, g, b, THREE.SRGBColorSpace);
  }

  setSeat(id, { instant = false } = {}) {
    this.seat = seatById(id);
    this.yawT = this.screenYaw();
    this.pitchT = this.screenPitch();
    if (instant) {
      this.camPos.copy(this.seat.eye);
      this.yaw = this.yawT;
      this.pitch = this.pitchT;
      this.fov = this.fovT;
    }
    if (this.motion && this.devE) this.recenterMotion();
    for (const [seatId, ring] of Object.entries(this.seatRings)) {
      ring.material.opacity = seatId === this.seat.id ? 0.95 : 0;
    }
  }

  screenYaw() {
    const e = this.seat.eye;
    return Math.atan2(e.x, e.z - SCREEN_Z);
  }

  screenPitch() {
    const e = this.seat.eye;
    return Math.atan2(SCREEN_Y - e.y, Math.hypot(e.x, e.z - SCREEN_Z));
  }

  recenter() {
    if (this.motion && this.devE) {
      this.recenterMotion();
      return;
    }
    this.yawT = this.screenYaw();
    this.pitchT = this.screenPitch();
  }

  bindInput() {
    const el = this.stage;
    const pointers = new Map();
    let last = null;
    let travel = 0;
    let pinch = 0;
    const pinchDistance = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y) || 1;
    };

    this.onDown = (e) => {
      el.setPointerCapture?.(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      last = { x: e.clientX, y: e.clientY };
      if (pointers.size === 1) travel = 0;
      if (pointers.size === 2) pinch = pinchDistance();
    };

    this.onMove = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1 && last) {
        const dx = e.clientX - last.x;
        const dy = e.clientY - last.y;
        last = { x: e.clientX, y: e.clientY };
        travel += Math.abs(dx) + Math.abs(dy);
        const sensitivity = 0.0032 * (this.fovT / 64);
        if (this.motion) {
          this.motionOffset -= dx * sensitivity;
        } else {
          this.yawT -= dx * sensitivity;
          this.pitchT = clamp(this.pitchT + dy * sensitivity, -1.25, 1.25);
        }
      } else if (pointers.size === 2) {
        const d = pinchDistance();
        this.zoom = clamp(this.zoom * (pinch / d), 0.6, 1.3);
        pinch = d;
        travel += 12;
        this.applyFov();
      }
    };

    this.onUp = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      const [remaining] = pointers.values();
      if (remaining) last = { x: remaining.x, y: remaining.y };
      if (pointers.size === 0 && travel < 8) this.onTap?.();
    };

    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
  }

  /** Turns on device-motion looking. Must be called from a user gesture (iOS asks permission). */
  async enableMotion() {
    if (!('DeviceOrientationEvent' in window)) return false;
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        const answer = await DeviceOrientationEvent.requestPermission();
        if (answer !== 'granted') return false;
      }
    } catch {
      return false;
    }

    this.devE = null;
    this.motion = true;
    this.onOrient = (e) => {
      if (e.alpha == null && e.beta == null) return;
      this.devE = { alpha: e.alpha || 0, beta: e.beta || 0, gamma: e.gamma || 0 };
    };
    window.addEventListener('deviceorientation', this.onOrient);

    const gotData = await new Promise((resolve) => {
      const started = performance.now();
      const check = () => {
        if (this.devE) resolve(true);
        else if (performance.now() - started > 1200) resolve(false);
        else setTimeout(check, 60);
      };
      check();
    });
    if (!gotData) {
      this.disableMotion();
      return false;
    }
    this.recenterMotion();
    return true;
  }

  disableMotion() {
    this.motion = false;
    this.devE = null;
    if (this.onOrient) window.removeEventListener('deviceorientation', this.onOrient);
    this.onOrient = null;
    this.recenter();
  }

  motionQuaternion(out) {
    const d = this.devE;
    const orient = (screen.orientation?.angle ?? window.orientation ?? 0) * DEG;
    this._e.set(d.beta * DEG, d.alpha * DEG, -d.gamma * DEG, 'YXZ');
    out.setFromEuler(this._e);
    out.multiply(CAM_FIX);
    out.multiply(this._q.setFromAxisAngle(Z_AXIS, -orient));
    return out;
  }

  recenterMotion() {
    if (!this.devE) return;
    const q = this.motionQuaternion(this.devQ);
    const deviceYaw = this._e.setFromQuaternion(q, 'YXZ').y;
    this.motionOffset = this.screenYaw() - deviceYaw;
  }

  applyFov() {
    this.fovT = this.baseFov * this.zoom;
  }

  resize() {
    if (this.disposed) return;
    const w = Math.max(2, this.stage.clientWidth);
    const h = Math.max(2, this.stage.clientHeight);
    this.renderer.setSize(w, h, false);
    this.css.setSize(w, h);
    this.camera.aspect = w / h;
    if (w / h < 1) {
      // Portrait phones: widen the vertical field so the whole screen fits the width.
      const verticalHalf = Math.atan(Math.tan(29 * DEG) / (w / h));
      this.baseFov = clamp(2 * verticalHalf / DEG, 64, 100);
    } else {
      this.baseFov = 64;
    }
    this.applyFov();
    this.camera.updateProjectionMatrix();
  }

  pose() {
    this.camera.getWorldDirection(this._fwd);
    this._up.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
    return { position: this.camera.position, forward: this._fwd, up: this._up };
  }

  frame(t) {
    if (this.disposed) return;
    this.raf = requestAnimationFrame((next) => this.frame(next));
    const dt = this.last === null ? 0.016 : Math.min(0.05, (t - this.last) / 1000);
    this.last = t;

    const kPos = 1 - Math.exp(-dt * 4.5);
    this.camPos.lerp(this.seat.eye, kPos);
    this.camera.position.copy(this.camPos);

    this.fov += (this.fovT - this.fov) * kPos;
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }

    if (this.motion && this.devE) {
      this.motionQuaternion(this.devQ);
      this._q.setFromAxisAngle(Y_AXIS, this.motionOffset);
      this.camera.quaternion.copy(this._q).multiply(this.devQ);
    } else {
      const kRot = 1 - Math.exp(-dt * 10);
      this.yaw += (this.yawT - this.yaw) * kRot;
      this.pitch += (this.pitchT - this.pitch) * kRot;
      this.camera.rotation.set(this.pitch, this.yaw, 0);
    }

    const now = performance.now();
    for (const group of this.avatars.values()) {
      const u = group.userData;
      const t = Math.min(1, (now - u.born) / 450);
      group.scale.setScalar(0.01 + 0.99 * (1 - (1 - t) ** 3));
      u.head.position.y = 1.5 + Math.sin(now / 650 + u.phase) * 0.012;
      u.head.rotation.y += (u.lookYaw - u.head.rotation.y) * 0.15;
      u.head.rotation.x += (u.lookPitch - u.head.rotation.x) * 0.15;
      // a name tag fades out when a viewer is close, so it never blocks someone sitting behind
      u.label.getWorldPosition(this._tmp);
      u.label.material.opacity = this.nameTagsOn ? Math.max(0, Math.min(1, (this.camera.position.distanceTo(this._tmp) - 3.5) / 2.5)) : 0;
    }
    this.lightLevel += (this.lightTarget - this.lightLevel) * (1 - Math.exp(-dt * 2.2));
    const lamp = this.lightLevel;
    this.hemi.intensity = this.hemiBase * (0.02 + 0.98 * lamp);
    this.houseLight.intensity = this.houseBase * lamp;
    this.sconceMat.color.setRGB(0.08 + 0.92 * lamp, (0.08 + 0.92 * lamp) * 0.8, (0.08 + 0.92 * lamp) * 0.5);
    if (this.stars) this.stars.material.opacity = 0.3 * (0.2 + 0.8 * lamp);

    this.glow.lerp(this.glowTarget, 1 - Math.exp(-dt * 6));
    // the glow on the wall around the screen is a soft spill, much weaker than the light on the seats
    this.glowPlane.material.color.copy(this.glow).multiplyScalar(0.4);
    const luma = this.glow.r * 0.3 + this.glow.g * 0.6 + this.glow.b * 0.1;
    // brightness of the picture drives the light; a black screen gives exactly zero light
    // a bright picture lights the seats, but never the whole room: the light is capped
    const targetEnergy = Math.min(0.7, Math.pow(luma, 1.2) * 0.75);
    this.screenEnergy += (targetEnergy - this.screenEnergy) * (1 - Math.exp(-dt * 5));
    this.screenLight.color.copy(this.glow);
    this.screenLight.intensity = 18 * this.screenEnergy; // at most ~13 for a white picture

    this.renderer.render(this.scene, this.camera);
    if (this.cssObj) this.css.render(this.cssScene, this.camera);
    this.onFrame?.(this.pose());
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    this.stage.removeEventListener('pointerdown', this.onDown);
    this.stage.removeEventListener('pointermove', this.onMove);
    this.stage.removeEventListener('pointerup', this.onUp);
    this.stage.removeEventListener('pointercancel', this.onUp);
    this.disableMotion();

    this.scene.traverse((obj) => {
      obj.geometry?.dispose?.();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        for (const value of Object.values(mat)) {
          if (value && value.isTexture) value.dispose();
        }
        mat.dispose();
      }
    });
    if (this.videoTex) this.videoTex.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss?.();
    this.renderer.domElement.remove();
    this.overlayHost.remove();
  }
}
