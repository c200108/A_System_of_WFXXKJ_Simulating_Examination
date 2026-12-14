/**
 * 闯关游戏的默认配置（2.30.0）。以后教师后台能改了，打字页优先用服务端 /typing/config 里的
 * games、target_speeds、game_skin、game_quality，没有就用这里的。
 */
export const DEFAULT_GAMES = [
  { id: 'pixel', name: '打字拼图', tpl: 'pixel', pic: 'random', en: true, zh: true },
  { id: 'climb', name: '古迹奔跑', tpl: 'climb', en: true, zh: true },
  { id: 'race', name: '极速赛道', tpl: 'race', en: true, zh: true },
  { id: 'boss', name: '勇者斗魔王', tpl: 'boss', en: true, zh: true }
]

// 游戏里「快不快」拿这个比（英文按字母/分，中文按字/分）
export const DEFAULT_TARGET_SPEEDS = {
  英文: { 简单: 60, 中等: 90, 困难: 120 },
  中文: { 简单: 20, 中等: 30, 困难: 45 }
}

// 过关星级的二星正确率线，沿用 star_thresholds 的二星线
export const DEFAULT_STAR_BASE = { 简单: 68, 中等: 80, 困难: 88 }

/** 从服务端配置里取游戏设置，缺的用默认值 */
export function gameSettings(conf, mode, difficulty) {
  const module = mode === 'chinese' ? '中文' : '英文'
  const key = mode === 'chinese' ? 'zh' : 'en'
  const games = (conf?.games || DEFAULT_GAMES).filter(g => g.on !== false && g[key] !== false)
  const speeds = conf?.target_speeds || DEFAULT_TARGET_SPEEDS
  return {
    // 2.37.3 起由教师端「系统设置」总开关决定，默认关；旧服务端不带这一项也当作关
    enabled: conf?.games_enabled === true && games.length > 0,
    games,
    targetSpeed: speeds[module]?.[difficulty] || DEFAULT_TARGET_SPEEDS[module][difficulty] || 60,
    starBase: DEFAULT_STAR_BASE[difficulty] || 68,
    skin: conf?.game_skin || 'fun',
    quality: conf?.game_quality || 'auto'
  }
}
