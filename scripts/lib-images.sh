#!/usr/bin/env bash
# 拉镜像 + 构建的统一入口。被 deploy.sh / update-from-zip.sh 共用。
#
# 规则（2.33.2 起）：
#   第 1、2 次：只从 Docker Hub 官方（docker.io）拉；
#   第 3 次：改从阿里云镜像加速器拉（地址写在 .env 的 ALIYUN_MIRROR，
#            形如 xxxxxxxx.mirror.aliyuncs.com，在 https://cr.console.aliyun.com
#            「镜像工具 → 镜像加速器」里复制）；
#   三次都失败才停下。不再用任何其他第三方镜像站。
#
# 第 3 次从阿里云拉下来的 mysql / openlist 镜像会重新打成 docker.io/... 的名字，
# 所以容器用的镜像名始终是官方名，下次换回官方源也不会因为镜像名变了而重建数据库容器。
#
# 用法（在项目根目录、.env 所在目录里）：
#   . scripts/lib-images.sh
#   build_images || 失败处理
#   REGISTRY=docker.io docker compose up -d

OFFICIAL_REGISTRY="docker.io"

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
        echo "      要只用官方源，删掉 daemon.json 里的 registry-mirrors 后 sudo systemctl restart docker"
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

# build_images：按「官方 → 官方 → 阿里云」最多试 3 次，成功返回 0
build_images() {
    local i src label rc
    for i in 1 2 3; do
        if [ "$i" -lt 3 ]; then
            src="$OFFICIAL_REGISTRY"; label="Docker Hub 官方"
        else
            src="$(_env_value ALIYUN_MIRROR)"
            src="${src#https://}"; src="${src#http://}"; src="${src%/}"
            if [ -z "$src" ]; then
                echo "      官方源两次都没拉成，本来第 3 次改用阿里云镜像加速器，"
                echo "      但 .env 里没填 ALIYUN_MIRROR（形如 xxxxxxxx.mirror.aliyuncs.com），只能停下。"
                return 1
            fi
            label="阿里云镜像加速器 ${src}"
        fi
        echo
        echo "      第 $i 次尝试（${label}）..."
        _fetch_and_build "$src" 2>&1 | sed 's/^/        /'
        rc="${PIPESTATUS[0]}"
        [ "$rc" = 0 ] && return 0
        [ "$i" -lt 3 ] && { echo "      第 $i 次没成功，10 秒后再试"; sleep 10; }
    done
    return 1
}
