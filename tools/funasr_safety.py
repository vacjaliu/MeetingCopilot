"""Pure safety helpers for the local FunASR sidecar.

Kept free of torch/numpy imports so the behavior is cheap to unit-test even
when the model environment is not installed.
"""


def merge_stream_text(existing: str, incoming: str) -> str:
    """Merge either incremental or cumulative streaming ASR text safely."""
    if not incoming:
        return existing
    if not existing:
        return incoming
    if incoming.startswith(existing):
        return incoming
    if existing.endswith(incoming):
        return existing

    max_overlap = min(len(existing), len(incoming))
    for size in range(max_overlap, 0, -1):
        if existing[-size:] == incoming[:size]:
            return existing + incoming[size:]
    return existing + incoming


def collapse_degenerate_repetition(text: str) -> str:
    """Collapse a dominant adjacent phrase loop while preserving real speech.

    Four or more repeats must cover at least 60% of a 24+ character output.
    This deliberately leaves normal emphasis such as ``对对对`` untouched.
    """
    value = text.strip()
    if len(value) < 24:
        return value

    best = None
    max_unit = min(64, len(value) // 4)
    for start in range(len(value)):
        for unit_len in range(1, max_unit + 1):
            end = start + unit_len
            if end > len(value):
                break
            unit = value[start:end]
            count = 1
            cursor = end
            while value.startswith(unit, cursor):
                count += 1
                cursor += unit_len
            span = count * unit_len
            min_count = 12 if unit_len == 1 else 4
            if count < min_count or span < 24 or span / len(value) < 0.6:
                continue
            candidate = (span, -unit_len, start, cursor, unit)
            if best is None or candidate > best:
                best = candidate

    if best is None:
        return value
    _, _, start, cursor, unit = best
    return (value[:start] + unit + value[cursor:]).strip()


def extract_timed_words(result: dict, offset_ms: float = 0.0) -> list[dict]:
    """Sanitize FunASR token timestamps into the local WS contract.

    FunASR reports seconds relative to the submitted PCM. Punctuation tokens
    are retained because they are necessary to reconstruct the exact sentence.
    Invalid or backwards intervals are dropped instead of guessed.
    """
    raw = result.get("timestamps") if isinstance(result, dict) else None
    if not isinstance(raw, list):
        return []
    words = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        token = item.get("token")
        start = item.get("start_time")
        end = item.get("end_time")
        if not isinstance(token, str) or not token:
            continue
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
            continue
        start_ms = offset_ms + float(start) * 1000.0
        end_ms = offset_ms + float(end) * 1000.0
        if start_ms < 0 or end_ms < start_ms:
            continue
        score = item.get("score")
        word = {
            "text": token,
            "start_ms": round(start_ms),
            "end_ms": round(end_ms),
        }
        if isinstance(score, (int, float)):
            word["confidence"] = max(0.0, min(1.0, float(score)))
        words.append(word)
    return words
