"""聊天里的音视频在线播放（2.36.1）。

浏览器能直接放的格式（mp4、webm、mp3、wav、m4a 等）原文件就地播放，支持拖动（下载接口带 Range）。
浏览器放不了的（avi、wmv、flv、mkv、mpg、rmvb、wma、amr 等）在上传完成后由后台转成 mp4（视频）或
m4a（音频），转好后同样在线播放；转码结果放在聊天文件目录的 .media/ 下，原文件删除时一起删，不计入
老师的云盘用量。

转码要 ffmpeg：先看环境变量 CHAT_FFMPEG，再找项目根目录 工具/ffmpeg.exe（局域网版放这里即可），
然后是 PATH 里的 ffmpeg，最后用 imageio-ffmpeg 自带的（在线版装了）。
都没有就不转（这类文件仍可下载），不影响别的功能。同一个文件同一时间只转一次（锁文件，多进程也一样），
整台机器同一时间只转一个，转失败记下来不再重试。
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import threading
import time
from typing import Optional

log = logging.getLogger(__name__)

VIDEO_NATIVE = {"mp4", "m4v", "webm", "ogv", "mov"}
AUDIO_NATIVE = {"mp3", "wav", "m4a", "aac", "flac", "ogg", "oga", "opus"}
VIDEO_CONVERT = {"avi", "wmv", "flv", "mkv", "mpg", "mpeg", "3gp", "ts", "m2ts", "mts", "vob", "rm", "rmvb", "asf", "f4v"}
AUDIO_CONVERT = {"wma", "amr", "ape", "ac3", "aiff", "aif"}
ALL_EXTS = VIDEO_NATIVE | AUDIO_NATIVE | VIDEO_CONVERT | AUDIO_CONVERT

MIME = {
    "mp4": "video/mp4", "m4v": "video/mp4", "mov": "video/mp4", "webm": "video/webm", "ogv": "video/ogg",
    "mp3": "audio/mpeg", "wav": "audio/wav", "m4a": "audio/mp4", "aac": "audio/aac", "flac": "audio/flac",
    "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg",
}

TIMEOUT = 2 * 3600          # 单个文件最多转 2 小时
STALE_LOCK = TIMEOUT + 600  # 锁文件比这还旧，说明那次进程没了，可以重来

_one_at_a_time = threading.Semaphore(1)
_ffmpeg: Optional[str] = None
_ffmpeg_checked = False


def kind_of(ext: str) -> str:
    """'video' / 'audio' / ''"""
    if ext in VIDEO_NATIVE or ext in VIDEO_CONVERT:
        return "video"
    if ext in AUDIO_NATIVE or ext in AUDIO_CONVERT:
        return "audio"
    return ""


def needs_convert(ext: str) -> bool:
    return ext in VIDEO_CONVERT or ext in AUDIO_CONVERT


def ffmpeg_exe() -> Optional[str]:
    global _ffmpeg, _ffmpeg_checked
    if _ffmpeg_checked:
        return _ffmpeg
    bundled = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "工具", "ffmpeg.exe")
    exe = os.environ.get("CHAT_FFMPEG") or (os.path.normpath(bundled) if os.path.isfile(bundled) else None) \
        or shutil.which("ffmpeg")
    if not exe:
        try:
            import imageio_ffmpeg  # type: ignore

            exe = imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:                  # noqa: BLE001  没装或没有本平台的二进制
            exe = None
    _ffmpeg, _ffmpeg_checked = exe, True
    return exe


def out_path(store: str, sha: str, ext: str) -> str:
    return os.path.join(store, ".media", sha + (".mp4" if kind_of(ext) == "video" else ".m4a"))


def state(store: str, sha: str, ext: str) -> str:
    """原格式能放：'ready'；要转码：'ready' / 'working' / 'failed' / 'unavailable'（没有 ffmpeg）"""
    if not needs_convert(ext):
        return "ready"
    out = out_path(store, sha, ext)
    if os.path.isfile(out):
        return "ready"
    if os.path.isfile(out + ".fail"):
        return "failed"
    if _locked(out + ".lock"):
        return "working"
    return "working" if ffmpeg_exe() else "unavailable"


def _locked(lock: str) -> bool:
    try:
        return time.time() - os.path.getmtime(lock) < STALE_LOCK
    except OSError:
        return False


def start(store: str, src: str, sha: str, ext: str) -> None:
    """需要的话在后台转码；已经转好、正在转、转失败过、没有 ffmpeg 都直接返回。"""
    if not needs_convert(ext) or not ffmpeg_exe():
        return
    out = out_path(store, sha, ext)
    if os.path.isfile(out) or os.path.isfile(out + ".fail"):
        return
    os.makedirs(os.path.dirname(out), exist_ok=True)
    lock = out + ".lock"
    if _locked(lock):
        return
    try:
        if os.path.exists(lock):
            os.remove(lock)
        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.close(fd)
    except OSError:
        return                             # 别的进程刚抢到
    threading.Thread(target=_run, args=(src, out, ext, lock), daemon=True, name="chat-media").start()


def _cmd(exe: str, src: str, tmp: str, ext: str) -> list:
    if kind_of(ext) == "video":
        return [exe, "-hide_banner", "-loglevel", "error", "-y", "-i", src,
                "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", "-f", "mp4", tmp]
    return [exe, "-hide_banner", "-loglevel", "error", "-y", "-i", src, "-vn",
            "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-f", "mp4", tmp]


def _run(src: str, out: str, ext: str, lock: str) -> None:
    tmp = out + ".part"
    try:
        with _one_at_a_time:
            exe = ffmpeg_exe()
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)   # Windows 上别弹黑框
            r = subprocess.run(_cmd(exe, src, tmp, ext), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                               timeout=TIMEOUT, creationflags=flags)
            if r.returncode == 0 and os.path.isfile(tmp) and os.path.getsize(tmp) > 0:
                os.replace(tmp, out)
            else:
                log.warning("聊天音视频转码失败 %s：%s", os.path.basename(src),
                            r.stderr.decode("utf-8", "replace")[-500:])
                open(out + ".fail", "w").close()
    except Exception as e:                 # noqa: BLE001
        log.warning("聊天音视频转码出错 %s：%s", os.path.basename(src), e)
        try:
            open(out + ".fail", "w").close()
        except OSError:
            pass
    finally:
        for p in (tmp, lock):
            try:
                os.remove(p)
            except OSError:
                pass


def drop(store: str, sha: str) -> None:
    for suf in (".mp4", ".m4a", ".mp4.fail", ".m4a.fail"):
        try:
            os.remove(os.path.join(store, ".media", sha + suf))
        except OSError:
            pass
