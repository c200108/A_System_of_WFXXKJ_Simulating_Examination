# -*- coding: utf-8 -*-
"""借用 desktop/tests/conftest.py 的真后端（临时 SQLite + uvicorn）和出题夹具。

跑法（后端那个 venv）：

    backend\\.venv\\Scripts\\python.exe -m pytest desktop/qt_client/tests -q
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PY_TESTS = HERE.parent.parent / "tests"
sys.path.insert(0, str(PY_TESTS))

# 按文件路径加载那份 conftest，起个别名，免得和本文件同名打架
_spec = importlib.util.spec_from_file_location("desk_conftest", PY_TESTS / "conftest.py")
desk_conftest = importlib.util.module_from_spec(_spec)
sys.modules["desk_conftest"] = desk_conftest
sys.modules.setdefault("conftest", desk_conftest)   # test_three_kinds 里写的是 from conftest import …
_spec.loader.exec_module(desk_conftest)

# pytest 把本文件注册成了 "conftest"：把那份的名字（夹具、call、teacher_token、EXAM_ROOT…）
# 全搬过来，test_three_kinds 里 `from conftest import …` 才找得到
globals().update({k: v for k, v in vars(desk_conftest).items() if not k.startswith("__")})
