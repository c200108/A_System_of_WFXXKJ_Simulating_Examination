<script setup>
/**
 * 学生登录：先选班级，再填中文姓名 + 密码，初始密码 123456。账号由老师创建，
 * 这里不提供注册。
 * 2.35.0 起不再放「教师入口」链接：老师只从 /js 进教师后台。同一个班里重名的同学改填学号。新账号初始密码都是 123456（老账号的学号密码照样认）。
 */
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { api } from '../../api'
import { setStudent } from '../../auth'
import { siteConfig, year } from '../../siteConfig'
import BrandLogo from '../../components/BrandLogo.vue'
import V2Icon from '../../v2/V2Icon.vue'
import { isV2, useV2Html } from '../../uiLayout'
import '../../v2/v2.css'

const router = useRouter()
useV2Html()
const title = computed(
  () => siteConfig.site?.student_title || '信息科技学生实践平台'
)

const form = reactive({ class_id: null, student_no: '', password: '' })
const classes = ref([])
const loading = ref(false)
const noRef = ref(null)

onMounted(() => {
  // 机房里同一台电脑轮流用，记住上次的账号能省点事；密码当然不记
  form.student_no = localStorage.getItem('lastStudentAccount') || ''
  noRef.value?.focus()
  api.studentLoginClasses().then(list => {
    classes.value = list
    const last = Number(localStorage.getItem('lastStudentClass'))
    if (list.some(c => c.id === last)) form.class_id = last
  })
})

async function submit() {
  if (!form.class_id) return ElMessage.warning('请选择班级')
  if (!form.student_no.trim()) return ElMessage.warning('请输入姓名')
  if (!form.password) return ElMessage.warning('请输入密码')

  loading.value = true
  try {
    const res = await api.studentLoginByName(form.student_no.trim(), form.password, form.class_id)
    localStorage.setItem('studentToken', res.access_token)
    localStorage.setItem('lastStudentAccount', form.student_no.trim())
    localStorage.setItem('lastStudentClass', String(form.class_id))
    setStudent(res.student)
    ElMessage.success(`欢迎，${res.student.name}`)
    router.push('/home')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <!-- v2 界面（2.35.0）：左边品牌介绍，右边登录框。表单和下面经典版一样 -->
  <div v-if="isV2" class="v2lg">
    <div class="v2lg-side">
      <div class="v2lg-org">
        <BrandLogo :size="40" :radius="0.27" />
        <span>{{ siteConfig.school || title }}</span>
      </div>
      <div class="v2lg-copy">
        <h2>{{ title }}</h2>
        <p>在这里参加考试、练习打字，成绩自动记到你名下。</p>
        <ul>
          <li><V2Icon name="exam" :size="22" /><span>参加老师发布的考试</span></li>
          <li><V2Icon name="key" :size="22" /><span>中英文打字练习</span></li>
          <li><V2Icon name="chart" :size="22" /><span>查看自己的成绩</span></li>
        </ul>
      </div>
      <div class="v2lg-foot">© {{ year }} {{ siteConfig.school || title }}</div>
    </div>
    <div class="v2lg-main">
      <form class="v2lg-box" @submit.prevent="submit">
        <h1>学生登录</h1>
        <p class="v2lg-sub">选班级、填姓名登录，做考试和打字练习</p>
        <label class="v2lg-f">
          <span>班级</span>
          <el-select v-model="form.class_id" size="large" filterable placeholder="选择你的班级" style="width: 100%">
            <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
          </el-select>
        </label>
        <label class="v2lg-f">
          <span>姓名</span>
          <el-input ref="noRef" v-model="form.student_no" size="large" placeholder="你的中文姓名" autocomplete="username" />
        </label>
        <label class="v2lg-f">
          <span>密码</span>
          <el-input
            v-model="form.password"
            type="password"
            size="large"
            show-password
            placeholder="初始密码 123456"
            autocomplete="current-password"
            @keyup.enter="submit"
          />
        </label>
        <el-button type="primary" size="large" class="v2lg-btn" :loading="loading" @click="submit">登录</el-button>
        <div class="v2lg-tip">
          <b>第一次登录？</b>先选班级，再填中文姓名，密码是 123456，登录后到「首页」改掉。
          班里有同名同学的，姓名改填学号。忘记密码找任课老师重置。
        </div>
      </form>
    </div>
  </div>

  <div v-else class="wrap">
    <div class="card">
      <div class="head">
        <BrandLogo :size="48" :radius="0.29" />
        <h1>{{ title }}</h1>
        <p class="sub">选班级、填姓名登录，做考试和打字练习</p>
      </div>

      <form @submit.prevent="submit">
        <label class="field">
          <span>班级</span>
          <el-select
            v-model="form.class_id"
            size="large"
            filterable
            placeholder="选择你的班级"
            style="width: 100%"
          >
            <el-option v-for="c in classes" :key="c.id" :label="c.display" :value="c.id" />
          </el-select>
        </label>
        <label class="field">
          <span>姓名</span>
          <el-input
            ref="noRef"
            v-model="form.student_no"
            size="large"
            placeholder="你的中文姓名"
            autocomplete="username"
          />
        </label>
        <label class="field">
          <span>密码</span>
          <el-input
            v-model="form.password"
            type="password"
            size="large"
            show-password
            placeholder="初始密码 123456"
            autocomplete="current-password"
            @keyup.enter="submit"
          />
        </label>
        <el-button type="primary" size="large" class="btn" :loading="loading" @click="submit">
          登录
        </el-button>
      </form>

      <p class="tip">
        先选<b>班级</b>，再填你的<b>中文姓名</b>。<br />
        班里有同学和你重名的，账号改填<b>学号</b>。<br />
        第一次登录：<b>密码是 123456</b>，登录后请到「首页」改掉。<br />
        忘记密码找任课老师重置。
      </p>

      <p class="copy">
        © {{ year }} {{ siteConfig.school }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.wrap {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: linear-gradient(160deg, #eef2f7, #dde6f5 60%, #e8eefb);
}
.card {
  width: 100%;
  max-width: 388px;
  background: var(--el-bg-color);
  border-radius: 16px;
  padding: 34px 30px 24px;
  box-shadow: 0 12px 40px rgba(31, 56, 120, 0.12);
}
.head {
  text-align: center;
  margin-bottom: 24px;
}
.head :deep(.brand-logo) {
  margin-bottom: 14px;
}
h1 {
  font-size: 17px;
  font-weight: 650;
  margin: 0 0 6px;
  line-height: 1.5;
}
.sub {
  margin: 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}
.field {
  display: block;
  margin-bottom: 16px;
}
.field > span {
  display: block;
  font-size: 13px;
  color: var(--el-text-color-regular);
  margin-bottom: 6px;
}
.btn {
  width: 100%;
  margin-top: 4px;
}
.tip {
  margin: 20px 0 0;
  font-size: 12px;
  line-height: 1.9;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-lighter);
  border-radius: 9px;
  padding: 10px 13px;
}
.copy {
  margin: 16px 0 0;
  text-align: center;
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

@media (prefers-color-scheme: dark) {
  .wrap {
    background: var(--el-bg-color-page);
  }
}
</style>
