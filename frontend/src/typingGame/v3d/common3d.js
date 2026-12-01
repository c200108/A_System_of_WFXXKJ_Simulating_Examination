/**
 * 三个 3D 场景共用的搭建件：天空穹顶、两盏灯（半球光 + 方向光）、粒子池、星星几何体、屏幕坐标换算。
 * 光源最多 3 盏（个别场景再加 1 盏点光源），材质只用 Lambert / Phong / Basic。
 */
import { createParticles, flat } from './stage'
import { threePoint } from './sculpt'
import { clamp, lerp } from './util'

/**
 * 渐变天空：一个反面渲染的大球，颜色由着色器按高度插值（WebGL 1 能跑）。
 * 可叠一张环绕全景（ASSET_MANIFEST 的 *_sky_pano / boss_stage_*）：横向绕一圈重复 2 次，
 * 竖向从地平线下一点铺到仰角约 33°；透明处露出渐变，颜色会跟着关卡天色走（早晨、黄昏、夜晚）。
 */
export function skyDome(T, r) {
  const mat = new T.ShaderMaterial({
    uniforms: {
      top: { value: new T.Color(0x6fb8ff) },
      mid: { value: new T.Color(0xbfe6ff) },
      bot: { value: new T.Color(0xeaf6ff) },
      pano: { value: null },
      panoAmt: { value: 0 },
      panoRep: { value: 2 }
    },
    vertexShader: 'varying vec3 vD;void main(){vD=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader:
      'uniform vec3 top;uniform vec3 mid;uniform vec3 bot;uniform sampler2D pano;uniform float panoAmt;uniform float panoRep;varying vec3 vD;' +
      'void main(){vec3 d=normalize(vD);float vY=d.y;vec3 c=vY>0.0?mix(mid,top,smoothstep(0.0,0.6,vY)):mix(mid,bot,smoothstep(0.0,-0.3,vY));' +
      'if(panoAmt>0.0){float v=(vY+0.08)/0.62;if(v>0.0&&v<1.0){float u=atan(d.x,d.z)*0.15915494+0.5;vec4 p=texture2D(pano,vec2(fract(u*panoRep),v));' +
      'vec3 pc=mix(p.rgb*(0.45+0.75*mid),mid,0.22*(1.0-v));c=mix(c,pc,p.a*panoAmt*smoothstep(0.0,0.06,v)*smoothstep(1.0,0.9,v));}}' +
      'gl_FragColor=vec4(c,1.0);}',
    side: T.BackSide,
    depthWrite: false,
    fog: false
  })
  const m = new T.Mesh(new T.SphereGeometry(r, 16, 10), mat)
  m.renderOrder = -10
  return m
}

/** 给天空挂一张全景贴图（amt 0~1 控制浓淡，0 = 只有渐变） */
export function setSkyPano(sky, tex, amt = 1, rep = 2) {
  const u = sky.material.uniforms
  u.pano.value = tex
  u.panoAmt.value = tex ? amt : 0
  u.panoRep.value = rep
}

/**
 * 搭一个场景：相机 + 风格化三点布光（暖色主光 / 天地半球光 / 背侧冷色轮廓光）+ 指数雾 + 天空穹顶 + 两个粒子池
 * 雾用 FogExp2，颜色每帧由 applyAtmos 设成天空底色，远景和天空融成一片
 */
export function baseScene(T, stage, o) {
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(o.fov || 50, 1, 0.1, o.far || 200)
  const L = threePoint(T, scene, stage.high, { shadowSize: o.shadowSize || 8, density: 1.7 / (o.fogFar || 80) })
  const sky = skyDome(T, o.skyR || 120)
  scene.add(sky)
  const nAdd = stage.high ? 420 : 260
  const add = createParticles(T, nAdd, true, stage.h)
  const norm = createParticles(T, stage.high ? 260 : 160, false, stage.h)
  scene.add(add.obj)
  scene.add(norm.obj)
  return { scene, camera, hemi: L.hemi, sun: L.key, rim: L.rim, fog: L.fog, sky, add, norm }
}

/** 世界坐标 → 游戏画面里的像素坐标（给飘字用） */
export function toScreen(T, camera, v, W, H) {
  const p = v.clone().project(camera)
  return [((p.x + 1) / 2) * W, ((1 - p.y) / 2) * H, p.z < 1]
}

/** 立体五角星（关卡星星、陨星剑气） */
export function starGeometry(T, R, r, depth) {
  const sh = new T.Shape()
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5
    const rr = i % 2 ? r : R
    if (i) sh.lineTo(Math.cos(a) * rr, Math.sin(a) * rr)
    else sh.moveTo(Math.cos(a) * rr, Math.sin(a) * rr)
  }
  const g = new T.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: depth * 0.3, bevelSize: r * 0.18, bevelSegments: 1 })
  g.translate(0, 0, -depth / 2)
  return flat(g)
}

/** 关卡氛围插值：pal 是 5 组（第 1~4 关 + 通关），k 为 0~4 的连续值 */
export function paletteAt(pal, k) {
  const i = clamp(Math.floor(k), 0, pal.length - 1)
  const j = Math.min(pal.length - 1, i + 1)
  const f = clamp(k - i, 0, 1)
  const a = pal[i]
  const b = pal[j]
  const out = {}
  for (const key of Object.keys(a)) {
    const x = a[key]
    const y = b[key]
    out[key] = typeof x === 'number' ? lerp(x, y, f) : [lerp(x[0], y[0], f), lerp(x[1], y[1], f), lerp(x[2], y[2], f)]
  }
  return out
}

/** 把调色板应用到灯光、雾、天空 */
export function applyAtmos(base, c) {
  base.sky.material.uniforms.top.value.setRGB(c.top[0], c.top[1], c.top[2])
  base.sky.material.uniforms.mid.value.setRGB(c.mid[0], c.mid[1], c.mid[2])
  base.sky.material.uniforms.bot.value.setRGB(c.bot[0], c.bot[1], c.bot[2])
  base.fog.color.setRGB(c.fog[0], c.fog[1], c.fog[2])
  base.hemi.color.setRGB(c.hs[0], c.hs[1], c.hs[2])
  base.hemi.groundColor.setRGB(c.hg[0], c.hg[1], c.hg[2])
  base.hemi.intensity = c.hi
  base.sun.color.setRGB(c.sc[0], c.sc[1], c.sc[2])
  base.sun.intensity = c.si
  if (base.rim) {
    const rc = c.rc || c.top
    base.rim.color.setRGB(rc[0], rc[1], rc[2])
    base.rim.intensity = c.ri == null ? 0.5 : c.ri
  }
  if (c.fd != null && base.fog.density != null) base.fog.density = c.fd
}

export const hexRgb = h => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255]
