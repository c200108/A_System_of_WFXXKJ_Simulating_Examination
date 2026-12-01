/**
 * 三个 3D 场景共用的「省绘制」工具层（只用 WebGL 1 能跑的东西，Win7 + Chrome 109 可用）：
 *
 * - 5 张代码画的 128×128 MatCap（金属漆 / 柔光陶瓷皮肤 / 果冻 / 苔石 / 哑光橡胶碳纤维），
 *   MeshMatcapMaterial 不吃灯光，一次贴图采样出体积感，比 Phong 便宜，还能用 material.color 和顶点色染色；
 * - 每个材质都注入一个 uAdd（加色）：受击闪白、魔王内核发光都靠它，不用 emissive；
 * - convert()：把场景里的 Lambert / Phong / Toon 材质换成 MatCap（同色同类复用同一个材质）；
 * - bake()：同一个父节点下、跟着父节点一起动的静态小零件，按 MatCap 种类合并成一个网格（颜色烤进顶点色），
 *   可选顺手加一层「法线外扩 + 反转绕序」的描边壳，壳和本体在同一次绘制里，不额外加 Draw Call；
 * - roundedBox()：轻量圆角方块（每条棱 1~2 段圆弧）；
 * - inst()：InstancedMesh，显卡不支持 ANGLE_instanced_arrays 时自动退回成一组普通网格（API 一样）；
 * - 不开阴影贴图，影子用脚底半透明圆片。
 */
import { canvas } from './util'

export const MC_KINDS = ['metal', 'ceramic', 'jelly', 'stone', 'rubber']

function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return s - Math.floor(s)
}
function vnoise(x, y) {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = x - xi
  const yf = y - yi
  const u = xf * xf * (3 - 2 * xf)
  const v = yf * yf * (3 - 2 * yf)
  const a = hash2(xi, yi)
  const b = hash2(xi + 1, yi)
  const c = hash2(xi, yi + 1)
  const d = hash2(xi + 1, yi + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** 画一张 MatCap：按球面法线算明暗，返回 [r,g,b] 0~1。上限都压在 0.95 以内，白色物体不会过曝 */
export function matcapCanvas(kind, size = 128) {
  const c = canvas(size, size)
  const g = c.getContext('2d')
  const img = g.createImageData(size, size)
  const L = norm3([-0.45, 0.6, 0.66])
  const L2 = norm3([0.6, -0.2, 0.6])
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      let x = ((i + 0.5) / size) * 2 - 1
      let y = 1 - ((j + 0.5) / size) * 2
      let r2 = x * x + y * y
      if (r2 > 1) {
        const k = 1 / Math.sqrt(r2)
        x *= k
        y *= k
        r2 = 1
      }
      const z = Math.sqrt(Math.max(0, 1 - r2))
      const nl = x * L[0] + y * L[1] + z * L[2]
      const nl2 = x * L2[0] + y * L2[1] + z * L2[2]
      const wrap = nl * 0.5 + 0.5
      const fres = Math.pow(1 - z, 2)
      // 视线方向 (0,0,1) 的反射向量和主光的夹角 → 高光
      const rz = 2 * z * z - 1
      const rx = 2 * z * x
      const ry = 2 * z * y
      const spec = Math.max(0, rx * L[0] + ry * L[1] + rz * L[2])
      let col
      if (kind === 'metal') {
        // 金属漆：上亮下暗的环境反射带 + 地平线暗线 + 锐利高光 + 暗边
        const env = y > -0.05 ? 0.55 + 0.35 * Math.min(1, y * 1.6) : 0.22 + 0.18 * Math.max(0, 1 + y * 1.4)
        const band = Math.exp(-Math.pow((y + 0.05) * 9, 2)) * 0.18
        let v = env * (0.55 + 0.45 * wrap) - band + Math.pow(spec, 60) * 0.85 + Math.pow(spec, 8) * 0.12
        v *= 1 - fres * 0.45
        col = [v * 0.97, v * 0.99, v * 1.03]
      } else if (kind === 'ceramic') {
        // 柔光陶瓷 / 皮肤：明暗过渡很软，暗部偏暖，只有一点点高光，最亮 0.93
        const v = 0.5 + 0.36 * Math.pow(wrap, 1.2) + Math.pow(spec, 14) * 0.07 + fres * 0.04 + Math.max(0, nl2) * 0.03
        col = [v * 1.0, v * 0.96, v * 0.93]
      } else if (kind === 'jelly') {
        // 果冻：亮边（次表面感）+ 两颗锐利高光 + 中间偏暗
        const v = 0.36 + 0.34 * wrap + fres * 0.42 + Math.pow(spec, 90) * 0.9 + Math.pow(Math.max(0, nl2), 30) * 0.25
        col = [v * 0.98, v, v * 1.02]
      } else if (kind === 'stone') {
        // 苔石：哑光，带颗粒噪声，底部压暗
        const n = vnoise(i * 0.22, j * 0.22) * 0.6 + vnoise(i * 0.6, j * 0.6) * 0.4
        const v = (0.36 + 0.5 * Math.pow(wrap, 1.4)) * (0.9 + n * 0.16) * (0.82 + 0.18 * Math.min(1, y + 1)) + Math.pow(spec, 6) * 0.03
        col = [v, v * 0.99, v * 0.95]
      } else {
        // 哑光橡胶 / 碳纤维：整体偏暗，宽而弱的高光，一点边缘光
        const v = 0.26 + 0.4 * wrap + Math.pow(spec, 5) * 0.14 + fres * 0.08
        col = [v, v, v * 1.02]
      }
      const o = (j * size + i) * 4
      img.data[o] = Math.round(Math.min(0.95, col[0]) * 255)
      img.data[o + 1] = Math.round(Math.min(0.95, col[1]) * 255)
      img.data[o + 2] = Math.round(Math.min(0.95, col[2]) * 255)
      img.data[o + 3] = 255
    }
  g.putImageData(img, 0, 0)
  return c
}
function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2])
  return [v[0] / l, v[1] / l, v[2] / l]
}

/**
 * 轻量圆角方块：在 (2s+1)³ 细分的方块上，把棱角附近的顶点按圆弧收进去。
 * s=1 约 108 个三角形，s=2 约 300 个。法线直接取圆角方向，边缘高光干净。
 */
export function roundedBox(T, w, h, d, r, s = 1) {
  r = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4)
  const N = 2 * s + 1
  const g = new T.BoxGeometry(2, 2, 2, N, N, N)
  const p = g.attributes.position
  const nrm = g.attributes.normal
  const half = [w / 2, h / 2, d / 2]
  const inner = [w / 2 - r, h / 2 - r, d / 2 - r]
  const v = [0, 0, 0]
  const c = [0, 0, 0]
  for (let i = 0; i < p.count; i++) {
    const t = [p.getX(i), p.getY(i), p.getZ(i)]
    for (let a = 0; a < 3; a++) {
      const k = Math.round(((t[a] + 1) * N) / 2)
      let x
      if (k <= s) x = -inner[a] - r * Math.sin(((s - k) / s) * (Math.PI / 2))
      else x = inner[a] + r * Math.sin(((k - s - 1) / s) * (Math.PI / 2))
      v[a] = Math.max(-half[a], Math.min(half[a], x))
      c[a] = Math.max(-inner[a], Math.min(inner[a], v[a]))
    }
    const dx = v[0] - c[0]
    const dy = v[1] - c[1]
    const dz = v[2] - c[2]
    const l = Math.hypot(dx, dy, dz)
    if (l > 1e-6) {
      p.setXYZ(i, c[0] + (dx / l) * r, c[1] + (dy / l) * r, c[2] + (dz / l) * r)
      nrm.setXYZ(i, dx / l, dy / l, dz / l)
    } else p.setXYZ(i, v[0], v[1], v[2])
  }
  return g
}

/** 删掉朝下（看不见的底面）的三角形：法线 y 都小于 -0.9 的面 */
export function dropBottom(T, g) {
  const n = g.attributes.normal
  const I = g.index
  if (!I) return g
  const keep = []
  for (let i = 0; i < I.count; i += 3) {
    const a = I.getX(i)
    const b = I.getX(i + 1)
    const c = I.getX(i + 2)
    if (n.getY(a) < -0.9 && n.getY(b) < -0.9 && n.getY(c) < -0.9) continue
    keep.push(a, b, c)
  }
  g.setIndex(keep)
  return g
}

/** 把多块几何体（各带一个局部矩阵和颜色）合成一个带顶点色的几何体；outline>0 时追加反转绕序的外扩描边壳 */
export function mergeParts(T, parts, outline = 0, outlineCol = [0.06, 0.05, 0.08]) {
  let nv = 0
  let ni = 0
  for (const q of parts) {
    const g = q.geo
    const c = g.attributes.position.count
    const k = g.index ? g.index.count : c
    nv += c * (outline && q.outline !== false ? 2 : 1)
    ni += k * (outline && q.outline !== false ? 2 : 1)
  }
  const pos = new Float32Array(nv * 3)
  const nor = new Float32Array(nv * 3)
  const col = new Float32Array(nv * 3)
  // 每块都有 uv 时一并保留（带贴图的车身包描边壳要用）
  const hasUV = parts.every(q => q.geo.attributes.uv)
  const uvs = hasUV ? new Float32Array(nv * 2) : null
  // 有零件带「自发光底色」（材质的 add）时，按顶点存一份，描边壳为 0，合批后各零件亮度不变
  const hasAdd = parts.some(q => q.a && (q.a[0] || q.a[1] || q.a[2]))
  const adds = hasAdd ? new Float32Array(nv * 3) : null
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni)
  const v = new T.Vector3()
  const n = new T.Vector3()
  const nm = new T.Matrix3()
  let vo = 0
  let io = 0
  const pass = (q, shell) => {
    const g = q.geo
    const P = g.attributes.position
    const Nn = g.attributes.normal
    const C = g.attributes.color
    nm.getNormalMatrix(q.m)
    const base = vo
    const sc = q.m.getMaxScaleOnAxis ? 1 / Math.max(1e-4, q.m.getMaxScaleOnAxis()) : 1
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i)
      if (Nn) n.fromBufferAttribute(Nn, i)
      else n.set(0, 1, 0)
      if (shell) v.addScaledVector(n, (q.thick || outline) * sc)
      v.applyMatrix4(q.m)
      n.applyMatrix3(nm).normalize()
      if (uvs) {
        uvs[vo * 2] = g.attributes.uv.getX(i)
        uvs[vo * 2 + 1] = g.attributes.uv.getY(i)
      }
      pos[vo * 3] = v.x
      pos[vo * 3 + 1] = v.y
      pos[vo * 3 + 2] = v.z
      nor[vo * 3] = n.x
      nor[vo * 3 + 1] = n.y
      nor[vo * 3 + 2] = n.z
      if (adds && !shell && q.a) {
        adds[vo * 3] = q.a[0]
        adds[vo * 3 + 1] = q.a[1]
        adds[vo * 3 + 2] = q.a[2]
      }
      if (shell) {
        col[vo * 3] = outlineCol[0]
        col[vo * 3 + 1] = outlineCol[1]
        col[vo * 3 + 2] = outlineCol[2]
      } else {
        const r = q.c[0] * (C ? C.getX(i) : 1)
        const gg = q.c[1] * (C ? C.getY(i) : 1)
        const b = q.c[2] * (C ? C.getZ(i) : 1)
        col[vo * 3] = r
        col[vo * 3 + 1] = gg
        col[vo * 3 + 2] = b
      }
      vo++
    }
    const flip = q.m.determinant() < 0
    const I = g.index
    const cnt = I ? I.count : P.count
    for (let i = 0; i < cnt; i += 3) {
      const a = I ? I.getX(i) : i
      const b = I ? I.getX(i + 1) : i + 1
      const c = I ? I.getX(i + 2) : i + 2
      // 描边壳反转绕序：只画背面，就成了一圈黑边
      if (shell !== flip) {
        idx[io++] = base + a
        idx[io++] = base + c
        idx[io++] = base + b
      } else {
        idx[io++] = base + a
        idx[io++] = base + b
        idx[io++] = base + c
      }
    }
  }
  for (const q of parts) {
    pass(q, false)
    if (outline && q.outline !== false) pass(q, true)
  }
  const out = new T.BufferGeometry()
  out.setAttribute('position', new T.BufferAttribute(pos, 3))
  out.setAttribute('normal', new T.BufferAttribute(nor, 3))
  out.setAttribute('color', new T.BufferAttribute(col, 3))
  if (uvs) out.setAttribute('uv', new T.BufferAttribute(uvs, 2))
  if (adds) out.setAttribute('addc', new T.BufferAttribute(adds, 3))
  out.setIndex(new T.BufferAttribute(idx, 1))
  out.computeBoundingSphere()
  return out
}

/** 把一个几何体包上描边壳（单独一块零件用） */
export function withOutline(T, geo, thick, color = [1, 1, 1], outlineCol) {
  return mergeParts(T, [{ geo, m: new T.Matrix4(), c: color, thick }], thick, outlineCol)
}

export function createKit3d(T, stage) {
  const tex = {}
  const cache = new Map()
  const all = []
  const tint = new T.Color(1, 1, 1)
  const r = stage && stage.renderer
  const instOK = !r || r.capabilities.isWebGL2 || !!r.extensions.get('ANGLE_instanced_arrays')

  function matcap(kind) {
    if (!tex[kind]) {
      const t = new T.CanvasTexture(matcapCanvas(kind))
      t.minFilter = T.LinearFilter
      t.generateMipmaps = false
      tex[kind] = t
    }
    return tex[kind]
  }

  /**
   * MatCap 材质：kind 五选一；o = { color, vc 顶点色, side, transparent, opacity, map, tag 分组（闪白用）, add 常驻加色, own 不复用 }
   */
  function mat(kind, o = {}) {
    if (!MC_KINDS.includes(kind)) kind = 'ceramic'
    const col = new T.Color(o.color == null ? 0xffffff : o.color)
    const add = o.add ? new T.Color(o.add) : null
    const key = [kind, col.getHexString(), o.vc ? 1 : 0, o.side || 0, o.transparent ? o.opacity : '', o.map ? o.map.uuid : '', o.bump ? o.bump.uuid + ':' + (o.bumpScale || 1) : '', o.tag || '', add ? add.getHexString() : '', o.depthWrite === false ? 0 : 1, o.vadd ? 1 : 0].join('|')
    if (!o.own && cache.has(key)) return cache.get(key)
    const m = new T.MeshMatcapMaterial({
      matcap: matcap(kind),
      color: col,
      vertexColors: !!o.vc,
      side: o.side || T.FrontSide,
      transparent: !!o.transparent,
      opacity: o.opacity == null ? 1 : o.opacity,
      map: o.map || null
    })
    if (o.bump) {
      m.bumpMap = o.bump
      m.bumpScale = o.bumpScale || 1
    }
    if (o.depthWrite === false) m.depthWrite = false
    const uAdd = { value: add ? add.clone() : new T.Color(0, 0, 0) }
    m.userData = { kit: true, kind, base: col.clone(), add0: add ? add.clone() : new T.Color(0, 0, 0), uAdd, tag: o.tag || '', flash: 0 }
    const vadd = !!o.vadd
    m.onBeforeCompile = sh => {
      sh.uniforms.uAdd = m.userData.uAdd
      sh.fragmentShader = sh.fragmentShader
        .replace('uniform float opacity;', 'uniform float opacity;\nuniform vec3 uAdd;' + (vadd ? '\nvarying vec3 vAddc;' : ''))
        .replace('vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb;', 'vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb + uAdd' + (vadd ? ' + vAddc;' : ';'))
      if (vadd) {
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec3 addc;\nvarying vec3 vAddc;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAddc = addc;')
      }
    }
    m.customProgramCacheKey = () => (vadd ? 'kit3d-vadd' : 'kit3d')
    m.color.copy(col).multiply(tint)
    if (!o.own) cache.set(key, m)
    all.push(m)
    return m
  }

  /** 按旧材质猜 MatCap 种类：高光强 → 金属；透明 / 发光 → 果冻；Toon → 陶瓷；其它 Lambert → 石头 */
  function guess(m) {
    if (m.userData && m.userData.mc) return m.userData.mc
    if (m.isMeshPhongMaterial) return m.shininess >= 70 ? 'metal' : m.shininess <= 12 ? 'rubber' : 'ceramic'
    if (m.isMeshToonMaterial) return 'ceramic'
    if (m.isMeshStandardMaterial) return m.metalness > 0.5 ? 'metal' : m.roughness > 0.8 ? 'rubber' : 'ceramic'
    return 'stone'
  }
  const convertible = m => m && !m.userData?.kit && (m.isMeshPhongMaterial || m.isMeshLambertMaterial || m.isMeshToonMaterial || m.isMeshStandardMaterial)

  /** 把一棵树里的光照材质换成 MatCap；o = { tag, kindOf(oldMat) → kind } */
  function convert(root, o = {}) {
    const memo = new Map()
    root.traverse(ob => {
      if (!ob.isMesh || Array.isArray(ob.material)) return
      const old = ob.material
      if (!convertible(old)) return
      if (!memo.has(old)) {
        const kind = (o.kindOf && o.kindOf(old)) || guess(old)
        let add = null
        if (old.emissive && old.emissive.r + old.emissive.g + old.emissive.b > 0.12) add = old.emissive.clone().multiplyScalar((old.emissiveIntensity == null ? 1 : old.emissiveIntensity) * 0.8)
        memo.set(old, mat(kind, { color: old.color, vc: old.vertexColors, side: old.side, transparent: old.transparent, opacity: old.opacity, map: old.map, tag: o.tag, add, depthWrite: old.depthWrite }))
      }
      ob.material = memo.get(old)
      ob.castShadow = false
      ob.receiveShadow = false
    })
  }

  /**
   * 合并静态零件：对 root 及其所有子孙节点，把「直属的、没有子节点、没标 live、不透明、无贴图」的 MatCap 网格
   * 按 种类 + 正反面 合成一个网格（颜色烤进顶点色）。o = { outline 描边厚度, outlineKinds, tag, min 最少几块才合 }
   * 会动的零件（单独转、单独换显隐、单独换颜色）要先打上 userData.live = true。
   */
  function bake(root, o = {}) {
    const nodes = []
    root.traverse(n => nodes.push(n))
    let merged = 0
    for (const node of nodes) {
      if (node.isMesh || node.userData.live) continue
      const groups = new Map()
      for (const ch of node.children) {
        if (!ch.isMesh || ch.isInstancedMesh || ch.isSkinnedMesh || ch.userData.live || ch.children.length || !ch.visible) continue
        const m = ch.material
        if (!m || Array.isArray(m) || !m.userData?.kit || m.transparent || m.map) continue
        if (!ch.geometry.attributes.normal || ch.geometry.morphAttributes.position) continue
        const k = m.userData.kind + '|' + m.side + '|' + (ch.renderOrder || 0)
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k).push(ch)
      }
      for (const [k, list] of groups) {
        const kind = k.split('|')[0]
        const ol = o.outline && (!o.outlineKinds || o.outlineKinds.includes(kind)) && list[0].material.side === T.FrontSide ? o.outline : 0
        if (list.length < (o.min || 2) && !ol) continue
        const parts = list.map(ch => {
          ch.updateMatrix()
          const b = ch.material.userData.base
          const a = ch.material.userData.add0
          return { geo: ch.geometry, m: ch.matrix.clone(), c: [b.r, b.g, b.b], a: [a.r, a.g, a.b], outline: ch.userData.noOutline ? false : undefined }
        })
        const geo = mergeParts(T, parts, ol, o.outlineCol)
        const mm = new T.Mesh(geo, mat(kind, { vc: true, vadd: !!geo.attributes.addc, side: list[0].material.side, tag: o.tag }))
        mm.renderOrder = list[0].renderOrder
        mm.name = 'baked:' + kind
        for (const ch of list) node.remove(ch)
        node.add(mm)
        merged += list.length
      }
    }
    return merged
  }

  /** InstancedMesh；不支持实例化扩展时退回成一组普通网格（setMatrixAt / setColorAt / count 都能照常用） */
  function inst(geo, m, n) {
    if (instOK) return new T.InstancedMesh(geo, m, n)
    const g = new T.Group()
    const items = []
    let cnt = n
    for (let i = 0; i < n; i++) {
      const me = new T.Mesh(geo, m)
      me.matrixAutoUpdate = false
      items.push(me)
      g.add(me)
    }
    g.isInstFallback = true
    g.geometry = geo
    g.material = m
    g.instanceMatrix = { needsUpdate: false, setUsage() {} }
    g.instanceColor = null
    g.setMatrixAt = (i, mx) => {
      items[i].matrix.copy(mx)
      items[i].matrixWorldNeedsUpdate = true
    }
    g.getMatrixAt = (i, mx) => mx.copy(items[i].matrix)
    g.setColorAt = (i, c) => {
      const it = items[i]
      if (!it.userData.own) {
        const b = m.userData && m.userData.kit ? mat(m.userData.kind, { color: c, side: m.side, tag: m.userData.tag, own: true }) : m.clone()
        it.material = b
        it.userData.own = true
      }
      if (it.material.userData && it.material.userData.base) it.material.userData.base.copy(c)
      it.material.color.copy(c).multiply(tint)
      if (!g.instanceColor) g.instanceColor = { needsUpdate: false }
    }
    Object.defineProperty(g, 'count', {
      get: () => cnt,
      set: v => {
        cnt = v
        for (let i = 0; i < items.length; i++) items[i].visible = i < v
      }
    })
    return g
  }

  /** 整体染色（关卡天色）：所有 MatCap 材质的 color = 原色 × tint */
  function setTint(rr, gg, bb) {
    tint.setRGB(rr, gg, bb)
    for (const m of all) if (!m.userData.noTint) m.color.copy(m.userData.base).multiply(tint)
  }
  /** 受击闪白：tag 相同的材质一起加亮 k（0~1） */
  function flash(tag, k, col) {
    for (const m of all) {
      if (m.userData.tag !== tag) continue
      const a = m.userData.add0
      if (col) m.userData.uAdd.value.setRGB(a.r + col[0] * k, a.g + col[1] * k, a.b + col[2] * k)
      else m.userData.uAdd.value.setRGB(a.r + k, a.g + k, a.b + k)
    }
  }
  function dispose() {
    for (const t of Object.values(tex)) t.dispose()
    for (const m of all) m.dispose()
  }
  /**
   * 速度线（实例化，一次绘制）：加色混合，靠 instanceColor 的亮度做淡入淡出（黑 = 看不见）
   */
  function streaks(N, w = 0.03, len = 1.4) {
    const geo = new T.PlaneGeometry(w, len)
    geo.rotateX(-Math.PI / 2)
    const m = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: T.AdditiveBlending, depthWrite: false })
    const im = inst(geo, m, N)
    im.frustumCulled = false
    im.renderOrder = 25
    const items = []
    for (let i = 0; i < N; i++) items.push({ t: 1, life: 0, x: 0, y: -99, z: 0, yaw: 0, len: 1, col: [1, 1, 1] })
    const mx = new T.Matrix4()
    const q = new T.Quaternion()
    const e = new T.Euler()
    const p = new T.Vector3()
    const sc = new T.Vector3()
    const c = new T.Color()
    let next = 0
    for (let i = 0; i < N; i++) im.setColorAt(i, c.setRGB(0, 0, 0))
    return {
      obj: im,
      emit(x, y, z, yaw, len, life, col) {
        const it = items[next]
        next = (next + 1) % N
        Object.assign(it, { t: 0, life, x, y, z, yaw, len, col: col || [1, 1, 1] })
      },
      update(dt, vx, vz) {
        for (let i = 0; i < N; i++) {
          const it = items[i]
          let k = 0
          if (it.t < it.life) {
            it.t += dt
            it.x += vx * dt
            it.z += vz * dt
            k = Math.sin(Math.min(1, it.t / it.life) * Math.PI) * 0.6
          }
          e.set(0, it.yaw, 0)
          q.setFromEuler(e)
          p.set(it.x, k > 0 ? it.y : -99, it.z)
          sc.set(1, 1, it.len)
          mx.compose(p, q, sc)
          im.setMatrixAt(i, mx)
          im.setColorAt(i, c.setRGB(it.col[0] * k, it.col[1] * k, it.col[2] * k))
        }
        im.instanceMatrix.needsUpdate = true
        if (im.instanceColor) im.instanceColor.needsUpdate = true
      }
    }
  }

  return { mat, matcap, convert, bake, inst, streaks, setTint, flash, dispose, instOK, roundedBox: (w, h, d, rr, s) => roundedBox(T, w, h, d, rr, s), materials: all }
}
