// 樹義國小校園對戰：畫面輸出
//
// 對外介面
//   new Renderer(canvas, quality)
//   .renderer  THREE.WebGLRenderer
//   .scene / .camera        世界場景與相機
//   .vmScene / .vmCamera    第一人稱手與槍（另外畫在最上層，不會插進牆裡）
//   .fx.uniforms            畫面特效參數（game.js 每幀設定）
//   .render()  .resize()
//
// 流程（每幀兩步）
//   1. 世界、手槍依序畫進一張 HDR 多重取樣畫布（線性色彩）
//   2. 一個全螢幕 shader 讀那張畫布，套用受傷／震盪／低血量等效果，
//      再做色調映射與 sRGB 轉換，直接輸出到螢幕
import * as THREE from 'three';
import {GpuTimer} from './gpu-timing.js';

const QUALITY = {
  low: { dpr: 1.0, msaa: 0 },
  medium: { dpr: 1.15, msaa: 2 },
  high: { dpr: 1.5, msaa: 4 },
};
export const nativeResolutionFloor = baseDpr => Math.min(1, 1 / Math.max(1, baseDpr));

const SCREEN_VS = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const SCREEN_FS = /* glsl */`
uniform sampler2D tScene;
uniform vec2 uTexel;
uniform float uTime, uDamage, uLowHP, uFlash, uVignette, uDeath, uScope, uProtect, uUnderRoof, uConc, uCine;
varying vec2 vUv;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

// 心跳：一長一短兩下，比單純正弦更像真的心跳
float heartbeat(float t) {
  float p = fract(t * 1.25);
  return exp(-pow((p - 0.08) * 22.0, 2.0)) + 0.6 * exp(-pow((p - 0.26) * 22.0, 2.0));
}

void main() {
  vec2 uv = vUv;
  vec2 fromC = uv - 0.5;
  float aspect = uTexel.y / uTexel.x;
  float rad = length(fromC * vec2(aspect, 1.0)) / length(vec2(aspect * 0.5, 0.5));   // 中心 0、角落 1

  // 爆炸震盪：畫面緩慢漂移、放射狀模糊、錯位重影
  float k = clamp(uConc, 0.0, 1.0);
  vec2 drift = vec2(sin(uTime * 2.7) , sin(uTime * 1.9 + 1.3)) * 0.005 * k;
  uv += drift;

  vec3 col;
  float split = (uDamage * 0.001 + uDeath * 0.002 + uCine * 0.0016) * rad * rad;
  if (split > 0.00005) {
    vec2 dir = normalize(fromC + 1e-5) * split;
    col = vec3(texture2D(tScene, uv + dir).r, texture2D(tScene, uv).g, texture2D(tScene, uv - dir).b);
  } else {
    col = texture2D(tScene, uv).rgb;
  }

  if (k > 0.002) {
    // Concussion keeps drift, shake and sound without smearing the entire view.
    col = mix(col, vec3(luma(col)), k * 0.12);
  }

  // 低血量：顏色流失，邊緣隨心跳泛紅
  float edge = smoothstep(0.45, 1.05, rad);
  float L = luma(col);
  col = mix(col, vec3(L) * vec3(1.06, 0.95, 0.93), uLowHP * 0.5);
  col = mix(col, vec3(0.45, 0.02, 0.02) * (0.4 + L), uLowHP * edge * (0.2 + 0.35 * heartbeat(uTime)));

  // 剛受到傷害：外圈紅色
  col = mix(col, vec3(0.6, 0.03, 0.0), edge * clamp(uDamage, 0.0, 1.0) * 0.7);

  // 出生保護：淡藍外框
  col = mix(col, vec3(0.3, 0.58, 1.0), uProtect * edge * 0.2);

  // 陣亡：褪成暗灰
  col = mix(col, vec3(L * 0.55), uDeath * 0.8);

  // 暗角（開鏡時加重）
  col *= 1.0 - smoothstep(0.55, 1.2, rad) * clamp(uVignette + uScope * 0.5 + k * 0.4, 0.0, 1.0);

  // 電影感調色（擊殺回放）：陰影偏青、亮部偏暖、對比 S 曲線、略降飽和、膠片顆粒、重暗角
  if (uCine > 0.001) {
    vec3 c = col;
    float l = luma(c);
    vec3 graded = mix(c * vec3(0.86, 1.0, 1.08), c * vec3(1.12, 1.0, 0.84), smoothstep(0.05, 0.6, l));
    graded = mix(vec3(luma(graded)), graded, 0.82);
    graded = pow(max(graded, 0.0), vec3(1.12)) * 1.1;   // 加一點對比（線性 HDR 空間，之後才做 ACES）
    graded *= 1.0 - smoothstep(0.35, 1.15, rad) * 0.55;
    float grain = hash12(gl_FragCoord.xy + fract(uTime * 24.0) * 917.0) - 0.5;
    graded += grain * 0.045 * (0.35 + 0.65 * (1.0 - l));
    col = mix(col, graded, uCine);
  }

  // 閃光彈／爆炸閃白
  col += vec3(uFlash);

  gl_FragColor = vec4(max(col, 0.0), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Renderer {
  constructor(canvas, quality = 'high') {
    this.quality = quality;
    this.cfg = QUALITY[quality] || QUALITY.high;

    // 多重取樣在離屏畫布上做，螢幕畫布本身不需要反鋸齒
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, stencil: false, powerPreference: 'high-performance' });
    const diagnostic = new URLSearchParams(globalThis.location?.search || '').has('perf');
    this.gpuTimer = new GpuTimer(r.getContext(), diagnostic);
    canvas.addEventListener('webglcontextlost', () => this.gpuTimer.dispose());
    canvas.addEventListener('webglcontextrestored', () => { this.gpuTimer = new GpuTimer(r.getContext(), diagnostic); });
    this.baseDpr = Math.min(window.devicePixelRatio || 1, this.cfg.dpr);
    this.resolutionScale = 1;
    r.setPixelRatio(this.baseDpr);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.75;
    r.shadowMap.enabled = quality !== 'low';
    r.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(78, 16 / 9, 0.05, 60000);
    this.vmScene = new THREE.Scene();
    this.vmCamera = new THREE.PerspectiveCamera(58, 16 / 9, 0.01, 50);

    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      samples: this.cfg.msaa,
      depthBuffer: true,
    });

    // 全螢幕三角形（比兩個三角形組成的四邊形少一條對角接縫）
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    const u = (v) => ({ value: v });
    this.screenMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: u(this.target.texture), uTexel: u(new THREE.Vector2(1, 1)),
        uTime: u(0), uDamage: u(0), uLowHP: u(0), uFlash: u(0), uVignette: u(0.28), uDeath: u(0),
        uScope: u(0), uProtect: u(0), uUnderRoof: u(0), uConc: u(0), uCine: u(0),
      },
      vertexShader: SCREEN_VS,
      fragmentShader: SCREEN_FS,
      depthTest: false,
      depthWrite: false,
      toneMapped: true,
    });
    this.screenQuad = new THREE.Mesh(tri, this.screenMat);
    this.screenQuad.frustumCulled = false;
    this.screenScene = new THREE.Scene();
    this.screenScene.add(this.screenQuad);
    this.screenCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    // game.js 透過 fx.uniforms 控制特效
    this.fx = { uniforms: this.screenMat.uniforms };

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  samplePerformance(dt) {
    if (document.hidden || dt <= 0 || dt > 0.25) return;
    this.perfSeconds = (this.perfSeconds || 0) + dt;
    this.perfFrames = (this.perfFrames || 0) + 1;
    this.perfCooldown = Math.max(0, (this.perfCooldown || 0) - dt);
    if (this.perfSeconds < 2) return;
    const fps = this.perfFrames / this.perfSeconds;
    this.perfSeconds = this.perfFrames = 0;
    if (this.perfCooldown > 0) return;
    const old = this.resolutionScale;
    const floor=nativeResolutionFloor(this.baseDpr);
    if (fps < 45) this.resolutionScale = Math.max(floor, old - 0.1);
    else if (fps > 50) this.resolutionScale = Math.min(1, Math.max(floor,old + 0.05));
    if (Math.abs(old - this.resolutionScale) < 0.001) return;
    this.perfCooldown = fps < 45 ? 3 : 8;
    this.renderer.setPixelRatio(this.baseDpr * this.resolutionScale);
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    const px = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target.setSize(px.x, px.y);
    this.screenMat.uniforms.uTexel.value.set(1 / px.x, 1 / px.y);
    for (const cam of [this.camera, this.vmCamera]) { cam.aspect = w / h; cam.updateProjectionMatrix(); }
  }

  render(scene=this.scene,camera=this.camera) {
    const r = this.renderer;
    const autoClear = r.autoClear;
    this.gpuTimer.begin();
    try {
    const visibility=scene.userData.spatialVisibility;
    if(visibility){
      // 只找一次投射陰影的平行光，供陰影投射體剔除使用
      // 還沒找到時每 120 幀重找一次（光源可能在場景之後才加入）
      const u=scene.userData;
      if(!u.shadowLight&&(u.shadowLightSearch=(u.shadowLightSearch||0)+1)%120===1)scene.traverse(o=>{if(!u.shadowLight&&o.isDirectionalLight&&o.castShadow)u.shadowLight=o;});
      visibility.update(camera,r.shadowMap.enabled,scene.userData.shadowLight);
    }

    // 1. 世界
    r.setRenderTarget(this.target);
    r.autoClear = true;
    r.render(scene, camera);
    this.lastWorldStats={calls:r.info.render.calls,triangles:r.info.render.triangles};

    // 2. 手與槍：保留世界的顏色，只清深度，所以永遠畫在最前面
    r.autoClear = false;
    r.clearDepth();
    r.render(this.vmScene, this.vmCamera);

    // 3. 畫面特效 + 色調映射，輸出到螢幕
    r.setRenderTarget(null);
    r.render(this.screenScene, this.screenCam);

    } finally {
      r.autoClear = autoClear;
      this.gpuTimer.end();
    }
    this.lastWorldStats.gpuMs = this.gpuTimer.lastMs;
  }
}
