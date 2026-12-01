/**
 * 打字事件桥接层 + 生命周期管理：把三个 3D 游戏（古迹奔跑、极速赛道、勇者斗魔王）接到打字引擎上。
 *
 * 模块拆分：
 *   util.js      数学、名字配色、画布小工具
 *   pose.js      关节姿态（3D 角色和 2D 矢量骨架共用同一份角度）
 *   sculpt.js    程序化雕塑建模工具层：旋转曲面、倒角挤出、管道、噪声微雕、假 AO、程序化贴图、三点布光
 *   stage.js     公共 Three.js 渲染层：唯一的 WebGLRenderer、粒子池、姓名牌、表情贴图、资源释放
 *   avatar3d.js  学生个性化角色工厂（男生 / 女生 / 默认小熊 × 奔跑 / 赛车 / 勇者三套装扮）
 *   common3d.js  天空、灯光、雾、关卡氛围插值
 *   runner.js / race.js / boss.js  三个独立场景：xxxModel 只管打字状态，xxxView 只管 3D 画面
 *   vec2d.js     Canvas 2D 透视兜底版（同一个 Model，只在完全建不起 WebGL 上下文时用）
 *   index.js     本文件：按画质选 3D / 2D，转发打字事件，处理切游戏、上下文丢失、自动降级、释放
 *
 * 画质（三档都是 3D，只有一个 WebGL 上下文都建不起来时才用 2D 透视版）：
 *   自动 = 3D 低配起步，帧数不够就逐步降渲染分辨率（像素比 1 → 0.85 → 0.7），绝不因为慢就换 2D
 *   普通 = 3D 低配：像素比 1、无抗锯齿、无阴影贴图、脚底圆片影子
 *   特效 = 3D 高配：抗锯齿、像素比 ≤1.5、主光实时阴影
 */
import { createStage, disposeTree, faceTextures } from './stage'
import { namePalette } from './util'
import { normGender } from './avatar3d'
import { runnerModel, runnerView } from './runner'
import { raceModel, raceView } from './race'
import { bossModel, bossView } from './boss'
import { vecView } from './vec2d'
import { assetStatus, configureAssets, ASSET_MANIFEST } from './assets'

const KINDS = {
  climb: [runnerModel, runnerView],
  race: [raceModel, raceView],
  boss: [bossModel, bossView]
}

/** 只要 WebGL1 / WebGL2 任意一种上下文能建起来就算支持（不看性能警告、不强求 WebGL2） */
export function hasWebGL() {
  for (const name of ['webgl', 'experimental-webgl', 'webgl2']) {
    try {
      const c = document.createElement('canvas')
      const gl = c.getContext(name, { failIfMajorPerformanceCaveat: false })
      if (gl) {
        const lose = gl.getExtension('WEBGL_lose_context')
        if (lose) lose.loseContext()
        return true
      }
    } catch (e) {
      /* 试下一种 */
    }
  }
  return false
}

/**
 * o = { cv3d, cvvec, THREE, quality, ctx:{floatText, banner, setBar, tierOf, S, stats}, onMode(kind, why) }
 * onMode 的 kind：'3d-low' | '3d-high' | 'vec'
 */
export function createV3D(o) {
  let T = o.THREE || null
  let quality = o.quality || 'auto'
  let cv = o.cv3d
  const cvvec = o.cvvec
  let player = { name: '同学', gender: 'bear' }
  let pal = namePalette(player.name)
  let active = null
  let mode = null
  let stage = null
  let view = null
  let faces = null
  let W = 1
  let H = 1
  let forcedVec = ''
  let lost = false
  let suspended = false
  let lostTimer = 0
  let frameLog = []
  let autoPR = 1
  let lastNote = ''
  const models = {}
  const glOK = hasWebGL()

  const ctx = Object.assign({}, o.ctx, {
    player: () => player,
    palette: () => pal,
    faces: () => {
      if (!faces) faces = faceTextures(T, { girl: player.gender === 'girl' })
      return faces
    }
  })
  function model(kind) {
    if (!models[kind]) {
      models[kind] = KINDS[kind][0](ctx)
      models[kind].reset()
    }
    return models[kind]
  }

  function note(kind, why) {
    const k = kind + '|' + (why || '')
    if (k === lastNote) return
    lastNote = k
    o.onMode?.(kind, why || '')
  }

  function dropView() {
    if (!view) return
    try {
      if (mode === '3d') {
        view.dispose?.()
        disposeTree(T, view.scene)
      } else view.dispose?.()
    } catch (e) {
      /* 已经丢了就算了 */
    }
    view = null
    if (faces) {
      for (const t of Object.values(faces)) t.dispose()
      faces = null
    }
  }
  function dropStage() {
    if (!stage) return
    stage.dispose()
    stage = null
    // forceContextLoss 之后这块画布拿不回 WebGL 了，换一块新画布给下次用
    const nc = document.createElement('canvas')
    nc.setAttribute('data-tg', 'cv3d')
    nc.hidden = true
    cv.replaceWith(nc)
    cv = nc
  }

  function want3d() {
    if (!T) return [false, '3D 组件下载中']
    if (!glOK) return [false, '浏览器不支持 3D']
    if (lost) return [false, '显卡忙，暂用矢量版']
    if (forcedVec) return [false, forcedVec]
    return [true, '']
  }

  function build() {
    dropView()
    if (!active || suspended) return
    const m = model(active)
    let [use3d, why] = want3d()
    if (use3d) {
      const high = quality === 'gl'
      autoPR = 1
      try {
        if (stage && stage.high !== high) dropStage()
        if (!stage) {
          stage = createStage(T, cv, high, {
            // 上下文丢了：渲染器先留着等浏览器恢复，画面马上换成 2D 矢量版接着玩；
            // 3 秒还没恢复，就换一块新画布重新建 3D（再失败就一直用矢量版）
            lost() {
              lost = true
              build()
              clearTimeout(lostTimer)
              lostTimer = setTimeout(() => {
                if (!lost) return
                lost = false
                dropStage()
                build()
              }, 3000)
            },
            restored() {
              clearTimeout(lostTimer)
              lost = false
              dropStage()
              build()
            }
          })
        }
        stage.resize(W, H)
        view = KINDS[active][1](T, stage, m, ctx)
        view.resize(W, H)
        stage.precompile(view.scene, view.camera)
        mode = '3d'
        cv.hidden = false
        cvvec.hidden = true
        frameLog = []
        note(high ? '3d-high' : '3d-low', '')
        return
      } catch (e) {
        console.warn('[打字游戏] 3D 场景创建失败，改用矢量版', e)
        dropView()
        dropStage()
        forcedVec = '这台电脑开不了 3D'
        why = forcedVec
      }
    }
    if (!lost) dropStage()
    mode = 'vec'
    view = vecView(active, cvvec, m, ctx)
    view.resize(W, H)
    cv.hidden = true
    cvvec.hidden = false
    note('vec', why)
  }

  // 自动画质：3D 低配每 90 帧看一次平均帧时，跑不到 24 帧就降一档渲染分辨率（最低 0.7），够快再升回来
  function autoCheck(dt) {
    if (quality !== 'auto' || mode !== '3d' || !stage) return
    frameLog.push(dt)
    if (frameLog.length < 90) return
    const avg = frameLog.slice(20).reduce((a, b) => a + b, 0) / 70
    frameLog = []
    let p = autoPR
    if (avg > 0.042) p = Math.max(0.7, autoPR - 0.15)
    else if (avg < 0.022 && autoPR < 1) p = Math.min(1, autoPR + 0.15)
    if (p !== autoPR) {
      autoPR = p
      stage.setPR(p)
      note('3d-low', p < 1 ? '已自动降低清晰度保流畅' : '')
    }
  }

  function adapter(kind) {
    return {
      is3d: true,
      kind,
      reset() {
        model(kind).reset()
        if (active === kind) build()
      },
      onHit(c) {
        model(kind).onHit(c)
      },
      onMiss(pos) {
        model(kind).onMiss(pos)
      },
      onStage(i, st) {
        model(kind).onStage(i, st)
      },
      onEnd(win) {
        model(kind).onEnd(win)
      },
      get winTitle() {
        return model(kind).winTitle
      }
    }
  }

  // 预览页调试用（正式构建里这段会被删掉）：看三角形数、当前模式
  if (import.meta.env.VITE_TYPING_DEMO === '1') {
    window.__v3d = { info: () => stage && stage.renderer.info.render, mode: () => mode, active: () => active, scene: () => view && view.scene, model: () => active && models[active] }
    // 素材表：看每个键现在是图片还是程序化；试填图片后重建当前场景
    window.__assets = { status: assetStatus, manifest: ASSET_MANIFEST, set: m => { configureAssets({ manifest: m }); if (active) build() } }
  }

  return {
    adapter,
    get active() {
      return active
    },
    get mode() {
      return mode
    },
    /** 选中了某个 3D 游戏（同一个渲染器复用，只换场景） */
    activate(kind) {
      if (!KINDS[kind]) return
      suspended = false
      if (active === kind && view) return
      active = kind
      build()
    },
    /** 换回拼图等非 3D 游戏：场景和渲染器都释放，主动交还 WebGL 上下文 */
    deactivate() {
      dropView()
      dropStage()
      active = null
      mode = null
      lastNote = ''
      cv.hidden = true
      cvvec.hidden = true
    },
    /** 游戏区被藏起来（专注模式、切走页面）：先把 3D 资源释放，回来再按原状态重建 */
    suspend() {
      if (suspended || !active) return
      dropView()
      dropStage()
      suspended = true
    },
    resume() {
      if (!suspended) return
      suspended = false
      build()
    },
    get suspended() {
      return suspended
    },
    setTHREE(t) {
      if (!t || T) return
      T = t
      if (active && mode !== '3d') build()
    },
    setQuality(q) {
      quality = q || 'auto'
      forcedVec = ''
      if (active) build()
    },
    setPlayer(name, gender) {
      const n = String(name || '').trim() || '同学'
      const g = normGender(gender)
      if (n === player.name && g === player.gender) return
      player = { name: n, gender: g }
      pal = namePalette(n)
      if (active && !suspended) build()
    },
    resize(w, h) {
      W = Math.max(1, w)
      H = Math.max(1, h)
      if (mode === '3d' && stage) stage.resize(W, H)
      view?.resize(W, H)
    },
    /** 每帧：dt 已封顶 0.05 秒 */
    frame(dt, s) {
      if (!active || suspended || !view) return
      const m = model(active)
      m.update(dt, s)
      if (mode === '3d') {
        if (lost) return
        view.update(dt, s)
        stage.render(view.scene, view.camera)
        autoCheck(dt)
      } else view.update(dt, s)
    },
    dispose() {
      clearTimeout(lostTimer)
      dropView()
      dropStage()
      active = null
    }
  }
}
