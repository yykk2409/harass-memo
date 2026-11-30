"""Memo app server. Two devices open the page, talk, and get a transcript; the AI's reading comes after.

Run:  python -m memo.app            (see README "メモアプリ")
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import socket
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from server.analysis.classifier import Classifier
from server.person_auth import PersonAuth

from .diarize import DEVICES
from .llm import DEFAULT_MODEL, DEFAULT_URL, LLMUnavailable, OllamaClassifier
from .service import MemoService, now_ms
from .transcribe import SegmentTranscriber, WhisperSegmentTranscriber

log = logging.getLogger("memo")

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web" / "memo"
DEFAULT_DATA_DIR = ROOT / "data" / "memo"
DEFAULT_PORT = 8100
CLOSE_UNAUTHORIZED = 4401


def create_app(
    data_dir: Path,
    transcriber: SegmentTranscriber,
    classifier: Classifier,
    auth: PersonAuth,
    save_audio: bool = True,
    clock=now_ms,
) -> FastAPI:
    service = MemoService(data_dir, transcriber, classifier, save_audio, clock)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await service.run()
        yield
        await service.close()

    app = FastAPI(title="harass-buster memo", lifespan=lifespan)
    app.state.service = service

    @app.get("/", include_in_schema=False)
    def index() -> RedirectResponse:
        return RedirectResponse("/memo/")

    @app.get("/api/memo/state")
    def state(device: str, token: str | None = None, x_person_token: str | None = Header(default=None)) -> dict:
        auth.check(device, token or x_person_token)
        if device not in DEVICES:
            raise HTTPException(404, "unknown device")
        return {"status": service.status(), "snapshot": service.snapshot()}

    @app.websocket("/ws/memo/{device}")
    async def memo_ws(ws: WebSocket, device: str, token: str | None = None) -> None:
        if not auth.matches(device, token):
            await ws.close(code=CLOSE_UNAUTHORIZED)
            return
        await service.connect(device, ws)
        try:
            while True:
                msg = await ws.receive()
                if msg["type"] == "websocket.disconnect":
                    break
                if msg.get("bytes") is not None:
                    service.on_audio(device, msg["bytes"])
                elif msg.get("text") is not None:
                    try:
                        body = json.loads(msg["text"])
                    except json.JSONDecodeError:
                        continue
                    if isinstance(body, dict):
                        await service.on_command(device, body)
        except WebSocketDisconnect:
            pass
        finally:
            service.disconnect(device, ws)

    if WEB_DIR.exists():
        app.mount("/memo", StaticFiles(directory=WEB_DIR, html=True), name="memo")
    return app


def lan_ip() -> str:
    """This PC's address on the local network (a UDP connect sends nothing)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def main() -> None:
    import uvicorn

    from server.main import load_env_file

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    parser.add_argument("--llm-url", default=DEFAULT_URL, help="Ollama address (this machine only unless opted in)")
    parser.add_argument("--llm-model", default=DEFAULT_MODEL)
    parser.add_argument("--no-save-audio", action="store_true", help="keep audio in memory only; no WAV files")
    parser.add_argument("--demo", action="store_true", help="no tokens. Mock conversations only")
    parser.add_argument("--cert", type=Path, help="TLS certificate (browsers only allow the mic on https or localhost)")
    parser.add_argument("--key", type=Path, help="TLS private key")
    args = parser.parse_args()

    load_env_file(ROOT / ".env")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    try:
        classifier = OllamaClassifier(args.llm_url, args.llm_model)
    except LLMUnavailable as exc:
        raise SystemExit(str(exc)) from exc
    problem = classifier.check()
    if problem:
        log.warning("ローカルLLM: %s（文字起こしは動きます。判定は会議のあと、LLMを起動してから再実行できます）", problem)
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        raise SystemExit("faster-whisper が入っていません: pip install faster-whisper") from None

    auth = PersonAuth.demo() if args.demo else PersonAuth.from_env(os.environ)
    app = create_app(args.data_dir, WhisperSegmentTranscriber(), classifier, auth, save_audio=not args.no_save_audio)
    scheme = "https" if args.cert else "http"
    host = lan_ip() if args.host == "0.0.0.0" else args.host
    for device in DEVICES:
        query = f"?device={device}" + ("" if args.demo else f"&token={_token(auth, device)}")
        log.info("端末%s用: %s://%s:%d/memo/%s", device, scheme, host, args.port, query)
    if not args.cert:
        log.warning("httpのため、別の端末のブラウザはマイクを使えません。localhost で開くか --cert/--key で https にしてください")
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level="info",
        ssl_certfile=str(args.cert) if args.cert else None,
        ssl_keyfile=str(args.key) if args.key else None,
    )


def _token(auth: PersonAuth, device: str) -> str:
    return auth._tokens[device]  # noqa: SLF001 - the operator needs the join link


if __name__ == "__main__":
    main()
