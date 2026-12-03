from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict

from .siteconfig import site as _site


class Settings(BaseSettings):
    """全部配置从环境变量读取，不写死在代码里，换环境只改 .env。"""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # sqlite:///./data/app.db  或  mysql+pymysql://user:pwd@db:3306/exam?charset=utf8mb4
    database_url: str = "sqlite:///./data/app.db"

    jwt_secret: str = "change-me-in-production"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 720

    upload_dir: str = "./data/uploads"
    # 默认值取自 config.yaml 的 upload.max_mb，环境变量 MAX_UPLOAD_MB 可再覆盖
    max_upload_mb: int = _site.upload.max_mb

    # 学生端 exe 的更新清单和安装包（「检查更新」的自建更新源），按渠道分 online / lan 两个子目录。
    # **预留，默认关着**：现在学生端只查 GitHub Releases。要启用：CLIENT_UPDATES_ENABLED=true，
    # 再把 exe 和清单放进这个目录。见 routers/client_update.py、desktop/README.md「自建更新源」
    client_updates_enabled: bool = False
    client_update_dir: str = "./data/client-updates"
    # 「系统管理员 → 下载学生客户端」导出 exe（2.24.0，见 services/client_exe.py）：
    # 这个文件夹里放了 exe 就从这儿导（服务器连不上 GitHub 时用）；GitHub 下过的缓存在 client_cache_dir
    client_exe_dir: str = "./data/client-exe"
    client_cache_dir: str = "./data/client-cache"

    # 「备份导入 / 一键更新」交给宿主机执行的任务放这里（2.18.0）。Docker 部署时挂到宿主机
    # 项目目录的 data/host-jobs，宿主机上的「主机助手」（scripts/host-agent.sh，systemd 盯着）
    # 接单执行 —— 重建容器、跑升级脚本这些事，容器里的后端自己做不了。见 routers/system.py
    host_jobs_dir: str = "./data/host-jobs"

    # 个人云盘（2.25.0，见 services/cloud.py）。docker-compose.yml 里 openlist 服务的内网地址，
    # 留空 = 不启用（本机开发、跑测试时就是空的）。路径要带 /cloud：OpenList 的 SITE_URL 设的就是它
    openlist_url: str = ""
    # OpenList 的管理员密码。不填就由 JWT_SECRET 推出来（compose 里 openlist 容器用同一个算法），
    # 老服务器升级不用往 .env 里加东西
    openlist_admin_password: str = ""
    # 云盘根目录在**后端容器里**的路径（宿主机的 /home/WFXXKJ_ExamSystem_CloudStorage 挂进来）。
    # openlist 容器里也挂在同一个路径，两边说的文件夹才是同一个
    cloud_storage_dir: str = "/cloud-storage"

    # 云盘里在线编辑 Office（2.33.0，见 services/office.py）。onlyoffice 容器的内网地址，留空 = 不启用；
    # 填了也要容器真的在（compose 里它默认不启动），后端探到它在才会出现「在线编辑」
    onlyoffice_url: str = ""
    # OnlyOffice 的 JWT 密钥。不填就由 JWT_SECRET 推出来（compose 里 onlyoffice 容器用同一个算法）
    onlyoffice_jwt_secret: str = ""
    # 浏览器经 nginx 访问 OnlyOffice 的路径前缀（frontend/nginx/cloud.conf 里的 /office/）
    onlyoffice_public_path: str = "/office"
    # OnlyOffice 容器回头找后端（取文件、存回来）用的地址：compose 网络里的 backend
    office_backend_url: str = "http://backend:8000"

    admin_username: str = "admin"
    admin_password: str = "admin123"
    admin_name: str = "系统管理员"

    # 逗号分隔；开发时前端 vite 跑在 5173
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    # 学生打开系统用的对外地址，例如 http://203.0.113.10:8080 或 https://exam.school.edu.cn。
    # 留空则用浏览器当前地址（location.origin）。
    # 什么时候必须填：老师在服务器上用 127.0.0.1 打开后台时，浏览器地址是学生
    # 访问不到的，复制出来的链接就成了废链接——填了这项就永远给正确地址。
    public_base_url: str = ""

    @property
    def cors_list(self) -> list[str]:
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]

    @property
    def public_url(self) -> str:
        """对外地址。**只认显式配置**，没配就返回空串让前端用浏览器当前地址。

        故意不从 CORS_ORIGINS 推导：那一项可能是开发默认的 localhost，
        也可能被手工改坏（少个冒号之类），拿它拼出来的链接比 location.origin 更不可靠。
        """
        url = self.public_base_url.strip().rstrip("/")
        return url if url.startswith(("http://", "https://")) else ""


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
