"""Úlohy na pozadí (proxy, export, přepis).

Na slabém PC pouštíme jen jednu těžkou úlohu naráz, aby program
zůstal svižný a počítač se „neuvařil“.
"""
from __future__ import annotations

import threading
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, Optional

from .ffmpeg_tools import FFmpegError, ToolMissing

_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="klipko-job")
_jobs: Dict[str, "Job"] = {}
_lock = threading.Lock()


class Job:
    def __init__(self, kind: str, label: str):
        self.id = uuid.uuid4().hex[:10]
        self.kind = kind
        self.label = label
        self.status = "queued"   # queued → running → done / error
        self.progress = 0.0
        self.message = ""
        self.detail = ""
        self.result: Any = None

    def set_progress(self, value: float) -> None:
        self.progress = round(value, 3)

    def to_dict(self) -> dict:
        return {
            "id": self.id, "kind": self.kind, "label": self.label,
            "status": self.status, "progress": self.progress,
            "message": self.message, "detail": self.detail, "result": self.result,
        }


def submit(kind: str, label: str, fn: Callable[[Job], Any],
           on_done: Optional[Callable[[Job], None]] = None) -> Job:
    job = Job(kind, label)
    with _lock:
        _jobs[job.id] = job

    def runner() -> None:
        job.status = "running"
        try:
            job.result = fn(job)
            job.progress = 1.0
            job.status = "done"
        except (ToolMissing, FFmpegError) as e:
            job.status = "error"
            job.message = str(e)
            job.detail = getattr(e, "log", "")
        except Exception as e:  # noqa: BLE001 – uživateli chceme ukázat cokoliv
            job.status = "error"
            job.message = "Něco se pokazilo. Zkus to prosím znovu."
            job.detail = f"{e}\n{traceback.format_exc()}"
        if on_done:
            on_done(job)

    _executor.submit(runner)
    return job


def get(job_id: str) -> Optional[Job]:
    return _jobs.get(job_id)


def active() -> list:
    return [j.to_dict() for j in _jobs.values() if j.status in ("queued", "running")]
