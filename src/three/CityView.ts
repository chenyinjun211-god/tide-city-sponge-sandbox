import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mulberry32 } from '../rng';
import { SimulationEngine, TANK_CAPACITY } from '../sim/engine';
import {
  CELL_SIZE,
  GRID_N,
  ROAD_LINES,
  RIVER_HALF_WIDTH,
  SurfaceKind,
  WORLD_SIZE,
  riverCenterZ,
  type BuildingLayout,
  type CityLayout
} from '../sim/layout';

export type CameraPreset = 'panorama' | 'river' | 'top' | 'street';

interface CameraTween {
  elapsed: number;
  duration: number;
  fromPosition: THREE.Vector3;
  toPosition: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
}

const tmpColor = new THREE.Color();
const dummy = new THREE.Object3D();

export class CityView {
  readonly container: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly layout: CityLayout;

  onBuildingClick: ((buildingId: number, x: number, z: number) => void) | null = null;

  private raycaster = new THREE.Raycaster();
  private pointerDown = { x: 0, y: 0 };
  private elapsed = 0;
  private lastFrameTime = performance.now();
  private cameraTween: CameraTween | null = null;

  private buildingMesh!: THREE.InstancedMesh;
  private flatRoofMesh!: THREE.InstancedMesh;
  private pitchedRoofMesh!: THREE.InstancedMesh;
  private flatRoofBuildings: BuildingLayout[] = [];
  private carBodyMesh!: THREE.InstancedMesh;
  private carCabinMesh!: THREE.InstancedMesh;
  private cars: Array<{ axis: 'x' | 'z'; line: number; lane: number; dir: number; speed: number; offset: number }> = [];
  private tankGroups: THREE.Group[] = [];
  private tankWaterMeshes: THREE.Mesh[] = [];
  private waterMesh!: THREE.Mesh;
  private waterGeometry!: THREE.BufferGeometry;
  private waterDepthTexture!: THREE.DataTexture;
  private waterMaterial!: THREE.ShaderMaterial;
  private riverMesh!: THREE.Mesh;
  private riverMaterial!: THREE.ShaderMaterial;
  private rain!: THREE.Points;
  private rainMaterial!: THREE.ShaderMaterial;
  private labelGroup = new THREE.Group();
  private groundColorAttribute!: THREE.BufferAttribute;
  private lastSurfaceKey = '';
  private lastWaterTime = -1;
  private highQuality = true;

  constructor(container: HTMLElement, layout: CityLayout) {
    this.container = container;
    this.layout = layout;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.domElement.className = 'city-canvas';
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(43, container.clientWidth / container.clientHeight, 0.1, 500);
    this.camera.position.set(148, 132, 148);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 1, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 245;
    this.controls.update();

    this.scene.background = new THREE.Color(0x0d1b24);
    this.scene.fog = new THREE.Fog(0x0d1b24, 185, 330);

    this.setupLights();
    this.scene.add(this.labelGroup);
    this.buildBase();
    this.buildTerrain();
    this.buildRoadMarkings();
    this.buildBuildings();
    this.buildVegetationAndLamps();
    this.buildCars();
    this.buildRiver();
    this.buildWaterField();
    this.buildTanks();
    this.buildRain();
    this.buildLabels();

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xdcefff, 0x52615a, 1.25);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1d2, 2.35);
    sun.position.set(72, 118, 48);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -96;
    sun.shadow.camera.right = 96;
    sun.shadow.camera.top = 96;
    sun.shadow.camera.bottom = -96;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 260;
    sun.shadow.bias = -0.00035;
    this.scene.add(sun);

    const fill = new THREE.DirectionalLight(0x91c9ff, 0.45);
    fill.position.set(-80, 50, -70);
    this.scene.add(fill);
  }

  private heightAt(x: number, z: number): number {
    const ix = Math.max(0, Math.min(GRID_N - 1, Math.floor((x + WORLD_SIZE / 2) / CELL_SIZE)));
    const iz = Math.max(0, Math.min(GRID_N - 1, Math.floor((z + WORLD_SIZE / 2) / CELL_SIZE)));
    return this.layout.elev[iz * GRID_N + ix];
  }

  private buildBase(): void {
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x26323b, roughness: 0.82, metalness: 0.05 });
    const base = new THREE.Mesh(new THREE.BoxGeometry(WORLD_SIZE + 5, 5, WORLD_SIZE + 5), baseMat);
    base.position.y = -3.35;
    base.receiveShadow = true;
    base.castShadow = true;
    this.scene.add(base);

    const rimMat = new THREE.MeshStandardMaterial({ color: 0x3d4c55, roughness: 0.7 });
    const rim = new THREE.Mesh(new THREE.BoxGeometry(WORLD_SIZE + 5.8, 0.35, WORLD_SIZE + 5.8), rimMat);
    rim.position.y = -0.72;
    rim.receiveShadow = true;
    this.scene.add(rim);
  }

  private buildTerrain(): void {
    const n = GRID_N;
    const count = n * n;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    const indices: number[] = [];

    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const i = iz * n + ix;
        const x = -WORLD_SIZE / 2 + (ix + 0.5) * CELL_SIZE;
        const z = -WORLD_SIZE / 2 + (iz + 0.5) * CELL_SIZE;
        positions[i * 3] = x;
        positions[i * 3 + 1] = this.layout.elev[i];
        positions[i * 3 + 2] = z;
        uvs[i * 2] = ix / (n - 1);
        uvs[i * 2 + 1] = iz / (n - 1);
      }
    }

    for (let iz = 0; iz < n - 1; iz++) {
      for (let ix = 0; ix < n - 1; ix++) {
        const a = iz * n + ix;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.groundColorAttribute = new THREE.BufferAttribute(colors, 3);
    geometry.setAttribute('color', this.groundColorAttribute);
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.02,
      side: THREE.DoubleSide
    });
    const terrain = new THREE.Mesh(geometry, material);
    terrain.receiveShadow = true;
    terrain.name = 'procedural-terrain';
    this.scene.add(terrain);
  }

  private updateGroundColors(engine: SimulationEngine): void {
    const c = tmpColor;
    for (let i = 0; i < GRID_N * GRID_N; i++) {
      const kind = this.layout.kind[i];
      const perm = engine.permFrac[i];
      const wet = Math.min(1, engine.depth[i] * 2.2);

      if (kind === SurfaceKind.Water) c.setHex(0x244b5c);
      else if (kind === SurfaceKind.Road) {
        c.setHex(0x39434c).lerp(new THREE.Color(0x263844), wet * 0.55);
        if (perm > 0.05) c.lerp(new THREE.Color(0x6fa99b), perm * 0.42);
      } else if (kind === SurfaceKind.Building) c.setHex(0x68727b);
      else if (kind === SurfaceKind.Green) c.setHex(0x5e9d6b).lerp(new THREE.Color(0x3f7654), wet * 0.25);
      else if (kind === SurfaceKind.Parking) {
        c.setHex(0x525d66).lerp(new THREE.Color(0x72b7a5), perm * 0.72);
        c.lerp(new THREE.Color(0x2b3c49), wet * 0.45);
      } else {
        c.setHex(0x879092).lerp(new THREE.Color(0x72b7a5), perm * 0.5);
      }

      this.groundColorAttribute.setXYZ(i, c.r, c.g, c.b);
    }
    this.groundColorAttribute.needsUpdate = true;
  }

  private buildRoadMarkings(): void {
    const dashGeometry = new THREE.BoxGeometry(0.18, 0.035, 2.3);
    const dashMaterial = new THREE.MeshStandardMaterial({ color: 0xd8d6c7, roughness: 0.65 });
    const max = ROAD_LINES.length * 2 * 42;
    const markings = new THREE.InstancedMesh(dashGeometry, dashMaterial, max);
    markings.receiveShadow = true;
    let count = 0;

    for (const line of ROAD_LINES) {
      for (let p = -76; p <= 76; p += 5.2) {
        dummy.position.set(line, this.heightAt(line, p) + 0.055, p);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        markings.setMatrixAt(count++, dummy.matrix);

        dummy.position.set(p, this.heightAt(p, line) + 0.055, line);
        dummy.rotation.set(0, Math.PI / 2, 0);
        dummy.updateMatrix();
        markings.setMatrixAt(count++, dummy.matrix);
      }
    }
    markings.count = count;
    markings.instanceMatrix.needsUpdate = true;
    this.scene.add(markings);
  }

  private makeFacadeTextures(): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
    const rng = mulberry32(77123);
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#d4dcde';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const emissive = document.createElement('canvas');
    emissive.width = 128;
    emissive.height = 256;
    const ectx = emissive.getContext('2d')!;
    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, 128, 256);

    const cols = 8;
    const rows = 18;
    const cw = 128 / cols;
    const rh = 256 / rows;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const lit = rng() > 0.62;
        ctx.fillStyle = lit ? '#34434d' : '#26343e';
        ctx.fillRect(x * cw + 3, y * rh + 3, cw - 6, rh - 6);
        if (lit) {
          ectx.fillStyle = rng() > 0.5 ? '#ffd58a' : '#b9e4ff';
          ectx.fillRect(x * cw + 4, y * rh + 4, cw - 8, rh - 8);
        }
      }
    }

    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    const emissiveMap = new THREE.CanvasTexture(emissive);
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    return { map, emissive: emissiveMap };
  }

  private buildBuildings(): void {
    const buildings = this.layout.buildings;
    const { map, emissive } = this.makeFacadeTextures();
    const bodyGeometry = new THREE.BoxGeometry(1, 1, 1);
    bodyGeometry.translate(0, 0.5, 0);
    const bodyMaterial = new THREE.MeshStandardMaterial({
      map,
      emissiveMap: emissive,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.42,
      roughness: 0.72,
      metalness: 0.04
    });

    this.buildingMesh = new THREE.InstancedMesh(bodyGeometry, bodyMaterial, buildings.length);
    this.buildingMesh.castShadow = true;
    this.buildingMesh.receiveShadow = true;

    const flat: BuildingLayout[] = [];
    const pitched: BuildingLayout[] = [];

    buildings.forEach((b, i) => {
      const y = this.heightAt(b.x, b.z) + 0.02;
      dummy.position.set(b.x, y, b.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      this.buildingMesh.setMatrixAt(i, dummy.matrix);
      tmpColor.setHSL(b.hue, b.saturation, b.lightness);
      this.buildingMesh.setColorAt(i, tmpColor);

      if (b.roofType === 1) pitched.push(b);
      else flat.push(b);
    });
    this.buildingMesh.instanceMatrix.needsUpdate = true;
    if (this.buildingMesh.instanceColor) this.buildingMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.buildingMesh);

    const roofGeometry = new THREE.BoxGeometry(1, 1, 1);
    roofGeometry.translate(0, 0.5, 0);
    const roofMaterial = new THREE.MeshStandardMaterial({ color: 0x59656d, roughness: 0.82 });
    this.flatRoofMesh = new THREE.InstancedMesh(roofGeometry, roofMaterial, flat.length);
    this.flatRoofMesh.castShadow = true;
    this.flatRoofBuildings = flat;

    flat.forEach((b, i) => {
      const y = this.heightAt(b.x, b.z) + b.h;
      dummy.position.set(b.x, y, b.z);
      dummy.scale.set(b.w + 0.28, 0.30, b.d + 0.28);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      this.flatRoofMesh.setMatrixAt(i, dummy.matrix);
      this.flatRoofMesh.setColorAt(i, tmpColor.setHex(0x59656d));
    });
    this.flatRoofMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.flatRoofMesh);

    const coneGeometry = new THREE.ConeGeometry(0.72, 1, 4);
    coneGeometry.translate(0, 0.5, 0);
    const pitchedMaterial = new THREE.MeshStandardMaterial({ color: 0xa85f4b, roughness: 0.86 });
    this.pitchedRoofMesh = new THREE.InstancedMesh(coneGeometry, pitchedMaterial, Math.max(1, pitched.length));
    this.pitchedRoofMesh.castShadow = true;
    pitched.forEach((b, i) => {
      const y = this.heightAt(b.x, b.z) + b.h;
      dummy.position.set(b.x, y, b.z);
      dummy.rotation.set(0, Math.PI / 4, 0);
      dummy.scale.set(Math.max(b.w, b.d) * 0.82, 2.1, Math.max(b.w, b.d) * 0.82);
      dummy.updateMatrix();
      this.pitchedRoofMesh.setMatrixAt(i, dummy.matrix);
    });
    this.pitchedRoofMesh.count = pitched.length;
    this.pitchedRoofMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.pitchedRoofMesh);
  }

  private buildVegetationAndLamps(): void {
    const rng = mulberry32(9917);
    const treePositions: Array<{ x: number; z: number; s: number }> = [];
    for (let iz = 1; iz < GRID_N - 1; iz += 2) {
      for (let ix = 1; ix < GRID_N - 1; ix += 2) {
        const i = iz * GRID_N + ix;
        if (this.layout.kind[i] === SurfaceKind.Green && rng() > 0.42) {
          const x = -80 + (ix + 0.5) * CELL_SIZE + (rng() - 0.5) * 1.8;
          const z = -80 + (iz + 0.5) * CELL_SIZE + (rng() - 0.5) * 1.8;
          treePositions.push({ x, z, s: 0.75 + rng() * 0.65 });
        }
      }
    }

    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.22, 2.2, 6);
    trunkGeo.translate(0, 1.1, 0);
    const trunkMesh = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x6b4a35, roughness: 0.9 }), treePositions.length);
    const crownGeo = new THREE.IcosahedronGeometry(1.35, 1);
    crownGeo.translate(0, 3.0, 0);
    const crownMesh = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color: 0x4f915f, roughness: 0.86 }), treePositions.length);
    crownMesh.castShadow = true;

    treePositions.forEach((p, i) => {
      const y = this.heightAt(p.x, p.z);
      dummy.position.set(p.x, y, p.z);
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.scale.setScalar(p.s);
      dummy.updateMatrix();
      trunkMesh.setMatrixAt(i, dummy.matrix);
      crownMesh.setMatrixAt(i, dummy.matrix);
      crownMesh.setColorAt(i, tmpColor.setHSL(0.31 + rng() * 0.05, 0.34 + rng() * 0.12, 0.38 + rng() * 0.12));
    });
    trunkMesh.instanceMatrix.needsUpdate = true;
    crownMesh.instanceMatrix.needsUpdate = true;
    if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
    this.scene.add(trunkMesh, crownMesh);

    const lampPositions: Array<{ x: number; z: number; rot: number }> = [];
    for (const line of ROAD_LINES) {
      for (let p = -72; p <= 72; p += 18) {
        lampPositions.push({ x: line + 3.7, z: p, rot: 0 });
        lampPositions.push({ x: p, z: line + 3.7, rot: Math.PI / 2 });
      }
    }
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 4.2, 6);
    poleGeo.translate(0, 2.1, 0);
    const poleMesh = new THREE.InstancedMesh(poleGeo, new THREE.MeshStandardMaterial({ color: 0x303b42, roughness: 0.6 }), lampPositions.length);
    const bulbGeo = new THREE.SphereGeometry(0.22, 8, 6);
    bulbGeo.translate(0, 4.25, 0);
    const bulbMesh = new THREE.InstancedMesh(bulbGeo, new THREE.MeshStandardMaterial({
      color: 0xffe3a3,
      emissive: 0xffc86b,
      emissiveIntensity: 1.4
    }), lampPositions.length);

    lampPositions.forEach((p, i) => {
      const y = this.heightAt(p.x, p.z);
      dummy.position.set(p.x, y, p.z);
      dummy.rotation.set(0, p.rot, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      poleMesh.setMatrixAt(i, dummy.matrix);
      bulbMesh.setMatrixAt(i, dummy.matrix);
    });
    poleMesh.instanceMatrix.needsUpdate = true;
    bulbMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(poleMesh, bulbMesh);
  }

  private buildCars(): void {
    const rng = mulberry32(44021);
    const colors = [0xe85d5d, 0x4d8fe8, 0xf2c14e, 0xe8edf0, 0x354b5e, 0x65b98d];
    const maxCars = 84;
    const bodyGeo = new THREE.BoxGeometry(2.5, 0.55, 1.18);
    bodyGeo.translate(0, 0.42, 0);
    const cabinGeo = new THREE.BoxGeometry(1.25, 0.48, 1.02);
    cabinGeo.translate(-0.15, 0.88, 0);

    this.carBodyMesh = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.18 }), maxCars);
    this.carCabinMesh = new THREE.InstancedMesh(cabinGeo, new THREE.MeshStandardMaterial({ color: 0x20313d, roughness: 0.28, metalness: 0.25 }), maxCars);
    this.carBodyMesh.castShadow = true;
    this.carCabinMesh.castShadow = true;

    for (let i = 0; i < maxCars; i++) {
      const axis = rng() > 0.5 ? 'x' : 'z';
      const line = ROAD_LINES[Math.floor(rng() * ROAD_LINES.length)];
      const dir = rng() > 0.5 ? 1 : -1;
      const lane = dir > 0 ? 1.35 : -1.35;
      this.cars.push({
        axis,
        line,
        lane,
        dir,
        speed: 9 + rng() * 7,
        offset: rng() * 164 - 82
      });
      this.carBodyMesh.setColorAt(i, tmpColor.setHex(colors[Math.floor(rng() * colors.length)]));
    }
    if (this.carBodyMesh.instanceColor) this.carBodyMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.carBodyMesh, this.carCabinMesh);
  }

  private updateCars(trafficClock: number): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const travel = ((car.offset + trafficClock * car.speed * car.dir) % 164 + 164) % 164 - 82;
      let x = travel;
      let z = car.line + car.lane;
      let rot = car.dir > 0 ? 0 : Math.PI;

      if (car.axis === 'z') {
        x = car.line + car.lane;
        z = travel;
        rot = car.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
      }

      const y = this.heightAt(x, z) + 0.06;
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      this.carBodyMesh.setMatrixAt(i, dummy.matrix);
      this.carCabinMesh.setMatrixAt(i, dummy.matrix);
    }
    this.carBodyMesh.instanceMatrix.needsUpdate = true;
    this.carCabinMesh.instanceMatrix.needsUpdate = true;
  }

  private buildRiver(): void {
    const segments = 96;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i <= segments; i++) {
      const x = -WORLD_SIZE / 2 + (i / segments) * WORLD_SIZE;
      const zc = riverCenterZ(x);
      positions.push(x, 0, zc - RIVER_HALF_WIDTH * 1.12, x, 0, zc + RIVER_HALF_WIDTH * 1.12);
      uvs.push(i / segments, 0, i / segments, 1);
      if (i < segments) {
        const a = i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    this.riverMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 vUv;
        uniform float uTime;
        void main() {
          float wave = sin(vUv.x * 90.0 + uTime * 1.8) * sin(vUv.y * 18.0 - uTime * 1.2);
          vec3 deep = vec3(0.08, 0.34, 0.48);
          vec3 shallow = vec3(0.25, 0.68, 0.78);
          vec3 col = mix(deep, shallow, 0.42 + wave * 0.08);
          float edge = smoothstep(0.0, 0.12, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
          gl_FragColor = vec4(col, 0.82 * edge + 0.08);
        }
      `
    });

    this.riverMesh = new THREE.Mesh(geo, this.riverMaterial);
    this.riverMesh.position.y = -0.62;
    this.riverMesh.renderOrder = 2;
    this.scene.add(this.riverMesh);
  }

  private buildWaterField(): void {
    const n = GRID_N;
    const positions = new Float32Array(n * n * 3);
    const uvs = new Float32Array(n * n * 2);
    const indices: number[] = [];

    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const i = iz * n + ix;
        const x = -WORLD_SIZE / 2 + (ix + 0.5) * CELL_SIZE;
        const z = -WORLD_SIZE / 2 + (iz + 0.5) * CELL_SIZE;
        positions[i * 3] = x;
        positions[i * 3 + 1] = this.layout.elev[i] + 0.05;
        positions[i * 3 + 2] = z;
        uvs[i * 2] = ix / (n - 1);
        uvs[i * 2 + 1] = iz / (n - 1);
      }
    }
    for (let iz = 0; iz < n - 1; iz++) {
      for (let ix = 0; ix < n - 1; ix++) {
        const a = iz * n + ix;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    this.waterGeometry = new THREE.BufferGeometry();
    this.waterGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.waterGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.waterGeometry.setIndex(indices);

    this.waterDepthTexture = new THREE.DataTexture(
      new Float32Array(n * n),
      n,
      n,
      THREE.RedFormat,
      THREE.FloatType
    );
    this.waterDepthTexture.minFilter = THREE.NearestFilter;
    this.waterDepthTexture.magFilter = THREE.NearestFilter;
    this.waterDepthTexture.needsUpdate = true;

    this.waterMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uDepth: { value: this.waterDepthTexture },
        uTime: { value: 0 }
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D uDepth;
        uniform float uTime;

        void main() {
          float depth = texture2D(uDepth, vUv).r;
          if (depth < 0.008) discard;

          vec3 shallow = vec3(0.36, 0.88, 1.0);
          vec3 middle = vec3(0.08, 0.43, 0.82);
          vec3 deep = vec3(0.20, 0.18, 0.55);
          vec3 color = mix(shallow, middle, smoothstep(0.04, 0.22, depth));
          color = mix(color, deep, smoothstep(0.22, 0.55, depth));

          float rippleA = sin(vUv.x * 150.0 + uTime * 2.4) * sin(vUv.y * 132.0 - uTime * 1.8);
          float rippleB = sin((vUv.x + vUv.y) * 90.0 - uTime * 3.1);
          float ripple = (rippleA + rippleB) * 0.5;
          color += ripple * 0.035;

          float alpha = clamp(0.20 + depth * 1.55 + ripple * 0.03, 0.24, 0.80);
          gl_FragColor = vec4(color, alpha);
        }
      `
    });

    this.waterMesh = new THREE.Mesh(this.waterGeometry, this.waterMaterial);
    this.waterMesh.renderOrder = 4;
    this.scene.add(this.waterMesh);
  }

  private buildTanks(): void {
    const concrete = new THREE.MeshStandardMaterial({ color: 0xb8c4c7, roughness: 0.78 });
    const darkConcrete = new THREE.MeshStandardMaterial({ color: 0x7d8b90, roughness: 0.82 });
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x2f9ed8,
      transparent: true,
      opacity: 0.72,
      roughness: 0.25,
      metalness: 0.05
    });

    for (const site of this.layout.tanks) {
      const group = new THREE.Group();
      const y = this.heightAt(site.x, site.z);
      group.position.set(site.x, y, site.z);
      group.rotation.y = site.rotation;

      const pad = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.28, 7.2), darkConcrete);
      pad.position.y = 0.14;
      pad.receiveShadow = true;
      group.add(pad);

      const body = new THREE.Mesh(new THREE.BoxGeometry(7.4, 2.25, 5.2), concrete);
      body.position.y = 1.35;
      body.castShadow = true;
      body.receiveShadow = true;
      group.add(body);

      const fillGeo = new THREE.BoxGeometry(6.7, 1.65, 4.5);
      fillGeo.translate(0, 0.825, 0);
      const fill = new THREE.Mesh(fillGeo, waterMat);
      fill.position.y = 0.34;
      fill.scale.y = 0.05;
      group.add(fill);
      this.tankWaterMeshes.push(fill);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(7.8, 0.22, 5.6), darkConcrete);
      cap.position.y = 2.58;
      cap.castShadow = true;
      group.add(cap);

      group.visible = false;
      this.tankGroups.push(group);
      this.scene.add(group);
    }
  }

  private buildRain(): void {
    const count = 1500;
    const positions = new Float32Array(count * 3);
    const rng = mulberry32(8128);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rng() - 0.5) * 175;
      positions[i * 3 + 1] = rng() * 82;
      positions[i * 3 + 2] = (rng() - 0.5) * 175;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.rainMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.42 }
      },
      vertexShader: `
        uniform float uTime;
        void main() {
          vec3 p = position;
          p.y = mod(p.y - uTime * 48.0, 82.0);
          p.x += (82.0 - p.y) * 0.055;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(230.0 / -mv.z, 3.0, 13.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        void main() {
          vec2 uv = gl_PointCoord;
          float horizontal = smoothstep(0.18, 0.5, abs(uv.x - 0.5));
          float vertical = smoothstep(0.0, 0.18, uv.y) * smoothstep(1.0, 0.72, uv.y);
          float alpha = (1.0 - horizontal) * vertical * uOpacity;
          if (alpha < 0.02) discard;
          gl_FragColor = vec4(0.68, 0.84, 1.0, alpha);
        }
      `
    });

    this.rain = new THREE.Points(geo, this.rainMaterial);
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 8;
    this.scene.add(this.rain);
  }

  private makeTextSprite(text: string, color = '#eaf8ff'): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgba(15, 31, 42, 0.72)';
    roundRect(ctx, 18, 24, 476, 80, 24);
    ctx.fill();
    ctx.strokeStyle = 'rgba(130, 220, 255, 0.55)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.font = '600 42px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 65);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(13, 3.25, 1);
    sprite.renderOrder = 20;
    return sprite;
  }

  private buildLabels(): void {
    const riverLabel = this.makeTextSprite('潮汐河 · 水位联动');
    riverLabel.position.set(-34, 5.2, riverCenterZ(-34));
    this.labelGroup.add(riverLabel);

    const tankLabel = this.makeTextSprite('调蓄池削峰', '#bff5d2');
    tankLabel.position.set(36, 6.2, riverCenterZ(36) + 9);
    tankLabel.name = 'tank-label';
    this.labelGroup.add(tankLabel);

    const floodLabel = this.makeTextSprite('低洼易涝路口', '#ffd6a3');
    floodLabel.position.set(-40, 4.2, -40);
    this.labelGroup.add(floodLabel);
  }

  setLabelsVisible(visible: boolean): void {
    this.labelGroup.visible = visible;
  }

  updateGreenRoofs(ratio: number): void {
    const target = ratio / 100;
    this.flatRoofBuildings.forEach((b, i) => {
      const green = b.greenRank <= target;
      tmpColor.setHex(green ? 0x55b96c : 0x59656d);
      this.flatRoofMesh.setColorAt(i, tmpColor);
    });
    if (this.flatRoofMesh.instanceColor) this.flatRoofMesh.instanceColor.needsUpdate = true;
  }

  sync(engine: SimulationEngine): void {
    const p = engine.params;
    const surfaceKey = `${p.impervious}-${p.permeable}-${p.greenRoof}-${p.tanks}`;
    if (surfaceKey !== this.lastSurfaceKey) {
      this.updateGroundColors(engine);
      this.updateGreenRoofs(p.greenRoof);
      this.tankGroups.forEach((group, i) => {
        group.visible = i < p.tanks;
      });
      this.lastSurfaceKey = surfaceKey;
    }

    this.riverMesh.position.y = engine.riverLevel;
    this.riverMaterial.uniforms.uTime.value = this.elapsed;

    for (let i = 0; i < this.tankWaterMeshes.length; i++) {
      const ratio = engine.tankVolume[i] / TANK_CAPACITY;
      const fill = this.tankWaterMeshes[i];
      fill.scale.y = Math.max(0.04, ratio * 1.55);
      fill.visible = i < p.tanks;
    }

    this.updateCars(engine.trafficClock);

    if (engine.time !== this.lastWaterTime) {
      const depthData = this.waterDepthTexture.image.data as Float32Array;
      const pos = this.waterGeometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < engine.depth.length; i++) {
        depthData[i] = engine.depth[i];
        const d = engine.depth[i];
        pos.setY(i, this.layout.elev[i] + 0.035 + Math.min(d, 0.55) * 0.55);
      }
      this.waterDepthTexture.needsUpdate = true;
      pos.needsUpdate = true;
      this.lastWaterTime = engine.time;
    }
    this.waterMaterial.uniforms.uTime.value = this.elapsed;

    const rainCount = Math.floor((p.rain / 100) * 1500);
    this.rain.geometry.setDrawRange(0, rainCount);
    this.rainMaterial.uniforms.uTime.value = this.elapsed;
    this.rainMaterial.uniforms.uOpacity.value = 0.18 + (p.rain / 100) * 0.34;
    this.rain.visible = p.rain > 3;
  }

  private handlePointerDown = (event: PointerEvent): void => {
    this.pointerDown.x = event.clientX;
    this.pointerDown.y = event.clientY;
  };

  private handlePointerUp = (event: PointerEvent): void => {
    const moved = Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y);
    if (moved > 6 || !this.onBuildingClick) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(pointer, this.camera);
    const hits = this.raycaster.intersectObject(this.buildingMesh, false);
    if (hits.length > 0 && hits[0].instanceId !== undefined) {
      const id = hits[0].instanceId;
      const b = this.layout.buildings[id];
      if (b) this.onBuildingClick(id, b.x, b.z);
    }
  };

  setCameraPreset(preset: CameraPreset): void {
    const targets: Record<CameraPreset, { pos: THREE.Vector3; target: THREE.Vector3 }> = {
      panorama: { pos: new THREE.Vector3(148, 132, 148), target: new THREE.Vector3(0, 1, 0) },
      river: { pos: new THREE.Vector3(58, 42, 68), target: new THREE.Vector3(2, 0, 2) },
      top: { pos: new THREE.Vector3(0.01, 172, 0.01), target: new THREE.Vector3(0, 0, 0) },
      street: { pos: new THREE.Vector3(24, 5.8, 35), target: new THREE.Vector3(-4, 1.4, 12) }
    };
    const next = targets[preset];
    this.cameraTween = {
      elapsed: 0,
      duration: 1.15,
      fromPosition: this.camera.position.clone(),
      toPosition: next.pos,
      fromTarget: this.controls.target.clone(),
      toTarget: next.target
    };
  }

  private updateCameraTween(dt: number): void {
    if (!this.cameraTween) return;
    this.cameraTween.elapsed += dt;
    const t = Math.min(1, this.cameraTween.elapsed / this.cameraTween.duration);
    const eased = 1 - Math.pow(1 - t, 3);
    this.camera.position.lerpVectors(this.cameraTween.fromPosition, this.cameraTween.toPosition, eased);
    this.controls.target.lerpVectors(this.cameraTween.fromTarget, this.cameraTween.toTarget, eased);
    if (t >= 1) this.cameraTween = null;
  }

  resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  setQuality(high: boolean): void {
    this.highQuality = high;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, high ? 1.75 : 1.15));
  }

  renderSingle(engine: SimulationEngine): void {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    this.elapsed += dt;
    this.updateCameraTween(dt);
    this.controls.update();
    this.sync(engine);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, this.renderer.domElement.width, this.renderer.domElement.height);
    this.renderer.render(this.scene, this.camera);
  }

  renderSplit(left: SimulationEngine, right: SimulationEngine): void {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    this.elapsed += dt;
    this.updateCameraTween(dt);
    this.controls.update();

    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const halfW = Math.floor(size.x / 2);
    this.renderer.setScissorTest(true);

    this.sync(left);
    this.renderer.setViewport(0, 0, halfW, size.y);
    this.renderer.setScissor(0, 0, halfW, size.y);
    this.renderer.render(this.scene, this.camera);

    this.sync(right);
    this.renderer.setViewport(halfW, 0, size.x - halfW, size.y);
    this.renderer.setScissor(halfW, 0, size.x - halfW, size.y);
    this.renderer.render(this.scene, this.camera);

    this.renderer.setScissorTest(false);
  }

  dispose(): void {
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
