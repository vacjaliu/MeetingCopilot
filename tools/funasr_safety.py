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
