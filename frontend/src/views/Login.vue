<script setup>
import { computed, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { api } from '../api'
import { setUser } from '../auth'
import { siteConfig, year } from '../siteConfig'
import BrandLogo from '../components/BrandLogo.vue'
import V2Icon from '../v2/V2Icon.vue'
import { isV2, useV2Html } from '../uiLayout'
import '../v2/v2.css'

const router = useRouter()
useV2Html()
// main.js 启动时已经把 config.yaml 取回来了，这里直接读
const title = computed(() => siteConfig.site?.title || '信息科技教学平台')
const loading = ref(false)
const form = reactive({ username: '', password: '' })

async function submit() {
  if (!form.username || !form.password) {
    ElMessage.warning('请输入用户名和密码')
    return
  }
  loading.value = true
  try {
    const res = await api.login(form.username, form.password)
    localStorage.setItem('token', res.access_token)
    setUser(res.user) // 同时写 localStorage 和响应式状态，顶栏立刻就能显示
    ElMessage.success(`欢迎回来，${res.user.name || res.user.username}`)
    // 进 /js：v2 落在首页工作台，经典版落在组卷（见 router.js）
    router.push('/js')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <!-- v2 界面（2.35.0）：左边品牌介绍，右边登录框 -->
  <div v-if="isV2" class="v2lg">
    <div class="v2lg-side">
      <div class="v2lg-org">
        <BrandLogo :size="40" :radius="0.27" />
        <span>{{ siteConfig.school || title }}</span>
      </div>
      <div class="v2lg-copy">
        <h2>{{ title }}</h2>
        <p>组卷、题库、考试、学情，一个后台全管。</p>
        <ul>
          <li><V2Icon name="paper" :size="22" /><span>按大题抽题组卷，存档后发布成考试</span></li>
          <li><V2Icon name="bank" :size="22" /><span>全校共用题库，Excel 批量导入</span></li>
          <li><V2Icon name="chart" :size="22" /><span>成绩分析、打字学情、学生学情</span></li>
        </ul>
      </div>
      <div class="v2lg-foot">© {{ year }} {{ title }}</div>
    </div>
    <div class="v2lg-main">
      <form class="v2lg-box" @submit.prevent="submit">
        <h1>教师登录</h1>
        <p class="v2lg-sub">教师登录后可以组卷、维护题库、导入模板</p>
        <label class="v2lg-f">
          <span>用户名</span>
          <el-input v-model="form.username" size="large" placeholder="请输入用户名" autocomplete="username" />
        </label>
        <label class="v2lg-f">
          <span>密码</span>
          <el-input
            v-model="form.password"
            type="password"
            size="large"
            show-password
            placeholder="请输入密码"
            autocomplete="current-password"
            @keyup.enter="submit"
          />
        </label>
        <el-button type="primary" size="large" class="v2lg-btn" :loading="loading" @click="submit">登录</el-button>
        <p class="v2lg-copyr">© {{ year }} {{ title }}</p>
      </form>
    </div>
  </div>

  <div v-else class="login-wrap">
    <el-card class="login-card">
      <h2 class="title">{{ title }}</h2>
      <p class="sub">教师登录后可以组卷、维护题库、导入模板</p>
      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item label="用户名">
          <el-input v-model="form.username" size="large" placeholder="请输入用户名" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input
            v-model="form.password"
            type="password"
            size="large"
            show-password
            placeholder="请输入密码"
            @keyup.enter="submit"
          />
        </el-form-item>
        <el-button type="primary" size="large" class="btn" :loading="loading" @click="submit">
          登录
        </el-button>
      </el-form>
      <p class="copy">© {{ year }} {{ title }}</p>
    </el-card>
  </div>
</template>

<style scoped>
.login-wrap {
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(160deg, #eef2f7, #dfe7f3);
}
.login-card {
  width: 380px;
  padding: 8px 12px 16px;
}
.title {
  margin: 4px 0 6px;
  font-size: 20px;
}
.sub {
  margin: 0 0 18px;
  color: #909399;
  font-size: 13px;
}
.btn {
  width: 100%;
}
.copy {
  margin: 18px 0 0;
  text-align: center;
  font-size: 12px;
  color: #c0c4cc;
}
</style>
