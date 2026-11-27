import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const WHEEL_IDS = new Set([19, 20, 21, 22]);
const ALL_WHEEL_IDS = new Set([6, 18, 19, 20, 21, 22, 26]);
const PAINTS = {
  silver: 0xaeb5bd, white: 0xe7e7e3, black: 0x14161a,
  blue: 0x1f385c, red: 0x8a1822, green: 0x425449,
};

// Volumetric Light Ray Shaders with deep Gaussian-style silhouette & end dissolve
const rayVertexShader = `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying float vProgress;
  varying vec3 vWorldPos;
  uniform float uHeight;

  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vec4 mvPosition = viewMatrix * worldPosition;
    vViewDir = normalize(-mvPosition.xyz);
    vProgress = clamp(position.z / uHeight, 0.0, 1.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const rayFragmentShader = `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying float vProgress;
  varying vec3 vWorldPos;

  void main() {
    vec3 normal = normalize(vNormal);
    vec3 viewDir = normalize(vViewDir);

    // 1. Deep silhouette dissolve: fades smoothly across the full width and hits 0.0 well before the edge
    float d = clamp(dot(normal, viewDir), 0.0, 1.0);
    float edgeFade = pow(d, 3.0) * pow(smoothstep(0.12, 0.96, d), 2.5);

    // 2. Soft longitudinal dissolve: melts into darkness before the beam ends
    float endFade = pow(smoothstep(0.95, 0.0, vProgress), 2.2);

    // 3. Soft ramp-up right out of the headlight housing
    float rootFade = smoothstep(0.0, 0.05, vProgress);

    // 4. Soft floor dissolve so the beam never clips harshly against the road plane
    float floorFade = smoothstep(-0.02, 0.35, vWorldPos.y);

    float totalAlpha = edgeFade * endFade * rootFade * floorFade * uOpacity;
    vec3 beamColor = mix(vec3(1.0, 1.0, 1.0), uColor, clamp(vProgress * 0.75 + (1.0 - d) * 0.5, 0.0, 1.0));

    gl_FragColor = vec4(beamColor, totalAlpha);
  }
`;

export class VehicleScene {
  constructor(container, onProgress) {
    this.container = container;
    this.onProgress = onProgress;
    this.parts = {};
    this.targets = {};
    this.state = { locked: false, lights: false, charge: false, moving: false };
    this.targetRayOpacity = 0.0;
    this.currentRayOpacity = 0.0;
    this.paused = false;

    this.wheelPivots = {
      wheelFrontRight: new THREE.Vector3(0.82, 0.36, 1.42),
      wheelFrontLeft: new THREE.Vector3(-0.82, 0.36, 1.42),
      wheelRearRight: new THREE.Vector3(0.82, 0.36, -1.42),
      wheelRearLeft: new THREE.Vector3(-0.82, 0.36, -1.42),
    };

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.05, 100);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x060709, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.minDistance = 4.7;
    this.controls.maxDistance = 11;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minPolarAngle = 0.08;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.65;
    this.controls.zoomSpeed = 0.75;
    this.controls.autoRotateSpeed = 0.65;
    this.controls.target.set(0, 0.68, 0);
    this.camera.position.set(4.35, 2.25, 5.35);
    this.controls.update();

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.clock = new THREE.Clock();
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.setupEnvironment();
    this.bindPicking();
  }

  setupEnvironment() {
    this.scene.background = new THREE.Color(0x060709);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(room, 0.04).texture;
    this.scene.environmentIntensity = 0.3;
    room.dispose();
    pmrem.dispose();

    this.scene.add(new THREE.HemisphereLight(0x181e28, 0x040507, 0.4));

    // Studio key spotlight
    const keySpot = new THREE.SpotLight(0xffffff, 8.5, 18, Math.PI / 4.2, 0.65, 1.4);
    keySpot.position.set(2.6, 6.2, 3.4);
    const keyTarget = new THREE.Object3D();
    keyTarget.position.set(0.1, 0.6, 0.7);
    this.scene.add(keyTarget);
    keySpot.target = keyTarget;
    keySpot.castShadow = true;
    keySpot.shadow.mapSize.set(2048, 2048);
    keySpot.shadow.bias = -0.00015;
    this.scene.add(keySpot);

    // Overhead roofline highlight
    const roofStrip = new THREE.SpotLight(0xedf3fc, 4.8, 15, Math.PI / 5, 0.85, 1.8);
    roofStrip.position.set(0, 7.2, 0.2);
    const roofTarget = new THREE.Object3D();
    roofTarget.position.set(0, 0.7, 0);
    this.scene.add(roofTarget);
    roofStrip.target = roofTarget;
    this.scene.add(roofStrip);

    // Studio rim and fill
    const rim = new THREE.DirectionalLight(0x7695bc, 1.6);
    rim.position.set(-4.5, 3.5, -4);
    this.scene.add(rim);

    const fill = new THREE.DirectionalLight(0x2d3440, 0.75);
    fill.position.set(-3.2, 1.8, 3.8);
    this.scene.add(fill);

    this.createCarpetRoad();
    this.createContactShadow();
    this.createLightRays();
  }

  createCarpetRoad() {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 1024;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#06070a';
    ctx.fillRect(0, 0, 512, 1024);

    const imgData = ctx.getImageData(0, 0, 512, 1024);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const noise = (Math.random() - 0.5) * 8;
      data[i] = Math.min(255, Math.max(0, data[i] + noise));
      data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + noise));
      data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + noise));
    }
    ctx.putImageData(imgData, 0, 0);

    const longMask = ctx.createLinearGradient(0, 0, 0, 1024);
    longMask.addColorStop(0, 'rgba(6,7,9,1)');
    longMask.addColorStop(0.12, 'rgba(6,7,9,0)');
    longMask.addColorStop(0.88, 'rgba(6,7,9,0)');
    longMask.addColorStop(1, 'rgba(6,7,9,1)');
    ctx.fillStyle = longMask;
    ctx.fillRect(0, 0, 512, 1024);

    const roadTex = new THREE.CanvasTexture(canvas);
    roadTex.wrapS = THREE.RepeatWrapping;
    roadTex.wrapT = THREE.ClampToEdgeWrapping;
    roadTex.repeat.set(10, 1);

    const roadGeom = new THREE.PlaneGeometry(30, 24);
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex,
      color: 0x08090c,
      roughness: 0.98,
      metalness: 0.02,
    });

    const road = new THREE.Mesh(roadGeom, roadMat);
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, 0.001, 1.2);
    road.receiveShadow = true;
    this.scene.add(road);
  }

  createContactShadow() {
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = shadowCanvas.height = 512;
    const ctx = shadowCanvas.getContext('2d');
    const gradient = ctx.createRadialGradient(256, 256, 24, 256, 256, 252);
    gradient.addColorStop(0, 'rgba(0,0,0,0.92)');
    gradient.addColorStop(0.38, 'rgba(0,0,0,0.6)');
    gradient.addColorStop(0.72, 'rgba(0,0,0,0.18)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 512, 512);

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(6.6, 3.4),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(shadowCanvas),
        transparent: true,
        depthWrite: false,
        opacity: 0.9,
      })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.rotation.z = Math.PI / 2;
    shadow.position.y = 0.003;
    this.scene.add(shadow);
  }

  createLightRays() {
    const beamLength = 9.0;
    const lensRadius = 0.18;
    const spreadRadius = 2.6;

    this.headlightRayUniforms = {
      uColor: { value: new THREE.Color(0xc8e2ff) },
      uOpacity: { value: 0.0 },
      uHeight: { value: beamLength },
    };

    // FrontSide prevents double-wall additive blowout and floor-clipping seams
    this.headlightRayMaterial = new THREE.ShaderMaterial({
      uniforms: this.headlightRayUniforms,
      vertexShader: rayVertexShader,
      fragmentShader: rayFragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      depthWrite: false,
    });

    const createRayBeam = (x, y, z, tx, ty, tz) => {
      const group = new THREE.Group();
      group.position.set(x, y, z);
      group.lookAt(tx, ty, tz);

      // Tapered open cylinder starts at realistic headlight width (0.18) and flares wide (2.6) for misty dissolve
      const geom = new THREE.CylinderGeometry(lensRadius, spreadRadius, beamLength, 64, 32, true);
      geom.translate(0, -beamLength / 2, 0);
      geom.rotateX(-Math.PI / 2);

      const mesh = new THREE.Mesh(geom, this.headlightRayMaterial);
      mesh.renderOrder = 25;
      group.add(mesh);
      return group;
    };

    this.leftRay = createRayBeam(-0.72, 0.62, 2.04, -0.95, 0.25, 10.5);
    this.rightRay = createRayBeam(0.72, 0.62, 2.04, 0.95, 0.25, 10.5);
    this.scene.add(this.leftRay);
    this.scene.add(this.rightRay);

    // Studio overhead ambient beam
    const studioLength = 9.0;
    this.studioRayUniforms = {
      uColor: { value: new THREE.Color(0xeef4fc) },
      uOpacity: { value: 0.16 },
      uHeight: { value: studioLength },
    };

    const studioRayMaterial = new THREE.ShaderMaterial({
      uniforms: this.studioRayUniforms,
      vertexShader: rayVertexShader,
      fragmentShader: rayFragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      depthWrite: false,
    });

    const studioBeamGeom = new THREE.CylinderGeometry(0.45, 2.6, studioLength, 64, 32, true);
    studioBeamGeom.translate(0, -studioLength / 2, 0);
    studioBeamGeom.rotateX(-Math.PI / 2);

    this.studioRayGroup = new THREE.Group();
    this.studioRayGroup.position.set(2.6, 6.2, 3.4);
    this.studioRayGroup.lookAt(0.1, 0.6, 0.7);

    const studioRayMesh = new THREE.Mesh(studioBeamGeom, studioRayMaterial);
    this.studioRayGroup.add(studioRayMesh);
    this.scene.add(this.studioRayGroup);
  }

  async load() {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync('./models/car-vf7.glb', event => {
      if (event.total) this.onProgress?.((event.loaded / event.total) * 0.85);
    });
    this.onProgress?.(0.88);
    gltf.scene.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(gltf.scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = 4.65 / size.z;
    const normalize = new THREE.Matrix4()
      .makeTranslation(-center.x, -box.min.y, -center.z)
      .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale));

    this.vehicle = new THREE.Group();
    this.scene.add(this.vehicle);
    this.createMaterials();

    const sourceMeshes = [];
    gltf.scene.traverse(object => { if (object.isMesh) sourceMeshes.push(object); });

    [19, 20, 21, 22].forEach(id => {
      if (sourceMeshes[id]) {
        const geom = sourceMeshes[id].geometry.clone();
        geom.applyMatrix4(sourceMeshes[id].matrixWorld);
        geom.applyMatrix4(normalize);
        geom.computeBoundingBox();
        const c = geom.boundingBox.getCenter(new THREE.Vector3());
        const key = (c.z > 0 ? 'wheelFront' : 'wheelRear') + (c.x > 0 ? 'Right' : 'Left');
        this.wheelPivots[key].copy(c);
        geom.dispose();
      }
    });

    sourceMeshes.forEach((source, index) => {
      const geometry = source.geometry.clone();
      geometry.applyMatrix4(source.matrixWorld);
      geometry.applyMatrix4(normalize);
      this.partitionGeometry(geometry, index);
      source.geometry.dispose();
    });

    this.setupLightingEffects();
    this.createChargePort();
    this.onProgress?.(0.96);
    this.animate();
    this.onProgress?.(1);
    return this;
  }

  createMaterials() {
    this.paint = new THREE.MeshPhysicalMaterial({
      color: PAINTS.red,
      metalness: 0.65,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });

    this.materials = [
      this.paint, // [0] Exterior Body Paint
      new THREE.MeshPhysicalMaterial({ color: 0x0d0f12, metalness: 0.55, roughness: 0.2, clearcoat: 0.8, clearcoatRoughness: 0.1 }), // [1] Gloss Black (Model 2, Model 4)
      new THREE.MeshStandardMaterial({ color: 0x121417, metalness: 0.08, roughness: 0.85 }), // [2] Matte Black Plastic
      new THREE.MeshStandardMaterial({ color: 0xd8dde2, metalness: 0.95, roughness: 0.12 }), // [3] Polished Chrome Badges
      // [4] Front Lights: Transparent optical lens
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        emissive: 0xffffff,
        emissiveIntensity: 0.0,
        transparent: true,
        opacity: 0.42,
        roughness: 0.08,
        metalness: 0.1,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        depthWrite: false,
      }),
      // [5] Rear Lights: Red
      new THREE.MeshPhysicalMaterial({
        color: 0x4a0a10,
        emissive: 0xff1e28,
        emissiveIntensity: 0.0,
        transparent: true,
        opacity: 0.5,
        roughness: 0.08,
        metalness: 0.1,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        depthWrite: false,
      }),
      new THREE.MeshStandardMaterial({ color: 0x181a1d, roughness: 0.92, metalness: 0.02 }), // [6] Rubber Tyres
      new THREE.MeshStandardMaterial({ color: 0x7c828a, metalness: 0.85, roughness: 0.28 }), // [7] Wheel Rims Alloy
      new THREE.MeshPhysicalMaterial({
        color: 0x0c1117,
        metalness: 0.05,
        roughness: 0.04,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
      }), // [8] Glass
      new THREE.MeshPhysicalMaterial({
        color: 0x7a5d59,
        roughness: 0.55,
        metalness: 0.04,
        clearcoat: 0.22,
        clearcoatRoughness: 0.35,
      }), // [9] Interior Seats & Headrests (#7a5d59 Leather)
    ];
  }

  setupLightingEffects() {
    this.leftHeadlight = new THREE.SpotLight(0xe8f2ff, 0, 18, Math.PI / 4.2, 0.95, 1.2);
    this.leftHeadlight.position.set(-0.72, 0.62, 2.04);
    this.leftTarget = new THREE.Object3D();
    this.leftTarget.position.set(-0.95, 0.05, 10.5);
    this.scene.add(this.leftTarget);
    this.leftHeadlight.target = this.leftTarget;
    this.vehicle.add(this.leftHeadlight);

    this.rightHeadlight = new THREE.SpotLight(0xe8f2ff, 0, 18, Math.PI / 4.2, 0.95, 1.2);
    this.rightHeadlight.position.set(0.72, 0.62, 2.04);
    this.rightTarget = new THREE.Object3D();
    this.rightTarget.position.set(0.95, 0.05, 10.5);
    this.scene.add(this.rightTarget);
    this.rightHeadlight.target = this.rightTarget;
    this.vehicle.add(this.rightHeadlight);

    this.frontGlow = new THREE.PointLight(0xdbe9ff, 0, 5, 1.6);
    this.frontGlow.position.set(0, 0.75, 2.2);
    this.vehicle.add(this.frontGlow);

    this.rearLight = new THREE.PointLight(0xff1e28, 0, 5, 1.8);
    this.rearLight.position.set(0, 0.88, -2.25);
    this.vehicle.add(this.rearLight);
  }

  partitionGeometry(geometry, id) {
    const pos = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const sourceIndex = geometry.index ? geometry.index.array : Uint32Array.from({ length: pos.count }, (_, i) => i);
    const buckets = new Map();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    const addTriangle = (part, material, a, b, d) => {
      const key = `${part}:${material}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(a, b, d);
    };

    let wheelCenter = null;
    if (WHEEL_IDS.has(id)) {
      geometry.computeBoundingBox();
      wheelCenter = geometry.boundingBox.getCenter(new THREE.Vector3());
    }

    for (let i = 0; i < sourceIndex.length; i += 3) {
      const a = sourceIndex[i], b = sourceIndex[i + 1], d = sourceIndex[i + 2];
      c.set((pos.getX(a) + pos.getX(b) + pos.getX(d)) / 3, (pos.getY(a) + pos.getY(b) + pos.getY(d)) / 3, (pos.getZ(a) + pos.getZ(b) + pos.getZ(d)) / 3);
      n.set((normal.getX(a) + normal.getX(b) + normal.getX(d)) / 3, (normal.getY(a) + normal.getY(b) + normal.getY(d)) / 3, (normal.getZ(a) + normal.getZ(b) + normal.getZ(d)) / 3).normalize();
      let material = this.materialForTriangle(c, n, id, wheelCenter);
      let part = 'body';

      if (ALL_WHEEL_IDS.has(id)) {
        const isFront = c.z > 0;
        const isRight = c.x > 0;
        part = (isFront ? 'wheelFront' : 'wheelRear') + (isRight ? 'Right' : 'Left');
      }

      addTriangle(part, material, a, b, d);
    }

    const grouped = new Map();
    for (const [key, indices] of buckets) {
      const [part, material] = key.split(':');
      if (!grouped.has(part)) grouped.set(part, []);
      grouped.get(part).push({ material: Number(material), indices });
    }

    for (const [part, groups] of grouped) {
      const partGeometry = new THREE.BufferGeometry();
      for (const [name, attribute] of Object.entries(geometry.attributes)) partGeometry.setAttribute(name, attribute);
      const indices = [];
      groups.forEach(group => {
        const start = indices.length;
        for (const index of group.indices) indices.push(index);
        partGeometry.addGroup(start, group.indices.length, group.material);
      });
      partGeometry.setIndex(indices);
      partGeometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(partGeometry, this.materials);
      mesh.castShadow = id !== 24 && id !== 23 && id !== 3 && id !== 8;
      mesh.receiveShadow = true;
      mesh.userData.part = part;
      mesh.name = `model_${id}_${part}`;

      if (id === 23 || id === 3 || id === 8) mesh.renderOrder = 15;
      if (id === 24) mesh.renderOrder = 20;

      if (part === 'body') {
        this.vehicle.add(mesh);
      } else {
        if (!this.parts[part]) this.createPartPivot(part);
        mesh.position.copy(this.parts[part].userData.offset);
        this.parts[part].add(mesh);
      }
    }
    geometry.dispose();
  }

  materialForTriangle(c, n, id) {
    if (WHEEL_IDS.has(id)) return 6;
    if ([6, 18, 26].includes(id)) return 7;

    if (id === 2 || id === 4) return 1;

    // Model 23: Front lights = White (4), Rear lights = Red (5)
    if (id === 23) {
      return c.z > 0 ? 4 : 5;
    }

    // Model 14: Headrests
    if (id === 14) return 9;

    // Model 11 & 12: Seats & Cushions (#7a5d59 Leather)
    if (id === 11 || id === 12) {
      if (c.z > 0.45 && c.y > 0.52) return 2;
      if (c.y < 0.22) return 2;
      if (c.y >= 0.22 && c.y < 1.35 && Math.abs(c.x) < 0.78 && c.z > -1.45 && c.z < 0.52) {
        return 9;
      }
      return 2;
    }

    if (id === 15) {
      if (c.y >= 0.25 && c.y < 1.35 && Math.abs(c.x) < 0.78 && c.z > -1.45 && c.z < 0.52) {
        return 9;
      }
      return 2;
    }

    if (id === 8) return 5;
    if (id === 3) return 2;
    if (id === 24) return 8;
    if (id === 7 || id === 16) return 3;
    if ([9, 10, 17].includes(id)) return 0;

    if (id === 5) {
      if (c.y > 1.29 && c.z > -0.9 && c.z < 0.48 && n.y > 0.5) return 1;
      if (c.z > 0.4 && c.z < 0.94 && c.y > 0.97 && n.z > 0.34 && n.y > 0.12) return 1;
      if (c.z < -0.72 && c.z > -1.48 && c.y > 1.0 && n.z < -0.3) return 1;
      if (Math.abs(c.x) > 0.74 && c.y > 0.98 && c.z > -1.02 && c.z < 0.72 && Math.abs(n.x) > 0.45) return 1;
      return 0;
    }

    if ([0, 1, 13, 25].includes(id)) return 2;
    return 0;
  }

  createPartPivot(part) {
    const group = new THREE.Group();
    const pivot = new THREE.Vector3();
    if (this.wheelPivots && this.wheelPivots[part]) pivot.copy(this.wheelPivots[part]);

    group.position.copy(pivot);
    group.userData.offset = pivot.clone().negate();
    this.parts[part] = group;
    this.targets[part] = 0;
    this.vehicle.add(group);
  }

  createChargePort() {
    this.chargePivot = new THREE.Group();
    this.chargePivot.position.set(0.955, 0.85, -1.73);
    const flap = new THREE.Mesh(new THREE.CircleGeometry(0.092, 32), this.materials[2]);
    flap.rotation.y = Math.PI / 2;
    flap.position.x = 0.008;
    this.chargePivot.add(flap);
    const port = new THREE.Mesh(new THREE.CircleGeometry(0.073, 32), new THREE.MeshStandardMaterial({ color: 0x080b0d, emissive: 0x81b7ff, emissiveIntensity: 0.15 }));
    port.rotation.y = Math.PI / 2;
    port.position.x = -0.004;
    this.chargePivot.add(port);
    this.vehicle.add(this.chargePivot);
  }

  togglePart(part) {
    if (part === 'lock') {
      this.state.locked = !this.state.locked;
      return this.state.locked;
    }
    if (part === 'lights') {
      return this.setLights(!this.state.lights);
    }
    if (part === 'charge') {
      this.state.charge = !this.state.charge;
      return this.state.charge;
    }
    if (part === 'moving') {
      return this.setMoving(!this.state.moving);
    }
    return false;
  }

  setLights(on) {
    this.state.lights = Boolean(on);
    const active = this.state.lights;

    if (this.materials && this.materials[4]) {
      this.materials[4].emissiveIntensity = active ? 4.8 : 0.0;
      this.materials[4].opacity = active ? 0.92 : 0.42;
    }
    if (this.materials && this.materials[5]) {
      this.materials[5].emissiveIntensity = active ? 4.2 : 0.0;
      this.materials[5].opacity = active ? 0.92 : 0.5;
    }

    if (this.leftHeadlight) this.leftHeadlight.intensity = active ? 7.5 : 0;
    if (this.rightHeadlight) this.rightHeadlight.intensity = active ? 7.5 : 0;
    if (this.frontGlow) this.frontGlow.intensity = active ? 3.0 : 0;
    if (this.rearLight) this.rearLight.intensity = active ? 4.2 : 0;

    this.targetRayOpacity = active ? 0.48 : 0.0;
    return this.state.lights;
  }

  setMoving(on) {
    this.state.moving = Boolean(on);
    return this.state.moving;
  }

  setPart(part, open) { if (part in this.targets) this.targets[part] = open ? 1 : 0; }
  setPaint(name) { if (PAINTS[name] !== undefined) this.paint.color.setHex(PAINTS[name]); }
  setAutoRotate(enabled) { this.controls.autoRotate = enabled; }

  setCamera(preset) {
    const destinations = {
      hero: new THREE.Vector3(4.35, 2.25, 5.35), reset: new THREE.Vector3(4.35, 2.25, 5.35),
      side: new THREE.Vector3(7.8, 1.65, 0.02), top: new THREE.Vector3(0.01, 8.8, 0.01),
    };
    this.cameraDestination = destinations[preset] || destinations.hero;
    this.targetDestination = new THREE.Vector3(0, preset === 'top' ? 0 : 0.68, 0);
    if (this.reducedMotion) {
      this.camera.position.copy(this.cameraDestination);
      this.controls.target.copy(this.targetDestination);
      this.cameraDestination = null;
    }
  }

  bindPicking() {
    let start = null;
    this.renderer.domElement.addEventListener('pointerdown', event => { start = { x: event.clientX, y: event.clientY }; });
    this.renderer.domElement.addEventListener('pointerup', event => {
      if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12 || !this.vehicle) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObject(this.vehicle, true);
      if (hits.length > 0) {
        this.container.dispatchEvent(new CustomEvent('vehicle-part', { detail: 'lights' }));
      }
    });
  }

  resize() {
    const width = Math.max(1, this.container.clientWidth), height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.fov = width < 600 ? 43 : 32;
    this.camera.updateProjectionMatrix();
  }

  pause() {
    this.paused = true;
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.clock.getDelta();
    this.animate();
  }

  animate() {
    if (this.paused) return;
    this.frame = requestAnimationFrame(() => this.animate());
    const delta = Math.min(this.clock.getDelta(), 0.05);
    const speed = this.reducedMotion ? 1 : Math.min(1, delta * 5.5);

    this.currentRayOpacity = THREE.MathUtils.lerp(this.currentRayOpacity, this.targetRayOpacity, speed * 1.5);
    if (this.headlightRayUniforms) {
      this.headlightRayUniforms.uOpacity.value = this.currentRayOpacity;
    }

    if (this.state.moving) {
      const wheelSpin = delta * 10;
      ['wheelFrontLeft', 'wheelFrontRight', 'wheelRearLeft', 'wheelRearRight'].forEach(wheel => {
        if (this.parts[wheel]) {
          this.parts[wheel].rotation.x += wheelSpin;
        }
      });
    }

    if (this.chargePivot) this.chargePivot.rotation.y = THREE.MathUtils.lerp(this.chargePivot.rotation.y, this.state.charge ? -1.15 : 0, speed);
    if (this.cameraDestination) {
      this.camera.position.lerp(this.cameraDestination, speed * 0.8);
      this.controls.target.lerp(this.targetDestination, speed * 0.8);
      if (this.camera.position.distanceTo(this.cameraDestination) < 0.015) this.cameraDestination = null;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}