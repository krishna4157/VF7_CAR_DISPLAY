import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const WHEEL_IDS = new Set([19, 20, 21, 22]);
const ALL_WHEEL_IDS = new Set([6, 18, 19, 20, 21, 22, 26]);
const PAINTS = {
  silver: 0xaeb5bd, white: 0xe7e7e3, black: 0x14161a,
  blue: 0x1f385c, red: 0xB22222, green: 0x425449,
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


// Softer, wider volumetric beam used for the diagonal studio spotlight
const studioBeamFragmentShader = `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying float vProgress;
  varying vec3 vWorldPos;

  void main() {
    float d = abs(dot(normalize(vNormal), normalize(vViewDir)));
    float edge = pow(smoothstep(0.0, 0.85, d), 1.5);
    float along = smoothstep(0.0, 0.06, vProgress) * pow(1.0 - smoothstep(0.55, 1.0, vProgress), 1.4);
    float floorFade = smoothstep(-0.02, 0.5, vWorldPos.y);
    float a = edge * along * floorFade * uOpacity;
    gl_FragColor = vec4(mix(vec3(1.0), uColor, 0.35), a);
  }
`;

// Satin Showroom Studio Floor Shader: soft radial studio glow + subtle paint/light bounce + reflection veil
const floorVertexShader = `
  varying vec3 vWorldPos;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

// Procedural asphalt/concrete grain shared by the road shaders (anti-aliased with screen derivatives)
const roadNoiseGLSL = `
  float rHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float rNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(rHash(i), rHash(i + vec2(1.0, 0.0)), f.x),
               mix(rHash(i + vec2(0.0, 1.0)), rHash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  // returns x = surface variation (0..1), y = unused
  // Uniform matte surface: very soft cloudy mottle + fine grain, no lines or streaks
  vec2 roadTexture(vec2 p) {
    float fw = length(fwidth(p));
    float fadeM = 1.0 - smoothstep(0.35 / 3.0,  0.9 / 3.0,  fw);
    float fadeF = 1.0 - smoothstep(0.35 / 70.0, 0.9 / 70.0, fw);
    float broad = rNoise(p * 0.55 + 3.0);
    float mid   = rNoise(p * 2.4)  * fadeM + 0.5 * (1.0 - fadeM);
    float fine  = rNoise(p * 70.0) * fadeF + 0.5 * (1.0 - fadeF);
    float g = 0.45 * broad + 0.25 * mid + 0.30 * fine;
    return vec2(g, 0.0);
  }
`;

const floorFragmentShader = `
  ${roadNoiseGLSL}
  uniform vec3 uPaintColor;
  uniform float uLightsOn;
  varying vec3 vWorldPos;

  void main() {
    vec2 p = vWorldPos.xz;

    // Focused circular spotlight pool under the car with a soft but defined edge
    vec2 q = vec2(p.x / 3.1, (p.y - 0.1) / 3.7);
    float r = length(q);
    float pool = 1.0 - smoothstep(0.30, 1.0, r);
    pool = pool * pool * (3.0 - 2.0 * pool);
    float core = exp(-r * r * 3.0);

    vec3 bg = vec3(0.014, 0.016, 0.021);            // near-black glossy floor
    vec3 floorColor = bg;
    floorColor += vec3(0.105, 0.110, 0.125) * pool;  // soft grey pool
    floorColor += vec3(0.150, 0.150, 0.165) * core;  // brighter hotspot under the key light

    // Paint-coloured bounce glow on the floor, to the right/behind the car (like the reference)
    vec2 g = vec2((p.x - 2.6) / 3.2, (p.y + 1.0) / 2.0);
    floorColor += uPaintColor * exp(-dot(g, g) * 1.15) * 0.30;
    // Thin red streak at the far right horizon
    float u = dot(p, vec2(0.75, -0.62));
    float v = dot(p, vec2(0.62, 0.75));
    float sv = (v + 4.6) / 0.85;
    float su = (u - 4.5) / 3.2;
    float streak = exp(-sv * sv) * smoothstep(1.0, 3.0, u) * exp(-su * su);
    floorColor += uPaintColor * streak * 1.1;

    // Taillight glow behind the car
    float rearDist = length(vec2(p.x / 2.4, (p.y + 2.6) / 1.6));
    floorColor += vec3(0.75, 0.07, 0.10) * exp(-rearDist * rearDist * 1.2) * mix(0.10, 0.40, uLightsOn);

    // Headlight pool in front of the car when lights are ON
    float frontDist = length(vec2(p.x / 2.6, (p.y - 4.2) / 3.2));
    floorColor += vec3(0.72, 0.84, 1.0) * exp(-frontDist * frontDist * 0.9) * (0.38 * uLightsOn);

    vec2 rt = roadTexture(p);
    floorColor *= 0.75 + 0.5 * rt.x;

    // Hard road surface: only a faint, grain-broken reflection
    // (old glossy mirror floor note:) reflection is crisp right next to the car and fades with distance
    vec2 off = max(abs(p) - vec2(0.95, 2.15), 0.0);
    float distFromCar = length(off);
    float alpha = mix(0.90, 0.99, smoothstep(0.0, 1.8, distFromCar));
    alpha = clamp(alpha + (rt.x - 0.5) * 0.10 - rt.y * 0.05, 0.0, 1.0);
    alpha = mix(alpha, 1.0, smoothstep(0.75, 1.3, r));

    gl_FragColor = vec4(floorColor, alpha);
  }
`;

export class VehicleScene {
  constructor(container, onProgress) {
    this.container = container;
    this.onProgress = onProgress;
    this.parts = {};
    this.reflectionParts = {};
    this.targets = {};
    this.state = { locked: false, lights: false, charge: false, moving: false };
    this.targetRayOpacity = 0.0;
    this.currentRayOpacity = 0.0;
    this.targetLightsMix = 0.0;
    this.currentLightsMix = 0.0;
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
    const isMobile = window.innerWidth < 900;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile ? 1.5 : 2));
    // this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.minPolarAngle = 0.08;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.65;
    this.controls.zoomSpeed = 0.75;
    this.controls.autoRotateSpeed = 0.65;
    this.controls.target.set(0, 0.58, 0);
    this.camera.position.set(4.15, 1.45, 5.05);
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
    this.scene.fog = new THREE.FogExp2(0x060709, 0.042);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(room, 0.04).texture;
    this.scene.environmentIntensity = 0.48;
    room.dispose();
    pmrem.dispose();

    this.scene.add(new THREE.HemisphereLight(0x2a3140, 0x101217, 0.5));

    // Studio key spotlight
    const keySpot = new THREE.SpotLight(0xffffff, 11, 20, Math.PI / 6.5, 0.9, 1.3);
    keySpot.position.set(1.4, 7.4, 2.4);
    const keyTarget = new THREE.Object3D();
    keyTarget.position.set(0, 0.3, 0.2);
    this.scene.add(keyTarget);
    keySpot.target = keyTarget;
    keySpot.castShadow = true;
    const shadowSize = window.innerWidth < 900 ? 1024 : 2048;
    keySpot.shadow.mapSize.set(shadowSize, shadowSize);
    // keySpot.shadow.mapSize.set(2048, 2048);
    keySpot.shadow.bias = -0.00015;
    this.scene.add(keySpot);

    // Overhead roofline highlight
    const roofStrip = new THREE.SpotLight(0xf6f4f4, 5, 16, Math.PI / 8, 1.0, 1.6);
    roofStrip.position.set(0, 7.8, 0.3);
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
    this.floorUniforms = {
      uPaintColor: { value: new THREE.Color(PAINTS.red) },
      uLightsOn: { value: 0.0 },
    };

    const floorGeom = new THREE.PlaneGeometry(42, 42);
    const floorMat = new THREE.ShaderMaterial({
      uniforms: this.floorUniforms,
      vertexShader: floorVertexShader,
      fragmentShader: floorFragmentShader,
      transparent: true,
      depthWrite: false,
    });

    const floor = new THREE.Mesh(floorGeom, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0.0, 0);
    floor.renderOrder = 2;
    this.scene.add(floor);
    // Visible focused light pool on the road (additive so it always reads against the dark floor)
    const poolMat = new THREE.ShaderMaterial({
      uniforms: this.floorUniforms,
      vertexShader: floorVertexShader,
      fragmentShader: `
        ${roadNoiseGLSL}
        uniform vec3 uPaintColor;
        uniform float uLightsOn;
        varying vec3 vWorldPos;
        void main() {
          vec2 p = vWorldPos.xz;

          // Crisp-edged neutral grey spotlight disc (flat plateau, slightly brighter toward the light side)
          vec2 pc = p - vec2(-0.15, 0.25);
          float r = length(vec2(pc.x / 3.5, pc.y / 4.1));
          float disc = 1.0 - smoothstep(0.80, 0.97, r);
          float grad = 0.78 + 0.22 * exp(-r * r * 2.2);

          // Car shadow on the road: dark and tight against the body, offset away from the light
          vec2 sp = p - vec2(0.28, -0.22);
          vec2 off = max(abs(sp) - vec2(0.80, 1.95), 0.0);
          float sd = length(off);
          float shadow = pow(1.0 - smoothstep(0.0, 1.15, sd), 1.4);
          float lit = 1.0 - 0.96 * shadow;

          vec3 tint = vec3(0.702, 0.584, 0.596);   // #b39598
          vec2 rt = roadTexture(p);
          float grain = 0.82 + 0.36 * rt.x;                       // subtle uniform mottle
          float u = dot(p, vec2(0.75, -0.62));
          float side = 0.88 + 0.24 * smoothstep(-4.0, 4.0, u);    // smooth darker-left to lighter-right
          vec3 col = tint * 0.55 * disc * grad * lit * grain * side;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const poolMesh = new THREE.Mesh(new THREE.PlaneGeometry(42, 42), poolMat);
    poolMesh.rotation.x = -Math.PI / 2;
    poolMesh.position.y = 0.002;
    poolMesh.renderOrder = 2.5;
    this.scene.add(poolMesh);
    // Car shadow on the road: dark, tight, drawn over floor + reflection so it is always visible
    const shadowMat = new THREE.ShaderMaterial({
      vertexShader: floorVertexShader,
      fragmentShader: `
        varying vec3 vWorldPos;
        void main() {
          vec2 sp = vWorldPos.xz - vec2(0.30, -0.20);
          vec2 off = max(abs(sp) - vec2(0.92, 2.10), 0.0);
          float sd = length(off);
          float sh = pow(1.0 - smoothstep(0.0, 1.25, sd), 1.3);
          gl_FragColor = vec4(0.0, 0.0, 0.0, sh * 0.92);
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    const roadShadow = new THREE.Mesh(new THREE.PlaneGeometry(42, 42), shadowMat);
    roadShadow.rotation.x = -Math.PI / 2;
    roadShadow.position.y = 0.003;
    roadShadow.renderOrder = 3.5;
    this.scene.add(roadShadow);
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
      new THREE.PlaneGeometry(6.2, 3.0),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(shadowCanvas),
        transparent: true,
        depthWrite: false,
        opacity: 1.0,
      })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.rotation.z = Math.PI / 2;
    shadow.position.set(0.22, 0.004, -0.15);
    shadow.renderOrder = 3;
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

    // Diagonal studio spotlight beam: upper-left -> lower-right ("\\" on screen), landing beside the car
    const beamSrc = new THREE.Vector3(-3.6, 8.2, 2.6);
    const beamDst = new THREE.Vector3(0.3, 0.0, 0.5);
    const studioLength = beamSrc.distanceTo(beamDst) * 1.18;
    this.studioRayUniforms = {
      uColor: { value: new THREE.Color(0xf4efef) },
      uOpacity: { value: 0.05 },
      uHeight: { value: studioLength },
    };

    const studioRayMaterial = new THREE.ShaderMaterial({
      uniforms: this.studioRayUniforms,
      vertexShader: rayVertexShader,
      fragmentShader: studioBeamFragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      depthWrite: false,
    });

    const makeStudioBeam = (r0, r1, opacityScale) => {
      const geom = new THREE.CylinderGeometry(r0, r1, studioLength, 64, 32, true);
      geom.translate(0, -studioLength / 2, 0);
      geom.rotateX(-Math.PI / 2);
      const mat = studioRayMaterial.clone();
      mat.uniforms = {
        uColor: this.studioRayUniforms.uColor,
        uOpacity: { value: this.studioRayUniforms.uOpacity.value * opacityScale },
        uHeight: this.studioRayUniforms.uHeight,
      };
      const mesh = new THREE.Mesh(geom, mat);
      mesh.renderOrder = 24;
      return mesh;
    };

    this.studioRayGroup = new THREE.Group();
    this.studioRayGroup.position.copy(beamSrc);
    this.studioRayGroup.lookAt(beamDst);
    this.studioRayGroup.add(makeStudioBeam(0.45, 3.4, 1.0));   // wide soft halo
    this.studioRayGroup.add(makeStudioBeam(0.18, 1.5, 1.1));   // brighter inner core
    this.scene.add(this.studioRayGroup);
  }

  async load() {
    const loader = new GLTFLoader();

  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
  loader.setDRACOLoader(dracoLoader);
  loader.setMeshoptDecoder(MeshoptDecoder);

  const gltf = await loader.loadAsync('./models/car-vf7_1.glb', event => {
    if (event.total) this.onProgress?.((event.loaded / event.total) * 0.85);
  });
    // const gltf = await loader.loadAsync('./models/car-vf7_1.glb', event => {
    //   if (event.total) this.onProgress?.((event.loaded / event.total) * 0.85);
    // });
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
      if (!geometry.attributes.normal) geometry.computeVertexNormals();
      this.partitionGeometry(geometry, index);
      source.geometry.dispose();
    });

    this.setupLightingEffects();
    this.createChargePort();
    this.createFloorReflection();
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

  createFloorReflection() {
    this.reflectionGroup = new THREE.Group();
    this.reflectionGroup.scale.set(1, -1, 1);
    this.reflectionGroup.position.y = -0.004;

    const cloneInto = (sourceObj, targetParent) => {
      for (const child of sourceObj.children) {
        if (child.isLight) continue;
        if (child.isMesh) {
          const mirrored = new THREE.Mesh(child.geometry, child.material);
          mirrored.position.copy(child.position);
          mirrored.rotation.copy(child.rotation);
          mirrored.scale.copy(child.scale);
          mirrored.castShadow = false;
          mirrored.receiveShadow = false;
          // Draw reflection strictly before the semi-transparent floor (renderOrder 2)
          mirrored.renderOrder = child.renderOrder >= 15 ? 1 : 0;
          targetParent.add(mirrored);
        } else if (child.isGroup) {
          const groupClone = new THREE.Group();
          groupClone.position.copy(child.position);
          groupClone.rotation.copy(child.rotation);
          groupClone.scale.copy(child.scale);
          targetParent.add(groupClone);
          for (const [partName, partGroup] of Object.entries(this.parts)) {
            if (partGroup === child) {
              this.reflectionParts[partName] = groupClone;
            }
          }
          cloneInto(child, groupClone);
        }
      }
    };

    cloneInto(this.vehicle, this.reflectionGroup);
    this.scene.add(this.reflectionGroup);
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
    this.targetLightsMix = active ? 1.0 : 0.0;
    return this.state.lights;
  }

  setMoving(on) {
    this.state.moving = Boolean(on);
    return this.state.moving;
  }

  setPart(part, open) { if (part in this.targets) this.targets[part] = open ? 1 : 0; }
  setPaint(name) {
    if (PAINTS[name] !== undefined) {
      this.paint.color.setHex(PAINTS[name]);
      if (this.floorUniforms) this.floorUniforms.uPaintColor.value.setHex(PAINTS[name]);
    }
  }
  setAutoRotate(enabled) { this.controls.autoRotate = enabled; }

  setCamera(preset) {
    // Three-quarter view alternates: car facing left <-> car facing right on each click
    this.heroSide = this.heroSide || 'left';
    this.lastCameraPreset = this.lastCameraPreset || 'hero';
    if (preset === 'hero' && this.lastCameraPreset === 'hero') {
      this.heroSide = this.heroSide === 'left' ? 'right' : 'left';
    } else if (preset === 'reset') {
      this.heroSide = 'left';
    }
    this.lastCameraPreset = preset;

    const heroLeft = new THREE.Vector3(4.15, 1.45, 5.05);   // car faces left on screen
    const heroRight = new THREE.Vector3(-4.15, 1.45, 5.05); // car faces right on screen
    const destinations = {
      hero: this.heroSide === 'left' ? heroLeft : heroRight, reset: heroLeft,
      side: new THREE.Vector3(7.8, 1.65, 0.02), top: new THREE.Vector3(0.01, 8.8, 0.01),
    };
    this.cameraDestination = destinations[preset] || destinations.hero;
    this.targetDestination = new THREE.Vector3(0, preset === 'top' ? 0 : 0.58, 0);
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
    this.currentLightsMix = THREE.MathUtils.lerp(this.currentLightsMix, this.targetLightsMix, speed * 1.5);
    if (this.floorUniforms) {
      this.floorUniforms.uLightsOn.value = this.currentLightsMix;
    }

    if (this.state.moving) {
      const wheelSpin = delta * 10;
      ['wheelFrontLeft', 'wheelFrontRight', 'wheelRearLeft', 'wheelRearRight'].forEach(wheel => {
        if (this.parts[wheel]) {
          this.parts[wheel].rotation.x += wheelSpin;
          if (this.reflectionParts[wheel]) {
            this.reflectionParts[wheel].rotation.x = this.parts[wheel].rotation.x;
          }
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