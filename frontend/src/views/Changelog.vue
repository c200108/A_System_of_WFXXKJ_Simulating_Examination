<script setup>
/**
 * 更新日志（公开可看，教师可添加）。
 *
 * 版式遵循 Keep a Changelog：新版本在前，每版一个入口，
 * 版内按 Added / Changed / Deprecated / Removed / Fixed / Security 分组。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { api } from '../api'
import { currentUser } from '../auth'
import { isV2 } from '../uiLayout'
import V2Act from '../v2/V2Act.vue'
import V2Icon from '../v2/V2Icon.vue'

const versions = ref([])
const types = ref([])
const loading = ref(false)
const dialog = ref(false)

const form = reactive({
  version: '',
  released_on: new Date().toISOString().slice(0, 10),
  change_type: 'Added',
  content: ''
})

// 六种变动类型各给一个颜色，扫一眼就知道这条是加东西还是修 bug
const TYPE_STYLE = {
  Added: { color: 'var(--el-color-success)', bg: 'var(--el-color-success-light-9)', icon: '✚' },
  Changed: { color: 'var(--el-color-primary)', bg: 'var(--el-color-primary-light-9)', icon: '↻' },
  Deprecated: { color: '#b88230', bg: 'var(--el-color-warning-light-9)', icon: '⚠' },
  Removed: { color: 'var(--el-text-color-secondary)', bg: 'var(--el-fill-color)', icon: '−' },
  Fixed: { color: 'var(--el-color-warning)', bg: 'var(--el-color-warning-light-9)', icon: '✔' },
  Security: { color: 'var(--el-color-danger)', bg: 'var(--el-color-danger-light-9)', icon: '🛡' }
}
const styleOf = t => TYPE_STYLE[t] || TYPE_STYLE.Changed

const isTeacher = computed(() => !!currentUser.value)

/**
 * 2.8.0 之后按产品线分开：**仿真环境走 3.x，学生桌面端走 4.x，教师端安卓 APP 走 5.x**。
 *
 * 各条线各改各的，版本号各自进位 —— 使用者关心的是"我用的那一头变了什么"，
 * 把几边的改动混在一条时间线里，看的人得自己分辨哪条跟自己有关。
 *
 * 大版本号就是线的标记，所以这里按它分组，不用再往库里加字段。
 * **每个大版本都单独成一个折叠块**（2.x 服务端与网页、1.x 早期版本也一样，2.20.0 起）：
 * 以后再开 6.x、7.x，不在 TRACKS 里登记也会自动单列（标题用「x.x」兜底），
 * 不会因为漏写而整代从页面上消失。
 */
const TRACKS = {
  5: { title: '教师端安卓 APP', hint: '老师手机上装的那个 APP', color: 'var(--el-color-warning)' },
  4: { title: '学生桌面端', hint: '机房里发的那个 exe', color: 'var(--el-color-primary)' },
  3: { title: '仿真环境', hint: '网页里的操作题仿真器与判分', color: 'var(--el-color-success)' },
  2: {
    title: '服务端与网页',
    hint: '服务器、教师网页、学生网页；2.8.0 及以前是各端分线前的共同记录',
    color: 'var(--el-color-danger)'
  },
  1: { title: '早期版本', hint: '最早的组卷台', color: 'var(--el-text-color-secondary)' }
}
const majorOf = v => String(v.version || '').split('.')[0]
const tracks = computed(() => {
  const majors = [...new Set(versions.value.map(majorOf))]
    .filter(m => Number(m) >= 1)
    .sort((a, b) => Number(b) - Number(a))
  return majors.map(key => ({
    key,
    title: `${key}.x`,
    hint: '',
    color: 'var(--el-color-info)',
    ...TRACKS[key],
    items: versions.value.filter(v => majorOf(v) === key)
  }))
})

/**
 * 每个大版本一个折叠块。
 *
 * 日志越攒越长，一屏拉不到底。按大版本收起来之后，想看哪一代点哪一代 ——
 * **最新的那个默认展开**，因为大多数人来这儿就是想知道"刚更新了什么"。
 */
const open = ref(new Set())
const groupsOf = items => {
  const by = new Map()
  for (const v of items) {
    const major = majorOf(v)
    if (!by.has(major)) by.set(major, [])
    by.get(major).push(v)
  }
  return [...by.entries()].map(([major, list]) => ({ major, list }))
}
const toggle = key => {
  const next = new Set(open.value)
  next.has(key) ? next.delete(key) : next.add(key)
  open.value = next
}
const isOpen = key => open.value.has(key)

// ---------- v2（2.35.0）：上方产品线卡片切换，右侧版本目录 ----------
const v2track = ref('')
// 服务端与网页排第一（大多数人来看的是它），其余按版本号从大到小
const v2tracks = computed(() => [...tracks.value].sort((a, b) => (a.key === '2' ? -1 : b.key === '2' ? 1 : 0)))
const v2cur = computed(() => v2tracks.value.find(t => t.key === v2track.value) || v2tracks.value[0])
const v2at = ref('')
function v2go(v) {
  v2at.value = v.version
  document.getElementById('cl-' + v.version)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
function v2pick(t) {
  v2track.value = t.key
  v2at.value = t.items[0]?.version || ''
  window.scrollTo({ top: 0 })
}

async function load() {
  loading.value = true
  try {
    versions.value = await api.changelog()
    types.value = await api.changelogTypes()
    // 最新的那一代默认展开，其余收起
    const first = versions.value[0]
    open.value = new Set(first ? [majorOf(first)] : [])
  } finally {
    loading.value = false
  }
}
onMounted(load)

function openAdd() {
  // 默认沿用最新版本号，改个末位数字即可
  form.version = versions.value[0]?.version || '1.0.0'
  form.released_on = new Date().toISOString().slice(0, 10)
  form.change_type = 'Added'
  form.content = ''
  dialog.value = true
}

async function submit() {
  if (!form.version.trim()) return ElMessage.warning('请填版本号')
  if (!form.content.trim()) return ElMessage.warning('请填更新内容')
  await api.changelogCreate({ ...form })
  dialog.value = false
  await load()
  ElMessage.success('已添加')
}

async function removeItem(item) {
  await ElMessageBox.confirm(`删除这条更新记录？\n\n${item.content}`, '提示', { type: 'warning' })
  await api.changelogDelete(item.id)
  await load()
  ElMessage.success('已删除')
}
</script>

<template>
  <!-- ============ v2（2.35.0）============ -->
  <div v-if="isV2" v-loading="loading" class="cl2">
    <V2Act v-if="isTeacher">
      <el-button type="primary" @click="openAdd"><V2Icon name="plus" :size="15" />添加记录</el-button>
    </V2Act>
    <div class="cl2-tracks">
      <button
        v-for="t in v2tracks"
        :key="t.key"
        type="button"
        class="cl2-tk"
        :class="{ on: v2cur && v2cur.key === t.key }"
        :style="{ '--track': t.color }"
        :title="t.hint"
        @click="v2pick(t)"
      >
        <span class="tt"><i class="dot" />{{ t.title }}<small>{{ t.key }}.x</small></span>
        <span class="sub">{{ t.items.length }} 个版本 · 最新 {{ t.items[0].version }}</span>
      </button>
    </div>
    <el-empty v-if="!versions.length && !loading" description="还没有更新记录" />
    <div v-if="v2cur" class="cl2-body">
      <div class="v2-card cl2-main">
        <p class="cl2-note">
          {{ v2cur.hint || v2cur.title }}。遵循
          <a href="https://keepachangelog.com/zh-CN/1.1.0/" target="_blank" rel="noopener">Keep a Changelog</a>
          规范与语义化版本。
        </p>
        <section v-for="(v, vi) in v2cur.items" :id="'cl-' + v.version" :key="v.version" class="cl2-ver">
          <div class="rail">
            <span class="dt" :class="{ latest: vi === 0 }" />
            <span v-if="vi < v2cur.items.length - 1" class="ln" />
          </div>
          <div class="bd">
            <div class="vh">
              <h2>{{ v.version }}</h2>
              <span v-if="vi === 0" class="v2-st blue">最新</span>
              <time>{{ v.released_on }}</time>
            </div>
            <div v-for="g in v.groups" :key="g.type" class="grp">
              <span class="gt" :style="{ color: styleOf(g.type).color, background: styleOf(g.type).bg }">
                {{ g.label }}<small>{{ g.type }}</small>
              </span>
              <ul>
                <li v-for="it in g.items" :key="it.id">
                  <span>{{ it.content }}</span>
                  <a v-if="isTeacher" class="del" @click="removeItem(it)">删除</a>
                </li>
              </ul>
            </div>
          </div>
        </section>
      </div>
      <aside class="v2-card cl2-idx">
        <div class="v2-card-h"><h3>版本</h3><span class="sub">共 {{ v2cur.items.length }} 个</span></div>
        <div class="list">
          <a
            v-for="v in v2cur.items"
            :key="v.version"
            :class="{ on: (v2at || v2cur.items[0].version) === v.version }"
            @click="v2go(v)"
          >
            <span>{{ v.version }}</span><small>{{ String(v.released_on).slice(5) }}</small>
          </a>
        </div>
      </aside>
    </div>
  </div>

  <div v-else class="page" v-loading="loading">
    <header class="hd">
      <div>
        <h1>更新日志</h1>
        <p class="sub">
          记录平台每一次改动。遵循
          <a href="https://keepachangelog.com/zh-CN/1.1.0/" target="_blank" rel="noopener">Keep a Changelog</a>
          规范与语义化版本。
        </p>
        <p class="sub lines-note">
          各端分线编号：<b>服务端与网页</b> 2.x，<b>仿真环境</b> 3.x，<b>学生桌面端</b> 4.x，<b>教师端安卓 APP</b> 5.x，点标题展开。
        </p>
      </div>
      <el-button v-if="isTeacher" type="primary" @click="openAdd">添加记录</el-button>
    </header>

    <el-empty v-if="!versions.length && !loading" description="还没有更新记录" />

    <!-- 每条产品线（每个大版本）各自成一个折叠块，别混在一条时间线里 -->
    <div v-for="t in tracks" :key="t.key" class="track" :style="{ '--track': t.color }">
      <button class="thead" type="button" @click="toggle(t.key)">
        <span class="caret" :class="{ open: isOpen(t.key) }">▸</span>
        <span class="tdot" />
        <b>{{ t.title }}</b>
        <span class="thint">
          <template v-if="t.hint">{{ t.hint }}　·　</template>{{ t.key }}.x　·　{{ t.items.length }} 个版本，
          最新 {{ t.items[0].version }}
        </span>
      </button>
      <section v-for="(v, vi) in t.items" v-show="isOpen(t.key)"
               :key="v.version" class="ver">
        <div class="rail">
          <span class="dot" :class="{ latest: vi === 0 }" />
          <span v-if="vi < t.items.length - 1" class="line" />
        </div>
        <div class="body">
          <div class="vhead">
            <h2>{{ v.version }}</h2>
            <span v-if="vi === 0" class="latest-tag">最新</span>
            <time>{{ v.released_on }}</time>
          </div>
          <div v-for="g in v.groups" :key="g.type" class="grp">
            <div class="gtitle" :style="{ color: styleOf(g.type).color }">
              <span class="gicon" :style="{ background: styleOf(g.type).bg }">
                {{ styleOf(g.type).icon }}
              </span>
              {{ g.label }}
              <span class="gen">{{ g.type }}</span>
            </div>
            <ul>
              <li v-for="it in g.items" :key="it.id">
                <span>{{ it.content }}</span>
                <el-button v-if="isTeacher" link type="danger" class="del"
                           @click="removeItem(it)">删除</el-button>
              </li>
            </ul>
          </div>
        </div>
      </section>
    </div>

  </div>

  <el-dialog v-model="dialog" title="添加更新记录" width="560px">
    <el-form label-width="90px">
      <el-form-item label="版本号">
        <el-input v-model="form.version" placeholder="如 1.4.1" style="width: 180px" />
        <span class="hint">语义化版本：功能变更升次版本号，只修 bug 升修订号</span>
      </el-form-item>
      <el-form-item label="发布日期">
        <el-input v-model="form.released_on" type="date" style="width: 180px" />
      </el-form-item>
      <el-form-item label="变动类型">
        <el-select v-model="form.change_type" style="width: 200px">
          <el-option
            v-for="t in types"
            :key="t.value"
            :label="`${t.label}  ${t.value}`"
            :value="t.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="内容">
        <el-input
          v-model="form.content"
          type="textarea"
          :rows="3"
          placeholder="说清楚改了什么、对使用者意味着什么，而不是罗列改了哪个文件"
        />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="dialog = false">取消</el-button>
      <el-button type="primary" @click="submit">添加</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.cl2-tracks { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); grid-gap: 12px; margin-bottom: 16px; }
.cl2-tk { display: block; text-align: left; padding: 14px 16px; border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px; background: var(--el-bg-color); cursor: pointer; font: inherit; white-space: nowrap; overflow: hidden; }
.cl2-tk:hover { border-color: var(--el-color-primary-light-5); }
.cl2-tk.on { border: 2px solid var(--el-color-primary); padding: 13px 15px; }
.cl2-tk .tt { display: flex; align-items: center; font-size: 16px; font-weight: 700; color: var(--el-color-primary); }
.cl2-tk .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--track); margin-right: 8px; }
.cl2-tk small { margin-left: 8px; font-weight: 400; font-size: 12px; color: var(--el-text-color-secondary); }
.cl2-tk .sub { display: block; margin-top: 4px; font-size: 13px; color: var(--el-text-color-secondary); }
.cl2-body { display: flex; align-items: flex-start; }
.cl2-main { flex: 1; min-width: 0; margin: 0; padding: 18px 24px 8px; }
.cl2-note { margin: 0 0 18px; font-size: 13px; color: var(--el-text-color-secondary); }
.cl2-ver { display: flex; scroll-margin-top: 80px; }
.cl2-ver .rail { position: relative; flex: none; width: 24px; }
.cl2-ver .dt { position: absolute; left: 3px; top: 9px; width: 10px; height: 10px; border-radius: 50%;
  border: 2px solid #c8ccd4; background: #fff; }
.cl2-ver .dt.latest { border-color: var(--el-color-primary); background: var(--el-color-primary);
  box-shadow: 0 0 0 4px var(--el-color-primary-light-8); }
.cl2-ver .ln { position: absolute; left: 8px; top: 26px; bottom: -6px; width: 1px; background: #e4e7ec; }
.cl2-ver .bd { flex: 1; min-width: 0; padding: 0 0 26px 8px; }
.cl2-ver .vh { display: flex; align-items: center; }
.cl2-ver .vh > * + * { margin-left: 12px; }
.cl2-ver h2 { margin: 0; font-size: 22px; font-family: Inter, var(--el-font-family); }
.cl2-ver time { font-size: 13px; color: var(--el-text-color-secondary); }
.cl2-ver .grp { margin-top: 12px; }
.cl2-ver .gt { display: inline-block; padding: 0 8px; height: 24px; line-height: 24px; border-radius: 4px; font-size: 13px; }
.cl2-ver .gt small { margin-left: 6px; opacity: 0.8; }
.cl2-ver ul { margin: 8px 0 0; padding-left: 18px; }
.cl2-ver li { font-size: 15px; line-height: 1.75; color: var(--el-text-color-regular); }
.cl2-ver li .del { margin-left: 8px; font-size: 12px; color: var(--el-color-danger); cursor: pointer; visibility: hidden; }
.cl2-ver li:hover .del { visibility: visible; }
.cl2-idx { flex: none; width: 220px; margin: 0 0 0 16px; position: sticky; top: 80px; padding: 0; overflow: hidden; }
.cl2-idx .list { max-height: calc(100vh - 220px); overflow-y: auto; padding: 6px 0; }
.cl2-idx .list a { display: flex; justify-content: space-between; padding: 0 18px; height: 36px; line-height: 36px;
  font-size: 15px; color: var(--el-text-color-regular); cursor: pointer; }
.cl2-idx .list a:hover { background: #f6f7f9; }
.cl2-idx .list a.on { background: var(--el-color-primary-light-9); color: var(--el-color-primary); font-weight: 600; }
.cl2-idx .list small { font-size: 12px; color: var(--el-text-color-secondary); }

.page {
  max-width: 860px;
  margin: 0 auto;
  padding: 8px 4px 60px;
}
.hd {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
  margin-bottom: 32px;
}
h1 {
  font-size: 26px;
  font-weight: 650;
  letter-spacing: 0.5px;
  margin: 0 0 6px;
}
.sub {
  margin: 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  line-height: 1.7;
}
.sub a {
  color: var(--el-color-primary);
  text-decoration: none;
}

.track { margin-bottom: 10px; }
.thead {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 18px 0 8px;
  padding: 6px 4px;
  width: 100%;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
  border-radius: 6px;
}
.thead:hover { background: var(--el-fill-color-lighter); }
.caret {
  align-self: center;
  color: var(--el-text-color-secondary);
  transition: transform 0.15s;
}
.caret.open { transform: rotate(90deg); }
.thead b { font-size: 15px; color: var(--track); }
.tdot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--track);
  align-self: center;
}
.thint { font-size: 12px; color: var(--el-text-color-secondary); }
.lines-note {
  margin: 4px 0 0;
  padding: 10px 14px;
  border-left: 3px solid var(--el-border-color);
  background: var(--el-fill-color-lighter);
  border-radius: 0 6px 6px 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.ver {
  display: flex;
  gap: 18px;
}
.rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 12px;
  flex: none;
  padding-top: 7px;
}
.dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid var(--el-border-color);
  background: var(--el-bg-color);
  flex: none;
}
.dot.latest {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary);
  box-shadow: 0 0 0 4px var(--el-color-primary-light-9);
}
.line {
  flex: 1;
  width: 2px;
  background: var(--el-border-color-lighter);
  margin: 6px 0 0;
}
.body {
  flex: 1;
  padding-bottom: 34px;
  min-width: 0;
}
.vhead {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 14px;
}
.vhead h2 {
  font-size: 19px;
  font-weight: 650;
  margin: 0;
  font-family: ui-monospace, Consolas, monospace;
}
.latest-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 600;
}
.vhead time {
  font-size: 12.5px;
  color: var(--el-text-color-secondary);
  font-family: ui-monospace, Consolas, monospace;
}

.grp {
  margin-bottom: 16px;
}
.gtitle {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 600;
  margin-bottom: 7px;
}
.gicon {
  width: 21px;
  height: 21px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
}
.gen {
  font-size: 11px;
  font-weight: 400;
  opacity: 0.55;
  font-family: ui-monospace, Consolas, monospace;
}
.grp ul {
  margin: 0;
  padding-left: 30px;
}
.grp li {
  position: relative;
  font-size: 14px;
  line-height: 1.85;
  color: var(--el-text-color-regular);
  padding-right: 46px;
}
.grp li::marker {
  color: var(--el-text-color-placeholder);
}
.del {
  position: absolute;
  right: 0;
  top: 2px;
  opacity: 0;
  transition: 0.15s;
}
.grp li:hover .del {
  opacity: 1;
}
.hint {
  margin-left: 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
@media (max-width: 640px) {
  .hd {
    flex-direction: column;
  }
  .grp li {
    padding-right: 0;
  }
  .del {
    position: static;
    opacity: 1;
  }
}
</style>
