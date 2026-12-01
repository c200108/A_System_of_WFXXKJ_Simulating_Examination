/**
 * 公共 Three.js 渲染层：一个 WebGLRenderer 给三个 3D 游戏轮流用，外加粒子池、姓名牌、资源释放。
 *
 * Win7 + Chrome 109 的约束都在这里落实：
 * - 只用 WebGL 1 能跑的材质（Lambert / Phong / Basic）和最简单的点精灵着色器，不用 WebGPU、不写 WebGL 2 专用着色器；
 * - 像素比：低配（自动）锁 1，特效最高 1.5；低配关掉阴影贴图，用脚底半透明圆片当影子；
 * - 粒子、速度线全部对象池复用，打字时不新建几何体和材质；
 * - 监听 webglcontextlost / restored，丢了就先切到 Canvas 2D 矢量版，恢复后重建场景；
 * - 换游戏时把上一个场景的几何体、材质、纹理全部 dispose；离开 3D 游戏时 renderer 也 dispose 并主动释放上下文。
 */
import { canvas, roundRect, starPath, flamePath, clamp } from './util'
import { assetCanvas, loadAsset } from './assets'

/** 把一个 Object3D 树里的几何体、材质、纹理全部释放 */
export function disposeTree(T, obj) {
  if (!obj) return
  const seen = new Set()
  obj.traverse(o => {
    if (o.geometry && !seen.has(o.geometry)) {
      seen.add(o.geometry)
      o.geometry.dispose()
    }
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []
    for (const m of mats) {
      if (seen.has(m)) continue
      seen.add(m)
      for (const k of ['map', 'emissiveMap', 'alphaMap', 'matcap', 'bumpMap']) {
        if (m[k] && !seen.has(m[k])) {
          seen.add(m[k])
          m[k].dispose()
        }
      }
      if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u && u.value && u.value.isTexture && !seen.has(u.value)) u.value.dispose()
      m.dispose()
    }
  })
}

/** 渲染器：同一个实例给三个游戏复用；high = 特效画质 */
export function createStage(T, cv, high, hooks) {
  // 先自己要 WebGL1 上下文（老显卡 / Win7 驱动对 WebGL2 常被拉黑），拿不到再试 WebGL2，
  // 都不行才由上层改用 2D 透视版；不要求「无性能警告」，集显软渲染也让它跑
  const attrs = { antialias: !!high, alpha: false, depth: true, stencil: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: false, preserveDrawingBuffer: false }
  let gl = null
  for (const name of ['webgl', 'experimental-webgl', 'webgl2']) {
    try {
      gl = cv.getContext(name, attrs)
    } catch (e) {
      gl = null
    }
    if (gl) break
  }
  if (!gl) throw new Error('no webgl context')
  const renderer = new T.WebGLRenderer({ canvas: cv, context: gl, antialias: !!high, alpha: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: false })
  let pr = high ? Math.min(1.5, window.devicePixelRatio || 1) : 1
  renderer.setPixelRatio(pr)
  // 不开阴影贴图（Win7 集显上最贵的一项），影子统一用脚底半透明圆片
  renderer.shadowMap.enabled = false
  renderer.setClearColor(0x000000, 1)
  let lost = false
  const onLost = e => {
    e.preventDefault()
    lost = true
    hooks.lost?.()
  }
  const onRestored = () => {
    lost = false
    hooks.restored?.()
  }
  cv.addEventListener('webglcontextlost', onLost, false)
  cv.addEventListener('webglcontextrestored', onRestored, false)
  let w = 1
  let h = 1
  return {
    renderer,
    high: !!high,
    get lost() {
      return lost
    },
    get w() {
      return w
    },
    get h() {
      return h
    },
    resize(W, H) {
      w = Math.max(1, W)
      h = Math.max(1, H)
      renderer.setSize(w, h, false)
    },
    /** 自动画质降分辨率用：0.6~1.5 */
    setPR(p) {
      if (Math.abs(p - pr) < 0.01) return
      pr = p
      renderer.setPixelRatio(p)
      renderer.setSize(w, h, false)
    },
    get pr() {
      return pr
    },
    render(scene, camera) {
      if (!lost) renderer.render(scene, camera)
    },
    /**
     * 预编译：场景建好后把所有材质的着色器一次编译完（先把藏着的物体临时显示出来，特效画质再往 4×4 的离屏目标画一帧，
     * 连阴影深度着色器也编好）。否则点「开始」、第一次撞到障碍、第一次变身时才现编，
     * Win7 / ANGLE 上一次就卡 1~2 秒，按钮看着像没反应。
     */
    precompile(scene, camera) {
      if (lost) return
      const hid = []
      scene.traverse(o => {
        if (o.visible === false) {
          hid.push(o)
          o.visible = true
        }
      })
      try {
        renderer.compile(scene, camera)
        if (high) {
          const rt = new T.WebGLRenderTarget(4, 4)
          const prev = renderer.getRenderTarget()
          renderer.setRenderTarget(rt)
          renderer.render(scene, camera)
          renderer.setRenderTarget(prev)
          rt.dispose()
        }
      } catch (e) {
        /* 编不了就等用到时再编 */
      }
      for (const o of hid) o.visible = false
    },
    dispose() {
      cv.removeEventListener('webglcontextlost', onLost)
      cv.removeEventListener('webglcontextrestored', onRestored)
      try {
        renderer.dispose()
        renderer.forceContextLoss()
      } catch (e) {
        /* 已经丢了就算了 */
      }
    }
  }
}

/**
 * 粒子池：一个 THREE.Points，固定 N 个粒子循环用。每个粒子有位置、速度、颜色、大小、寿命、重力、阻力。
 * add = 加色混合（火花、星光、尾焰），否则普通混合（尘土、白烟）。
 */
export function createParticles(T, N, add, viewH) {
  const pos = new Float32Array(N * 3)
  const col = new Float32Array(N * 3)
  const size = new Float32Array(N)
  const alpha = new Float32Array(N)
  const P = []
  for (let i = 0; i < N; i++) P.push({ life: 0, t: 0, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s: 0, g: 0, drag: 0, grow: 0, r: 1, gg: 1, b: 1, a: 1 })
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.BufferAttribute(pos, 3))
  geo.setAttribute('color', new T.BufferAttribute(col, 3))
  geo.setAttribute('size', new T.BufferAttribute(size, 1))
  geo.setAttribute('alpha', new T.BufferAttribute(alpha, 1))
  const mat = new T.ShaderMaterial({
    uniforms: { scale: { value: viewH || 400 } },
    vertexShader:
      'attribute float size;attribute float alpha;attribute vec3 color;varying vec3 vC;varying float vA;uniform float scale;' +
      'void main(){vC=color;vA=alpha;vec4 mv=modelViewMatrix*vec4(position,1.0);gl_PointSize=size*scale/max(0.1,-mv.z);gl_Position=projectionMatrix*mv;}',
    fragmentShader:
      'varying vec3 vC;varying float vA;void main(){vec2 d=gl_PointCoord-0.5;float r=length(d);if(r>0.5)discard;' +
      'float k=smoothstep(0.5,0.0,r);gl_FragColor=vec4(vC*(0.7+0.5*k),vA*k);}',
    transparent: true,
    depthWrite: false,
    blending: add ? T.AdditiveBlending : T.NormalBlending
  })
  const pts = new T.Points(geo, mat)
  pts.frustumCulled = false
  pts.renderOrder = add ? 20 : 10
  let next = 0
  return {
    obj: pts,
    setScale(h) {
      mat.uniforms.scale.value = h
    },
    /** o: { x,y,z, vx,vy,vz, color:[r,g,b], s 大小, life 秒, g 重力, drag 阻力, grow 变大速度, a 透明度 } */
    emit(o) {
      const p = P[next]
      next = (next + 1) % N
      p.t = 0
      p.life = o.life || 0.8
      p.x = o.x
      p.y = o.y
      p.z = o.z
      p.vx = o.vx || 0
      p.vy = o.vy || 0
      p.vz = o.vz || 0
      p.s = o.s || 0.1
      p.g = o.g || 0
      p.drag = o.drag || 0
      p.grow = o.grow || 0
      p.a = o.a == null ? 1 : o.a
      const c = o.color || [1, 1, 1]
      p.r = c[0]
      p.gg = c[1]
      p.b = c[2]
    },
    burst(x, y, z, color, n, sp, s, life, g) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2
        const b = Math.random() * Math.PI - Math.PI / 2
        const v = sp * (0.35 + Math.random() * 0.8)
        this.emit({ x, y, z, vx: Math.cos(a) * Math.cos(b) * v, vy: Math.abs(Math.sin(b)) * v + sp * 0.3, vz: Math.sin(a) * Math.cos(b) * v, color, s: s * (0.6 + Math.random() * 0.8), life: life * (0.6 + Math.random() * 0.6), g: g == null ? -6 : g, drag: 2 })
      }
    },
    update(dt) {
      for (let i = 0; i < N; i++) {
        const p = P[i]
        if (p.t >= p.life) {
          size[i] = 0
          alpha[i] = 0
          continue
        }
        p.t += dt
        const k = Math.exp(-p.drag * dt)
        p.vx *= k
        p.vz *= k
        p.vy = p.vy * k + p.g * dt
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.z += p.vz * dt
        const f = p.t / p.life
        pos[i * 3] = p.x
        pos[i * 3 + 1] = p.y
        pos[i * 3 + 2] = p.z
        col[i * 3] = p.r
        col[i * 3 + 1] = p.gg
        col[i * 3 + 2] = p.b
        size[i] = p.s * (1 + p.grow * f)
        alpha[i] = p.a * Math.min(1, f * 8) * (1 - f)
      }
      geo.attributes.position.needsUpdate = true
      geo.attributes.color.needsUpdate = true
      geo.attributes.size.needsUpdate = true
      geo.attributes.alpha.needsUpdate = true
    },
    clear() {
      for (const p of P) p.t = p.life
    }
  }
}

/** 速度线池：一组细长的加色面片，跟着镜头往后飞（赛车高速、登山冲刺用） */
export function createStreaks(T, N) {
  const geo = new T.PlaneGeometry(0.025, 1.4)
  geo.rotateX(-Math.PI / 2)
  const group = new T.Group()
  const items = []
  for (let i = 0; i < N; i++) {
    const m = new T.Mesh(geo, new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }))
    m.visible = false
    m.renderOrder = 25
    group.add(m)
    items.push({ m, t: 0, life: 0 })
  }
  let next = 0
  return {
    obj: group,
    emit(x, y, z, yaw, len, life) {
      const it = items[next]
      next = (next + 1) % N
      it.t = 0
      it.life = life
      it.m.visible = true
      it.m.position.set(x, y, z)
      it.m.rotation.set(0, yaw, 0)
      it.m.scale.set(1, 1, len)
    },
    update(dt, vx, vz) {
      for (const it of items) {
        if (!it.m.visible) continue
        it.t += dt
        if (it.t >= it.life) {
          it.m.visible = false
          continue
        }
        it.m.position.x += vx * dt
        it.m.position.z += vz * dt
        it.m.material.opacity = Math.sin((it.t / it.life) * Math.PI) * 0.55
      }
    }
  }
}

/* ---------- 表情：卡通大眼（渐变虹膜 + 两点高光 + 睫毛 + 眉毛）、腮红、嘴，画在内存画布上贴到脸上 ---------- */
const FACES = ['idle', 'blink', 'happy', 'hurt', 'focus']
export function faceTextures(T, opt) {
  const iris = (opt && opt.iris) || '#5a3a2a'
  const girl = !!(opt && opt.girl)
  const out = {}
  for (const k of FACES) {
    const c = canvas(256, 128, (x, w, h) => {
      x.clearRect(0, 0, w, h)
      const ex = [90, 166]
      const ey = 60
      x.lineCap = 'round'
      x.lineJoin = 'round'
      // 眉毛
      x.strokeStyle = '#3a2620'
      x.lineWidth = 5
      for (const cx of ex) {
        const sd = cx < 128 ? -1 : 1
        x.beginPath()
        if (k === 'hurt') {
          x.moveTo(cx - 14, ey - 30 + sd * 4)
          x.lineTo(cx + 14, ey - 30 - sd * 4)
        } else if (k === 'focus') {
          x.moveTo(cx - 14, ey - 30 - sd * 5)
          x.lineTo(cx + 14, ey - 28 + sd * 5)
        } else {
          x.moveTo(cx - 14, ey - 30)
          x.quadraticCurveTo(cx, ey - 37, cx + 14, ey - 31)
        }
        x.stroke()
      }
      for (const cx of ex) {
        if (k === 'blink' || k === 'happy') {
          x.strokeStyle = '#2a2035'
          x.lineWidth = 6
          x.beginPath()
          if (k === 'blink') {
            x.moveTo(cx - 15, ey + 4)
            x.quadraticCurveTo(cx, ey + 10, cx + 15, ey + 4)
          } else x.arc(cx, ey + 10, 14, Math.PI * 1.12, Math.PI * 1.88)
          x.stroke()
          continue
        }
        if (k === 'hurt') {
          x.strokeStyle = '#2a2035'
          x.lineWidth = 6
          x.beginPath()
          const sd = cx < 128 ? 1 : -1
          x.moveTo(cx - 12 * sd, ey - 10)
          x.lineTo(cx + 10 * sd, ey + 1)
          x.lineTo(cx - 12 * sd, ey + 12)
          x.stroke()
          continue
        }
        const ry = k === 'focus' ? 13 : 19
        // 眼白
        x.fillStyle = '#fff'
        x.beginPath()
        x.ellipse(cx, ey, 15, ry, 0, 0, Math.PI * 2)
        x.fill()
        // 渐变虹膜
        const g = x.createLinearGradient(0, ey - ry, 0, ey + ry)
        g.addColorStop(0, '#1d1420')
        g.addColorStop(0.55, iris)
        g.addColorStop(1, '#f2c48a')
        x.fillStyle = g
        x.beginPath()
        x.ellipse(cx + 1, ey + 2, 12, ry - 2, 0, 0, Math.PI * 2)
        x.fill()
        x.fillStyle = '#120c14'
        x.beginPath()
        x.ellipse(cx + 1, ey + 3, 5.5, ry * 0.42, 0, 0, Math.PI * 2)
        x.fill()
        // 两点高光
        x.fillStyle = '#fff'
        x.beginPath()
        x.arc(cx + 5, ey - ry * 0.35, 4.6, 0, Math.PI * 2)
        x.fill()
        x.beginPath()
        x.arc(cx - 4, ey + ry * 0.4, 2.2, 0, Math.PI * 2)
        x.fill()
        // 上眼线 + 睫毛
        x.strokeStyle = '#1d1420'
        x.lineWidth = 5
        x.beginPath()
        x.ellipse(cx, ey, 15.5, ry + 0.5, 0, Math.PI * 1.08, Math.PI * 1.92)
        x.stroke()
        if (girl) {
          const sd = cx < 128 ? -1 : 1
          x.lineWidth = 3.5
          x.beginPath()
          x.moveTo(cx + sd * 13, ey - ry * 0.7)
          x.lineTo(cx + sd * 20, ey - ry * 0.95)
          x.stroke()
        }
      }
      // 腮红
      for (const cx of [60, 196]) {
        const g = x.createRadialGradient(cx, 90, 0, cx, 90, 18)
        g.addColorStop(0, 'rgba(255,120,140,.6)')
        g.addColorStop(1, 'rgba(255,120,140,0)')
        x.fillStyle = g
        x.fillRect(cx - 20, 72, 40, 36)
      }
      // 嘴
      x.lineWidth = 5
      x.strokeStyle = '#7a2a3a'
      x.beginPath()
      if (k === 'happy') {
        x.moveTo(112, 96)
        x.quadraticCurveTo(128, 120, 144, 96)
        x.closePath()
        x.fillStyle = '#c4405a'
        x.fill()
        x.fillStyle = '#ff9aa8'
        x.beginPath()
        x.ellipse(128, 108, 7, 4, 0, 0, Math.PI * 2)
        x.fill()
      } else if (k === 'hurt') {
        x.ellipse(128, 102, 7, 9, 0, 0, Math.PI * 2)
        x.fillStyle = '#7a2a3a'
        x.fill()
      } else if (k === 'focus') {
        x.moveTo(118, 101)
        x.lineTo(138, 99)
        x.stroke()
      } else {
        x.moveTo(116, 97)
        x.quadraticCurveTo(128, 108, 140, 97)
        x.stroke()
      }
    })
    const t = new T.CanvasTexture(c)
    t.minFilter = T.LinearFilter
    t.generateMipmaps = false
    out[k] = t
  }
  return out
}

/**
 * 头顶姓名牌：Sprite + CanvasTexture。名字左边一个专属色圆点，连击高时右边亮起火苗 / 星星小徽章。
 * 名字只在变化时重画一次，平时不动画布。
 */
/** 头顶姓名牌；avatarKey = 'hero_boy_avatar' / 'hero_girl_avatar' 时左边画圆形头像（ASSET_MANIFEST，没配图用程序化头像） */
/** o.frame：外圈加一道深色描边 + 白色细边（背景花的场景里也看得清） */
export function createNameplate(T, name, palette, scale, avatarKey, o = {}) {
  const c = canvas(512, 128)
  const tex = new T.CanvasTexture(c)
  tex.minFilter = T.LinearFilter
  tex.generateMipmaps = false
  const mat = new T.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false })
  const sp = new T.Sprite(mat)
  sp.renderOrder = 40
  const sc = scale || 1
  sp.scale.set(1.6 * sc, 0.4 * sc, 1)
  sp.center.set(0.5, 0)
  let tier = -1
  let label = ''
  function draw() {
    const x = c.getContext('2d')
    x.clearRect(0, 0, 512, 128)
    x.font = 'bold 54px "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif'
    const tw = Math.min(330, x.measureText(label).width)
    const badge = tier > 0 ? 64 : 0
    const av = avatarKey ? 40 : 0
    const W = tw + 92 + badge + av
    const X = (512 - W) / 2
    x.fillStyle = o.frame ? 'rgba(18,20,34,.86)' : 'rgba(18,20,34,.72)'
    roundRect(x, X, 18, W, 88, 44)
    x.fill()
    if (o.frame) {
      x.lineWidth = 12
      x.strokeStyle = '#120a18'
      x.stroke()
      x.lineWidth = 8
      x.strokeStyle = '#ffffff'
      x.stroke()
    }
    x.lineWidth = 5
    x.strokeStyle = palette.mainHex
    x.stroke()
    if (av) {
      x.save()
      x.beginPath()
      x.arc(X + 50, 62, 38, 0, Math.PI * 2)
      x.fillStyle = palette.mainHex
      x.fill()
      x.beginPath()
      x.arc(X + 50, 62, 34, 0, Math.PI * 2)
      x.clip()
      x.drawImage(assetCanvas(avatarKey), X + 16, 28, 68, 68)
      x.restore()
    } else {
      x.fillStyle = palette.mainHex
      x.beginPath()
      x.arc(X + 42, 62, 15, 0, Math.PI * 2)
      x.fill()
    }
    x.fillStyle = '#fff'
    x.textBaseline = 'middle'
    x.fillText(label, X + 68 + av, 64, 330)
    if (tier > 0) {
      const bx = X + 68 + av + tw + 38
      if (tier >= 3) {
        x.fillStyle = '#ffd23f'
        starPath(x, bx, 62, 28, 12)
        x.fill()
      } else {
        const g = x.createLinearGradient(0, 28, 0, 96)
        g.addColorStop(0, tier >= 2 ? '#ffe36b' : '#ffd08a')
        g.addColorStop(1, tier >= 2 ? '#ff4d2e' : '#ff8a2e')
        x.fillStyle = g
        flamePath(x, bx, 66, 30)
        x.fill()
      }
    }
    tex.needsUpdate = true
  }
  if (avatarKey) loadAsset(avatarKey).then(c => c && label && draw())
  return {
    obj: sp,
    set(name2, tier2) {
      const n = String(name2 || '同学').slice(0, 8)
      const t = clamp(tier2 | 0, 0, 3)
      if (n === label && t === tier) return
      label = n
      tier = t
      draw()
    },
    pulse(k) {
      sp.scale.set(1.6 * sc * (1 + k * 0.12), 0.4 * sc * (1 + k * 0.12), 1)
    }
  }
}

/** 脚底假阴影：一块径向渐变的半透明圆片（低配不开阴影贴图时用） */
export function blobShadow(T, r) {
  const c = canvas(64, 64, (x) => {
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32)
    g.addColorStop(0, 'rgba(0,0,0,.55)')
    g.addColorStop(1, 'rgba(0,0,0,0)')
    x.fillStyle = g
    x.fillRect(0, 0, 64, 64)
  })
  const tex = new T.CanvasTexture(c)
  const m = new T.Mesh(new T.PlaneGeometry(r * 2, r * 2), new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }))
  m.rotation.x = -Math.PI / 2
  m.renderOrder = 5
  return m
}

/** 画布纹理的小工厂：重复平铺、不要 mipmap 的模糊 */
export function canvasTex(T, w, h, fn, repeat) {
  const t = new T.CanvasTexture(canvas(w, h, fn))
  if (repeat) {
    t.wrapS = t.wrapT = T.RepeatWrapping
    t.repeat.set(repeat[0], repeat[1])
  }
  t.anisotropy = 2
  return t
}

/** 低多边形「平面着色」：拆成不共用顶点，再算法线，每个面一个颜色块 */
export function flat(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo
  g.computeVertexNormals()
  if (g !== geo) geo.dispose()
  return g
}
