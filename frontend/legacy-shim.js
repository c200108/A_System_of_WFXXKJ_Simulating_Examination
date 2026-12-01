/*
 * 老浏览器补丁（2.32.1）：机房 Win7 学生机有的还是 Chrome 69。
 * 打包时由 vite.config.js 原样内联进 index.html 的 <head>，比页面脚本先跑。只用 ES5 写法。
 *
 * 1. 补几个 Chrome 70 以后才有的 JS 接口：globalThis（Element Plus 的弹出框用它计时，没有就点不开、关不掉）、
 *    Array.prototype.at、Object.fromEntries、String.prototype.replaceAll / matchAll、queueMicrotask、Promise.allSettled。
 * 2. 弹性布局的 gap（Chrome 84 起才认）：老浏览器上给弹性盒子的子元素补等宽的外边距，效果和 gap 一样。
 *    新浏览器检测到支持就什么都不做。
 */
(function () {
  var g = typeof window !== 'undefined' ? window : this
  if (typeof globalThis === 'undefined') g.globalThis = g
  function def(o, k, v) { if (!o[k]) try { Object.defineProperty(o, k, { value: v, writable: true, configurable: true }) } catch (e) { o[k] = v } }
  def(Array.prototype, 'at', function (i) { i = Math.trunc(i) || 0; if (i < 0) i += this.length; return i < 0 || i >= this.length ? undefined : this[i] })
  def(String.prototype, 'at', function (i) { i = Math.trunc(i) || 0; if (i < 0) i += this.length; return i < 0 || i >= this.length ? undefined : this.charAt(i) })
  def(Object, 'fromEntries', function (it) { var o = {}; Array.from(it, function (p) { o[p[0]] = p[1] }); return o })
  def(String.prototype, 'replaceAll', function (a, b) {
    if (a instanceof RegExp) return this.replace(a, b)
    return this.replace(new RegExp(String(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), b)
  })
  def(String.prototype, 'matchAll', function (re) {
    var r = new RegExp(re, re.flags.indexOf('g') < 0 ? re.flags + 'g' : re.flags), s = String(this), out = [], m
    while ((m = r.exec(s))) { out.push(m); if (m[0] === '') r.lastIndex++ }
    return out[Symbol.iterator]()
  })
  if (typeof g.queueMicrotask !== 'function') g.queueMicrotask = function (f) { Promise.resolve().then(f) }
  if (typeof Promise !== 'undefined' && !Promise.allSettled) {
    Promise.allSettled = function (list) {
      return Promise.all(Array.from(list, function (p) {
        return Promise.resolve(p).then(function (v) { return { status: 'fulfilled', value: v } }, function (e) { return { status: 'rejected', reason: e } })
      }))
    }
  }

  /* ---------- 弹性布局 gap ---------- */
  var d = document
  function flexGapOK() {
    var f = d.createElement('div')
    f.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden'
    f.appendChild(d.createElement('div'))
    f.appendChild(d.createElement('div'))
    d.documentElement.appendChild(f)
    var ok = f.scrollHeight === 1
    f.parentNode.removeChild(f)
    return ok
  }
  function start() {
    // 调试：地址里带 fgap=0 时，在新浏览器上也走这条路（把 gap 读出来后清零，模拟老浏览器），看补得对不对
    var sim = /[?&]fgap=0\b/.test(location.search)
    if (flexGapOK() && !sim) return
    d.documentElement.className += ' no-fgap'
    var px = function (v) { v = parseFloat(v); return isNaN(v) ? 0 : v }
    // 处理一个容器：是弹性盒子、设了 gap，就给第 2 个起的子元素补外边距（标记过的不重复补）
    function fix(el) {
      if (!el || el.nodeType !== 1 || !el.firstElementChild) return
      var cs = getComputedStyle(el)
      if (cs.display !== 'flex' && cs.display !== 'inline-flex') return
      var cg = px(cs.columnGap), rg = px(cs.rowGap)
      if (!cg && !rg) return
      if (sim) { el.style.columnGap = '0px'; el.style.rowGap = '0px' }
      var dir = cs.flexDirection, col = dir.indexOf('column') === 0, rev = dir.indexOf('reverse') > 0
      var wrap = cs.flexWrap !== 'nowrap'
      var main = col ? (rev ? 'marginBottom' : 'marginTop') : (rev ? 'marginRight' : 'marginLeft')
      var cross = col ? 'marginRight' : 'marginBottom'
      var mainGap = col ? rg : cg, crossGap = col ? cg : rg
      var first = true
      for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
        var ccs = getComputedStyle(c)
        if (ccs.display === 'none' || ccs.position === 'absolute' || ccs.position === 'fixed') continue
        var done = c.__fgap || (c.__fgap = {})
        if (!first && mainGap && done.p !== el) {
          var m = px(ccs[main])
          // 0 或负数（靠 gap 抵消的微调）才加；正数多半是 auto 撑开的，不动
          if (m <= 0) c.style[main] = (m + mainGap) + 'px'
          done.p = el
        }
        if (wrap && crossGap && done.w !== el && px(ccs[cross]) === 0) {
          c.style[cross] = crossGap + 'px'
          done.w = el
        }
        first = false
      }
    }
    function scan(root) {
      if (!root || root.nodeType !== 1) return
      fix(root)
      var all = root.getElementsByTagName('*')
      for (var i = 0; i < all.length; i++) fix(all[i])
    }
    // 新加进来的元素查整棵子树；只是子元素变了的容器只查它自己（打字时每敲一键都有变动，不能每次全页扫）
    var deep = [], shallow = [], timer = 0
    function flush() {
      timer = 0
      var a = deep, b = shallow, i
      deep = []
      shallow = []
      for (i = 0; i < a.length; i++) if (d.documentElement.contains(a[i])) scan(a[i])
      for (i = 0; i < b.length; i++) fix(b[i])
    }
    function later(list, n) {
      if (list.indexOf(n) < 0) list.push(n)
      if (!timer) timer = setTimeout(flush, 30)
    }
    later(deep, d.body)
    new MutationObserver(function (recs) {
      for (var i = 0; i < recs.length; i++) {
        var r = recs[i]
        if (r.type === 'childList') {
          if (r.target.nodeType === 1) later(shallow, r.target)
          for (var j = 0; j < r.addedNodes.length; j++) if (r.addedNodes[j].nodeType === 1) later(deep, r.addedNodes[j])
        } else if (r.target.nodeType === 1) {
          // 类名、行内样式变了，可能刚变成弹性盒子（比如弹出框显示），只看它自己和直接子元素
          later(shallow, r.target)
        }
      }
    }).observe(d.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] })
  }
  if (d.body) start()
  else d.addEventListener('DOMContentLoaded', start)
})()
