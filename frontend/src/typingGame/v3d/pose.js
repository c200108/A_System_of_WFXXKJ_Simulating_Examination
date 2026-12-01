/**
 * 角色动作：把「在走、在跳、在挥剑、被打」这些状态算成各关节的角度。
 * 3D 角色（avatar3d.js）和 Canvas 2D 矢量骨架（vec2d.js）用的是同一份角度，两种画质动作一致。
 *
 * 坐标约定：角色面朝 +Z，绕 X 轴转是前后摆。四肢自然下垂时，rotation.x 为负 = 往前摆。
 * 躯干、头朝上，rotation.x 为正 = 往前倾 / 低头。
 *
 * 输入 p（每帧由游戏填）：
 *   t 时间；walk 0~1 走路权重；phase 步伐相位（弧度，越快走得越快）；lean 前倾；look 抬头（正 = 往上看）
 *   jump 0~1 跳跃进度（0 = 没跳）；flip 跳跃时翻转圈数；cheer 0~1 欢呼；slip 0~1 打滑踉跄
 *   sit 坐姿（开卡丁车）；steer -1~1 方向盘；slash -1 或 0~1 挥剑进度；slashKind 0 劈 1 横扫 2 旋风
 *   block 0~1 格挡；hurt 0~1 受击；squash 弹簧值（落地、受击压扁）；fast 0~1 冲刺
 *   slide 0~1 滑铲进度（0 = 没滑）；side -1~1 侧移换道时的压身方向
 */
import { clamp, smooth } from './util'

const ease = t => smooth(clamp(t, 0, 1))

export function computePose(p) {
  const t = p.t || 0
  const walk = p.walk || 0
  const ph = p.phase || 0
  const s = Math.sin(ph)
  const breath = Math.sin(t * 2.4)
  const o = {
    bodyY: 0, spin: 0, spinY: 0, roll: 0,
    sq: (p.squash || 0) * 0.12 + breath * 0.012 * (1 - walk),
    torso: { x: 0, y: 0, z: 0 }, head: { x: 0, y: 0, z: 0 },
    armL: { x: 0.08, z: 0.12 }, foreL: { x: -0.25 }, armR: { x: 0.08, z: -0.12 }, foreR: { x: -0.25 },
    legL: { x: 0 }, kneeL: { x: 0 }, legR: { x: 0 }, kneeR: { x: 0 },
    hair: 0, tool: 0
  }

  // 待机：呼吸、偶尔左右张望
  const idle = 1 - walk
  o.torso.x = breath * 0.02 * idle
  o.head.y = Math.sin(t * 0.7) * 0.35 * idle * (Math.sin(t * 0.23) > 0.6 ? 1 : 0.15)
  o.head.x = -Math.max(0, Math.sin(t * 0.5)) * 0.12 * idle
  o.armL.z += breath * 0.03 * idle
  o.armR.z -= breath * 0.03 * idle

  // 走路 / 跑步：腿前后交替、膝盖在后摆时弯、手臂反向摆
  const amp = 0.55 + (p.fast || 0) * 0.35
  o.legL.x = -s * amp * walk
  o.legR.x = s * amp * walk
  o.kneeL.x = Math.max(0, Math.sin(ph + 1.3)) * 0.9 * walk
  o.kneeR.x = Math.max(0, Math.sin(ph + 1.3 + Math.PI)) * 0.9 * walk
  o.armL.x += s * amp * 0.9 * walk
  o.armR.x += -s * amp * 0.9 * walk
  o.foreL.x -= 0.5 * walk
  o.foreR.x -= 0.5 * walk
  o.bodyY += Math.abs(Math.cos(ph)) * 0.035 * walk
  o.torso.x += ((p.lean || 0) + 0.08 * walk) * 1
  o.torso.y += -s * 0.12 * walk
  o.head.x -= (p.lean || 0) * 0.6
  o.hair = -s * 0.6 * walk + Math.sin(t * 3) * 0.15

  // 坐姿（卡丁车）：腿往前伸、双手握方向盘、压弯时头和身体往弯里倒
  if (p.sit) {
    const st = p.steer || 0
    o.legL.x = -1.45
    o.legR.x = -1.45
    o.kneeL.x = 0.35
    o.kneeR.x = 0.35
    o.armL.x = -1.05 + st * 0.12
    o.armR.x = -1.05 - st * 0.12
    o.armL.z = 0.18
    o.armR.z = -0.18
    o.foreL.x = -0.55
    o.foreR.x = -0.55
    o.torso.z = st * 0.22
    o.torso.x = (p.lean || 0) * 0.6
    o.head.z = st * 0.3
    o.head.x = -(p.lean || 0) * 0.4
    o.bodyY = 0
  }

  // 戒备（古迹奔跑停手时）：微蹲、双拳收到胸前、重心随呼吸起伏，随时准备起跑
  if (p.guard > 0) {
    const g = clamp(p.guard, 0, 1) * (1 - walk)
    o.bodyY -= (0.035 + breath * 0.008) * g
    o.legL.x -= 0.28 * g
    o.legR.x += 0.12 * g
    o.kneeL.x += 0.42 * g
    o.kneeR.x += 0.3 * g
    o.armL.x += -0.55 * g
    o.armR.x += -0.75 * g
    o.foreL.x += -1.05 * g
    o.foreR.x += -1.15 * g
    o.armL.z += 0.12 * g
    o.armR.z -= 0.12 * g
    o.torso.x += 0.14 * g
    o.head.x -= 0.08 * g
    o.head.y *= 1 - 0.7 * g
  }

  // 抬头张望（登山仰望山顶）
  if (p.look) o.head.x -= p.look

  // 跳跃：起跳下蹲 → 腾空收腿 → 落地
  if (p.jump > 0) {
    const j = p.jump
    const air = Math.sin(j * Math.PI)
    o.bodyY += air * (p.jumpH || 0.6)
    o.legL.x = -0.9 * air
    o.legR.x = -0.5 * air
    o.kneeL.x = 1.3 * air
    o.kneeR.x = 1.0 * air
    o.armL.x = -2.4 * air
    o.armR.x = -2.4 * air
    o.armL.z = 0.5 * air
    o.armR.z = -0.5 * air
    if (p.flip) o.spin = ease(j) * Math.PI * 2 * p.flip
  }

  // 欢呼：双手举高、身体上下蹦
  if (p.cheer > 0) {
    const c = clamp(p.cheer, 0, 1)
    const hop = Math.abs(Math.sin(t * 9)) * 0.12
    o.armL.x = -2.9 * c + Math.sin(t * 9) * 0.2
    o.armR.x = -2.9 * c - Math.sin(t * 9) * 0.2
    o.armL.z = 0.35 * c
    o.armR.z = -0.35 * c
    o.foreL.x = -0.1
    o.foreR.x = -0.1
    o.bodyY += hop * c
    o.head.x -= 0.25 * c
    o.torso.x -= 0.08 * c
  }

  // 打滑：身子往后仰、手乱挥、一条腿滑出去
  if (p.slip > 0) {
    const k = Math.sin(clamp(p.slip, 0, 1) * Math.PI)
    o.torso.x -= 0.45 * k
    o.legL.x -= 0.6 * k
    o.legR.x += 0.3 * k
    o.armL.x = -1.6 * k + Math.sin(t * 30) * 0.3 * k
    o.armR.x = -1.2 * k - Math.sin(t * 30) * 0.3 * k
    o.armL.z = 0.9 * k
    o.armR.z = -0.9 * k
    o.roll = Math.sin(t * 25) * 0.12 * k
  }

  // 挥剑：0~0.3 蓄力举剑，0.3~0.55 劈下，后面收回
  if (p.slash >= 0) {
    const a = p.slash
    const kind = p.slashKind || 0
    let arm, tor
    if (a < 0.3) {
      const k = ease(a / 0.3)
      arm = -2.7 * k
      tor = -0.15 * k
    } else if (a < 0.55) {
      const k = ease((a - 0.3) / 0.25)
      arm = -2.7 + 2.4 * k
      tor = -0.15 + 0.45 * k
    } else {
      const k = ease((a - 0.55) / 0.45)
      arm = -0.3 * (1 - k)
      tor = 0.3 * (1 - k)
    }
    o.armR.x = arm
    o.foreR.x = -0.2
    o.armR.z = kind === 1 ? -0.9 * Math.sin(a * Math.PI) : -0.15
    o.torso.x += tor
    o.torso.y += kind === 1 ? -0.6 * Math.sin(a * Math.PI) : 0
    o.armL.x = -0.6
    o.armL.z = 0.5
    o.legL.x = -0.45 * Math.sin(a * Math.PI)
    o.legR.x = 0.35 * Math.sin(a * Math.PI)
    o.tool = Math.sin(a * Math.PI)
    if (kind === 2) o.spinY = ease(a) * Math.PI * 2
  }

  // 格挡：剑横在身前
  if (p.block > 0) {
    const b = Math.sin(clamp(p.block, 0, 1) * Math.PI)
    o.armR.x = o.armR.x * (1 - b) - 1.5 * b
    o.foreR.x = -1.1 * b
    o.armR.z = -0.2
    o.armL.x = -1.2 * b
    o.foreL.x = -1.0 * b
    o.torso.x -= 0.15 * b
    o.legL.x = -0.3 * b
    o.legR.x = 0.3 * b
  }

  // 滑铲（跑酷）：身体后仰低伏、两腿前伸，进出各留一点缓冲
  if (p.slide > 0) {
    const a = clamp(p.slide, 0, 1)
    const k = ease(Math.min(1, a * 5)) * ease(Math.min(1, (1 - a) * 5))
    const L = (x, y) => x + (y - x) * k
    o.bodyY = L(o.bodyY, -0.17)
    o.torso.x = L(o.torso.x, -0.95)
    o.head.x = L(o.head.x, 0.55)
    o.legL.x = L(o.legL.x, -1.45)
    o.legR.x = L(o.legR.x, -1.05)
    o.kneeL.x = L(o.kneeL.x, 0.15)
    o.kneeR.x = L(o.kneeR.x, 0.75)
    o.armL.x = L(o.armL.x, 0.9)
    o.armR.x = L(o.armR.x, -0.6)
    o.armL.z = L(o.armL.z, 0.7)
    o.armR.z = L(o.armR.z, -0.5)
  }
  // 侧移换道：身体往要去的一侧压
  if (p.side) {
    o.roll -= p.side * 0.28
    o.torso.z -= p.side * 0.18
    o.head.z += p.side * 0.12
  }

  // 受击：往后缩
  if (p.hurt > 0) {
    const h = Math.sin(clamp(p.hurt, 0, 1) * Math.PI)
    o.torso.x -= 0.35 * h
    o.head.x += 0.2 * h
  }
  return o
}
