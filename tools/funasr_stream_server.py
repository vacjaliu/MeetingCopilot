# -*- coding: utf-8 -*-
"""
Local streaming ASR sidecar: FunASR models behind a WebSocket server that
speaks the SAME protocol as Aliyun DashScope realtime ASR (run-task /
task-started / binary pcm16 frames / result-generated / finish-task /
task-finished). The app's AliyunRealtimeEngine connects to
ws://127.0.0.1:<port> with no Node-side changes.

Two engines (loadable together, routed per session by run-task payload.model):
  paraformer   paraformer-zh-streaming (220M): TRUE streaming
               (600ms chunks, incremental decode). zh great, en poor.
  nano         Fun-ASR-Nano-2512 (0.8B LLM decoder, 31 languages,
               punctuation): NOT streaming — pseudo-streamed by
               re-transcribing the open sentence for partials and
               finalizing on trailing silence. zh+en both good.

--model both (default) loads both; the app's settings pick per-connection:
a run-task whose payload.model contains "paraformer" gets the streaming
engine, anything else gets nano (fallback = whichever is loaded).

Run (conda env `funasr`):
  conda run --no-capture-output -n funasr python tools/funasr_stream_server.py \
    --port 10097 --model both --device auto

First start downloads the model(s) from ModelScope (China-direct).
"""
import argparse
import asyncio
from collections import deque
import json
import logging
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from funasr_device import run_with_device_fallback
from funasr_memory import InferenceMemoryGuard
from funasr_safety import collapse_degenerate_repetition, extract_timed_words, merge_stream_text

logging.basicConfig(level=logging.INFO, format="[funasr-local] %(message)s", stream=sys.stderr)
log = logging.getLogger(__name__)

SAMPLE_RATE = 16000
# paraformer-zh-streaming canonical config: [0, 10, 5] * 60ms => 600ms chunks
CHUNK_SIZE = [0, 10, 5]
CHUNK_SAMPLES = CHUNK_SIZE[1] * 960  # 10 * 60ms * 16 samples/ms
ENCODER_LOOK_BACK = 4
DECODER_LOOK_BACK = 1
# endpointing: flush the sentence after this much trailing silence
SILENCE_FLUSH_MS = 700
SILENCE_RMS = 0.004
# nano pseudo-streaming: re-transcribe the open sentence at most this often
PARTIAL_INTERVAL_MS = 1200
# A noisy input must not keep one sentence open forever. Long buffers make
# generative ASR more likely to loop and also make every pseudo-partial slower.
MAX_SENTENCE_MS = 20_000
# A wedged torch/model call occupies the sidecar's only inference thread. Tell
# the Electron host to restart the sidecar instead of silently queueing forever.
INFERENCE_TIMEOUT_S = 45

NANO_MODEL_ID = "FunAudioLLM/Fun-ASR-Nano-2512"

# one worker: serialize inference across sessions (them/me)
_executor = ThreadPoolExecutor(max_workers=1)
_models = {"stream": None, "oneshot": None}
_infer_ms = deque(maxlen=10)  # bounded rolling per-call latency
_infer_count = 0
_memory_guard = InferenceMemoryGuard.from_env()


def _load_models(model_arg: str, device: str, torch):
    """Load/warm the selected model(s) on one concrete device."""
    from funasr import AutoModel

    _models["oneshot"] = None
    _models["stream"] = None
    log.info("torch %s | cuda available=%s | using device=%s",
             torch.__version__, torch.cuda.is_available(), device)
    if device.startswith("cuda"):
        log.info("gpu: %s", torch.cuda.get_device_name(0))

    if model_arg in ("nano", "both"):
        log.info("loading %s (first run downloads ~1.7GB from ModelScope)...", NANO_MODEL_ID)
        m = AutoModel(model=NANO_MODEL_ID, disable_update=True, disable_pbar=True,
                      device=device)
        # NOTE: nano's generate_chatml only accepts a file path (str) or a
        # torch.Tensor — a numpy array silently becomes None and crashes.
        m.generate(input=torch.from_numpy(np.zeros(SAMPLE_RATE, dtype=np.float32)))  # warm
        _models["oneshot"] = m
    if model_arg in ("paraformer", "both"):
        log.info("loading paraformer-zh-streaming (first run downloads ~880MB from ModelScope)...")
        m = AutoModel(model="paraformer-zh-streaming", disable_update=True,
                      disable_pbar=True, device=device)
        m.generate(
            input=np.zeros(CHUNK_SAMPLES, dtype=np.float32),
            cache={}, is_final=True, chunk_size=CHUNK_SIZE,
            encoder_chunk_look_back=ENCODER_LOOK_BACK,
            decoder_chunk_look_back=DECODER_LOOK_BACK,
        )
        _models["stream"] = m
    loaded = [k for k, v in _models.items() if v is not None]
    if not loaded:
        raise SystemExit(f"unknown --model {model_arg} (use paraformer | nano | both)")
    log.info("model(s) ready: %s", ", ".join(loaded))


def load_model(model_arg: str, device: str):
    import torch

    def failed(candidate, error):
        log.warning("device %s initialization failed: %s; trying fallback", candidate, error)

    used, _ = run_with_device_fallback(
        lambda candidate: _load_models(model_arg, candidate, torch),
        device,
        torch,
        on_error=failed,
    )
    log.info("selected device=%s", used)


def pick_mode(requested_model: str) -> str:
    """Route a session by the model name the app sent in run-task."""
    want = "stream" if "paraformer" in (requested_model or "").lower() else "oneshot"
    if _models[want] is None:  # fallback: whatever is loaded
        want = "stream" if _models["stream"] is not None else "oneshot"
    return want


def _timed(fn):
    global _infer_count
    t0 = time.perf_counter()
    out = fn()
    ms = (time.perf_counter() - t0) * 1000
    _infer_ms.append(ms)
    _infer_count += 1
    if _infer_count % 10 == 0:
        recent = list(_infer_ms)
        log.info("infer latency last10: avg=%.0fms min=%.0fms max=%.0fms",
                 sum(recent) / len(recent), min(recent), max(recent))
    return out


def _cleanup_after_inference(torch):
    stats = _memory_guard.after_inference(torch)
    if stats and stats.calls % 20 == 0:
        log.info(
            "memory cleanup calls=%d gc=%d malloc_released=%.1fMB mps=%s cuda=%s",
            stats.calls,
            stats.collected,
            stats.malloc_released / (1024 * 1024),
            stats.mps_cleared,
            stats.cuda_cleared,
        )


def _text_of(res) -> str:
    if res and isinstance(res, list):
        return (res[0].get("text") or "").strip()
    return ""


def _infer_stream(pcm: np.ndarray, cache: dict, is_final: bool) -> str:
    return _text_of(_timed(lambda: _models["stream"].generate(
        input=pcm, cache=cache, is_final=is_final, chunk_size=CHUNK_SIZE,
        encoder_chunk_look_back=ENCODER_LOOK_BACK,
        decoder_chunk_look_back=DECODER_LOOK_BACK,
    )))


def _infer_oneshot(pcm: np.ndarray) -> str:
    import torch

    tensor = torch.from_numpy(np.ascontiguousarray(pcm))
    result = None
    try:
        with torch.inference_mode():
            result = _timed(lambda: _models["oneshot"].generate(input=tensor, batch_size=1))
        return _text_of(result)
    finally:
        del result
        del tensor
        _cleanup_after_inference(torch)


def _infer_oneshot_result(pcm: np.ndarray) -> dict:
    import torch

    tensor = torch.from_numpy(np.ascontiguousarray(pcm))
    result = None
    try:
        with torch.inference_mode():
            result = _timed(lambda: _models["oneshot"].generate(input=tensor, batch_size=1))
        if not result or not isinstance(result, list):
            return {}
        first = result[0]
        # Keep only the serializable fields consumed by the sidecar.  Do not
        # let upstream meta/tensor objects escape into the long-lived session.
        return {
            "text": first.get("text", ""),
            "timestamps": [dict(item) for item in first.get("timestamps", []) if isinstance(item, dict)],
        }
    finally:
        del result
        del tensor
        _cleanup_after_inference(torch)


class Session:
    """One WS connection = one streaming task (mirrors DashScope semantics)."""

    def __init__(self, ws):
        self.ws = ws
        self.task_id = ""
        self.mode = "oneshot"  # set from run-task payload.model (pick_mode)
        self.buf = np.zeros(0, dtype=np.float32)  # un-chunked inbound pcm
        # shared endpointing state
        self.samples_seen = 0
        self.sent_begin_ms = -1
        self.last_voice_ms = 0
        self.silence_ms = 0.0
        # stream mode
        self.cache = {}
        self.text = ""
        # oneshot mode
        self.sent_buf = np.zeros(0, dtype=np.float32)  # current open sentence
        self.pre_block = np.zeros(0, dtype=np.float32)  # rolling pre-roll
        self.last_partial_samples = 0
        self.partial_busy = False
        self.sent_gen = 0  # bumped on each final: kills stale partials
        self.sent_audio_begin_ms = 0
        self.failed = False
        self.last_heartbeat_at = 0.0

    async def send_event(self, event: str, payload=None, **hdr):
        msg = {"header": {"event": event, "task_id": self.task_id, "attributes": {}, **hdr},
               "payload": payload or {}}
        await self.ws.send(json.dumps(msg, ensure_ascii=False))

    async def send_sentence(self, text: str, end: bool, words=None, begin_ms=None):
        text = collapse_degenerate_repetition(text)
        if not text:
            return
        await self.send_event(
            "result-generated",
            {
                "output": {
                    "sentence": {
                        "begin_time": max(self.sent_begin_ms if begin_ms is None else begin_ms, 0),
                        "end_time": self.last_voice_ms,
                        "text": text,
                        "heartbeat": False,
                        "sentence_end": end,
                        **({"words": words} if words else {}),
                    }
                },
                "usage": None,
            },
        )

    async def _send_heartbeat_if_due(self):
        now = time.monotonic()
        if now - self.last_heartbeat_at < 10:
            return
        self.last_heartbeat_at = now
        await self.send_event(
            "result-generated",
            {
                "output": {
                    "sentence": {
                        "begin_time": max(self.sent_begin_ms, 0),
                        "end_time": self.last_voice_ms,
                        "text": "",
                        "heartbeat": True,
                        "sentence_end": False,
                    }
                }
            },
        )

    async def feed(self, pcm16: bytes):
        if self.failed:
            return
        pcm = np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) / 32768.0
        self.buf = np.concatenate([self.buf, pcm])
        while len(self.buf) >= CHUNK_SAMPLES:
            block, self.buf = self.buf[:CHUNK_SAMPLES], self.buf[CHUNK_SAMPLES:]
            await self.process_block(block)

    def _track_voice(self, block: np.ndarray) -> bool:
        block_ms = len(block) / 16.0
        self.samples_seen += len(block)
        now_ms = self.samples_seen / 16.0
        rms = float(np.sqrt(np.mean(block * block))) if len(block) else 0.0
        voiced = rms > SILENCE_RMS
        if voiced:
            self.silence_ms = 0.0
            self.last_voice_ms = int(now_ms)
            if self.sent_begin_ms < 0:
                self.sent_begin_ms = int(now_ms - block_ms)
        else:
            self.silence_ms += block_ms
        return voiced

    async def _run_inference(self, fn, *args):
        loop = asyncio.get_running_loop()
        future = loop.run_in_executor(_executor, fn, *args)
        try:
            result = await asyncio.wait_for(future, timeout=INFERENCE_TIMEOUT_S)
            # Distinguish a healthy model returning no text for noise/silence
            # from a genuinely wedged inference call.
            await self._send_heartbeat_if_due()
            return result
        except asyncio.TimeoutError as error:
            self.failed = True
            message = f"local FunASR inference exceeded {INFERENCE_TIMEOUT_S}s"
            log.error("%s task=%s; requesting sidecar restart", message, self.task_id)
            try:
                await self.send_event(
                    "task-failed",
                    error_code="INFERENCE_TIMEOUT",
                    error_message=message,
                )
            finally:
                await self.ws.close()
            raise RuntimeError(message) from error

    async def process_block(self, block: np.ndarray):
        if self.mode == "stream":
            await self._process_stream(block)
        else:
            await self._process_oneshot(block)

    # ---- true streaming (paraformer) ----

    async def _process_stream(self, block: np.ndarray):
        self._track_voice(block)
        inc = await self._run_inference(_infer_stream, block, self.cache, False)
        if inc:
            self.text = merge_stream_text(self.text, inc)
            await self.send_sentence(self.text, end=False)
        if self.text and self.silence_ms >= SILENCE_FLUSH_MS:
            await self.flush_sentence()
        elif (
            self.text
            and self.sent_begin_ms >= 0
            and self.samples_seen / 16.0 - self.sent_begin_ms >= MAX_SENTENCE_MS
        ):
            log.info("forcing stream sentence boundary at %dms", MAX_SENTENCE_MS)
            await self.flush_sentence()

    # ---- pseudo streaming (nano): re-transcribe the open sentence ----

    async def _process_oneshot(self, block: np.ndarray):
        voiced = self._track_voice(block)
        in_sentence = len(self.sent_buf) > 0

        if not in_sentence:
            if voiced:
                # sentence starts: include one block of pre-roll
                self.sent_audio_begin_ms = max(0, self.sent_begin_ms - len(self.pre_block) / 16.0)
                self.sent_buf = np.concatenate([self.pre_block, block])
                self.last_partial_samples = 0
            else:
                self.pre_block = block  # rolling 600ms pre-roll
            return

        self.sent_buf = np.concatenate([self.sent_buf, block])

        # final: enough trailing silence => one clean full-sentence pass
        if self.silence_ms >= SILENCE_FLUSH_MS:
            await self._finalize_oneshot()
            return
        if len(self.sent_buf) / 16.0 >= MAX_SENTENCE_MS:
            log.info("forcing oneshot sentence boundary at %dms", MAX_SENTENCE_MS)
            await self._finalize_oneshot()
            return

        # partial: re-transcribe the whole open sentence, throttled + latest-wins
        grown_ms = (len(self.sent_buf) - self.last_partial_samples) / 16.0
        if voiced and not self.partial_busy and grown_ms >= PARTIAL_INTERVAL_MS:
            self.last_partial_samples = len(self.sent_buf)
            self.partial_busy = True
            gen = self.sent_gen
            snapshot = self.sent_buf

            async def run_partial():
                try:
                    text = await self._run_inference(_infer_oneshot, snapshot)
                    if text and gen == self.sent_gen:  # sentence not finalized meanwhile
                        await self.send_sentence(text, end=False)
                except Exception as e:
                    log.info("partial failed: %s", e)
                finally:
                    self.partial_busy = False

            asyncio.get_running_loop().create_task(run_partial())

    async def _finalize_oneshot(self):
        pcm = self.sent_buf
        self.sent_gen += 1  # cancel in-flight partials for this sentence
        self.sent_buf = np.zeros(0, dtype=np.float32)
        self.pre_block = np.zeros(0, dtype=np.float32)
        self.last_partial_samples = 0
        if len(pcm) < 4800:  # <300ms of audio: click/noise
            self.sent_begin_ms = -1
            return
        result = await self._run_inference(_infer_oneshot_result, pcm)
        text = (result.get("text") or "").strip()
        if text:
            words = extract_timed_words(result, self.sent_audio_begin_ms)
            await self.send_sentence(
                text,
                end=True,
                words=words,
                begin_ms=self.sent_audio_begin_ms,
            )
        self.sent_begin_ms = -1
        self.silence_ms = 0.0

    # ---- finish-task ----

    async def flush_sentence(self):
        if self.mode == "oneshot":
            if len(self.sent_buf) > 0 and self.sent_begin_ms >= 0:
                await self._finalize_oneshot()
            return
        # stream mode: flush decoder lookahead; suppress silence hallucinations
        had_voice = self.sent_begin_ms >= 0
        tail = self.buf if len(self.buf) > 0 else np.zeros(960, dtype=np.float32)
        self.buf = np.zeros(0, dtype=np.float32)
        self.samples_seen += len(tail)
        inc = await self._run_inference(_infer_stream, tail, self.cache, True)
        if inc and had_voice:
            self.text = merge_stream_text(self.text, inc)
        if self.text and had_voice:
            await self.send_sentence(self.text, end=True)
        self.cache = {}
        self.text = ""
        self.sent_begin_ms = -1
        self.silence_ms = 0.0


async def handle(ws):
    session = Session(ws)
    log.info("connection open")
    try:
        async for message in ws:
            if isinstance(message, (bytes, bytearray)):
                await session.feed(bytes(message))
                continue
            try:
                j = json.loads(message)
            except Exception:
                continue
            action = (j.get("header") or {}).get("action")
            if action == "run-task":
                session.task_id = (j.get("header") or {}).get("task_id", "")
                requested = ((j.get("payload") or {}).get("model")) or ""
                session.mode = pick_mode(requested)
                await session.send_event("task-started")
                log.info("task-started %s model=%s -> %s", session.task_id, requested, session.mode)
            elif action == "finish-task":
                await session.flush_sentence()
                await session.send_event("task-finished")
                log.info("task-finished %s", session.task_id)
                await ws.close()
                break
    except Exception as e:  # connection reset etc.
        log.info("connection closed: %s", e)


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=10097)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--device", default="auto", help="auto | cpu | mps | cuda:0")
    ap.add_argument("--model", default="both", help="paraformer | nano | both")
    args = ap.parse_args()

    load_model(args.model, args.device)

    import websockets

    async with websockets.serve(handle, args.host, args.port, max_size=None):
        log.info("listening on ws://%s:%d", args.host, args.port)
        print(f"FUNASR_READY ws://{args.host}:{args.port}", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
