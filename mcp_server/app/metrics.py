from fastapi import APIRouter
from collections import defaultdict
import time

router = APIRouter()
_start = time.time()
_counts = defaultdict(int)

def inc(name: str):
    _counts[name] += 1

@router.get("/metrics")
def metrics():
    lines = [f"uptime_seconds {int(time.time() - _start)}"]
    for k, v in _counts.items():
        lines.append(f"{k} {v}")
    return "\n".join(lines) + "\n"