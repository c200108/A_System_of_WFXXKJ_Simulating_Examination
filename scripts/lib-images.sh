#!/usr/bin/env bash
# 拉镜像 + 构建的统一入口。被 deploy.sh / update-from-zip.sh 共用。
#
# 规则（2.33.3 起）：
#   1. 先 Docker Hub 官方（docker.io），试 2 次；
#   2. 都失败，再依次试下面两个公共镜像站，每个试 1 次（先 DaoCloud，再 1ms）；
#   3. 某个站说要登录（unauthorized / authentication required）：
#      · 在命令行里运行时，会停下来问用户名、密码（密码不回显），只在这一次运行里用，
#        跑完自动 docker logout；账号密码不写进项目、不写进 .env、不进 git。
#        直接回车 = 跳过这个站；
#      · 不是在命令行里运行（比如网页上点「系统更新」）问不了，就跳过这个站，
#        并提示去服务器命令行里跑 sudo ./deploy.sh；
#   4. 全部失败才停下。
#
# 从镜像站拉下来的 mysql / openlist 会重新打成 docker.io/... 的名字，所以容器用的
# 镜像名始终是官方名，换源不会让数据库容器重建。
#
# 用法（在项目根目录、.env 所在目录里）：
#   . scripts/lib-images.sh
#   build_images || 失败处理
#   REGISTRY=docker.io docker compose up -d

OFFICIAL_REGISTRY="docker.io"
# 官方拉不动时的备选公共镜像站，按顺序试
FALLBACK_MIRRORS="docker.m.daocloud.io docker.1ms.run"

# 读 .env 里的某个键（不 source .env，原因见 lib-env.sh）
_env_value() {
    [ -f .env ] || return 0
    grep -E "^[[:space:]]*$1[[:space:]]*=" .env 2>/dev/null | tail -1 \
        | cut -d= -f2- | tr -d '[:space:]"'"'"
}

# 旧版 .env 里写过 REGISTRY=某个镜像站：改回官方，免得手动 docker compose 时又走第三方
normalize_registry_in_env() {
    local cur
    cur="$(_env_value REGISTRY)"
    if [ -n "$cur" ] && [ "$cur" != "$OFFICIAL_REGISTRY" ]; then
        sed -i -E "s|^[[:space:]]*REGISTRY[[:space:]]*=.*|REGISTRY=${OFFICIAL_REGISTRY}|" .env \
            && echo "      .env 里的 REGISTRY=${cur} 已改回 ${OFFICIAL_REGISTRY}（Docker Hub 官方）"
    fi
}

# daemon.json 里配了 registry-mirrors 的话，docker.io 的请求会被它悄悄转走，提醒一下
warn_daemon_mirrors() {
    if docker info 2>/dev/null | grep -q "Registry Mirrors"; then
        echo "      注意：/etc/docker/daemon.json 里配了 registry-mirrors，拉 docker.io 时 Docker 会先走它们："
        docker info 2>/dev/null | grep -A3 "Registry Mirrors" | tail -n +2 | sed 's/^/        /'
        echo "      要先只用官方源，跑 sudo bash scripts/setup-docker-cn.sh 清掉它们"
    fi
}

# 本次要用到的官方镜像（mysql、openlist 等 image: 写死的），构建出来的本项目镜像不在内
_official_images() {
    REGISTRY="$OFFICIAL_REGISTRY" docker compose config --images 2>/dev/null \
        | grep "^${OFFICIAL_REGISTRY}/" | sort -u
}

# _fetch_and_build <仓库前缀>：缺的官方镜像先拉好，再构建本项目镜像
_fetch_and_build() {
    local src="$1" img
    for img in $(_official_images); do
        docker image inspect "$img" >/dev/null 2>&1 && continue
        if [ "$src" = "$OFFICIAL_REGISTRY" ]; then
            docker pull "$img" || return 1
        else
            docker pull "${src}/${img#${OFFICIAL_REGISTRY}/}" || return 1
            docker tag "${src}/${img#${OFFICIAL_REGISTRY}/}" "$img" || return 1
        fi
    done
    # Dockerfile 里是 FROM ${REGISTRY}/library/...，基础镜像从这里拉
    REGISTRY="$src" docker compose build
}

# 这次运行里登录过的镜像站，跑完统一退出登录
_LOGGED_MIRRORS=""
_logout_mirrors() {
    local m
    for m in $_LOGGED_MIRRORS; do docker logout "$m" >/dev/null 2>&1; done
    _LOGGED_MIRRORS=""
}

# _need_login <日志文件>：日志里有没有「要登录」的迹象
_need_login() {
    grep -qiE "unauthorized|authentication required|requires? (log ?in|authentication)|denied: requested access|toomanyrequests" "$1"
}

# _login_prompt <镜像站>：命令行里让用户输入账号密码登录，成功返回 0
_login_prompt() {
    local host="$1" u p
    if [ ! -t 0 ] || [ ! -t 1 ]; then
        echo "      镜像站 ${host} 要求登录，但这次不是在命令行里运行（比如网页上的「系统更新」），没法输入账号密码，跳过。"
        echo "      要用它：到服务器命令行里跑  sudo ./deploy.sh  ，到这一步会让你输入。"
        return 1
    fi
    echo
    echo "      ★ 镜像站 ${host} 要求登录才能拉取镜像。"
    echo "        账号密码只在这一次运行里用，跑完自动退出登录，不会写进项目文件。"
    read -r -p "        ${host} 用户名（直接回车 = 跳过这个站）: " u
    [ -n "$u" ] || return 1
    read -r -s -p "        ${host} 密码（输入时不显示）: " p
    echo
    if printf '%s' "$p" | docker login "$host" -u "$u" --password-stdin >/dev/null 2>&1; then
        _LOGGED_MIRRORS="$_LOGGED_MIRRORS $host"
        echo "        登录成功，继续拉取"
        return 0
    fi
    echo "        登录失败，跳过 ${host}"
    return 1
}

# build_images：官方 2 次 → 公共镜像站各 1 次，成功返回 0
build_images() {
    local i src label rc log n=0
    log="$(mktemp)"
    for src in "$OFFICIAL_REGISTRY" "$OFFICIAL_REGISTRY" $FALLBACK_MIRRORS; do
        n=$((n+1))
        if [ "$src" = "$OFFICIAL_REGISTRY" ]; then label="Docker Hub 官方"; else label="公共镜像站 ${src}"; fi
        echo
        echo "      第 $n 次尝试（${label}）..."
        _fetch_and_build "$src" 2>&1 | tee "$log" | sed 's/^/        /'
        rc="${PIPESTATUS[0]}"
        if [ "$rc" != 0 ] && [ "$src" != "$OFFICIAL_REGISTRY" ] && _need_login "$log" && _login_prompt "$src"; then
            echo
            echo "      第 $n 次尝试（${label}，已登录）..."
            _fetch_and_build "$src" 2>&1 | tee "$log" | sed 's/^/        /'
            rc="${PIPESTATUS[0]}"
        fi
        if [ "$rc" = 0 ]; then rm -f "$log"; _logout_mirrors; return 0; fi
        [ "$n" -lt 2 ] && { echo "      第 $n 次没成功，10 秒后再试"; sleep 10; }
    done
    rm -f "$log"; _logout_mirrors
    return 1
}
